import { randomBytes } from 'node:crypto';

import { S_WHATSAPP_NET, aesEncryptCTR, bytesToCrockford, derivePairingCodeKey, getPlatformId, jidEncode } from '@whiskeysockets/baileys';

// Canonical OS name shown in Linked devices as "Chrome (Ubuntu)" (same as Baileys' Browsers.ubuntu('Chrome')).
export const COMPANION_BROWSER = Object.freeze(['Ubuntu', 'Chrome', '22.04.4']);

// An unused pairing code left creds.me before the phone confirms anything; with creds.me present Baileys
// tries to log in instead of registering (no new QR / code). A confirmed link (QR or code) always has
// creds.account, so drop the provisional identity when it's missing. Returns true if creds changed.
export function clearProvisionalIdentity(creds) {
  if (!creds?.me || creds.account) return false;
  delete creds.me;
  delete creds.pairingCode;
  creds.registered = false;
  return true;
}

// "kode 408 (connectionLost/timedOut): QR refs attempts ended"
export function describeDisconnect(error, reasons = {}) {
  const code = error?.output?.statusCode;
  const names = Object.keys(reasons).filter((k) => Number.isNaN(Number(k)) && reasons[k] === code);
  return `kode ${code ?? 'unknown'}${names.length ? ` (${names.join('/')})` : ''}: ${error?.message || 'tanpa pesan'}`;
}

// "0881-0800-31261" / "+62 881..." -> "62881080031261"; '' if it can't be a phone number.
export function normalizePhoneNumber(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) digits = `62${digits.slice(1)}`;
  return digits.length >= 10 && digits.length <= 15 ? digits : '';
}

// "62812345678901" -> "6281******8901", so the typed number never lands in the log in full.
export const maskNumber = (digits) => (digits.length > 8 ? `${digits.slice(0, 4)}${'*'.repeat(digits.length - 8)}${digits.slice(-4)}` : '*'.repeat(digits.length));

export function formatPairingCode(code) {
  const c = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

export function pairingBanner(code, { attempt }) {
  const line = `KODE PAIRING: ${formatPairingCode(code)}`;
  const bar = '='.repeat(line.length + 8);
  return [
    '',
    bar,
    `    ${line}`,
    bar,
    `Ketik kode ini di HP dengan nomor tadi: WhatsApp Business > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon (kode #${attempt}, berlaku selama koneksi ini hidup, ~2-3 menit)`,
    '',
  ].join('\n');
}

const RATE_LIMIT_RE = /rate[- ]?limit|overlimit|too many|terlalu banyak/i;
function isRateLimitText(code, text) {
  return Number(code) === 429 || RATE_LIMIT_RE.test(String(text ?? ''));
}

// Error from sock.query(): an iq error reply carries its numeric code in err.data (Baileys
// assertNodeErrorFree); timeouts / closed connections don't.
export function classifyPairingError(err) {
  const code = typeof err?.data === 'number' && !Number.isNaN(err.data) ? err.data : undefined;
  if (isRateLimitText(code ?? err?.output?.statusCode, err?.message)) return 'rate-limit';
  return code === undefined ? 'transient' : 'rejected';
}


const children = (node) => (Array.isArray(node?.content) ? node.content : []);
const child = (node, tag) => children(node).find((c) => c?.tag === tag);
const attrsText = (attrs = {}) => Object.entries(attrs).map(([k, v]) => `${k}=${v}`).join(' ');

// Server frames relevant to pairing (decoded Baileys nodes), as a log line; null for everything else.
export function describePairingFrame(frame) {
  if (!frame || typeof frame.tag !== 'string') return null;
  const { tag, attrs = {} } = frame;
  if (tag === 'iq' && attrs.type === 'error') {
    const err = child(frame, 'error');
    const flag = isRateLimitText(err?.attrs?.code, err?.attrs?.text) ? 'INDIKASI RATE-LIMIT: ' : '';
    return `${flag}server menolak iq id=${attrs.id ?? '?'}: error ${attrsText(err?.attrs) || '(tanpa detail)'}`;
  }
  if (tag === 'iq' && child(frame, 'pair-success')) return 'server: pair-success (HP menerima kode, perangkat tertaut)';
  if (tag === 'iq' || tag === 'notification') {
    const reg = child(frame, 'link_code_companion_reg');
    if (reg || attrs.type === 'link_code_companion_reg') {
      const parts = children(reg).map((c) => c.tag).join(',') || 'kosong';
      return `server: ${tag} link_code_companion_reg ${attrsText(reg?.attrs) || attrsText(attrs)} [${parts}]`;
    }
  }
  if (tag === 'stream:error' || tag === 'failure') return `server: ${tag} ${attrsText(attrs)}`;
  return null;
}

// Same companion_hello stanza as Baileys 6.7.24 requestPairingCode(), but sent with sock.query(), which
// waits for the reply with this request's own iq id and throws on an error reply / timeout. Baileys'
// version returns its locally generated code without waiting, so a rejected code would still be shown.
export async function requestAcceptedPairingCode(sock, phoneNumber, { timeoutMs = 20_000, browser = COMPANION_BROWSER } = {}) {
  const creds = sock.authState.creds;
  creds.pairingCode = bytesToCrockford(randomBytes(5));
  creds.me = { id: jidEncode(phoneNumber, 's.whatsapp.net'), name: '~' };
  sock.ev.emit('creds.update', creds);
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const key = await derivePairingCodeKey(creds.pairingCode, salt);
  const wrappedEphemeral = Buffer.concat([salt, iv, aesEncryptCTR(creds.pairingEphemeralKeyPair.public, key, iv)]);
  const result = await sock.query({
    tag: 'iq',
    attrs: { to: S_WHATSAPP_NET, type: 'set', id: sock.generateMessageTag(), xmlns: 'md' },
    content: [{
      tag: 'link_code_companion_reg',
      attrs: { jid: creds.me.id, stage: 'companion_hello', should_show_push_notification: 'true' },
      content: [
        { tag: 'link_code_pairing_wrapped_companion_ephemeral_pub', attrs: {}, content: wrappedEphemeral },
        { tag: 'companion_server_auth_key_pub', attrs: {}, content: creds.noiseKey.public },
        { tag: 'companion_platform_id', attrs: {}, content: getPlatformId(browser[1]) },
        { tag: 'companion_platform_display', attrs: {}, content: `${browser[1]} (${browser[0]})` },
        { tag: 'link_code_pairing_nonce', attrs: {}, content: '0' },
      ],
    }],
  }, timeoutMs);
  if (result?.attrs?.type !== 'result' || !child(result, 'link_code_companion_reg')) {
    throw new Error(`balasan WhatsApp tidak dikenal untuk permintaan kode (${result?.tag ?? '?'} ${attrsText(result?.attrs)})`);
  }
  return creds.pairingCode;
}

export const PAIRING_MIN_GAP_MS = 2 * 60_000;

// On-demand pairing code (QR keeps working). No schedule: a code is requested only when asked, at most one
// per PAIRING_MIN_GAP_MS so repeated requests don't trip WhatsApp's "Terlalu banyak upaya" block.
export class OnDemandPairing {
  constructor({ request = requestAcceptedPairingCode, minGapMs = PAIRING_MIN_GAP_MS, now = () => Date.now(), log = () => {} } = {}) {
    this.request = request;
    this.minGapMs = minGapMs;
    this.now = now;
    this.log = log;
    this.lastRequestAt = null;
    this.count = 0;
    this.busy = false;
  }

  msUntilAllowed() {
    return this.lastRequestAt === null ? 0 : Math.max(0, this.lastRequestAt + this.minGapMs - this.now());
  }

  // Returns the code once WhatsApp accepted the request, otherwise null (reason is logged).
  // phoneNumber is the number typed at the prompt; it is used for this request only and never kept.
  async requestCode(sock, phoneNumber, { startedAt } = {}) {
    if (!phoneNumber) {
      this.log('Kode pairing tidak bisa diminta: nomor kosong / tidak valid.');
      return null;
    }
    if (this.busy) return null;
    const wait = this.msUntilAllowed();
    if (wait > 0) {
      this.log(`Kode pairing belum bisa diminta: tunggu ${Math.ceil(wait / 1000)} detik lagi (jarak minimal 2 menit antar kode, hindari rate-limit WhatsApp).`);
      return null;
    }
    this.busy = true;
    this.lastRequestAt = this.now();
    this.count += 1;
    const age = startedAt == null ? '?' : ((this.now() - startedAt) / 1000).toFixed(1);
    this.log(`[diag] requestPairingCode(${maskNumber(phoneNumber)}) kode #${this.count}, umur socket ${age} detik`);
    try {
      const code = await this.request(sock, phoneNumber);
      this.log(pairingBanner(code, { attempt: this.count }));
      return code;
    } catch (err) {
      const kind = classifyPairingError(err);
      const detail = `${err?.data !== undefined ? `error ${err.data} ` : ''}${err?.message ?? err}`;
      if (kind === 'transient') this.log(`Gagal minta kode pairing #${this.count}: ${detail}. Minta lagi nanti (minimal 2 menit).`);
      else this.log(`[diag] INDIKASI RATE-LIMIT: server ${kind === 'rate-limit' ? 'membatasi' : 'menolak'} permintaan kode #${this.count} (${detail}). Jangan minta kode lagi dulu; tunggu beberapa jam kalau HP bilang "Terlalu banyak upaya".`);
      return null;
    } finally {
      this.busy = false;
    }
  }
}
