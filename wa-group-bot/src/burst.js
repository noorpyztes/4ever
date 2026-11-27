// Agregasi pesan beruntun (A): pesan teks dari pengirim yang sama di chat yang sama yang
// datang beruntun ditahan sebentar, lalu digabung jadi satu teks untuk decide()/AI dan
// dijawab SEKALI saja (dengan tag @nomor pengirim). Pengirim berbeda tidak pernah dicampur.
// Command (! dan /), media, stiker, voice note, jawaban kuis/flow, dan konfirmasi "ya"
// tidak diagregasi — langsung diproses.
export class BurstCollector {
  constructor({ waitMs = 1500, onFlush, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
    this.waitMs = waitMs;
    this.onFlush = onFlush;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.batches = new Map(); // key -> { chatJid, senderJid, senderKey, inGroup, firstMsg, lastMsg, texts, timer }
  }

  key(chatJid, senderJid) {
    return `${chatJid}::${senderJid}`;
  }

  has(chatJid, senderJid) {
    return this.batches.has(this.key(chatJid, senderJid));
  }

  /** Tambah satu pesan teks ke batch pengirim ini (timer diulang dari pesan terakhir). */
  add(msg, { chatJid, senderJid, senderKey, inGroup, text }) {
    const key = this.key(chatJid, senderJid);
    let batch = this.batches.get(key);
    if (!batch) {
      batch = { chatJid, senderJid, senderKey, inGroup, firstMsg: msg, lastMsg: msg, texts: [] };
      this.batches.set(key, batch);
    }
    batch.lastMsg = msg;
    batch.texts.push(text);
    if (batch.timer) this.clearTimeoutImpl(batch.timer);
    batch.timer = this.setTimeoutImpl(() => this.flush(key), this.waitMs);
    return batch.texts.length;
  }

  /** Proses batch sekarang (timer dibatalkan). Returns batch-nya atau null. */
  flush(key) {
    const batch = this.batches.get(key);
    if (!batch) return null;
    if (batch.timer) this.clearTimeoutImpl(batch.timer);
    this.batches.delete(key);
    const merged = { ...batch, text: batch.texts.join('\n') };
    try {
      this.onFlush?.(merged);
    } catch {
      // onFlush tidak boleh melempar ke timer; error dicatat di sana.
    }
    return merged;
  }

  flushSender(chatJid, senderJid) {
    return this.flush(this.key(chatJid, senderJid));
  }

  /** Proses semua batch yang menunggu (dipakai idle()/shutdown supaya tidak ada pesan hilang). */
  flushAll() {
    const keys = [...this.batches.keys()];
    return keys.map((key) => this.flush(key)).filter(Boolean);
  }

  pendingCount() {
    return this.batches.size;
  }
}
