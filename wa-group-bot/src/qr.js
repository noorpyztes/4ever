import { createRequire } from 'node:module';
import { deflateSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const QRCode = require('qrcode-terminal/vendor/QRCode');
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');

// Plain-text QR for logs, drawn with half-blocks: one character = 1 pixel wide x 2 pixels tall, which is
// about square in a terminal (cells are ~1:2). Each QR module is scaleX x scaleY pixels, so the default
// 2 x 2 is a big square module; raise scaleX (or lower scaleY) if a console font still stretches it.
// Light = block, dark = space, i.e. dark-on-light on a dark terminal, with a `margin`-module light quiet
// zone. No ANSI codes, so `tail`/`less` on bot.log shows it unchanged.
function makeQr(text) {
  const qr = new QRCode(-1, QRErrorCorrectLevel.L);
  qr.addData(text);
  qr.make();
  return qr;
}

export function renderQr(text, { scaleX = 2, scaleY = 2, margin = 4 } = {}) {
  const qr = makeQr(text);
  const n = qr.getModuleCount();
  const size = n + margin * 2;
  const light = (px, py) => {
    const r = Math.floor(py / scaleY) - margin;
    const c = Math.floor(px / scaleX) - margin;
    return !(r >= 0 && r < n && c >= 0 && c < n && qr.isDark(r, c));
  };
  const width = size * scaleX;
  const height = size * scaleY;
  const lines = [];
  for (let y = 0; y < height; y += 2) {
    let line = '';
    for (let x = 0; x < width; x += 1) {
      const top = light(x, y);
      const bottom = y + 1 < height ? light(x, y + 1) : true;
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function qrScale(value, fallback = 2) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n >= 1 && n <= 4 ? n : fallback;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

// Real QR image (8-bit grayscale PNG): black modules on white, `scale` px per module, `margin`-module quiet zone.
export function qrPng(text, { scale = 10, margin = 4 } = {}) {
  const qr = makeQr(text);
  const n = qr.getModuleCount();
  const side = (n + margin * 2) * scale;
  const raw = Buffer.alloc((side + 1) * side, 0xff);
  for (let y = 0; y < side; y += 1) {
    raw[y * (side + 1)] = 0; // filter: none
    const r = Math.floor(y / scale) - margin;
    if (r < 0 || r >= n) continue;
    for (let x = 0; x < side; x += 1) {
      const c = Math.floor(x / scale) - margin;
      if (c >= 0 && c < n && qr.isDark(r, c)) raw[y * (side + 1) + 1 + x] = 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
