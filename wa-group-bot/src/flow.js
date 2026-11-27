// Mesin flow minimal (fitur 5): state per chat, di memori + file JSON tahan restart.
// Satu flow nyata: "kenalan yuk" — tanya nama -> kota -> hobi satu-satu, lalu simpan
// sebagai fakta user (nyambung ke fitur 2). "batal" keluar kapan saja. Jawaban di luar
// urutan ditanya ulang dengan gaul, tidak pernah crash.
import { JsonStore } from './store.js';
import {
  FLOW_CANCEL_REPLY,
  FLOW_CITY_REPLY,
  FLOW_DONE_REPLY,
  FLOW_HOBBY_REPLY,
  FLOW_RETRY_REPLY,
  FLOW_START_REPLY,
} from './config.js';

export const isFlowStart = (text) => typeof text === 'string'
  && /\b(?:kenalan\s+yuk|kenalan\s+dong|isi\s+data\s+diri|kenalan)\b/iu.test(text.trim());
export const isFlowCancel = (text) => typeof text === 'string'
  && /^\s*(?:batal|batalin|cancel|nggak\s+usah|gak\s+usah|udah\s+deh)\s*[.!?]?\s*$/iu.test(text.trim());

const fill = (template, data) => template.replace(/\{(\w+)\}/g, (_, k) => data[k] ?? '');

const KENALAN_STEPS = [
  { key: 'nama', question: FLOW_START_REPLY, ask: () => FLOW_START_REPLY },
  { key: 'kota', question: FLOW_CITY_REPLY, ask: (d) => fill(FLOW_CITY_REPLY, d) },
  { key: 'hobi', question: FLOW_HOBBY_REPLY, ask: () => FLOW_HOBBY_REPLY },
];

/** State flow per chat. Data: { [chatJid]: { flow: 'kenalan', step: 0, data: {} } }. */
export class FlowManager {
  constructor({ store = new JsonStore(), log = () => {} } = {}) {
    this.store = store;
    this.log = log;
    this.states = store.read() ?? {};
    if (typeof this.states !== 'object' || Array.isArray(this.states)) this.states = {};
  }

  hasActive(chatJid) {
    return Boolean(this.states[chatJid]);
  }

  start(chatJid) {
    this.states[chatJid] = { flow: 'kenalan', step: 0, data: {} };
    this.store.save(this.states);
    return { ok: true, reply: FLOW_START_REPLY };
  }

  cancel(chatJid) {
    delete this.states[chatJid];
    this.store.save(this.states);
    return { ok: true, reply: FLOW_CANCEL_REPLY };
  }

  /**
   * Satu jawaban user di tengah flow. Returns { ok, reply, done?, data? }.
   * `onSave` dipanggil saat flow selesai dengan data {nama, kota, hobi}.
   */
  handle(chatJid, text, { onSave = () => {} } = {}) {
    const state = this.states[chatJid];
    if (!state) return { ok: false };
    const answer = String(text ?? '').trim().replace(/\s+/g, ' ');
    const step = KENALAN_STEPS[state.step];
    if (!answer || answer.length < 2) {
      return { ok: true, reply: fill(FLOW_RETRY_REPLY, { pertanyaan: step.question }) };
    }
    state.data[step.key] = [...answer].slice(0, 60).join('');
    state.step += 1;
    if (state.step < KENALAN_STEPS.length) {
      const next = KENALAN_STEPS[state.step];
      this.store.save(this.states);
      return { ok: true, reply: next.ask(state.data) };
    }
    const data = { ...state.data };
    delete this.states[chatJid];
    this.store.save(this.states);
    try {
      onSave(data);
    } catch (err) {
      this.log(`flow simpan fakta gagal: ${err.message}`);
    }
    return { ok: true, done: true, data, reply: fill(FLOW_DONE_REPLY, data) };
  }
}
