/* 4ever Musik — service worker (PWA).
   - Halaman HTML + katalog.json: JARINGAN DULU (revalidasi ke server, tidak
     ketahan HTTP cache), jatuh ke cache cuma kalau offline.
   - Ikon/manifest/hls.min.js: cache dulu, diperbarui diam-diam di belakang.
   - Stream musik (SoundCloud/Audius/Audiomack/YouTube) & Worker: origin lain,
     tidak disentuh SW sama sekali.
   v1: cache-first musik.html -> halaman lama ketahan di HP (acak Artis &
       resolve by-id tidak pernah sampai).
   v2: HTML network-first.
   v3: fetch HTML pakai cache:'no-cache' (dulu bisa dapat salinan HTTP cache
       GitHub Pages ≤10 menit), navigasi dikenali lewat request.mode (jadi
       /musik tanpa .html juga), hanya respons 200 yang disimpan, install tidak
       gagal total kalau satu file shell gagal, halaman diberi tahu lewat
       controllerchange supaya PWA reload ke versi baru.
   v4: katalog.json (2251 lagu) — disimpan tanpa query (?t=), salinan
       offline diberi header X-4ever-Offline supaya player bilang terus terang
       kalau yang tampil katalog lama; versi dinaikkan supaya cache lama
       (v1/v2/v3) dihapus dari HP.
   v5: /app-version.json + APP_VERSION di halaman: player cek versi tiap
       dibuka, reload otomatis / banner "Versi baru tersedia" kalau HP masih
       pakai player lama. Naikkan VERSION ini, APP_VERSION, dan
       app-version.json bersamaan.
   (main sempat v4: Mode Spotify digabung ke musik.html, musik-spotify.html
   keluar dari shell; lalu v5 = 4ever-musik-v5 untuk auto-next iPhone.)
   2026-11-24.3: versi disamakan dengan "musik" di app-version.json (format
   build main); cache 4ever-musik-v4/-v5/-v5-2026-11-22 dihapus saat aktif. */
const VERSION = '2026-11-24.5';
const CACHE = '4ever-musik-' + VERSION;
const SHELL = [
  '/musik.html',
  '/musik-yt.html',
  '/index.html',
  '/manifest.webmanifest',
  '/hls.min.js',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/favicon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => Promise.all(SHELL.map((u) =>
      fetch(new Request(u, { cache: 'reload' }))
        .then((res) => { if (res.ok) return c.put(u, res); })
        .catch(() => {})
    ))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('4ever-musik-') && k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (!e.data) return;
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
  if (e.data === 'GET_VERSION' && e.source) e.source.postMessage({ swVersion: VERSION });
});

/* Safari menolak respons navigasi yang "redirected" dari SW */
function unredirect(res) {
  if (!res.redirected) return res;
  return res.blob().then((b) => new Response(b, { status: res.status, statusText: res.statusText, headers: res.headers }));
}

function cacheKey(req, isPage) {
  const u = new URL(req.url);
  u.hash = '';
  if (!isPage) u.search = '';
  return u.href;
}

function markOffline(res) {
  const h = new Headers(res.headers);
  h.set('X-4ever-Offline', '1');
  return res.blob().then((b) => new Response(b, { status: res.status, statusText: res.statusText, headers: h }));
}

function networkFirst(req, isPage) {
  const net = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'follow' });
  return fetch(net).then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(cacheKey(req, isPage), copy));
    }
    return isPage ? unredirect(res) : res;
  }).catch(() =>
    caches.match(req, { ignoreSearch: true })
      .then((hit) => (hit && !isPage ? markOffline(hit) : hit))
      .then((hit) => hit || (isPage ? caches.match('/musik.html') : null))
      .then((hit) => hit || new Response('offline', { status: 503, headers: { 'Content-Type': 'text/plain' } }))
  );
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Hanya layani origin sendiri; stream musik & Worker biar lewat jaringan.
  if (url.origin !== self.location.origin) return;
  const isPage = req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname === '/';
  if (isPage || url.pathname.endsWith('.json')) {
    e.respondWith(networkFirst(req, isPage));
    return;
  }
  // Aset lain (ikon, manifest, hls.min.js): cache dulu, perbarui di belakang.
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      });
      if (hit) { net.catch(() => {}); return hit; }
      return net;
    })
  );
});
