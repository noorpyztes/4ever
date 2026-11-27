// Everything that keeps recipients able to open the bot's messages: the sent-message store that
// answers retry requests ("Menunggu pesan ini"), the retry counters, the single-instance lock on the
// session folder, and the socket options that wire them into Baileys.
import { existsSync, linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isGroupJid, jidUser } from './logic.js';

// Same encoding as Baileys' BufferJSON, kept local so the store has no dependency on the socket library.
const replacer = (_k, v) => {
  if (v?.type === 'Buffer' && Array.isArray(v.data)) return { type: 'Buffer', data: Buffer.from(v.data).toString('base64') };
  if (v instanceof Uint8Array) return { type: 'Buffer', data: Buffer.from(v).toString('base64') };
  return v;
};
const reviver = (_k, v) => (v && typeof v === 'object' && v.type === 'Buffer' && typeof v.data === 'string' ? Buffer.from(v.data, 'base64') : v);

function sameChat(sentTo, requestedFor) {
  if (!sentTo || !requestedFor) return false;
  if (isGroupJid(sentTo) || isGroupJid(requestedFor)) return sentTo === requestedFor;
  return true;
}

/**
 * Every message the bot sent, by id. Baileys asks for them (`getMessage`) when a recipient device
 * could not decrypt one and requests it again; without an answer the recipient stays on
 * "Menunggu pesan ini". With `file` the store survives a restart, so a retry that arrives after
 * the bot was restarted is still answered.
 */
export class SentMessageStore {
  constructor({ max = 1000, maxAgeMs = 3 * 24 * 3600 * 1000, file = null, saveDelayMs = 1000, now = Date.now, log = () => {} } = {}) {
    this.max = max;
    this.maxAgeMs = maxAgeMs;
    this.file = file;
    this.saveDelayMs = saveDelayMs;
    this.now = now;
    this.log = log;
    this.messages = new Map();
    this.served = 0;
    this.missed = 0;
    this.timer = null;
    if (file) this.#load();
  }

  get size() {
    return this.messages.size;
  }

  #load() {
    try {
      if (!existsSync(this.file)) return;
      const cutoff = this.now() - this.maxAgeMs;
      for (const [id, entry] of JSON.parse(readFileSync(this.file, 'utf8'), reviver)) {
        if (id && entry?.message && entry.at >= cutoff) this.messages.set(id, entry);
      }
    } catch (err) {
      this.log(`simpanan pesan terkirim tidak terbaca (${err.message}), mulai kosong`);
    }
  }

  remember(sent) {
    const id = sent?.key?.id;
    if (!id || !sent.message) return;
    this.messages.delete(id);
    this.messages.set(id, { chatJid: sent.key.remoteJid, message: sent.message, at: this.now() });
    while (this.messages.size > this.max) this.messages.delete(this.messages.keys().next().value);
    if (this.file && !this.timer) {
      this.timer = setTimeout(() => this.flush(), this.saveDelayMs);
      this.timer.unref?.();
    }
  }

  /** Writes the store to disk now (atomic: temp file + rename). Called on a timer and at shutdown. */
  flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const cutoff = this.now() - this.maxAgeMs;
    for (const [id, entry] of this.messages) {
      if (entry.at >= cutoff) break;
      this.messages.delete(id);
    }
    if (!this.file) return;
    try {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify([...this.messages], replacer), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      this.log(`gagal menyimpan pesan terkirim ke disk: ${err.message}`);
    }
  }

  /**
   * Records one retry request from a recipient device (a `receipt` node of type "retry") in the log.
   * Baileys answers it from its own recent-message cache or from `get`; either way the message is
   * re-encrypted with a fresh session, so this line is the trace that a "Menunggu pesan ini" was handled.
   */
  noteRetry(node) {
    const attrs = node?.attrs;
    if (attrs?.type !== 'retry' || !attrs.id) return false;
    const jid = jidUser(attrs.participant || attrs.from);
    const known = this.messages.has(attrs.id);
    if (known) this.served += 1;
    else this.missed += 1;
    this.log(known
      ? `retry-decrypt dilayani untuk ${jid} ${attrs.id}`
      : `retry-decrypt: pesan ${attrs.id} untuk ${jid} tidak ada di simpanan, tidak bisa dikirim ulang`);
    return known;
  }

  /**
   * Baileys `getMessage`: the stored content, or undefined when it is not stored or the request
   * names another chat than the one it was sent to (Baileys resends to the chat named in the request).
   * A 1:1 chat can be addressed by phone number or by @lid, so two 1:1 addresses are not told apart.
   */
  get(key) {
    let stored = this.messages.get(key?.id);
    if (stored && this.now() - stored.at > this.maxAgeMs) {
      this.messages.delete(key.id);
      stored = undefined;
    }
    const jid = jidUser(key?.participant || key?.remoteJid);
    if (stored && !sameChat(stored.chatJid, key?.remoteJid)) {
      this.log(`retry-decrypt: permintaan dari ${jid} untuk pesan chat lain (${key.id}), diabaikan`);
      return undefined;
    }
    return stored?.message;
  }
}

/**
 * Retry counters (Baileys `msgRetryCounterCache`). One instance is shared by every socket the
 * process opens, so a reconnect does not reset how often a message was already resent.
 */
export class RetryCounterCache {
  constructor({ ttlMs = 60 * 60 * 1000, max = 5000, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.max = max;
    this.now = now;
    this.entries = new Map();
  }

  get(key) {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expires <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key, value) {
    this.entries.delete(key);
    this.entries.set(key, { value, expires: this.now() + this.ttlMs });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value);
    return true;
  }

  del(key) {
    this.entries.delete(key);
  }

  flushAll() {
    this.entries.clear();
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * One bot process per session folder. Two processes on the same folder overwrite each other's
 * Signal keys, which breaks the encryption sessions and leaves recipients on "Menunggu pesan ini".
 * Returns { ok: true, release } or { ok: false, pid } when another live process holds the folder.
 */
export function acquireSessionLock(dir, { pid = process.pid, isAlive = pidAlive } = {}) {
  const file = join(dir, 'bot.lock');
  // The PID is written to a private file first and linked into place, so the lock never exists without its PID.
  const own = `${file}.${pid}`;
  writeFileSync(own, String(pid), { mode: 0o600 });
  try {
    return tryLink();
  } finally {
    rmSync(own, { force: true });
  }

  function tryLink() {
   for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      linkSync(own, file);
      return { ok: true, release: () => {
        try {
          if (readFileSync(file, 'utf8').trim() === String(pid)) rmSync(file, { force: true });
        } catch {}
      } };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const holder = Number.parseInt(readFileSync(file, 'utf8'), 10);
      if (Number.isInteger(holder) && holder !== pid && isAlive(holder)) return { ok: false, pid: holder };
      rmSync(file, { force: true });
    }
   }
   return { ok: false, pid: null };
  }
}

/**
 * libsignal prints session events straight to the console, including a dump of the session's key
 * material ("Closing session: SessionEntry {...}"). Returns a one-line replacement for such a
 * console call, or null when the call is not libsignal's.
 */
export function describeSignalNoise(args) {
  const first = typeof args[0] === 'string' ? args[0] : '';
  if (first.startsWith('Closing session')) return 'sesi-signal: sesi lama ditutup, sesi baru dipakai';
  if (first.startsWith('Opening session')) return 'sesi-signal: sesi dibuka';
  if (first.startsWith('Session error:')) return `sesi-signal: ${first.split('\n')[0]}`;
  if (first.startsWith('Removing old closed session')) return 'sesi-signal: sesi tertutup paling lama dibuang';
  if (first.startsWith('Closing open session in favor of incoming prekey bundle')) return 'sesi-signal: lawan chat membuka sesi baru (prekey), sesi lama ditutup';
  if (first.startsWith('Decrypted message with closed session')) return 'sesi-signal: pesan masuk memakai sesi yang sudah ditutup (masih terbaca)';
  if (first.startsWith('Session already closed') || first.startsWith('Session already open')) return `sesi-signal: ${first.toLowerCase()}`;
  if (first.startsWith('Failed to decrypt message with any known session')) return 'sesi-signal: pesan masuk tidak bisa dibuka dengan sesi mana pun (Baileys minta kirim ulang)';
  return null;
}

/**
 * makeWASocket options. `getMessage` + `msgRetryCounterCache` are what let Baileys answer a
 * recipient's retry request; the two enable* flags make it rebuild a broken session by itself.
 */
export function socketOptions({ version, auth, logger, browser, groupMetaCache, sentMessages, retryCounters }) {
  return {
    ...(version ? { version } : {}),
    auth,
    logger,
    browser: [...browser],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    cachedGroupMetadata: async (jid) => groupMetaCache.get(jid),
    getMessage: async (key) => sentMessages.get(key),
    ...(retryCounters ? { msgRetryCounterCache: retryCounters } : {}),
    // Baileys 7 counts each resend twice against this limit, so 10 allows five resends per message and device.
    maxMsgRetryCount: 10,
    enableAutoSessionRecreation: true,
    enableRecentMessageCache: true,
  };
}
