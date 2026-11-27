import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  POLLINATIONS_URL,
  VIDEO_DURATION_S,
  VIDEO_FPS,
  VIDEO_HEIGHT,
  VIDEO_MAX_BYTES,
  VIDEO_WIDTH,
} from './config.js';

export class VideoError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Pollinations free tier allows 1 image per 45s per IP; space requests out. */
export class IntervalGate {
  constructor(minIntervalMs, { now = Date.now, sleepImpl = sleep } = {}) {
    this.minIntervalMs = minIntervalMs;
    this.now = now;
    this.sleep = sleepImpl;
    this.last = -Infinity;
  }

  async wait() {
    const waitMs = this.last + this.minIntervalMs - this.now();
    if (waitMs > 0) await this.sleep(waitMs);
    this.last = this.now();
  }
}

export const pollinationsGate = new IntervalGate(46_000);

export function retryAfterMs(body, fallbackMs = 10_000) {
  const m = String(body ?? '').match(/retry after (\d+)\s*s/i);
  return m ? Number(m[1]) * 1000 : fallbackMs;
}

export function buildImageUrl(prompt, seed = Math.floor(Math.random() * 1e9)) {
  const params = new URLSearchParams({
    width: String(VIDEO_WIDTH),
    height: String(VIDEO_HEIGHT),
    nologo: 'true',
    seed: String(seed),
  });
  return `${POLLINATIONS_URL}${encodeURIComponent(prompt)}?${params}`;
}

export async function fetchImage(prompt, {
  fetchImpl = globalThis.fetch,
  timeoutMs = 90_000,
  retries = 2,
  gate = pollinationsGate,
  sleepImpl = sleep,
  token = process.env.POLLINATIONS_TOKEN,
} = {}) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (!token) await gate.wait();
    try {
      const res = await fetchImpl(buildImageUrl(prompt), { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 402 || res.status === 429) {
        const body = await res.text?.().catch(() => '');
        lastErr = new Error(`HTTP ${res.status} (limit gratis)`);
        if (attempt < retries) await sleepImpl(retryAfterMs(body));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers?.get?.('content-type') ?? '';
      if (!type.startsWith('image/')) throw new Error(`bukan gambar (${type || 'tanpa content-type'})`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) throw new Error('gambar kosong');
      return buf;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new VideoError('image', `Pollinations gagal: ${lastErr?.message}`);
}

export function buildFfmpegArgs(imagePath, outPath) {
  const frames = VIDEO_DURATION_S * VIDEO_FPS;
  const w2 = VIDEO_WIDTH * 2;
  const h2 = VIDEO_HEIGHT * 2;
  const filter = [
    `scale=${w2}:${h2}:force_original_aspect_ratio=increase`,
    `crop=${w2}:${h2}`,
    `zoompan=z='1+0.2*on/${frames}':x='(iw-iw/zoom)*(0.3+0.4*on/${frames})':y='(ih-ih/zoom)/2'` +
      `:d=${frames}:s=${VIDEO_WIDTH}x${VIDEO_HEIGHT}:fps=${VIDEO_FPS}`,
    'format=yuv420p',
  ].join(',');
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-loop', '1', '-i', imagePath,
    '-vf', filter,
    '-t', String(VIDEO_DURATION_S),
    '-r', String(VIDEO_FPS),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26',
    '-maxrate', '6M', '-bufsize', '12M',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-an',
    outPath,
  ];
}

export function runFfmpeg(args, { spawnImpl = spawn, timeoutMs = 180_000 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawnImpl('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new VideoError('render', `ffmpeg tidak bisa dijalankan: ${err.message}`));
    });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new VideoError('render', `ffmpeg gagal (code ${code ?? signal}): ${stderr.trim()}`));
    });
  });
}

/**
 * Generates a 10s vertical MP4 from a text prompt.
 * Returns { path, size, cleanup }; caller must call cleanup() when done.
 */
export async function makeVideo(prompt, { fetchImpl, gate, runFfmpegImpl = runFfmpeg, workDir = tmpdir() } = {}) {
  const dir = await mkdtemp(join(workDir, 'jirayut-video-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const image = await fetchImage(prompt, { fetchImpl, ...(gate ? { gate } : {}) });
    const imagePath = join(dir, 'image.jpg');
    const outPath = join(dir, 'video.mp4');
    await writeFile(imagePath, image);
    await runFfmpegImpl(buildFfmpegArgs(imagePath, outPath));
    const { size } = await stat(outPath).catch(() => ({ size: 0 }));
    if (size === 0) throw new VideoError('render', 'file video tidak terbentuk');
    if (size > VIDEO_MAX_BYTES) throw new VideoError('render', `video terlalu besar (${size} bytes)`);
    return { path: outPath, size, cleanup };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

function shortTopic(prompt) {
  return [...prompt].length > 60 ? `${[...prompt].slice(0, 59).join('')}…` : prompt;
}

export function videoCaption(prompt) {
  return `🎬 ${shortTopic(prompt)}\n— dibikin Jirayut`;
}

export function imageCaption(prompt) {
  return `🖼️ ${shortTopic(prompt)}\n— dibikin Jirayut`;
}
