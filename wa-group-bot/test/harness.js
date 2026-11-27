// Harness bersama untuk tes fitur baru (disalin dari test/bot.test.js): sock + sent + asked
// tiruan, jam palsu, dan helper incoming(). Agregasi burst dimatikan (burstWaitMs: 0)
// kecuali tes yang meng-override-nya sendiri (test/burst.test.js).
import { createBot } from '../src/bot.js';
import { SentMessageStore } from '../src/session.js';

export const BOT = '62881080031261:5@s.whatsapp.net';
export const BOT_LID = '99000111222333:5@lid';
export const GROUP = '120363000000000001@g.us';
export const GROUP2 = '120363000000000002@g.us';
export const AGUNG = '6281234567890@s.whatsapp.net';
export const BUDI = '6289999999999@s.whatsapp.net';

export function harness(overrides = {}) {
  let clock = 1_800_000_000_000;
  let seq = 0;
  const sent = [];
  const asked = [];
  const logs = [];
  const sock = {
    user: { id: BOT, lid: BOT_LID },
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, content, options) => {
      seq += 1;
      const message = content.text != null ? { extendedTextMessage: { text: content.text } } : { imageMessage: { caption: content.caption } };
      const out = { key: { id: `OUT${seq}`, remoteJid: jid, fromMe: true }, message };
      sent.push({ jid, content, options, out });
      return out;
    },
  };
  const sentMessages = overrides.sentMessages ?? new SentMessageStore({ log: (m) => logs.push(m) });
  const bot = createBot({
    getSock: () => sock,
    sentMessages,
    log: (m) => logs.push(m),
    out: () => {},
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    ask: async (input) => { asked.push(input); return { ok: true, text: `jawab: ${input.question}` }; },
    search: async () => ({ ok: false }),
    weather: async () => ({ ok: false }),
    burstWaitMs: 0,
    ...overrides,
  });
  let n = 0;
  const incoming = (chatJid, text, { from = AGUNG, name = 'Agung', context, message } = {}) => {
    n += 1;
    return {
      key: { id: `IN${n}`, remoteJid: chatJid, fromMe: false, ...(chatJid.endsWith('@g.us') ? { participant: from } : {}) },
      pushName: name,
      messageTimestamp: Math.floor(clock / 1000),
      message: message ?? (context ? { extendedTextMessage: { text, contextInfo: context } } : { conversation: text }),
    };
  };
  const texts = () => sent.filter((s) => typeof s.content.text === 'string').map((s) => s.content.text);
  return { bot, sock, sent, asked, logs, sentMessages, incoming, texts, tick: (ms) => { clock += ms; } };
}
