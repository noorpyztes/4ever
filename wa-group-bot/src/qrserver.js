import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

export const newQrToken = () => randomBytes(16).toString('hex');

const sameToken = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

function page(token, hasQr) {
  const body = hasQr
    ? `<img id="qr" src="/${token}/qr.png?t=${Date.now()}" alt="QR WhatsApp">
<p>WhatsApp Business &gt; Perangkat tertaut &gt; Tautkan perangkat &gt; scan QR ini. QR berganti tiap ~20 detik; gambar diperbarui otomatis.</p>
<script>setInterval(()=>{document.getElementById('qr').src='/${token}/qr.png?t='+Date.now()},5000)</script>`
    : '<p>Belum ada QR (bot sudah tertaut, atau sedang menyambung ulang). Halaman ini refresh sendiri.</p>';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="20"><meta name="referrer" content="no-referrer"><title>QR Jirayut Bot</title>
<style>body{font-family:sans-serif;background:#fff;color:#111;text-align:center;margin:24px}img{width:min(90vw,480px);image-rendering:pixelated}</style>
</head><body><h1>QR Jirayut Bot</h1>${body}</body></html>`;
}

// Serves the current QR at /<token> (page) and /<token>/qr.png. Everything else, including a wrong token, is 404:
// whoever can open the page can link the bot, so the token is the only key.
export function createQrHandler({ token, getPng }) {
  return (req, res) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    let parts = [];
    try {
      parts = new URL(req.url, 'http://x').pathname.split('/');
    } catch {
      // unparsable request target -> 404 below
    }
    const [, first = '', second, ...rest] = parts;
    if (req.method !== 'GET' || !parts.length || rest.length || !sameToken(first, token) || (second !== undefined && second !== 'qr.png')) {
      res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    const png = getPng();
    if (second === 'qr.png') {
      if (!png) res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' }).end('belum ada QR');
      else res.writeHead(200, { ...headers, 'Content-Type': 'image/png' }).end(png);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(page(token, Boolean(png)));
  };
}

export function startQrServer({ port, host, token, getPng, log }) {
  const server = createServer(createQrHandler({ token, getPng }));
  server.on('error', (err) => log(`PERINGATAN: server QR di port ${port} gagal jalan (${err.message}); QR tetap ada di log dan qr.png.`));
  server.listen(port, host, () => log(`QR juga bisa dibuka di browser: http://IP-VPS:${port}/${token} (rahasia: siapa pun yang punya link ini bisa menautkan bot)`));
  return server;
}
