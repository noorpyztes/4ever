# upload-mp3 — Worker upload lagu MP3

Worker Cloudflare untuk halaman `upload-mp3.html`. Lagu yang di-upload otomatis muncul di section **Upload** di beranda `musik.html`.

| Hal | Nilai |
|---|---|
| Nama Worker | `upload-mp3` |
| R2 bucket | `musik-uploads` (binding `MUSIK`) |
| Secret | tidak ada (upload terbuka tanpa PIN) |
| Index lagu | `uploads-index.json` di bucket yang sama |
| CORS | hanya `https://4ever.ai.id` |
| Batas | 10 upload / menit per IP (binding `UPLOAD_LIMIT`), total maks 9 GB |

## Endpoint

- `POST /upload`: multipart `file` (.mp3, maks 15 MB), `title`, `artist`, `duration` (opsional). Hanya diterima dari origin `https://4ever.ai.id`.
- `GET /list` (alias `/upload-list`): array `[{title, artist, key, size, uploadedAt, duration?, url}]`, atau `[]` kalau kosong.
- `GET /file/<key>`: file MP3 (`audio/mpeg`). Mendukung `Range`, jadi lagu bisa di-seek.

## Langkah deploy (dijalankan admin)

```bash
cd upload-mp3
npx wrangler login
npx wrangler r2 bucket create musik-uploads
npx wrangler deploy                     # catat URL-nya, mis. https://upload-mp3.<akun>.workers.dev
```

Setelah deploy, isi URL Worker di 2 tempat ini, lalu commit:

1. `upload-mp3.html` → `UPLOAD_URL = 'https://upload-mp3.<akun>.workers.dev/upload'`
2. `musik.html` → `UPLOAD_LIST_URL = 'https://upload-mp3.<akun>.workers.dev/list'`

Selama `UPLOAD_LIST_URL` masih placeholder, halaman musik berjalan normal tanpa section Upload.

## Catatan keamanan

- Upload terbuka untuk siapa saja yang membuka `https://4ever.ai.id/upload-mp3.html`. Halaman itu tidak ditautkan dari mana pun dan diberi `noindex`, tapi tetap bisa dibuka lewat URL langsung.
- Lagu yang di-upload jadi publik: masuk section Upload di player dan bisa diputar semua pengunjung.
- Cek origin hanya menahan browser di situs lain, karena script bisa memalsukan header `Origin`. Penahan spam ada dua: batas 10 upload per menit per IP (binding `UPLOAD_LIMIT` di `wrangler.toml`, butuh Wrangler ≥ 4.36) dan total semua upload maks 9 GB (R2 gratis 10 GB). Batas per IP itu dihitung per lokasi Cloudflare, jadi sifatnya kira-kira.
- File dicek ekstensi `.mp3`, ukuran ≤ 15 MB, dan header MP3 (ID3 / frame sync).
- Menghapus lagu: hapus objeknya di R2, lalu hapus entrinya dari `uploads-index.json` (lewat dashboard R2). Pastikan JSON-nya tetap valid: selama index rusak, upload baru ditolak supaya daftar lama tidak tertimpa.
- Upload hanya lagu yang boleh disebarkan, karena file disajikan publik dari Worker.
