// Bikin stiker dari gambar (#34): gambar -> webp 512x512 pakai ffmpeg, kirim sebagai stiker Baileys.
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runFfmpeg } from './video.js';

export const STICKER_SIZE = 512;
export const STICKER_MAX_BYTES = 8 * 1024 * 1024;

export const isStickerRequest = (text) => typeof text === 'string'
  && /\b(?:jadiin|jadikan|bikin|buat|ubah|convert)\s+(?:ini\s+)?(?:stiker|sticker)\b|\bstikerin\b|\bstickerin\b/iu.test(text);

export function buildStickerArgs(imagePath, outPath) {
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', imagePath,
    '-vf', `scale=${STICKER_SIZE}:${STICKER_SIZE}:force_original_aspect_ratio=decrease,pad=${STICKER_SIZE}:${STICKER_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000,format=rgba`,
    '-c:v', 'libwebp', '-lossless', '0', '-q:v', '80',
    '-loop', '0', '-preset', 'default', '-an',
    outPath,
  ];
}

/**
 * Gambar (Buffer) -> stiker webp 512x512 (Buffer). Returns { ok, sticker } atau { ok: false }.
 * File sementara selalu dibersihkan.
 */
export async function makeSticker(image, { runFfmpegImpl = runFfmpeg, workDir = tmpdir(), maxBytes = STICKER_MAX_BYTES } = {}) {
  if (!Buffer.isBuffer(image) || !image.length) return { ok: false };
  if (image.length > maxBytes) return { ok: false, reason: 'too-big' };
  const dir = await mkdtemp(join(workDir, 'jirayut-sticker-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    const imagePath = join(dir, 'image');
    const outPath = join(dir, 'sticker.webp');
    await writeFile(imagePath, image);
    await runFfmpegImpl(buildStickerArgs(imagePath, outPath));
    const { size } = await stat(outPath).catch(() => ({ size: 0 }));
    if (!size) return { ok: false };
    const { readFile } = await import('node:fs/promises');
    const sticker = await readFile(outPath);
    if (!sticker.length || sticker.length > maxBytes) return { ok: false };
    return { ok: true, sticker };
  } catch {
    return { ok: false };
  } finally {
    await cleanup();
  }
}
