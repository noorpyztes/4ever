import 'dotenv/config';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import pino from 'pino';

import { createBot } from './src/bot.js';
import { BriefingManager } from './src/briefing.js';
import { PrayerReminderManager } from './src/prayer-reminder.js';
import { ConfirmManager } from './src/confirm.js';
import { FlowManager } from './src/flow.js';
import { ChatHistory } from './src/history.js';
import { JournalCollector, JournalStore } from './src/journal.js';
import { UserFacts } from './src/memory.js';
import { ReminderStore } from './src/reminder.js';
import { JsonStore } from './src/store.js';
import { UsageTracker } from './src/usage.js';
import { QuizManager } from './src/quiz.js';
import {
  COMPANION_BROWSER,
  OnDemandPairing,
  clearProvisionalIdentity,
  describeDisconnect,
  describePairingFrame,
  normalizePhoneNumber,
} from './src/pairing.js';
import { qrPng, qrScale, renderQr } from './src/qr.js';
import { newQrToken, startQrServer } from './src/qrserver.js';
import { WEB_PAIR_CODE_TTL_SEC, WebPairPoller } from './src/pairweb.js';
import { jidUser } from './src/logic.js';
import { RetryCounterCache, SentMessageStore, acquireSessionLock, describeSignalNoise, socketOptions } from './src/session.js';

const AUTH_DIR = (process.env.AUTH_DIR || './auth_info').replace(/^~(?=$|\/)/, homedir());
const QR_SCALE_X = qrScale(process.env.QR_SCALE_X);
const QR_SCALE_Y = qrScale(process.env.QR_SCALE_Y);
const QR_PNG_PATH = join(dirname(fileURLToPath(import.meta.url)), 'qr.png');
const QR_HTTP_PORT = Number.parseInt(process.env.QR_HTTP_PORT ?? '3000', 10);

process.umask(0o077);
mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
try {
  chmodSync(AUTH_DIR, 0o700);
} catch (err) {
  const target = join(homedir(), 'auth_info');
  const fix = `Pindahkan ke folder milik user bot (contoh: mv ${AUTH_DIR} ${target} && chmod 700 ${target}) lalu set AUTH_DIR=${target}. Tidak perlu scan ulang.`;
  if (statSync(AUTH_DIR).mode & 0o007) {
    console.error(`ERROR: folder sesi ${AUTH_DIR} bisa dibaca user lain dan permission-nya tidak bisa diubah (${err.code}). ${fix}`);
    process.exit(1);
  }
  console.warn(`PERINGATAN: tidak bisa set permission 700 di ${AUTH_DIR} (${err.code}); folder ini masih bisa diakses grup pemiliknya. ${fix}`);
}
const baileysLogger = pino({ level: process.env.BAILEYS_LOG_LEVEL || 'silent' });

// One bot per session folder: a second process on the same folder corrupts the Signal sessions.
const lock = acquireSessionLock(AUTH_DIR);
if (!lock.ok) {
  console.error(`ERROR: bot lain (PID ${lock.pid ?? '?'}) sedang memakai folder sesi ${AUTH_DIR}. Matikan dulu proses itu (kill ${lock.pid ?? '<pid>'}), baru jalankan lagi. Dua bot di satu sesi bikin pesan "Menunggu pesan ini".`);
  process.exit(1);
}

// libsignal logs session events (with key material) straight to the console: keep one line each instead.
for (const level of ['info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    const line = describeSignalNoise(args);
    if (line) log(line);
    else original(...args);
  };
}

const groupMetaCache = new Map();
const sentMessages = new SentMessageStore({ file: join(AUTH_DIR, 'sent-messages.json'), log: (m) => log(m) });
const retryCounters = new RetryCounterCache();
// Simpanan fitur bot (tahan restart, di AUTH_DIR yang git-ignored): fakta user, skor kuis,
// pengingat, flow, pemakaian AI, briefing pagi, jurnal harian.
const dataLog = (m) => log(m);
const dataStores = [
  new JsonStore({ file: join(AUTH_DIR, 'user-facts.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'quiz-scores.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'reminders.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'flows.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'ai-usage.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'briefing.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'prayer-reminder.json'), log: dataLog }),
  new JsonStore({ file: join(AUTH_DIR, 'journal.json'), log: dataLog }),
];
const [factsStore, quizStore, remindersStore, flowsStore, usageStore, briefingStore, prayerReminderStore, journalFileStore] = dataStores;
const bot = createBot({
  getSock: () => currentSock,
  sentMessages,
  normalize: normalizeMessageContent,
  log,
  history: new ChatHistory(),
  facts: new UserFacts({ store: factsStore }),
  quiz: new QuizManager({ store: quizStore }),
  reminders: new ReminderStore({ store: remindersStore }),
  flows: new FlowManager({ store: flowsStore }),
  confirm: new ConfirmManager(),
  usage: new UsageTracker({ store: usageStore }),
  briefing: new BriefingManager({ store: briefingStore }),
  prayerReminder: new PrayerReminderManager({ store: prayerReminderStore }),
  journal: new JournalCollector(),
  journalStore: new JournalStore({ store: journalFileStore }),
});
let currentSock = null;
let currentQrPng = null;

function publishQr(qr) {
  currentQrPng = qr ? qrPng(qr) : null;
  try {
    if (currentQrPng) {
      writeFileSync(QR_PNG_PATH, currentQrPng, { mode: 0o600 });
      chmodSync(QR_PNG_PATH, 0o600);
    } else {
      rmSync(QR_PNG_PATH, { force: true });
    }
  } catch (err) {
    log(`PERINGATAN: gagal tulis/hapus ${QR_PNG_PATH}: ${err.message}`);
  }
}
let reconnectAttempts = 0;
let reconnectTimer = null;
let stopping = false;
// Leftover from the removed pairing-code mode; never let an old schedule linger next to the session.
try {
  rmSync(join(AUTH_DIR, 'pairing-schedule.json'), { force: true });
} catch (err) {
  console.warn(`PERINGATAN: gagal hapus jadwal pairing lama: ${err.message}`);
}

// Pairing code like WhatsApp Web: while unlinked the bot asks for a number on the console (stdin), requests a
// code for whatever was typed and prints it to the log. The number lives only in memory until the request is
// sent; it is not written to .env/code and only masked in the log. QR keeps working alongside.
const PAIR_PROMPT = 'Masukkan nomor WhatsApp: (untuk kode pairing, contoh 628123456789, lalu Enter; atau scan QR saja)';
const pairing = new OnDemandPairing({ log: (m) => log(m) });
let pendingPair = null; // { number, webId }
let consoleInput = createInterface({ input: process.stdin, terminal: false });
consoleInput.on('close', () => {
  consoleInput = null;
});
consoleInput.on('line', (line) => {
  const sock = currentSock;
  if (!line.trim() || sock?.authState.creds.account) return;
  const number = normalizePhoneNumber(line);
  if (!number) {
    log(`Nomor tidak valid. ${PAIR_PROMPT}`);
    return;
  }
  const wait = pairing.msUntilAllowed();
  if (wait > 0) {
    log(`Kode pairing belum bisa diminta: tunggu ${Math.ceil(wait / 1000)} detik lagi (jarak minimal 2 menit antar kode, hindari rate-limit WhatsApp).`);
    return;
  }
  if (pendingPair) return;
  queuePairRequest(sock, number, null);
});

function queuePairRequest(sock, number, webId) {
  pendingPair = { number, webId };
  log(`Nomor diterima${webId ? ' dari halaman web' : ''}, buka koneksi baru untuk minta kode pairing...`);
  sock?.end(new Error('koneksi baru untuk kode pairing'));
}

// Optional web pairing via the wa-pair Worker (WA_PAIR_URL + WA_PAIR_SECRET); polls only while unlinked.
const webPair = process.env.WA_PAIR_URL && process.env.WA_PAIR_SECRET
  ? new WebPairPoller({
    url: process.env.WA_PAIR_URL,
    secret: process.env.WA_PAIR_SECRET,
    isWaiting: () => Boolean(currentSock && !currentSock.authState.creds.account),
    log: (m) => log(m),
    onRequest: async ({ id, number: raw }) => {
      const sock = currentSock;
      const number = normalizePhoneNumber(raw);
      const wait = pairing.msUntilAllowed();
      let message = null;
      if (!number) message = 'Nomor tidak valid.';
      else if (!sock || sock.authState.creds.account) message = 'Bot sudah tertaut.';
      else if (pendingPair || pairing.busy) message = 'Bot sedang memproses permintaan kode lain.';
      else if (wait > 0) message = `Tunggu ${Math.ceil(wait / 1000)} detik lagi (jarak minimal 2 menit antar kode).`;
      if (message) {
        await webPair.report(id, { status: 'error', message, attempted: false });
        return;
      }
      queuePairRequest(sock, number, id);
    },
  })
  : null;

const askPairNumber = () => {
  if (consoleInput) log(PAIR_PROMPT);
  else log('Kode pairing: konsol tidak interaktif (stdin tertutup, mis. nohup). Jalankan bot di tmux supaya bisa ketik nomor (lihat README); QR tetap bisa dipakai.');
};

function log(...args) {
  console.log(`[${new Date().toISOString()}]`, ...args);
}

function checkFfmpeg() {
  const proc = spawn('ffmpeg', ['-version'], { stdio: 'ignore' });
  proc.on('error', () => log('PERINGATAN: ffmpeg tidak ditemukan. Install dulu (sudo apt install -y ffmpeg) supaya fitur video bisa jalan.'));
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  if (clearProvisionalIdentity(state.creds)) {
    await saveCreds();
    log('Sesi belum tertaut (sisa kode pairing lama dibuang), tampilkan QR baru.');
  }
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

  // Signal keys go through a write-through cache so every read sees the latest session, also mid-write.
  const auth = { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) };
  const sock = makeWASocket(
    socketOptions({ version, auth, logger: baileysLogger, browser: COMPANION_BROWSER, groupMetaCache, sentMessages, retryCounters }),
  );

  const startedAt = Date.now();
  const linked = Boolean(state.creds.account);
  currentSock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ws.on('CB:receipt', (node) => sentMessages.noteRetry(node));

  if (!linked) {
    sock.ws.on('frame', (frame) => {
      const info = describePairingFrame(frame);
      if (info) log(`[diag] ${info}`);
    });
  }

  let latestQr = null;
  let codeShown = false;
  let webPairId = null;
  let pairHandled = false;
  const showQr = () => {
    if (!latestQr || currentSock !== sock) return;
    log('Scan QR ini dari HP: WhatsApp > Perangkat tertaut (Linked devices) > Tautkan perangkat (QR berganti tiap ~20 detik, scan QR terakhir)');
    console.log(renderQr(latestQr, { scaleX: QR_SCALE_X, scaleY: QR_SCALE_Y }));
  };

  let closed = false;
  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQr = qr;
      showQr();
      if (currentSock === sock) publishQr(qr);
      if (!pairHandled && currentSock === sock) {
        pairHandled = true;
        if (pendingPair) {
          const { number, webId } = pendingPair;
          pendingPair = null;
          webPairId = webId;
          pairing.requestCode(sock, number, { startedAt })
            .then((code) => {
              if (code) codeShown = true;
              else askPairNumber();
              if (webId) {
                webPair?.report(webId, code
                  ? { status: 'code', code, expiresIn: WEB_PAIR_CODE_TTL_SEC - Math.round((Date.now() - startedAt) / 1000) }
                  : { status: 'error', message: 'WhatsApp tidak menerima permintaan kode. Coba lagi nanti; kalau HP bilang "Terlalu banyak upaya", tunggu beberapa jam.' });
                if (!code) webPairId = null;
              }
            })
            .catch((err) => log(`Error pairing: ${err.message}`));
        } else {
          askPairNumber();
        }
      }
    }

    if (connection === 'open') {
      reconnectAttempts = 0;
      publishQr(null);
      if (!linked) log('Scan QR berhasil, perangkat tertaut.');
      if (webPairId) {
        webPair?.report(webPairId, { status: 'linked' });
        webPairId = null;
      }
      log(`Terhubung sebagai ${jidUser(sock.user?.id)}. Aktif di semua grup (saat disebut "jirayut") dan chat pribadi. Simpanan kirim-ulang: ${sentMessages.size} pesan.`);
    }

    if (connection === 'close') {
      if (closed) return;
      closed = true;
      if (currentSock === sock) publishQr(null);
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const ageSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      log(`[diag] Koneksi putus ${describeDisconnect(lastDisconnect?.error, DisconnectReason)}, umur socket ${ageSec} detik${sock.authState.creds.account ? '' : ', belum tertaut'}`);
      if (codeShown && !sock.authState.creds.account) log('Kode pairing tadi mati bersama koneksi ini; ketik nomor lagi di konsol kalau perlu kode baru.');
      if (webPairId) webPair?.report(webPairId, { status: sock.authState.creds.account ? 'linked' : 'expired' });
      if (statusCode === DisconnectReason.loggedOut && sock.authState.creds.account) {
        log(`Logout dari WhatsApp. Hapus folder ${AUTH_DIR} lalu jalankan ulang untuk scan QR baru.`);
        process.exit(1);
      }
      // The dead socket is fully detached before a new one is made: never two live sockets on one session.
      sock.ev.removeAllListeners?.('messages.upsert');
      if (stopping) return;
      scheduleReconnect();
    }
  });

  sock.ev.on('groups.update', (updates) => {
    for (const u of updates) {
      if (u.id) groupMetaCache.delete(u.id);
    }
  });

  sock.ev.on('group-participants.update', ({ id }) => {
    if (id) groupMetaCache.delete(id);
  });

  sock.ev.on('groups.upsert', (groups) => {
    for (const g of groups) {
      groupMetaCache.set(g.id, g);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      try {
        if (currentSock === sock) await bot.handleMessage(msg);
      } catch (err) {
        log(`Error saat memproses pesan: ${err.message}`);
      }
    }
  });
}

if (!process.env.GROQ_API_KEY) {
  log('PERINGATAN: GROQ_API_KEY belum di-set. Jawaban AI tetap jalan lewat ai-router, tapi tanpa cadangan Groq kalau router gagal.');
}
if (!process.env.COARENA_API_KEY?.trim()) {
  log('PERINGATAN: COARENA_API_KEY belum di-set. Cadangan Coarena mati; AI jalan lewat ai-router/Groq saja.');
}
if (!process.env.ELEVENLABS_API_KEY?.trim()) {
  log('PERINGATAN: ELEVENLABS_API_KEY belum di-set. Voice note dijawab pakai Kokoro lokal (lambat, ~5 detik render per 1 detik audio) lalu gTTS; kalau keduanya gagal, jawab teks. (KOKORO_ENABLED=0 untuk mematikan Kokoro.)');
}

checkFfmpeg();

publishQr(null);
if (QR_HTTP_PORT > 0) {
  startQrServer({ port: QR_HTTP_PORT, host: process.env.QR_HTTP_HOST || '0.0.0.0', token: newQrToken(), getPng: () => currentQrPng, log });
}

if (webPair) {
  webPair.start();
  log(`Pairing web aktif: nomor bisa dimasukkan di https://4ever.ai.id/wa-pair.html (bot cek ${process.env.WA_PAIR_URL} tiap 5 detik selama belum tertaut).`);
}

function scheduleReconnect() {
  if (reconnectTimer || stopping) return;
  reconnectAttempts += 1;
  const delay = Math.min(30_000, 2_000 * reconnectAttempts);
  log(`Reconnect dalam ${delay / 1000} detik...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    start().catch((err) => {
      log(`Gagal reconnect: ${err.message}`);
      scheduleReconnect();
    });
  }, delay);
}

// Clean stop (Ctrl+C in tmux, kill): finish writing the session and the sent-message store first.
// A process killed in the middle of a key write is one way a session ends up broken.
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log(`Menerima ${signal}, menutup koneksi dengan rapi...`);
  clearTimeout(reconnectTimer);
  sentMessages.flush();
  for (const store of dataStores) store.flush();
  try {
    currentSock?.end(new Error('bot dimatikan'));
  } catch {}
  await new Promise((r) => setTimeout(r, 1500));
  lock.release();
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('exit', () => {
  sentMessages.flush();
  for (const store of dataStores) store.flush();
  lock.release();
});

setInterval(() => {
  if (sentMessages.served || sentMessages.missed) log(`retry-decrypt: total dilayani ${sentMessages.served}, tidak ada di simpanan ${sentMessages.missed}`);
}, 60 * 60 * 1000).unref();

// Tugas terjadwal tiap menit: pengingat yang jatuh tempo, briefing pagi (07:00 WIB default),
// jurnal harian (23:00 WIB). Sekali sehari per chat; gagal kirim tidak menandai terkirim.
setInterval(() => {
  bot.checkScheduled(new Date()).catch((err) => log(`jadwal error: ${err.message}`));
}, 60 * 1000).unref();

start().catch((err) => {
  log(`Gagal start: ${err.message}`);
  process.exit(1);
});
