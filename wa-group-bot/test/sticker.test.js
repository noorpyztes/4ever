// Stiker (#34): gambar -> webp 512x512 pakai ffmpeg asli; terlalu besar ditolak.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { buildStickerArgs, isStickerRequest, makeSticker, STICKER_MAX_BYTES, STICKER_SIZE } from '../src/sticker.js';

test('sticker: trigger "jadiin stiker" / "stikerin"', () => {
  assert.equal(isStickerRequest('jadiin stiker dong'), true);
  assert.equal(isStickerRequest('stikerin foto ini'), true);
  assert.equal(isStickerRequest('ini apa'), false);
});

test('sticker: gambar asli -> webp 512x512 (ffmpeg beneran)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wa-sticker-'));
  try {
    const src = join(dir, 'in.png');
    // Gambar uji 800x600 (PNG merah) dibuat ffmpeg.
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=800x600:d=0.1', '-frames:v', '1', src]);
    const { readFileSync, statSync } = await import('node:fs');
    const image = readFileSync(src);
    const result = await makeSticker(image);
    assert.equal(result.ok, true);
    assert.ok(result.sticker.length > 0);
    // Header WebP + dimensi 512x512 dicek via ffprobe.
    assert.equal(result.sticker.subarray(0, 4).toString('latin1'), 'RIFF');
    assert.equal(result.sticker.subarray(8, 12).toString('latin1'), 'WEBP');
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', '-i', 'pipe:0'], { input: result.sticker, maxBuffer: 1 << 20 }).toString());
    assert.equal(probe.streams[0].codec_name, 'webp');
    assert.equal(probe.streams[0].width, STICKER_SIZE);
    assert.equal(probe.streams[0].height, STICKER_SIZE);
    void statSync;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sticker: gambar >8MB ditolak tanpa panggil ffmpeg; args ffmpeg benar', async () => {
  const big = Buffer.alloc(STICKER_MAX_BYTES + 1, 0);
  const result = await makeSticker(big, { runFfmpegImpl: async () => { throw new Error('ffmpeg tidak boleh dipanggil'); } });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'too-big');
  const args = buildStickerArgs('/tmp/in.png', '/tmp/out.webp');
  assert.deepEqual(args.slice(0, 4), ['-y', '-hide_banner', '-loglevel', 'error']);
  assert.ok(args.some((a) => a.includes('512:512')));
  assert.ok(args.includes('libwebp'));
});
