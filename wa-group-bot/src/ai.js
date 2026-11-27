// AI answers: the ai-router Worker first (no key), then Groq, then Coarena as the last fallback.
import {
  AI_BUSY_REPLY,
  AI_ERROR_REPLY,
  AI_ROUTER_URL,
  COARENA_MAX_TOKENS,
  COARENA_TIMEOUT_MS,
  COARENA_URL,
  DEFAULT_COARENA_MODEL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_ROUTER_MODEL,
  GROQ_URL,
  MAX_REPLY_CHARS,
  NOT_CONFIGURED_REPLY,
  ROUTER_MAX_MESSAGE_CHARS,
  SEARCH_CONTEXT_RULES,
  SEARCH_FAILED_NOTE,
  FORMAL_REQUEST_RE,
  STIFF_REPLY_RE,
  STIFF_RETRY_NOTE,
  SYSTEM_PROMPT,
  VISION_MODEL,
  VISION_TIMEOUT_MS,
} from './config.js';
import { truncate } from './logic.js';
import { redactPii } from './pii.js';
import { buildVisionMessages } from './vision.js';

const DATE_FORMAT = new Intl.DateTimeFormat('id-ID', { dateStyle: 'full', timeZone: 'Asia/Jakarta' });

const FACT_LABELS = { nama: 'Nama', suka: 'Suka', kota: 'Kota', hobi: 'Hobi', ingat: 'Catatan' };

/** Most recent history lines that fit in `maxChars` (the router truncates longer messages). */
function fitHistoryLines(lines, maxChars = 1800) {
  const out = [];
  let total = 0;
  for (let i = (lines ?? []).length - 1; i >= 0; i -= 1) {
    const line = String(lines[i]);
    if (out.length && total + line.length + 1 > maxChars) break;
    out.unshift(line);
    total += line.length + 1;
  }
  return out;
}

export function buildMessages({ question, senderName, quotedText, searchContext, searchFailed, history = [], userFacts = null, now = new Date() }) {
  // PII guard: pesan user + kutipan + riwayat di-redact SEBELUM dikirim ke AI mana pun
  // (ai-router, Groq, Coarena). Nama pengirim (pushName) bukan PII sensitif, tetap dipakai.
  const cleanQuestion = redactPii(question);
  const cleanQuoted = quotedText ? redactPii(quotedText) : '';
  const cleanHistory = (history ?? []).map((line) => redactPii(line));
  const parts = [];
  if (cleanQuoted) parts.push(`(Pesan yang dibalas: "${truncate(cleanQuoted, 1000)}")`);
  parts.push(senderName ? `${senderName}: ${cleanQuestion}` : cleanQuestion);
  let system = `${SYSTEM_PROMPT}\n\nTanggal hari ini: ${DATE_FORMAT.format(now)} (WIB).`;
  if (userFacts && Object.keys(userFacts).length) {
    const lines = Object.entries(userFacts)
      .filter(([, v]) => String(v ?? '').trim())
      .map(([k, v]) => `- ${FACT_LABELS[k] ?? k}: ${v}`);
    if (lines.length) system += `\n\nFakta tentang penanya (dia sendiri yang minta diingat, pakai kalau relevan):\n${lines.join('\n')}`;
  }
  if (searchContext) system += `\n\n${SEARCH_CONTEXT_RULES}`;
  else if (searchFailed) system += `\n\n${SEARCH_FAILED_NOTE}`;
  const messages = [{ role: 'system', content: system }];
  const fitted = fitHistoryLines(cleanHistory);
  if (fitted.length) {
    messages.push({ role: 'user', content: `<riwayat_chat>\n${fitted.join('\n')}\n</riwayat_chat>` });
  }
  // Web text is untrusted: it travels as data in a user turn, never inside the system instructions.
  if (searchContext) messages.push({ role: 'user', content: `<hasil_pencarian>\n${searchContext}\n</hasil_pencarian>` });
  messages.push({ role: 'user', content: parts.join('\n') });
  return messages;
}

export function buildRequestBody(messages, model = DEFAULT_GROQ_MODEL) {
  const body = { model, messages, temperature: 0.7, max_completion_tokens: 400 };
  if (model.startsWith('openai/gpt-oss')) {
    body.reasoning_effort = 'low';
    body.include_reasoning = false;
    body.max_completion_tokens = 1024;
  }
  return body;
}

export function buildCoarenaBody(messages, model = DEFAULT_COARENA_MODEL) {
  return { model, messages, temperature: 0.7, max_tokens: COARENA_MAX_TOKENS };
}

/** The router rejects a non-system message above 2000 characters, so those are cut to fit. */
export function buildRouterBody(messages, model = DEFAULT_ROUTER_MODEL) {
  return {
    model,
    messages: messages.map((m) => (m.role === 'system' ? m : { ...m, content: truncate(m.content, ROUTER_MAX_MESSAGE_CHARS) })),
  };
}

const httpError = (name, status) => Object.assign(new Error(`${name} HTTP ${status}`), { status });

async function callRouter(messages, { url, model, fetchImpl, timeoutMs }) {
  const res = await fetchImpl(`${url.replace(/\/+$/, '')}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(buildRouterBody(messages, model)),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw httpError('ai-router', res.status);
  const data = await res.json();
  const reply = typeof data?.reply === 'string' ? data.reply.trim() : '';
  if (!reply) throw new Error(`ai-router tanpa jawaban${data?.error ? ` (${data.error})` : ''}`);
  return { text: reply, usage: data?.usage };
}

async function callOpenAiCompatible(name, url, body, { apiKey, fetchImpl, timeoutMs, temperature }) {
  if (temperature != null) body.temperature = temperature;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw httpError(name, res.status);
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error(`${name} returned empty content`);
  return { text: content, usage: data?.usage };
}

const routerUrlFromEnv = () => {
  const v = (process.env.AI_ROUTER_URL ?? AI_ROUTER_URL).trim();
  return /^(off|0|false|)$/i.test(v) ? '' : v;
};

/**
 * One chat completion: router first, then Groq, then Coarena; each configured provider is tried in turn
 * when the one before it fails, times out, or returns HTTP 429.
 * Returns { ok: true, text, backend } or { ok: false, configured, busy } (busy = last error was HTTP 429).
 */
export async function chat(messages, {
  routerUrl = routerUrlFromEnv(),
  routerModel = process.env.AI_ROUTER_MODEL || DEFAULT_ROUTER_MODEL,
  apiKey = process.env.GROQ_API_KEY,
  model = process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL,
  coarenaApiKey = process.env.COARENA_API_KEY,
  coarenaModel = process.env.COARENA_MODEL || DEFAULT_COARENA_MODEL,
  fetchImpl = globalThis.fetch,
  routerTimeoutMs = 15_000,
  timeoutMs = 20_000,
  coarenaTimeoutMs = COARENA_TIMEOUT_MS,
  temperature,
  usage = null,
  onError = () => {},
  onAnswer = () => {},
} = {}) {
  const groqKey = apiKey?.trim();
  const coarenaKey = coarenaApiKey?.trim();
  const providers = [
    routerUrl && {
      backend: 'ai-router',
      label: 'ai-router',
      call: () => callRouter(messages, { url: routerUrl, model: routerModel, fetchImpl, timeoutMs: routerTimeoutMs }),
    },
    groqKey && {
      backend: 'groq',
      label: 'Groq',
      call: () => callOpenAiCompatible('Groq', GROQ_URL, buildRequestBody(messages, model), { apiKey: groqKey, fetchImpl, timeoutMs, temperature }),
    },
    coarenaKey && {
      backend: 'coarena',
      label: 'Coarena',
      call: () => callOpenAiCompatible('Coarena', COARENA_URL, buildCoarenaBody(messages, coarenaModel), { apiKey: coarenaKey, fetchImpl, timeoutMs: coarenaTimeoutMs, temperature }),
    },
  ].filter(Boolean);
  if (!providers.length) return { ok: false, configured: false, busy: false };
  let busy = false;
  for (const [i, provider] of providers.entries()) {
    try {
      const { text, usage: apiUsage } = await provider.call();
      // Token dicatat hanya kalau API mengembalikannya (Groq ya, router belum tentu).
      const tokens = Number(apiUsage?.total_tokens);
      usage?.record?.({ backend: provider.backend, ok: true, tokens: Number.isFinite(tokens) ? tokens : 0 });
      onAnswer(provider.backend);
      return { ok: true, text, backend: provider.backend };
    } catch (err) {
      busy = err.status === 429;
      usage?.record?.({ backend: provider.backend, ok: false });
      const next = providers[i + 1];
      onError(next ? new Error(`${err.message}, pindah ke ${next.label}`) : err);
    }
  }
  return { ok: false, configured: true, busy };
}

/** True for customer-service phrasing ("Maaf, bisa dijelaskan lebih spesifik?") the persona forbids. */
/** Quoted text is content the bot was asked to produce ('"Silakan duduk"'), not the bot's own voice. */
const unquoted = (text) => String(text ?? '').replace(/"[^"\n]*"|“[^”\n]*”/g, ' ');
export const isStiffReply = (text) => STIFF_REPLY_RE.test(unquoted(text));

export async function askJirayut({ question, senderName, quotedText, searchContext, searchFailed, history, userFacts }, options = {}) {
  const messages = buildMessages({ question, senderName, quotedText, searchContext, searchFailed, history, userFacts });
  let result = await chat(messages, options);
  if (result.ok && isStiffReply(result.text) && !FORMAL_REQUEST_RE.test(String(question ?? ''))) {
    // One rewrite; when it fails or is stiff again the first answer is still sent.
    const again = await chat([...messages, { role: 'assistant', content: result.text }, { role: 'user', content: STIFF_RETRY_NOTE }], options);
    if (again.ok && !isStiffReply(again.text)) result = again;
  }
  if (result.ok) return { ok: true, text: truncate(result.text, MAX_REPLY_CHARS), backend: result.backend };
  if (!result.configured) return { ok: false, text: NOT_CONFIGURED_REPLY };
  return { ok: false, text: result.busy ? AI_BUSY_REPLY : AI_ERROR_REPLY };
}

const SUMMARY_SYSTEM = `Kamu merangkum obrolan grup WhatsApp. Jawab dalam bahasa Indonesia gaul Jaksel (gue/lu), singkat, poin-poin penting saja: siapa bilang apa, keputusan atau kesimpulan apa. Jangan mengarang isi yang tidak ada di obrolan. Kalau obrolannya campur topik, kelompokkan per topik. Maksimal 5 poin.`;

function fitSummaryLines(lines, maxChars = 1800) {
  return fitHistoryLines(lines, maxChars);
}

/** Summarizes chat lines ("Nama: pesan") into a few key points. Returns { ok, text }. */
export async function summarizeConversation(lines, options = {}) {
  const fitted = fitSummaryLines((lines ?? []).map((line) => redactPii(line)));
  if (!fitted.length) return { ok: false };
  const messages = [
    { role: 'system', content: SUMMARY_SYSTEM },
    { role: 'user', content: fitted.join('\n') },
  ];
  const result = await chat(messages, { timeoutMs: 15_000, temperature: 0.3, ...options });
  return result.ok ? { ok: true, text: truncate(result.text, MAX_REPLY_CHARS) } : { ok: false };
}

const LINK_SUMMARY_SYSTEM = `Kamu merangkum isi halaman web. Jawab dalam bahasa Indonesia gaul Jaksel (gue/lu), 3-5 baris poin penting saja, langsung ke inti. Jangan mengarang isi yang tidak ada di teks. Akhiri dengan satu baris sumbernya kalau ada di teks.`;

/** Summarizes a page's text (title + body). Returns { ok, text }. */
export async function summarizeText({ title, text }, options = {}) {
  const source = [title ? `Judul: ${redactPii(title)}` : '', redactPii(String(text ?? '').trim())].filter(Boolean).join('\n');
  if (!source) return { ok: false };
  const messages = [
    { role: 'system', content: LINK_SUMMARY_SYSTEM },
    { role: 'user', content: [...source].slice(0, 4000).join('') },
  ];
  const result = await chat(messages, { timeoutMs: 15_000, temperature: 0.3, ...options });
  return result.ok ? { ok: true, text: truncate(result.text, MAX_REPLY_CHARS) } : { ok: false };
}

const IMAGE_PROMPT_SYSTEM = 'You turn a short description (often in Indonesian slang) into a concise English prompt for an AI image generator. Keep the original meaning, subjects and style. Output ONLY the prompt, max 60 words, no quotes, no explanations.';

/** Translates a video/photo topic into an English image prompt; falls back to the original text. */
export async function toImagePrompt(description, options = {}) {
  const messages = [
    { role: 'system', content: IMAGE_PROMPT_SYSTEM },
    { role: 'user', content: redactPii(description) },
  ];
  const result = await chat(messages, { timeoutMs: 15_000, temperature: 0.3, ...options });
  const content = result.ok ? result.text.replace(/^["']|["']$/g, '') : '';
  return content ? truncate(content, 400) : description;
}

/**
 * Answers a question about a user photo with Coarena's vision model (Gemini). Coarena ONLY:
 * Groq has no vision model on this key, and the photo is never sent to the router or Groq.
 * A Coarena failure is reported, not retried elsewhere.
 * Returns { ok: true, text } or { ok: false }.
 */
export async function askVision({ imageBase64, mimetype, question, mode = 'ask', apiKey = process.env.COARENA_API_KEY, model = process.env.VISION_MODEL || VISION_MODEL, fetchImpl = globalThis.fetch, timeoutMs = VISION_TIMEOUT_MS, onError = () => {} } = {}) {
  const key = apiKey?.trim();
  if (!key) return { ok: false, configured: false };
  if (!imageBase64) return { ok: false, configured: true };
  try {
    const messages = buildVisionMessages({ question: redactPii(question), imageBase64, mimetype, mode });
    const body = { model, messages, temperature: 0.7, max_tokens: 500 };
    const { text } = await callOpenAiCompatible('Coarena vision', COARENA_URL, body, { apiKey: key, fetchImpl, timeoutMs });
    return { ok: true, text: truncate(text, MAX_REPLY_CHARS) };
  } catch (err) {
    onError(err);
    return { ok: false, configured: true, busy: err.status === 429 };
  }
}
