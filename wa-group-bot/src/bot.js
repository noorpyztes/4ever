// The bot itself: one incoming WhatsApp message in, at most one reply out. No socket lifecycle here;
// the socket is fetched per send through `getSock`, so a reply queued before a reconnect goes out on
// the new connection. Every outgoing message passes through `send`, which is the only place that
// talks to WhatsApp: it applies the chat's disappearing timer and records the message for retries.
import { readFileSync } from 'node:fs';

import { askJirayut, askVision, summarizeConversation, toImagePrompt } from './ai.js';
import { BriefingManager, makeBriefing } from './briefing.js';
import { PrayerReminderManager } from './prayer-reminder.js';
import { BurstCollector } from './burst.js';
import { buildButtonsMessage } from './buttons.js';
import { BURST_WAIT_MS } from './config.js';
import {
  AI_COOLDOWN_MS,
  AI_ERROR_REPLY,
  BRIEFING_FORMAT_REPLY,
  BRIEFING_HOUR_REPLY,
  BRIEFING_OFF_REPLY,
  BRIEFING_ON_REPLY,
  CURRENCY_ERROR_REPLY,
  DM_COOLDOWN_MS,
  DOWNLOAD_ACK_REPLY,
  DOWNLOAD_COOLDOWN_MS,
  DOWNLOAD_QUEUE_FULL_REPLY,
  DOWNLOAD_QUEUE_MAX,
  FACTCHECK_ERROR_REPLY,
  GOOGLE_FAILED_REPLY,
  IDENTITY_PHOTO_CAPTION,
  IDENTITY_REPLY,
  IMAGE_COOLDOWN_MS,
  IMAGE_ERROR_REPLY,
  IMAGE_NOT_FOUND_REPLY,
  IMAGE_QUEUE_FULL_REPLY,
  LINK_ERROR_REPLY,
  PHOTO_ERROR_REPLY,
  PHOTO_NOT_FOUND_REPLY,
  PRAYER_ERROR_REPLY,
  QUIZ_ALREADY_ACTIVE_REPLY,
  QUIZ_EMPTY_SCORES_REPLY,
  QUIZ_NO_ACTIVE_REPLY,
  QUIZ_STOP_REPLY,
  REMINDER_FORMAT_REPLY,
  REMINDER_SAVED_REPLY,
  REPLY_MAX_WAIT_MS,
  STICKER_ERROR_REPLY,
  STICKER_TOO_BIG_REPLY,
  SUMMARIZE_ERROR_REPLY,
  SUMMARIZE_TOO_QUIET_REPLY,
  TRANSCRIBE_EMPTY_REPLY,
  TRANSCRIBE_ERROR_REPLY,
  VIDEO_COOLDOWN_MS,
  VIDEO_IMAGE_ERROR_REPLY,
  VIDEO_QUEUE_FULL_REPLY,
  VIDEO_QUEUE_MAX,
  VIDEO_RENDER_ERROR_REPLY,
  VISION_ERROR_REPLY,
  VISION_NOT_CONFIGURED_REPLY,
  VISION_TOO_BIG_REPLY,
  VOICE_NOT_CONFIGURED_REPLY,
} from './config.js';
import { ConfirmManager } from './confirm.js';
import { downloadFailureReply, downloadVideo, findVideoLink } from './download.js';
import { factCheck } from './factcheck.js';
import { FlowManager, isFlowCancel } from './flow.js';
import { ChatHistory } from './history.js';
import { JournalCollector, JournalStore, wibDate, wibHour } from './journal.js';
import { summarizeLink } from './link.js';
import {
  RateLimiter,
  commandButtons,
  decide,
  extractEphemeralExpiration,
  extractMentionedJids,
  extractQuotedSender,
  extractQuotedText,
  extractText,
  isGroupJid,
  jidUser,
  logLine,
  parseCommand,
  parseSlashCommand,
  replyContent,
  sendOptions,
} from './logic.js';
import { UserFacts } from './memory.js';
import { downloadPhoto, downloadWebImage, photoCaption, resolveWikipediaPhoto, scaledWikimediaUrl } from './photo.js';
import { redactPii } from './pii.js';
import { currencyReply, fetchPrayerTimes, fetchRate, prayerReply } from './prayer.js';
import { JobQueue, PacedQueue, createReplyGate } from './queue.js';
import { ReminderStore } from './reminder.js';
import { answerQuestion, formatGoogleResults, googleSearch, imageSearch, webSearch } from './search.js';
import { makeSticker } from './sticker.js';
import { QuizManager } from './quiz.js';
import { UsageTracker } from './usage.js';
import { fetchImage, imageCaption, makeVideo, videoCaption } from './video.js';
import { transcribeAudio, speakText, speakVoice } from './voice.js';
import { speakKokoro } from './kokoro.js';
import { speakSupertonic } from './supertonic.js';
import { visionSizeOk } from './vision.js';

// Long enough to span a reconnect (the socket is replaced 2 s or more after a drop).
const SEND_RETRY_WAITS_MS = [3000, 6000, 12000];

// Foto identitas Jirayut (selfie Afis, dipilih Afis sendiri): dikirim saat ada yang tanya "siapa lu".
const IDENTITY_PHOTO_PATH = new URL('../assets/jirayut.jpg', import.meta.url);

// Minimal Baileys logger for media downloads (only used if a reupload is required).
const noopLogger = {
  level: 'silent',
  child: () => noopLogger,
  info: () => {},
  error: () => {},
  warn: () => {},
  debug: () => {},
  trace: () => {},
  fatal: () => {},
};

// Downloads an incoming image through Baileys, loaded lazily so unit tests run without Baileys.
async function defaultDownloadImage(msg, getSock) {
  const { downloadMediaMessage } = await import('@whiskeysockets/baileys');
  const sock = getSock();
  return downloadMediaMessage(msg, 'buffer', {}, {
    logger: noopLogger,
    reuploadRequest: sock.updateMediaMessage ? (m) => sock.updateMediaMessage(m) : async (m) => m,
  });
}

// Same, for an incoming voice note.
async function defaultDownloadAudio(msg, getSock) {
  return defaultDownloadImage(msg, getSock);
}

const fill = (template, data) => template.replace(/\{(\w+)\}/g, (_, k) => data[k] ?? '');
const WIB_TIME = new Intl.DateTimeFormat('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });

export function createBot({
  getSock,
  sentMessages,
  normalize = (message) => message,
  log = () => {},
  out = console.log,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  // Feature stores (in-memory defaults; index.js passes file-backed ones under AUTH_DIR).
  history = new ChatHistory(),
  facts = new UserFacts(),
  quiz = new QuizManager(),
  reminders = new ReminderStore(),
  flows = new FlowManager(),
  confirm = new ConfirmManager({ now }),
  usage = new UsageTracker(),
  briefing = new BriefingManager(),
  prayerReminder = new PrayerReminderManager(),
  journal = new JournalCollector(),
  journalStore = new JournalStore(),
  ask = (input) => askJirayut(input, { usage, onError: (err) => log(`AI error: ${err.message}`), onAnswer: (backend) => log(`AI dijawab oleh ${backend}`) }),
  vision = (input) => askVision(input, { onError: (err) => log(`vision error: ${err.message}`) }),
  transcribe = (input) => transcribeAudio(input, { onError: (err) => log(`transcribe error: ${err.message}`) }),
  speak = (text) => speakVoice(text, { log: (msg) => log(`TTS: ${msg}`), elevenlabs: (t) => speakText(t, { onError: (err) => log(`TTS error: ${err.message}`) }), supertonic: (t) => speakSupertonic(t, { onError: (err) => log(`Supertonic error: ${err.message}`) }), kokoro: (t) => speakKokoro(t, { onError: (err) => log(`Kokoro error: ${err.message}`) }) }),
  downloadImage = (msg) => defaultDownloadImage(msg, getSock),
  downloadAudio = (msg) => defaultDownloadAudio(msg, getSock),
  search = webSearch,
  google = googleSearch,
  weather,
  imagePrompt = (prompt) => toImagePrompt(prompt, { onError: (err) => log(`prompt gambar fallback: ${err.message}`) }),
  resolvePhoto = resolveWikipediaPhoto,
  fetchPhoto = downloadPhoto,
  searchImages = imageSearch,
  fetchWebImage = downloadWebImage,
  renderVideo = makeVideo,
  renderImage = fetchImage,
  fetchVideo = (link) => downloadVideo(link, { log }),
  summarize = (lines) => summarizeConversation(lines, { onError: (err) => log(`ringkas error: ${err.message}`) }),
  summarizePage = (url) => summarizeLink(url, { onError: (err) => log(`ringkas link error: ${err.message}`) }),
  checkFact = (claim) => factCheck(claim, { log }),
  fetchPrayer = fetchPrayerTimes,
  fetchCurrency = fetchRate,
  makeStickerImage = makeSticker,
  makeBriefingText = makeBriefing,
  readIdentityPhoto = () => readFileSync(IDENTITY_PHOTO_PATH),
  // Agregasi pesan beruntun (A): 0 = mati (dipakai tes lama), >0 = jendela tunggu dalam ms.
  burstWaitMs = BURST_WAIT_MS,
  burstTimers = null,
} = {}) {
  // Agregasi burst: onFlush memproses batch yang sudah digabung lewat jalur normal.
  const burst = new BurstCollector({
    waitMs: burstWaitMs,
    onFlush: (batch) => track(processBatch(batch)),
    setTimeoutImpl: burstTimers?.setTimeout ?? setTimeout,
    clearTimeoutImpl: burstTimers?.clearTimeout ?? clearTimeout,
  });
  const replyGate = createReplyGate({
    groupQueue: new PacedQueue({ windowMs: AI_COOLDOWN_MS, maxWaitMs: REPLY_MAX_WAIT_MS, now, sleep }),
    dmQueue: new PacedQueue({ windowMs: DM_COOLDOWN_MS, maxWaitMs: REPLY_MAX_WAIT_MS, now, sleep }),
    log,
  });
  const videoLimiter = new RateLimiter(VIDEO_COOLDOWN_MS);
  const imageLimiter = new RateLimiter(IMAGE_COOLDOWN_MS);
  const downloadLimiter = new RateLimiter(DOWNLOAD_COOLDOWN_MS);
  const downloadQueue = new JobQueue({ maxPending: DOWNLOAD_QUEUE_MAX });
  const mediaQueue = new JobQueue({ maxPending: VIDEO_QUEUE_MAX });
  const pending = new Set();
  let lastNightlyDate = '';

  // The only path to WhatsApp. A send that fails because the connection just dropped is tried again
  // on the then-current socket, so a reconnect in the middle of a reply does not lose the reply.
  async function send(chatJid, content, msg) {
    const options = msg ? sendOptions(msg, normalize(msg.message)) : {};
    let sent;
    for (let attempt = 0; ; attempt += 1) {
      try {
        sent = await getSock().sendMessage(chatJid, content, options);
        break;
      } catch (err) {
        if (attempt >= SEND_RETRY_WAITS_MS.length) throw err;
        log(`kirim gagal (${err.message}), coba lagi dalam ${SEND_RETRY_WAITS_MS[attempt] / 1000} detik`);
        await sleep(SEND_RETRY_WAITS_MS[attempt]);
      }
    }
    sentMessages?.remember(sent);
    return sent;
  }

  // Tombol quick-reply: Baileys 7 TIDAK mendukung buttonsMessage lewat sendMessage
  // (throw "Invalid media type"), jadi dikirim lewat generateWAMessageFromContent +
  // relayMessage. Gagal / tidak ada relay -> teks biasa. Render tombol tidak dijamin
  // di semua klien WA — perintahnya tetap bisa diketik manual.
  async function sendWithButtons(chatJid, text, buttons, msg, sender, trigger) {
    const sock = getSock();
    const content = buildButtonsMessage(text, buttons);
    if (content && typeof sock?.relayMessage === 'function') {
      try {
        const { generateWAMessageFromContent } = await import('@whiskeysockets/baileys');
        const ephemeralExpiration = msg ? extractEphemeralExpiration(normalize(msg.message)) : 0;
        const full = generateWAMessageFromContent(chatJid, content, {
          quoted: msg ?? undefined,
          userJid: sock.user?.id,
          ...(ephemeralExpiration ? { ephemeralExpiration } : {}),
        });
        await sock.relayMessage(chatJid, full.message, { messageId: full.key.id });
        sentMessages?.remember(full);
        history.add(chatJid, { sender: 'Jirayut', text });
        out(logLine({ sender, trigger, reply: `[tombol] ${text}` }));
        return true;
      } catch (err) {
        log(`tombol gagal (${err.message}), kirim teks biasa`);
      }
    }
    await reply(chatJid, msg, text, sender, trigger);
    return false;
  }

  // Scheduled sends (reminders, briefings): no incoming message to quote.
  async function sendPlain(chatJid, text) {
    await send(chatJid, { text }, null);
  }

  // Reaction emoji (#5 galian): a 👍 on a message being worked on (download, vision, summarize)
  // tells the sender the bot saw it, without spamming a text reply. Never breaks the real reply.
  async function react(chatJid, msg, emoji) {
    try {
      await getSock().sendMessage(chatJid, { react: { text: emoji, key: msg.key } });
    } catch (err) {
      log(`reaksi gagal: ${err.message}`);
    }
  }

  // Every text reply goes through here: a sender without a WhatsApp name gets tagged by number.
  // The bot's own reply joins the chat history, so the next summary sees both sides.
  async function reply(chatJid, msg, text, sender, trigger, { forceTag = false } = {}) {
    const senderJid = isGroupJid(chatJid) ? msg.key.participant : chatJid;
    const content = replyContent(text, { senderName: msg.pushName, senderJid, forceTag });
    await send(chatJid, content, msg);
    history.add(chatJid, { sender: 'Jirayut', text });
    out(logLine({ sender, trigger, reply: content.text }));
  }

  // Safe-degrade (#4 galian): one tool failing must never silence the bot. A leaf that throws
  // is logged and answered with an honest fallback, never a made-up answer.
  async function safeLeaf(fn, { chatJid, msg, sender, trigger, fallback, forceTag = false }) {
    try {
      await fn();
    } catch (err) {
      log(`${trigger} error: ${err.message}`);
      try {
        await reply(chatJid, msg, fallback, sender, trigger, { forceTag });
      } catch {}
    }
  }

  async function presence(state, chatJid) {
    try {
      await getSock().sendPresenceUpdate(state, chatJid);
    } catch {}
  }

  async function answerWithAi(msg, { chatJid, sender, senderKey, text, content, inGroup, voiceReply = false, entryId = null, forceTag = false }) {
    await presence('composing', chatJid);
    try {
      const quotedUser = jidUser(extractQuotedSender(content));
      const user = getSock()?.user;
      const quotedFromBot = Boolean(quotedUser) && [user?.id, user?.lid].some((jid) => jidUser(jid) === quotedUser);
      const historyLines = history.lines(chatJid, { excludeId: entryId });
      const userFacts = facts.get(senderKey);
      const { text: answer } = await answerQuestion(
        { question: text, senderName: msg.pushName?.trim(), quotedText: extractQuotedText(content), quotedFromBot, history: historyLines, userFacts },
        { ask, search, weather, log },
      );
      // Voice notes get a voice answer when a TTS backend is configured; otherwise plain text.
      if (voiceReply) {
        const spoken = await speak(answer);
        if (spoken.ok) {
          await send(chatJid, { audio: spoken.audio, mimetype: spoken.mimetype ?? 'audio/mp4', ptt: true }, msg);
          history.add(chatJid, { sender: 'Jirayut', text: answer });
          out(logLine({ sender, trigger: 'voice', reply: `[voice note ${spoken.backend ?? 'tts'}] ${answer}` }));
          return;
        }
        if (spoken.configured === false) log('TTS tidak dikonfigurasi (ELEVENLABS_API_KEY kosong, gTTS gagal), jawab teks saja');
      }
      await reply(chatJid, msg, answer, sender, inGroup ? 'jirayut' : 'dm', { forceTag });
    } catch (err) {
      log(`AI error: ${err.message}`);
      try {
        await reply(chatJid, msg, AI_ERROR_REPLY, sender, 'ai', { forceTag });
      } catch {}
    } finally {
      await presence('paused', chatJid);
    }
  }

  // Voice note: download -> Groq Whisper -> answer the transcript like a text message.
  // VN tidak pernah ikut batch burst: masuk di tengah burst, batch yang menunggu diproses
  // dulu (oleh handleMessage), lalu VN diproses sendiri (download + transkrip lambat).
  async function handleVoice(msg, { chatJid, sender, senderKey, content, inGroup, forceTag = false }) {
    await presence('composing', chatJid);
    try {
      await react(chatJid, msg, '👍');
      const audio = await downloadAudio(msg);
      const mimetype = content?.audioMessage?.mimetype || 'audio/ogg';
      const result = await transcribe({ audio, mimetype });
      if (!result.ok) {
        await reply(chatJid, msg, result.configured === false ? VOICE_NOT_CONFIGURED_REPLY : TRANSCRIBE_ERROR_REPLY, sender, 'voice');
        return;
      }
      if (!result.text) {
        await reply(chatJid, msg, TRANSCRIBE_EMPTY_REPLY, sender, 'voice');
        return;
      }
      const transcriptEntryId = history.add(chatJid, { sender: msg.pushName || senderKey, text: result.text });
      journal.add(chatJid, { sender: msg.pushName || senderKey, text: result.text });
      const user = getSock()?.user;
      const second = decide({
        chatJid, text: result.text, fromMe: false, senderJid: msg.key.participant ?? chatJid,
        botJids: [user?.id, user?.lid], quotedSenderJid: extractQuotedSender(content),
        mentionedJids: extractMentionedJids(content), messageTimestamp: msg.messageTimestamp,
        quizActive: quiz.isActive(chatJid), flowActive: flows.hasActive(chatJid),
        confirmPending: confirm.get(chatJid, senderKey), usage,
        quotedText: extractQuotedText(content), senderName: msg.pushName, now: now(),
      });
      if (second.action === 'ignore') return;
      if (second.action === 'ai') {
        await answerWithAi(msg, { chatJid, sender, senderKey, text: result.text, content, inGroup, voiceReply: true, entryId: transcriptEntryId, forceTag });
        return;
      }
      await handleLeaf(second, { msg, chatJid, sender, senderKey, content, text: result.text, inGroup, entryId: transcriptEntryId, aggregated: forceTag });
    } catch (err) {
      log(`voice error: ${err.message}`);
      try {
        await reply(chatJid, msg, TRANSCRIBE_ERROR_REPLY, sender, 'voice');
      } catch {}
    } finally {
      await presence('paused', chatJid);
    }
  }

  // Identitas bot: jawab "gw jirayut" + kirim foto identitas (assets/jirayut.jpg).
  async function answerIdentity(msg, { chatJid, sender, forceTag = false }) {
    await reply(chatJid, msg, IDENTITY_REPLY, sender, 'identitas', { forceTag });
    try {
      const image = await readIdentityPhoto();
      await send(chatJid, { image, caption: IDENTITY_PHOTO_CAPTION }, msg);
      history.add(chatJid, { sender: 'Jirayut', text: '[foto identitas]' });
      out(logLine({ sender, trigger: 'identitas', reply: `[foto ${Math.round(image.length / 1024)}KB] ${IDENTITY_PHOTO_CAPTION}` }));
    } catch (err) {
      log(`foto identitas gagal: ${err.message}`);
    }
  }

  // Downloads the attached photo, sends it to Coarena vision, and replies with what the model saw.
  // The photo goes to Coarena only, never to the router or any other service.
  async function answerWithVision(msg, { chatJid, sender, decision, content, forceTag = false }) {
    await presence('composing', chatJid);
    try {
      await react(chatJid, msg, '👍');
      const image = await downloadImage(msg);
      if (!visionSizeOk(image)) {
        await reply(chatJid, msg, VISION_TOO_BIG_REPLY, sender, 'vision', { forceTag });
        return;
      }
      const mimetype = content?.imageMessage?.mimetype || 'image/jpeg';
      const result = await vision({
        imageBase64: image.toString('base64'),
        mimetype,
        question: decision.question,
        mode: decision.mode,
      });
      const text = result.ok ? result.text : (result.configured === false ? VISION_NOT_CONFIGURED_REPLY : VISION_ERROR_REPLY);
      await reply(chatJid, msg, text, sender, 'vision', { forceTag });
    } catch (err) {
      log(`vision error: ${err.message}`);
      try {
        await reply(chatJid, msg, VISION_ERROR_REPLY, sender, 'vision', { forceTag });
      } catch {}
    } finally {
      await presence('paused', chatJid);
    }
  }

  // Sends an existing photo (fixed URL or Wikipedia) as an image message; never a bare link.
  // Fallback teks kalau gambar hasil pencarian web ketemu tapi gagal di-download: judul + link sumber.
  const imageFallbackText = (r) => `Nih, ${(r.title || '').slice(0, 100) || 'gambarnya'} 📸\nSumber: ${r.pageUrl || r.imageUrl}`;

  // Cari gambar di web lalu kirim yang pertama berhasil di-download (maks 5MB).
  // Return { sent: true } kalau gambar terkirim, { sent: false, first } kalau tidak —
  // `first` adalah hasil pertama, buat fallback teks (judul + link sumber).
  async function sendWebImage(msg, { chatJid, sender, query, trigger }) {
    const result = await searchImages(query, { onError: (err) => log(`cari-gambar error: ${err.message}`) });
    if (!result.ok || !result.results.length) return { sent: false, first: null };
    for (const r of result.results) {
      try {
        const image = await fetchWebImage([r.imageUrl]);
        const caption = `Nih, ${(r.title || redactPii(query)).slice(0, 100)} 📸\nSumber: ${r.pageUrl || r.imageUrl}`;
        await send(chatJid, { image, caption }, msg);
        history.add(chatJid, { sender: 'Jirayut', text: `[foto] ${caption}` });
        out(logLine({ sender, trigger, reply: `[foto ${Math.round(image.length / 1024)}KB] ${caption}` }));
        return { sent: true, first: r };
      } catch (err) {
        log(`cari-gambar: download gagal ${r.imageUrl}: ${err.message}`);
      }
    }
    return { sent: false, first: result.results[0] };
  }

  async function sendPhoto(msg, { chatJid, sender, decision, text, forceTag = false }) {
    // The whole message, untruncated: shows which wording led to which subject (PII-redacted).
    log(`foto-tokoh: pesan=${JSON.stringify(redactPii(text ?? ''))} subjek=${JSON.stringify(decision.subject)} ${decision.url ? 'url-tetap' : decision.variant ? 'varian-cari-gambar' : 'wikipedia'}`);
    try {
      let urls;
      let caption;
      if (decision.url) {
        urls = [scaledWikimediaUrl(decision.url), decision.url].filter(Boolean);
        caption = decision.caption;
      } else if (decision.variant) {
        // Varian spesifik ("prabowo waktu kecil"): gambar utama artikel Wikipedia adalah potret
        // resmi dewasa, jadi langsung cari di web, jangan lewat Wikipedia.
        const found = await sendWebImage(msg, { chatJid, sender, query: decision.subject, trigger: 'foto-tokoh' });
        if (!found.sent) {
          await reply(chatJid, msg, found.first ? imageFallbackText(found.first) : PHOTO_NOT_FOUND_REPLY, sender, 'foto-tokoh', { forceTag });
        }
        return;
      } else {
        const found = await resolvePhoto(decision.subject);
        if (!found.found) {
          // Wikipedia tidak punya fotonya: jatuh ke pencarian gambar web.
          const searched = await sendWebImage(msg, { chatJid, sender, query: decision.subject, trigger: 'foto-tokoh' });
          if (!searched.sent) {
            const replyText = found.pageUrl ? `${PHOTO_NOT_FOUND_REPLY}\nArtikelnya: ${found.pageUrl}` : PHOTO_NOT_FOUND_REPLY;
            await reply(chatJid, msg, searched.first ? imageFallbackText(searched.first) : replyText, sender, 'foto-tokoh', { forceTag });
          }
          return;
        }
        urls = found.imageUrls;
        caption = photoCaption(found);
      }
      const image = await fetchPhoto(urls);
      await send(chatJid, { image, caption }, msg);
      history.add(chatJid, { sender: 'Jirayut', text: `[foto] ${caption}` });
      out(logLine({ sender, trigger: 'foto-tokoh', reply: `[foto ${Math.round(image.length / 1024)}KB] ${caption}` }));
    } catch (err) {
      log(`foto tokoh error: ${err.message}`);
      await reply(chatJid, msg, PHOTO_ERROR_REPLY, sender, 'foto-tokoh', { forceTag });
    }
  }

  // AI video and AI image share one queue: both draw from Pollinations, one image at a time.
  async function generateMedia(kind, msg, { chatJid, senderJid, sender, prompt }) {
    const video = kind === 'video';
    const limiter = video ? videoLimiter : imageLimiter;
    const waitMs = limiter.remainingMs(senderJid);
    if (waitMs > 0) {
      const text = video
        ? `Sabar ya, maksimal 1 video per 10 menit 🙏 Coba lagi sekitar ${Math.ceil(waitMs / 60_000)} menit lagi.`
        : `Sabar ya, maksimal 1 foto per menit 🙏 Coba lagi sekitar ${Math.ceil(waitMs / 1000)} detik lagi.`;
      await reply(chatJid, msg, text, sender, kind === 'video' ? 'video' : 'foto');
      return;
    }
    const trigger = video ? 'video' : 'foto';

    limiter.tryAcquire(senderJid);
    const queued = mediaQueue.enqueue(async () => {
      const started = now();
      const english = await imagePrompt(prompt);
      if (video) {
        const file = await renderVideo(english);
        try {
          const caption = videoCaption(prompt);
          await send(chatJid, { video: { url: file.path }, mimetype: 'video/mp4', caption }, msg);
          history.add(chatJid, { sender: 'Jirayut', text: `[video] ${caption}` });
          out(logLine({ sender, trigger, reply: `[video ${Math.round(file.size / 1024)}KB ${now() - started}ms] ${caption}` }));
        } finally {
          await file.cleanup();
        }
      } else {
        const image = await renderImage(english);
        const caption = imageCaption(prompt);
        await send(chatJid, { image, caption }, msg);
        history.add(chatJid, { sender: 'Jirayut', text: `[foto] ${caption}` });
        out(logLine({ sender, trigger, reply: `[foto ${Math.round(image.length / 1024)}KB ${now() - started}ms] ${caption}` }));
      }
    });

    if (!queued.accepted) {
      limiter.release(senderJid);
      await reply(chatJid, msg, video ? VIDEO_QUEUE_FULL_REPLY : IMAGE_QUEUE_FULL_REPLY, sender, trigger);
      return;
    }

    const ack = queued.position === 0
      ? 'Lagi dibikin, tunggu ya ⏳'
      : `Lagi dibikin, tunggu ya ⏳ Kamu antrean ke-${queued.position + 1} (sekitar ${queued.position + 1} menit).`;
    await reply(chatJid, msg, ack, sender, trigger);

    track(queued.done.then(async (result) => {
      if (result.ok) return;
      limiter.release(senderJid);
      log(`${trigger} error: ${result.error?.message}`);
      let text = IMAGE_ERROR_REPLY;
      if (video) text = result.error?.stage === 'image' ? VIDEO_IMAGE_ERROR_REPLY : VIDEO_RENDER_ERROR_REPLY;
      try {
        await reply(chatJid, msg, text, sender, trigger);
      } catch (err) {
        log(`gagal kirim pesan error ${trigger}: ${err.message}`);
      }
    }));
  }

  // One video per link a user sent, back to the chat it came from. One download at a time.
  async function downloadLink(msg, { chatJid, senderJid, sender, link }) {
    const trigger = 'download';
    const waitMs = downloadLimiter.remainingMs(senderJid, now());
    if (waitMs > 0) {
      await reply(chatJid, msg, `Sabar ya, maksimal 1 download per 2 menit 🙏 Coba lagi sekitar ${Math.ceil(waitMs / 1000)} detik lagi.`, sender, trigger);
      return;
    }
    downloadLimiter.tryAcquire(senderJid, now());
    const queued = downloadQueue.enqueue(async () => {
      await react(chatJid, msg, '👍');
      const started = now();
      const file = await fetchVideo(link);
      try {
        const caption = file.title ? file.title.slice(0, 300) : `Nih videonya dari ${link.label} 🎬`;
        await send(chatJid, { video: { url: file.path }, mimetype: 'video/mp4', caption }, msg);
        history.add(chatJid, { sender: 'Jirayut', text: `[video] ${caption}` });
        out(logLine({ sender, trigger, reply: `[video ${link.platform} ${Math.round(file.size / 1024)}KB ${now() - started}ms] ${link.url}` }));
      } finally {
        await file.cleanup();
      }
    });
    if (!queued.accepted) {
      downloadLimiter.release(senderJid);
      await reply(chatJid, msg, DOWNLOAD_QUEUE_FULL_REPLY, sender, trigger);
      return;
    }
    await reply(chatJid, msg, DOWNLOAD_ACK_REPLY, sender, trigger);
    track(queued.done.then(async (result) => {
      if (result.ok) return;
      log(`download error (${link.platform} ${link.url}): ${result.error?.message}`);
      // An oversized video still cost a download; other failures give the slot back.
      if (result.error?.reason !== 'too-large') downloadLimiter.release(senderJid);
      try {
        await reply(chatJid, msg, downloadFailureReply(result.error, link), sender, trigger);
      } catch (err) {
        log(`gagal kirim pesan error download: ${err.message}`);
      }
    }));
  }

  // One leaf action (everything that goes through the per-sender reply gate). `ctx` carries the
  // message context; `text` is the message text (or a voice-note transcript). `aggregated`
  // = balasan gabungan dari burst: balasan di-tag @nomor pengirim (forceTag).
  async function handleLeaf(decision, { msg, chatJid, sender, senderKey, content, text, inGroup, entryId, aggregated = false }) {
    const ctx = { msg, chatJid, sender, senderKey, content, text, inGroup, entryId };
    const say = (replyText, trigger) => reply(chatJid, msg, replyText, sender, trigger, { forceTag: aggregated });
    const leaf = (fn, trigger, fallback) => safeLeaf(fn, { chatJid, msg, sender, trigger, fallback, forceTag: aggregated });
    switch (decision.action) {
      case 'static':
        await say(decision.reply, 'reply-tanpa-teks');
        break;
      case 'calc':
        await say(decision.reply, 'hitung');
        break;
      case 'photo':
        await leaf(() => sendPhoto(msg, { chatJid, sender, decision, text, forceTag: aggregated }), 'foto-tokoh', PHOTO_ERROR_REPLY);
        break;
      case 'vision':
        await answerWithVision(msg, { chatJid, sender, decision, content, forceTag: aggregated });
        break;
      case 'voice':
        await handleVoice(msg, { chatJid, sender, senderKey, content, inGroup, forceTag: aggregated });
        break;
      case 'identity':
        await leaf(() => answerIdentity(msg, { chatJid, sender, forceTag: aggregated }), 'identitas', IDENTITY_REPLY);
        break;
      case 'remember': {
        const result = facts.save(senderKey, { field: decision.field, value: decision.value });
        await say(result.reply, 'ingat');
        break;
      }
      case 'forget-confirm': {
        const question = confirm.request(chatJid, senderKey, {
          action: 'forget-fact', label: `fakta "${decision.target}"`, data: { target: decision.target },
        });
        await say(question, 'lupain');
        break;
      }
      case 'confirm-yes': {
        // Sekali pakai: ambil + hapus pending sebelum eksekusi, supaya "ya" kedua tidak mengeksekusi lagi.
        const pending = confirm.take(chatJid, senderKey) ?? decision.pending;
        await handleConfirmYes(pending, ctx);
        break;
      }
      case 'confirm-no': {
        confirm.cancel(chatJid, senderKey);
        await say('Oke, batal hapus ya 👍', 'konfirmasi');
        break;
      }
      case 'summarize': {
        await leaf(async () => {
          const lines = history.lines(chatJid, { excludeId: entryId });
          if (lines.length < 5) {
            await say(SUMMARIZE_TOO_QUIET_REPLY, 'ringkas')
            return;
          }
          await react(chatJid, msg, '👍');
          const result = await summarize(lines);
          await say(result.ok ? result.text : SUMMARIZE_ERROR_REPLY, 'ringkas')
        }, 'ringkas', SUMMARIZE_ERROR_REPLY);
        break;
      }
      case 'link': {
        await leaf(async () => {
          await react(chatJid, msg, '👍');
          const result = await summarizePage(decision.url);
          await say(result.ok ? result.text : LINK_ERROR_REPLY, 'ringkas-link')
        }, 'ringkas-link', LINK_ERROR_REPLY);
        break;
      }
      case 'factcheck': {
        await leaf(async () => {
          await react(chatJid, msg, '👍');
          const result = await checkFact(decision.claim);
          await say(result.ok ? result.text : FACTCHECK_ERROR_REPLY, 'cek-fakta')
        }, 'cek-fakta', FACTCHECK_ERROR_REPLY);
        break;
      }
      case 'google-search': {
        await leaf(async () => {
          await react(chatJid, msg, '👍');
          const result = await google(decision.query, { onError: (err) => log(`google error: ${err.message}`) });
          const text = result.ok ? formatGoogleResults(result.results, decision.query) : null;
          await say(text ?? GOOGLE_FAILED_REPLY, 'google')
        }, 'google', GOOGLE_FAILED_REPLY);
        break;
      }
      case 'image-search': {
        // Bahasa alami, tanpa "!": "foto kucing lucu", "kucing lucu fotonya dong".
        await leaf(async () => {
          await react(chatJid, msg, '👍');
          const result = await sendWebImage(msg, { chatJid, sender, query: decision.query, trigger: 'cari-gambar' });
          if (!result.sent) {
            await say(result.first ? imageFallbackText(result.first) : IMAGE_NOT_FOUND_REPLY, 'cari-gambar');
          }
        }, 'cari-gambar', IMAGE_NOT_FOUND_REPLY);
        break;
      }
      case 'prayer': {
        await leaf(async () => {
          const result = await fetchPrayer(decision.city);
          await say(result.ok ? prayerReply(result) : PRAYER_ERROR_REPLY, 'sholat')
        }, 'sholat', PRAYER_ERROR_REPLY);
        break;
      }
      case 'currency': {
        await leaf(async () => {
          const result = await fetchCurrency(decision.from);
          await say(result.ok ? currencyReply({ amount: decision.amount, from: decision.from, rate: result.rate }) : CURRENCY_ERROR_REPLY, 'kurs')
        }, 'kurs', CURRENCY_ERROR_REPLY);
        break;
      }
      case 'sticker': {
        await leaf(async () => {
          const image = await downloadImage(msg);
          if (!visionSizeOk(image)) {
            await say(STICKER_TOO_BIG_REPLY, 'stiker')
            return;
          }
          const result = await makeStickerImage(image);
          if (!result.ok) {
            await say(STICKER_ERROR_REPLY, 'stiker')
            return;
          }
          await send(chatJid, { sticker: result.sticker }, msg);
          history.add(chatJid, { sender: 'Jirayut', text: '[stiker]' });
          out(logLine({ sender, trigger: 'stiker', reply: `[stiker ${Math.round(result.sticker.length / 1024)}KB]` }));
        }, 'stiker', STICKER_ERROR_REPLY);
        break;
      }
      case 'quiz-start': {
        const started = quiz.start(chatJid);
        await say(started.ok
          ? `🎲 *Kuis!*\n\n${started.question}\n\nJawab di chat ini ya, yang bener +10 poin!`
          : QUIZ_ALREADY_ACTIVE_REPLY, 'kuis');
        break;
      }
      case 'quiz-answer': {
        await leaf(async () => {
          const result = quiz.answer(chatJid, senderKey, text);
          if (!result.ok || result.alreadyAnswered || !result.correct) return; // salah: diam, biar yang lain coba
          quiz.finish(chatJid);
          const next = quiz.start(chatJid);
          const name = msg.pushName || senderKey;
          let replyText = `✅ Bener, ${name}! +${result.points} poin (total ${result.total}) 🎉`;
          if (next.ok) replyText += `\n\n🎲 *Soal berikutnya:*\n${next.question}`;
          await say(replyText, 'kuis')
        }, 'kuis', QUIZ_ALREADY_ACTIVE_REPLY);
        break;
      }
      case 'quiz-score': {
        const scores = quiz.scoreText(chatJid);
        await say(scores ?? QUIZ_EMPTY_SCORES_REPLY, 'kuis')
        break;
      }
      case 'quiz-stop': {
        const stopped = quiz.stop(chatJid);
        await say(stopped ? QUIZ_STOP_REPLY : QUIZ_NO_ACTIVE_REPLY, 'kuis')
        break;
      }
      case 'quiz-reset-confirm': {
        const question = confirm.request(chatJid, senderKey, {
          action: 'reset-scores', label: 'semua skor kuis di chat ini', data: {},
        });
        await say(question, 'kuis')
        break;
      }
      case 'reminder': {
        const saved = reminders.add({ chatJid, senderKey, senderName: msg.pushName, at: decision.at, message: decision.message });
        await say(`${REMINDER_SAVED_REPLY} — ${saved.message} (${WIB_TIME.format(new Date(saved.at))} WIB)`, 'pengingat')
        break;
      }
      case 'reminder-delete-confirm': {
        const mine = reminders.ofSender(chatJid, senderKey);
        if (!mine.length) {
          await say('Lagi nggak ada pengingat dari lu di chat ini 😅', 'pengingat')
          break;
        }
        const label = decision.match ? `pengingat "${decision.match}"` : 'semua pengingat lu di chat ini';
        const question = confirm.request(chatJid, senderKey, {
          action: 'delete-reminders', label, data: { match: decision.match ?? '' },
        });
        await say(question, 'pengingat')
        break;
      }
      case 'slash':
      case 'knowledge':
        await say(decision.reply, decision.action === 'slash' ? `/${decision.command}` : 'rag');
        break;
      case 'flow-start': {
        const started = flows.start(chatJid);
        await say(started.reply, 'kenalan')
        break;
      }
      case 'flow': {
        if (isFlowCancel(text)) {
          const cancelled = flows.cancel(chatJid);
          await say(cancelled.reply, 'kenalan')
          break;
        }
        const result = flows.handle(chatJid, text, {
          onSave: (data) => {
            facts.save(senderKey, { field: 'nama', value: data.nama });
            facts.save(senderKey, { field: 'kota', value: data.kota });
            facts.save(senderKey, { field: 'hobi', value: data.hobi });
          },
        });
        if (result.ok) await say(result.reply, 'kenalan')
        break;
      }
      case 'poll': {
        await leaf(async () => {
          await send(chatJid, { poll: { name: decision.question, values: decision.options, selectableCount: 1 } }, msg);
          history.add(chatJid, { sender: 'Jirayut', text: `[poll] ${decision.question}` });
          out(logLine({ sender, trigger: 'poll', reply: `[poll] ${decision.question}` }));
        }, 'poll', 'Waduh, pollingnya gagal dibikin nih 😅 Coba lagi bentar lagi ya.');
        break;
      }
      case 'journal-yesterday': {
        const entry = journalStore.yesterday(chatJid);
        const date = wibDate(new Date(now() - 24 * 3600 * 1000));
        await say(entry
          ? `📰 *Obrolan kemarin (${date})*\n\n${entry.summary}`
          : 'Kemarin chat ini sepi, nggak ada ringkasan 😅', 'jurnal');
        break;
      }
      case 'journal-search': {
        const results = journalStore.search(chatJid, decision.keyword);
        if (!results.length) {
          await say(`Nggak ketemu "${decision.keyword}" di arsip ringkasan chat ini 😅`, 'jurnal')
          break;
        }
        const lines = results.slice(0, 5).map((r) => `• ${r.date}: ${r.snippet}`);
        await say([`🔍 *Hasil cari "${decision.keyword}"*`, '', ...lines].join('\n'), 'jurnal')
        break;
      }
      case 'briefing': {
        if (decision.mode === 'status') {
          const on = briefing.isEnabled(chatJid);
          await say(on
            ? `🌅 Briefing pagi nyala di chat ini, tiap jam ${String(briefing.hour(chatJid)).padStart(2, '0')}:00 WIB. Matikan: *!briefing off*`
            : `🌅 Briefing pagi mati di chat ini. Nyalakan: *!briefing on* — ${BRIEFING_FORMAT_REPLY}`, 'briefing');
          break;
        }
        if (decision.mode === 'on') {
          const settings = briefing.enable(chatJid);
          await say(fill(BRIEFING_ON_REPLY, { jam: String(settings.hour).padStart(2, '0') }), 'briefing')
          break;
        }
        if (decision.mode === 'off') {
          briefing.disable(chatJid);
          await say(BRIEFING_OFF_REPLY, 'briefing')
          break;
        }
        if (decision.mode === 'hour') {
          briefing.setHour(chatJid, decision.hour);
          await say(fill(BRIEFING_HOUR_REPLY, { jam: String(decision.hour).padStart(2, '0') }), 'briefing')
          break;
        }
        await say(BRIEFING_FORMAT_REPLY, 'briefing')
        break;
      }
      case 'ai':
      default:
        await answerWithAi(msg, { chatJid, sender, senderKey, text, content, inGroup, entryId, forceTag: aggregated });
        break;
    }
  }

  // Konfirmasi "ya": eksekusi aksi yang dikunci ke permintaan spesifik itu.
  async function handleConfirmYes(pending, { msg, chatJid, sender, senderKey }) {
    switch (pending?.action) {
      case 'forget-fact': {
        const result = facts.forget(senderKey, pending.data?.target ?? '');
        await reply(chatJid, msg, result.reply, sender, 'lupain');
        break;
      }
      case 'delete-reminders': {
        const removed = reminders.removeSender(chatJid, senderKey, pending.data?.match ?? '');
        await reply(chatJid, msg, removed > 0
          ? `Oke, ${removed} pengingat udah gue hapus 👋`
          : 'Hmm, pengingatnya udah nggak ada 😅', sender, 'pengingat');
        break;
      }
      case 'reset-scores': {
        quiz.clearScores(chatJid);
        await reply(chatJid, msg, 'Oke, skor kuis di chat ini udah gue reset 👋', sender, 'kuis');
        break;
      }
      default:
        await reply(chatJid, msg, 'Oke 👍', sender, 'konfirmasi');
        break;
    }
  }

  function track(promise) {
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  }

  /** Handles one incoming message. Resolves once it is routed; queued replies finish in the background. */
  async function handleMessage(msg) {
    const chatJid = msg?.key?.remoteJid;
    if (!chatJid || chatJid === 'status@broadcast') return 'ignore';
    const content = normalize(msg.message);
    const text = extractText(content);
    const hasImage = Boolean(content?.imageMessage);
    const hasSticker = Boolean(content?.stickerMessage);
    const hasAudio = Boolean(content?.audioMessage);
    const inGroup = isGroupJid(chatJid);
    const senderJid = inGroup ? msg.key.participant : chatJid;
    const senderKey = jidUser(senderJid);

    // Agregasi burst (A): hanya pesan teks obrolan biasa dari pengirim yang sama. Command (! dan /),
    // link download, media, stiker, voice note, jawaban kuis/flow, dan konfirmasi "ya" diproses
    // langsung seperti biasa — dan kalau ada batch yang menunggu dari pengirim ini, batch itu
    // diproses dulu supaya urutan balasan tetap benar. Voice note tidak pernah ikut batch:
    // masuk di tengah burst, batch diproses dulu, lalu VN diproses sendiri.
    const aggregatable = burstWaitMs > 0 && text && !hasImage && !hasSticker && !hasAudio
      && !parseCommand(text) && !parseSlashCommand(text)
      && !findVideoLink(text)
      && !quiz.isActive(chatJid) && !flows.hasActive(chatJid) && !confirm.get(chatJid, senderKey);
    if (!aggregatable) {
      if (burst.has(chatJid, senderJid)) burst.flushSender(chatJid, senderJid);
      return processMessage(msg, {});
    }
    burst.add(msg, { chatJid, senderJid, senderKey, inGroup, text });
    return 'burst';
  }

  /** Batch burst yang sudah digabung: satu teks (satu baris per pesan) lewat jalur normal, dijawab sekali. */
  async function processBatch(batch) {
    try {
      await processMessage(batch.lastMsg, { textOverride: batch.text, aggregated: true });
    } catch (err) {
      log(`burst error: ${err.message}`);
    }
  }

  /** Jalur pemrosesan satu pesan (atau satu batch burst yang digabung). */
  async function processMessage(msg, { textOverride = null, aggregated = false } = {}) {
    const chatJid = msg?.key?.remoteJid;
    if (!chatJid || chatJid === 'status@broadcast') return 'ignore';

    const content = normalize(msg.message);
    const text = textOverride ?? extractText(content);
    const hasImage = Boolean(content?.imageMessage);
    const hasSticker = Boolean(content?.stickerMessage);
    const hasAudio = Boolean(content?.audioMessage);
    const inGroup = isGroupJid(chatJid);
    const senderJid = inGroup ? msg.key.participant : chatJid;
    const senderKey = jidUser(senderJid);
    const user = getSock()?.user;

    // History + jurnal: pesan masuk dicatat (teks atau placeholder media). Voice note dicatat
    // sesudah ditranskrip (handleVoice), supaya ringkasan melihat isi ucapannya, bukan "[voice note]".
    let entryId = null;
    if (!hasAudio) {
      const displayText = text || (hasImage ? '[foto]' : hasSticker ? '[stiker]' : '');
      if (displayText) {
        entryId = history.add(chatJid, { sender: msg.pushName || senderKey, text: displayText });
        journal.add(chatJid, { sender: msg.pushName || senderKey, text: displayText });
      }
    }

    let decision;
    try {
      decision = decide({
        chatJid,
        text,
        fromMe: msg.key.fromMe,
        senderJid,
        botJids: [user?.id, user?.lid],
        quotedSenderJid: extractQuotedSender(content),
        mentionedJids: extractMentionedJids(content),
        messageTimestamp: msg.messageTimestamp,
        hasImage,
        hasSticker,
        hasAudio,
        quizActive: quiz.isActive(chatJid),
        flowActive: flows.hasActive(chatJid),
        confirmPending: confirm.get(chatJid, senderKey),
        usage,
        quotedText: extractQuotedText(content),
        senderName: msg.pushName,
        now: now(),
      });
    } catch (err) {
      log(`decide error: ${err.message}`);
      return 'ignore';
    }
    if (decision.action === 'ignore') return 'ignore';

    const sender = msg.pushName ? `${msg.pushName} (${jidUser(senderJid)})` : jidUser(senderJid);

    if (decision.action === 'command') {
      const buttons = commandButtons(decision.command);
      if (buttons) await sendWithButtons(chatJid, decision.reply, buttons, msg, sender, `!${decision.command}`);
      else await reply(chatJid, msg, decision.reply, sender, `!${decision.command}`);
    } else if (decision.action === 'download') {
      await downloadLink(msg, { chatJid, senderJid, sender, link: decision.link });
    } else if (decision.action === 'video' || decision.action === 'image') {
      await generateMedia(decision.action, msg, { chatJid, senderJid, sender, prompt: decision.prompt });
    } else {
      // AI, static, calculator, photo, vision and all new leaves queue per sender (2 s apart) instead of being dropped.
      let finish;
      const done = new Promise((r) => { finish = r; });
      const accepted = replyGate({ inGroup, senderJid, sender }, async () => {
        try {
          await handleLeaf(decision, { msg, chatJid, sender, senderKey, content, text, inGroup, entryId, aggregated });
        } finally {
          finish();
        }
      });
      if (accepted) track(done);
      if (!accepted) return 'dropped';
    }
    return decision.action;
  }

  /** Pengingat yang jatuh tempo: kirim ke chat yang minta (dipanggil tiap menit dari index.js). */
  async function checkDueReminders() {
    const due = reminders.due(now());
    for (const r of due) {
      try {
        await sendPlain(r.chatJid, `⏰ pengingat: ${r.message}`);
        out(logLine({ sender: r.senderName || r.senderKey, trigger: 'pengingat', reply: `⏰ pengingat: ${r.message}` }));
      } catch (err) {
        log(`pengingat gagal dikirim: ${err.message}`);
      }
    }
    return due.length;
  }

  /** Briefing pagi (#2 galian): kirim jadwal sholat ke chat yang jadwalnya tiba (sekali sehari). */
  async function checkBriefings(at = new Date()) {
    const due = briefing.dueChats(at);
    if (!due.length) return 0;
    const made = await makeBriefingText();
    if (!made.ok) {
      log('briefing pagi gagal: jadwal sholat tidak bisa diambil');
      return 0;
    }
    for (const chatJid of due) {
      try {
        await sendPlain(chatJid, made.text);
        briefing.markSent(chatJid, at);
        out(logLine({ sender: 'briefing', trigger: 'briefing', reply: made.text.slice(0, 80) }));
      } catch (err) {
        log(`briefing gagal dikirim ke ${chatJid}: ${err.message}`);
      }
    }
    return due.length;
  }

  /** Pengingat sholat (#8): tiap waktu sholat, tag semua anggota di setiap grup yang mengaktifkannya. */
  async function checkPrayerReminders(at = new Date()) {
    const sent = await prayerReminder.check(at, {
      send: (chatJid, content) => send(chatJid, content, null),
      listGroups: async () => {
        const sock = getSock();
        const all = await sock.groupFetchAllParticipating();
        const self = jidUser(sock.user?.id);
        return Object.values(all).map((g) => ({
          jid: g.id,
          participants: (g.participants ?? []).map((p) => p.id).filter((id) => jidUser(id) !== self),
        }));
      },
    });
    if (sent > 0) out(logLine({ sender: 'pengingat-sholat', trigger: 'sholat', reply: `${sent} pengingat sholat terkirim` }));
    return sent;
  }

  /** Jurnal harian (#7 galian): tiap malam jam 23:00 WIB, ringkas obrolan hari ini per grup. */
  async function checkNightly(at = new Date()) {
    if (wibHour(at) !== 23) return 0;
    const today = wibDate(at);
    if (lastNightlyDate === today) return 0;
    lastNightlyDate = today;
    let written = 0;
    for (const chatJid of journal.chatJids()) {
      const bucket = journal.take(chatJid);
      if (!bucket || bucket.lines.length < 5) continue;
      try {
        const result = await summarize(bucket.lines);
        if (!result.ok) continue;
        journalStore.saveDay(chatJid, bucket.date, { summary: result.text, topics: [] });
        written += 1;
      } catch (err) {
        log(`jurnal gagal untuk ${chatJid}: ${err.message}`);
      }
    }
    return written;
  }

  /** Semua tugas terjadwal (dipanggil tiap menit dari index.js): pengingat + briefing + pengingat sholat + jurnal. */
  async function checkScheduled(at = new Date()) {
    const remindersSent = await checkDueReminders();
    const briefingsSent = await checkBriefings(at);
    const prayersSent = await checkPrayerReminders(at);
    const journalsWritten = await checkNightly(at);
    return { remindersSent, briefingsSent, prayersSent, journalsWritten };
  }

  /** Resolves when no reply is queued or in flight (tests and shutdown). Batch burst yang
   * masih menunggu diproses dulu supaya tidak ada pesan yang hilang. */
  async function idle() {
    burst.flushAll();
    while (pending.size) await Promise.allSettled([...pending]);
  }

  return { handleMessage, idle, send, checkDueReminders, checkBriefings, checkNightly, checkScheduled };
}
