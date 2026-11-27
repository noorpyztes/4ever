// Downloads one video from a link a user sent (TikTok, Facebook, Instagram Reels, YouTube Shorts) so the
// bot can send the file back to that same chat. TikTok goes through tikwm.com; the rest through yt-dlp.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { DOWNLOAD_MAX_BYTES, DOWNLOAD_TIMEOUT_MS, TIKWM_API_URL, TRANSCODE_TIMEOUT_MS } from './config.js';

/** reason: 'too-large' | 'login' | 'no-tool' | 'convert' | 'failed'; directUrl is set when a direct link is known. */
export class DownloadError extends Error {
  constructor(reason, message, { directUrl } = {}) {
    super(message);
    this.name = 'DownloadError';
    this.reason = reason;
    this.directUrl = directUrl;
  }
}

const PLATFORMS = [
  { platform: 'tiktok', label: 'TikTok', host: /(^|\.)tiktok\.com$/, path: /^\/(@[^/]+\/video\/\d+|t\/\w+|v\/\d+|[\w-]{6,})\/?$/ },
  { platform: 'facebook', label: 'Facebook', host: /(^|\.)facebook\.com$/, path: /^\/(reel\/|watch\/?$|share\/[rv]\/|[^/]+\/videos\/|videos\/|(video\/)?video\.php$)/ },
  { platform: 'facebook', label: 'Facebook', host: /^fb\.watch$/, path: /^\/[\w-]+/ },
  { platform: 'instagram', label: 'Instagram', host: /(^|\.)instagram\.com$/, path: /^\/(?:[^/]+\/)?(reels?|tv)\/[\w-]+/ },
  { platform: 'youtube', label: 'YouTube Shorts', host: /(^|\.)youtube\.com$/, path: /^\/shorts\/[\w-]+/ },
];

/** First supported video link in the text: { platform, label, url }, or null. */
export function findVideoLink(text) {
  if (typeof text !== 'string') return null;
  for (const raw of text.match(/https?:\/\/[^\s<>"']+/giu) ?? []) {
    let url;
    try {
      url = new URL(raw.replace(/[),.!?\]]+$/u, ''));
    } catch {
      continue;
    }
    if (url.username || url.password || url.port) continue;
    const host = url.hostname.toLowerCase();
    const hit = PLATFORMS.find((p) => p.host.test(host) && p.path.test(url.pathname));
    if (hit) {
      url.protocol = 'https:';
      return { platform: hit.platform, label: hit.label, url: url.href };
    }
  }
  return null;
}

const httpsUrl = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
};

/** Streams a URL to a file, aborting as soon as it would exceed maxBytes. Returns the size. */
async function saveCapped(url, path, { fetchImpl, maxBytes, timeoutMs }) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!res.ok || !res.body) throw new DownloadError('failed', `unduh file HTTP ${res.status}`);
  if (Number(res.headers?.get?.('content-length')) > maxBytes) throw new DownloadError('too-large', 'file melebihi batas', { directUrl: url });
  let size = 0;
  const cap = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length;
      done(size > maxBytes ? new DownloadError('too-large', 'file melebihi batas', { directUrl: url }) : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), cap, createWriteStream(path));
  if (!size) throw new DownloadError('failed', 'file kosong');
  return size;
}

async function viaTikwm(link, path, { fetchImpl, maxBytes, timeoutMs }) {
  const res = await fetchImpl(`${TIKWM_API_URL}?url=${encodeURIComponent(link.url)}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new DownloadError('failed', `tikwm HTTP ${res.status}`);
  const body = await res.json();
  const directUrl = httpsUrl(body?.data?.play);
  if (body?.code !== 0 || !directUrl) throw new DownloadError('failed', `tikwm: ${body?.msg ?? 'tanpa video'}`);
  if (Number(body.data.size) > maxBytes) throw new DownloadError('too-large', 'file melebihi batas', { directUrl });
  const size = await saveCapped(directUrl, path, { fetchImpl, maxBytes, timeoutMs });
  return { size, title: String(body.data.title ?? ''), directUrl };
}

const LOGIN_RE = /log ?in|sign in|cookies|private|empty media response|not available|confirm you.re not a bot|age[- ]restricted|rate-limit/i;

/** Runs yt-dlp; resolves { stdout }, rejects with a DownloadError. */
export function runYtDlp(args, { spawnImpl = spawn, bin = process.env.YT_DLP_PATH?.trim() || 'yt-dlp', timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (d) => { stdout += d; });
    proc.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new DownloadError(err.code === 'ENOENT' ? 'no-tool' : 'failed', `yt-dlp tidak bisa dijalankan: ${err.message}`));
    });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout });
      else reject(new DownloadError(LOGIN_RE.test(stderr) ? 'login' : 'failed', `yt-dlp gagal (code ${code ?? signal}): ${stderr.trim()}`));
    });
  });
}

/**
 * H.264 + AAC, which WhatsApp plays (VP9 and AV1 it does not, reliably): one ready-made MP4 when the site has
 * it, else video and audio merged by ffmpeg. The best rendition known to fit the limit comes first, so a
 * video that also exists in 4K is still sent in a smaller size; renditions of unknown size come after.
 */
export function ytDlpFormat(maxBytes) {
  const whole = `b[ext=mp4][vcodec^=avc]`;
  const video = `bv*[vcodec^=avc]`;
  const room = Math.floor(maxBytes * 0.9); // the rest is for the audio track
  return [
    `${whole}[filesize<${maxBytes}]`, `${whole}[filesize_approx<${maxBytes}]`,
    `${video}[filesize<${room}]+ba[ext=m4a]`, `${video}[filesize_approx<${room}]+ba[ext=m4a]`,
    whole, 'b[ext=mp4]', `${video}[height<=720]+ba[ext=m4a]`, `${video}[width<=720]+ba[ext=m4a]`, 'b', 'bv*+ba',
  ].join('/');
}

export function ytDlpArgs(url, dir, maxBytes) {
  return [
    '--no-playlist', '--no-warnings', '--no-progress', '--ignore-config',
    '--dump-json', '--no-simulate',
    '--max-filesize', String(maxBytes),
    '-f', ytDlpFormat(maxBytes),
    '--merge-output-format', 'mp4',
    // Whatever was picked ends up as MP4 (a WebM-only video is re-encoded by ffmpeg).
    '--recode-video', 'mp4',
    '-o', join(dir, 'video.%(ext)s'),
    url,
  ];
}

async function viaYtDlp(link, dir, { runYtDlpImpl, maxBytes }) {
  const { stdout } = await runYtDlpImpl(ytDlpArgs(link.url, dir, maxBytes));
  let info = {};
  try {
    info = JSON.parse(stdout.trim().split('\n').pop());
  } catch {}
  const directUrl = httpsUrl(info.url);
  // yt-dlp skips the file (exit 0) when it is over --max-filesize; a merged download is only measured afterwards.
  const name = (await readdir(dir)).find((f) => /^video\.(mp4|m4v|mov)$/.test(f));
  const size = name ? (await stat(join(dir, name))).size : 0;
  if (!name && !(Number(info.filesize ?? info.filesize_approx) > maxBytes) && !(await readdir(dir)).length) {
    throw new DownloadError('failed', 'yt-dlp selesai tanpa file video');
  }
  if (!name || size > maxBytes) throw new DownloadError('too-large', 'file melebihi batas', { directUrl });
  return { path: join(dir, name), size, title: String(info.title ?? ''), directUrl };
}

/** Runs ffmpeg/ffprobe; resolves { stdout }, rejects with an Error carrying the end of stderr. */
function runTool(bin, args, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d; });
    proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-600); });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
    proc.on('error', (err) => { clearTimeout(timer); reject(new Error(`${bin} tidak bisa dijalankan: ${err.message}`)); });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout });
      else reject(new Error(`${bin} gagal (code ${code ?? signal}): ${stderr.trim()}`));
    });
  });
}

/** True when the MP4's moov box comes before mdat, so a phone can start playing without the whole file. */
export async function hasFastStart(path) {
  const file = await open(path, 'r');
  try {
    const { size: total } = await file.stat();
    const head = Buffer.alloc(16);
    for (let pos = 0; pos + 8 <= total;) {
      const { bytesRead } = await file.read(head, 0, 16, pos);
      if (bytesRead < 8) return false;
      const type = head.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      let size = head.readUInt32BE(0);
      if (size === 1 && bytesRead === 16) size = Number(head.readBigUInt64BE(8));
      if (size < 8) return false;
      pos += size;
    }
    return false;
  } finally {
    await file.close();
  }
}

/** What is actually in the file: { container, video, audio, profile, pixFmt, width, height, seconds, fastStart }. */
export async function probeVideo(path, { runToolImpl = runTool, bin = process.env.FFPROBE_PATH?.trim() || 'ffprobe' } = {}) {
  const { stdout } = await runToolImpl(bin, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], { timeoutMs: 30_000 });
  const info = JSON.parse(stdout);
  const video = info.streams?.find((s) => s.codec_type === 'video');
  const audio = info.streams?.find((s) => s.codec_type === 'audio');
  return {
    container: String(info.format?.format_name ?? ''),
    video: video?.codec_name ?? null,
    audio: audio?.codec_name ?? null,
    profile: [video?.profile, audio?.profile].filter(Boolean).join('+'),
    pixFmt: video?.pix_fmt ?? null,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    seconds: Number(info.format?.duration) || 0,
    fastStart: await hasFastStart(path),
  };
}

const describeProbe = (p) => `${p.container} video=${p.video} audio=${p.audio} (${p.profile}) ${p.pixFmt} ${p.width}x${p.height} ${p.seconds.toFixed(1)}s faststart=${p.fastStart ? 'ya' : 'tidak'}`;

/** H.264 + AAC (or no audio) in MP4 with the index up front: the one shape WhatsApp plays everywhere. */
export const isWhatsAppPlayable = (p) => p.video === 'h264' && (p.audio === null || p.audio === 'aac') && /mp4/.test(p.container) && p.fastStart;

export const ffmpegArgs = (input, output) => [
  '-y', '-loglevel', 'error', '-i', input,
  '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
  '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
  '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
  '-movflags', '+faststart', '-f', 'mp4', output,
];

/**
 * Re-encodes whatever was downloaded to H.264 + AAC with faststart and checks the result with ffprobe; the
 * downloaded file is never sent as it came. Returns { path, size }. Throws DownloadError 'convert' when the
 * result cannot be produced or verified, 'too-large' when it no longer fits.
 */
export async function toWhatsAppMp4(input, dir, {
  runToolImpl = runTool, ffmpegBin = process.env.FFMPEG_PATH?.trim() || 'ffmpeg', maxBytes = DOWNLOAD_MAX_BYTES, timeoutMs = TRANSCODE_TIMEOUT_MS, directUrl, log = () => {},
} = {}) {
  const output = join(dir, 'wa.mp4');
  let probe;
  try {
    log(`ffprobe asli: ${describeProbe(await probeVideo(input, { runToolImpl }))}`);
    await runToolImpl(ffmpegBin, ffmpegArgs(input, output), { timeoutMs });
    probe = await probeVideo(output, { runToolImpl });
  } catch (err) {
    throw new DownloadError('convert', `re-encode gagal: ${err.message}`);
  }
  const { size } = await stat(output);
  log(`ffprobe hasil: ${describeProbe(probe)} ${Math.round(size / 1024)}KB`);
  if (!isWhatsAppPlayable(probe)) throw new DownloadError('convert', `hasil re-encode tidak lolos ffprobe: ${describeProbe(probe)}`);
  if (size > maxBytes) throw new DownloadError('too-large', 'hasil re-encode melebihi batas', { directUrl });
  return { path: output, size };
}

/**
 * Downloads the video behind `link` (from findVideoLink). Returns { path, size, title, cleanup };
 * the caller must call cleanup(). Throws DownloadError.
 */
export async function downloadVideo(link, {
  fetchImpl = fetch, runYtDlpImpl = runYtDlp, transcodeImpl = toWhatsAppMp4, workDir = tmpdir(), maxBytes = DOWNLOAD_MAX_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS, log = () => {},
} = {}) {
  const dir = await mkdtemp(join(workDir, 'jirayut-unduh-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  const finish = async (raw) => ({ title: raw.title, ...(await transcodeImpl(raw.path, dir, { maxBytes, directUrl: raw.directUrl, log })), cleanup });
  try {
    if (link.platform === 'tiktok') {
      const path = join(dir, 'video.mp4');
      let raw;
      try {
        raw = { path, ...(await viaTikwm(link, path, { fetchImpl, maxBytes, timeoutMs })) };
      } catch (err) {
        if (err.reason === 'too-large') throw err;
        log(`tikwm gagal (${err.message}), coba yt-dlp`);
        await rm(path, { force: true });
      }
      if (raw) return await finish(raw);
    }
    return await finish(await viaYtDlp(link, dir, { runYtDlpImpl, maxBytes }));
  } catch (err) {
    await cleanup();
    throw err instanceof DownloadError ? err : new DownloadError('failed', err.message);
  }
}

/** The honest reply for a failed download. */
export function downloadFailureReply(err, link) {
  if (err?.reason === 'too-large') {
    return err.directUrl
      ? `Videonya kegedean buat dikirim lewat WA (maks 64MB) 😅 Download langsung dari sini aja ya:\n${err.directUrl}`
      : `Videonya kegedean buat dikirim lewat WA (maks 64MB) 😅 Link download langsungnya juga nggak ada, jadi buka dari link aslinya aja ya:\n${link.url}`;
  }
  if (err?.reason === 'login') {
    return `Jujurly video ${link.label} yang ini belum bisa gue download 🙏 ${link.label} minta login buat video itu (bisa karena akunnya private atau dibatasi), dan gue nggak punya akses login.`;
  }
  if (err?.reason === 'convert') return `Videonya udah ke-download, tapi gagal gue ubah ke format yang bisa diputer di WA 😩 Daripada ngirim file rusak, mending nggak gue kirim. Buka dari link aslinya aja ya:\n${link.url}`;
  if (err?.reason === 'no-tool') return `Download dari ${link.label} belum aktif di server gue (yt-dlp belum dipasang) 🙏`;
  return `Yah, video ${link.label}-nya gagal gue download 😩 Bisa jadi link-nya salah, videonya udah dihapus, atau servernya lagi error. Coba lagi bentar lagi ya.`;
}
