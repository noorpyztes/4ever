# Jirayut — bot WhatsApp (semua grup + chat pribadi)

Bot WhatsApp (Node.js + [Baileys](https://github.com/WhiskeySockets/Baileys), multi-device) yang jalan di nomor WhatsApp Business milik Afis. Bot menjawab di **semua grup** tempat akun bot berada (tiap pertanyaan, atau saat disebut `jirayut`) dan di **chat pribadi** (tiap pesan), pakai AI lewat ai-router (`https://ai-router.instayul01.workers.dev`, model default `gemini-3-flash`, tanpa API key). Kalau router gagal atau timeout, bot pindah ke Groq (`GROQ_API_KEY`, default `openai/gpt-oss-20b`). Kalau Groq juga gagal, timeout, atau kena limit (HTTP 429), bot pindah ke Coarena (`COARENA_API_KEY`, model default `gemini-3-8-flash`, `max_tokens` 2048, timeout 60 detik). Log mencatat provider yang menjawab (`AI dijawab oleh ai-router|groq|coarena`).

> Catatan model: `llama-3.1-8b-instant` sudah dimatikan Groq untuk tier gratis/developer sejak 16 Agustus 2026 ([deprecations](https://console.groq.com/docs/deprecations)), jadi default-nya diganti ke pengganti yang direkomendasikan Groq. Kalau akun kamu masih punya akses ke model itu, set `GROQ_MODEL=llama-3.1-8b-instant`.

## Fitur

- **Trigger AI di grup**: di semua grup tempat akun bot berada, setiap pesan yang berupa pertanyaan (ada tanda `?` di luar link, atau kata tanya seperti `apa`, `siapa`, `kapan`, `kenapa`, `gimana`, `berapa`) setiap pesan yang mengandung kata `jirayut` (huruf besar/kecil bebas), setiap pesan yang me-@mention akun bot, dan setiap pesan yang me-reply (swipe) salah satu pesan bot, apa pun isinya termasuk emoji saja, dibalas oleh AI sambil me-reply pesan itu. Reply ke pesan bot yang tidak punya teks (stiker atau media tanpa caption) dibalas satu kalimat statis acak, tanpa memanggil AI. Pesan grup lain tidak dibalas. Bot tidak terikat ke grup tertentu (tidak ada nama grup atau JID yang di-hardcode).
- **Chat pribadi (DM 1:1)**: setiap pesan teks yang masuk dibalas AI, tanpa perlu menyebut `jirayut`.
- **Command** (di semua grup dan chat pribadi/1:1):

  | Command | Isi |
  |---|---|
  | `!menu` / `!help` | Daftar semua command |
  | `!token` | Harga Token Muse AI (1B Rp4.000, 5B Rp18.500, 15B Rp54.500, 31B Rp80.000), beli via wa.me/6283895952782 |
  | `!promo` | Channel promo Shopee + 4ever.ai.id |
  | `!musik` | Musik gratis di https://4ever.ai.id/musik.html |
  | `!kuota` | Pemakaian AI bot hari ini (jumlah request; token hanya kalau API mengembalikannya) |
  | `!poll tanya \| opsi1 \| opsi2` | Bikin polling WhatsApp asli (2-12 opsi) |
  | `!kemarin` | Ringkasan obrolan kemarin di grup ini |
  | `!cari <kata>` | Cari kata di arsip ringkasan harian grup ini (30 hari) |
  | `!briefing on/off/jam <0-23>/status` | Briefing pagi: jadwal sholat Tegal tiap pagi (default 07:00 WIB), bisa dimatikan per grup |

- **Perintah `/` (canned)**: `/harga` (harga Token Muse AI), `/promo`, `/musik`, `/jam` (jam sekarang WIB), `/tanggal` (tanggal hari ini WIB), `/sapa` (sapa pakai nama WA pengirim). Perintah `!` yang sudah ada tetap jalan.
- **Voice note**: kirim VN — bot download, transkrip pakai Groq Whisper (`whisper-large-v3-turbo`), lalu jawab transkripnya seperti pesan teks biasa. Kalau `ELEVENLABS_API_KEY` di-set, jawaban dibalas pakai suara (ElevenLabs TTS, `eleven_multilingual_v2`, suara premade Jessica — cewe imut, perintah Afis 25 Nov 18:07); kalau key tidak ada atau ElevenLabs error, jatuh ke **Supertonic 3 TTS lokal** (gratis, tanpa key, SUARA BAHASA INDONESIA, model ONNX ~400MB di-download sekali ke `supertonic-cache/`, render via Python SDK, voice `F1` cewek biar sejalan sama Jessica); kalau Supertonic gagal/lambat, jatuh ke **Kokoro TTS lokal** (gratis, tanpa key, model ONNX `Kokoro-82M` q8 ~89MB di-download sekali ke `kokoro-cache/`); kalau Kokoro gagal/lambat, jatuh ke **gTTS** (Google Translate TTS, gratis, tanpa key, dikonversi ke Opus/OGG pakai ffmpeg) — endpoint gTTS tidak resmi, jadi kalau Google memblokir/rate-limit, bot jatuh ke balasan teks biasa. Kokoro TIDAK punya voice Bahasa Indonesia (semua voice en-us/en-gb, default `af_heart` cewek biar sejalan sama Jessica di ElevenLabs) dan LAMBAT di CPU kecil (~5 detik render per 1 detik audio di VM ini; timeout 90 detik, satu render dalam satu waktu — kalau kelamaan langsung ke gTTS). `KOKORO_ENABLED=0` mematikan Kokoro, `SUPERTONIC_ENABLED=0` mematikan Supertonic. Bales suara HANYA kalau user kirim VN. DM selalu dijawab; di grup VN hanya dijawab kalau reply/mention ke bot.
- **Ingatan per user**: `inget ya ...`, `nama gw ...`, `gw suka ...`, `gw hobi ...`, `gw dari ...` disimpan per pengirim di file JSON (`user-facts.json`, tahan restart, di `.gitignore`) dan dipakai sebagai konteks jawaban AI. Hapus: `lupain ...` / `lupa <hal>` — hapus fakta selalu minta konfirmasi dulu (`Yakin mau hapus ...?` balas `ya`/`batal`, sekali pakai, basi 5 menit). Data sensitif (password, OTP/kode, nomor rekening, alamat lengkap, KTP/NIK, nomor HP, email) **ditolak disimpan**.
- **Riwayat lebih panjang + ringkas obrolan**: AI menerima 50 pesan terakhir per chat sebagai konteks. `ringkasin` / `rangkum` / `ringkas obrolan` / `catch up` / `tadi ngomongin apa` → ringkasan poin penting dari 50 pesan terakhir; grup sepi (<5 pesan) dijawab jujur tidak ada yang perlu diringkas.
- **Ringkas link**: kirim link artikel (bukan link video download) → bot fetch halamannya, buang script/nav/footer, lalu ringkas pakai AI. Kalau fetch gagal, bot bilang jujur.
- **Cek fakta / anti-hoax**: `cek fakta ...`, `bener ga sih ...`, `hoax ga`, `cek ini` (+ klaim dari pesan yang di-quote) → pencarian web + AI, verdict `✅ BENAR` / `❌ HOAX` / `⚠️ BELUM TERVERIFIKASI` + alasan singkat + sumber. Kalau tidak bisa diverifikasi, jawab jujur "belum bisa dipastikan".
- **Jadwal sholat + kurs**: `jadwal sholat`, `maghrib jam berapa`, `adzan ...` → jadwal sholat dari Aladhan (default Tegal, kota lain bisa disebut); `kurs`, `100 dollar berapa rupiah`, `1 usd` → kurs dari Frankfurter (gratis, tanpa key).
- **Bikin stiker**: kirim gambar + `jadiin stiker` / `stikerin` → webp 512x512 pakai ffmpeg, dikirim sebagai stiker. Gambar di atas 8MB ditolak.
- **Kuis grup**: `kuis` / `mulai kuis` mulai soal (bank 18 soal tetap), jawaban benar +10 poin, `skor kuis` lihat papan skor, `stop kuis` berhenti, `reset skor` hapus skor (minta konfirmasi dulu). Skor per chat di file JSON.
- **Pengingat**: `ingetin gw 5 menit lagi ...`, `ingetin gw jam 7 ...`, `ingetin gw besok jam 7 ...`, `ingetin gw jam 7:30 ...` — "jam H" dihitung dalam WIB (bukan zona waktu server). Disimpan di file JSON, dicek tiap menit, dikirim sekali saat waktunya tiba. Hapus: `hapus pengingat` (minta konfirmasi dulu).
- **Flow kenalan**: `kenalan yuk` / `isi data diri` → bot tanya nama → kota → hobi satu-satu, lalu simpan sebagai fakta user dan konfirmasi ringkas. `batal` keluar kapan saja. Jawaban terlalu pendek ditanya ulang dengan gaul, tidak crash.
- **Identitas bot**: `siapa lu`, `lu siapa`, `kamu siapa`, `siapa jirayut`, `who are you`, dll → bot jawab `gw jirayut, bot-nya Afis` + kirim foto `assets/jirayut.jpg` (foto ini ikut ke-upload ke GitHub, **bukan** di `.gitignore`).
- **Agregasi pesan beruntun**: pesan teks yang datang beruntun dari pengirim yang sama ditunggu 1,5 detik setelah pesan terakhir, lalu digabung jadi satu teks dan dijawab SEKALI saja (balasan di-tag `@nomor` pengirim). Pengirim berbeda tidak pernah dicampur; command (`!`/`/`), link download, media, stiker, voice note, jawaban kuis/flow, dan konfirmasi `ya` tidak diagregasi — langsung diproses. Voice note yang masuk di tengah burst: batch yang menunggu diproses dulu, lalu VN diproses sendiri.
- **Briefing pagi**: tiap pagi jam 07:00 WIB (bisa diubah per grup) bot kirim jadwal sholat Tegal dengan candaan meme-style per waktu (lucu soal bangunnya, sopan soal ibadahnya) — **tanpa cuaca, tanpa kurs/BNB**. Sekali sehari per grup; `!briefing off` mematikan.
- **Jurnal harian**: tiap malam 23:00 WIB bot menulis ringkasan harian per grup (hanya ringkasan + topik, bukan isi chat mentah); arsip 30 hari; `!kemarin` dan `!cari` hanya membaca arsip grup yang sama.
- **RAG lokal (kecil)**: pertanyaan soal harga Token Muse AI dan info bot dijawab dari data (pencocokan kata, tanpa embedding), bukan dari ingatan model. Pertanyaan di luar basis tidak dijawab dari RAG.
- **Tombol quick-reply**: balasan `!menu` disertai tombol `Harga token` / `Promo` / `Musik`, balasan `!token` disertai tombol `Menu` / `Promo` (maks 3 tombol). Tap tombol kembali sebagai perintah (`!token`, dll). Baileys 7 tidak mendukung tombol lewat `sendMessage`, jadi dikirim lewat `generateWAMessageFromContent` + `relayMessage`; kalau relay gagal/tidak ada, jatuh ke teks biasa. **Render tombol tidak dijamin di semua klien WA (terutama iOS lama; akun bisnis dibatasi)** — perintahnya tetap bisa diketik manual.
- **PII guard**: nomor HP, email, OTP/kode, password, nomor kartu (cek Luhn), IBAN, dan KTP di-redact satu arah (`[NO_HP]`, `[EMAIL]`, `[OTP]`, `[PASSWORD]`, `[KARTU]`, `[IBAN]`, `[KTP]`) sebelum dikirim ke AI mana pun, ke mesin pencari, atau ke log. Regex murni, tanpa service eksternal. Teks biasa tidak berubah: harga (Rp25.000), hitungan (25000*3), tanggal, tahun, skor.
- **Safe-degrade + reaksi**: setiap pemanggilan tool dibungkus try/catch — kalau gagal, bot jawab jujur ("gagal cek ...") dan mencatat error di log, tidak pernah mengarang jawaban. Bot memberi reaksi 👍 ke pesan yang sedang diproses lama (download, vision, ringkas) supaya pengirim tahu pesannya dibaca.

- **Minta video (bahasa natural)**: kirim pesan yang menyebut `yut`/`jirayut` dan frasa `bikin video` / `bikinin video` / `bikinkan video` / `buat video` / `buatin video` / `buatkan video`. Kata-kata sesudah frasa itu jadi topiknya.
  - Contoh: `yut bikinin video pemerintah` (topik "pemerintah"), `jirayut buatin video kucing main bola` (topik "kucing main bola").
  - Kata pengisi seperti "dong", "ya", "tentang", atau "soal" dibuang dari topik.
  - Pertanyaan cara bikin video (`jirayut gimana cara bikin video di CapCut?`) dan kalimat seperti `jangan bikin video`, `udah bikin video`, atau `siapa yang bikin video` tidak dianggap permintaan; pesan itu dijawab AI seperti biasa.
  - Kalau tidak ada topik (`yut bikinin video`), bot cuma balas "Videonya tentang apa?" dan tidak merender.
  - Permintaan video dicek sebelum jawab-AI biasa, jadi pesan seperti itu langsung dirender, tidak dijawab dengan teks. Kata `yut` saja hanya dipakai untuk minta video; jawab-AI di grup tetap butuh pertanyaan atau kata `jirayut`.
  - Bot langsung membalas "Lagi dibikin, tunggu ya ⏳", lalu mengerjakan videonya di background.
  - Videonya dibuat dalam dua langkah. Pertama, satu gambar dibuat dari topik itu lewat [Pollinations](https://image.pollinations.ai) (gratis, tanpa API key). Lalu gambar itu dirender dengan ffmpeg jadi video vertikal 720x1280 (9:16), 30fps, H.264 tanpa audio, dengan efek zoom/pan halus (Ken Burns), di bawah 10MB.
  - Video dikirim ke chat yang sama dengan caption pendek, lalu file sementaranya dihapus.
  - Kalau `GROQ_API_KEY` di-set, topiknya diterjemahkan dulu ke prompt bahasa Inggris supaya gambarnya lebih sesuai (Pollinations kurang paham bahasa Indonesia). Kalau Groq gagal, topik aslinya yang dipakai.
  - Antrean: hanya 1 video dirender dalam satu waktu, sisanya menunggu (maksimal 10 di antrean).
  - Pollinations gratis membatasi 1 gambar per 45 detik per IP. Bot otomatis memberi jeda dan retry, jadi tiap video di antrean butuh sekitar 1 menit. Kalau mau tanpa jeda, set `POLLINATIONS_TOKEN` (opsional, dari https://enter.pollinations.ai).
  - Batas: 1 video per orang per 10 menit dan topik maksimal 200 karakter. Kalau gagal, jatah 10 menitnya dikembalikan.
- **Download video dari link**: kirim link TikTok, Facebook (reel/video/`fb.watch`), Instagram Reels, atau YouTube Shorts. Di DM selalu diproses; di grup hanya kalau bot di-mention atau link dikirim sebagai reply ke pesan bot.
  - Bot membalas "Lagi di-download, tunggu ya ⏳", lalu mengirim file videonya ke chat yang sama.
  - TikTok lewat API publik tikwm.com (tanpa watermark), cadangannya yt-dlp. Platform lain lewat yt-dlp (+ ffmpeg untuk menggabung video dan audio). Tanpa API key, tanpa login/cookies.
  - Video yang butuh login (akun private, dibatasi umur, Instagram yang menolak akses tanpa login) tidak bisa di-download; bot bilang jujur dan tidak mengirim link.
  - File hasil download tidak dikirim apa adanya: selalu di-encode ulang dengan ffmpeg ke H.264 + AAC dengan `-movflags +faststart`, lalu dicek dengan ffprobe. Codec file asli dan hasilnya dicatat di log (`ffprobe asli: …`, `ffprobe hasil: …`). Kalau encode ulang gagal atau hasilnya tidak lolos, bot bilang gagal dan tidak mengirim file.
  - Batas 64MB. Kalau lebih besar, bot mengirim link download langsungnya (kalau ada) dan bilang videonya kegedean.
  - Batas: 1 download per orang per 2 menit, 1 download dalam satu waktu (maksimal 5 di antrean). Kalau gagal, jatahnya dikembalikan.
  - Hanya link yang dikirim user yang di-download, satu video per pesan; file dihapus dari server setelah terkirim.
- **Minta gambar buatan AI**: sama seperti video, tapi dengan kata `foto` / `poto` / `gambar` (`yut bikinin foto kucing main bola`, `jirayut buatin gambar pantai waktu senja`). Bot mengirim satu gambar 720x1280 dari Pollinations, tanpa ffmpeg. Foto memakai antrean yang sama dengan video; batasnya 1 foto per orang per menit.
- **Minta foto tokoh (foto asli, bukan buatan AI)**: `foto <nama>`, `kirim foto <nama>`, `kirim gambar <nama>`, `gambar <nama>` (nama maksimal 5 kata). Di chat pribadi langsung jalan; di grup perlu kata kerja minta (`kirim foto ...`), kata `jirayut`, @mention, reply ke pesan bot, atau bentuk pertanyaan.
- **Lihat foto (vision)**: kirim foto + caption pertanyaan (`ini apa`, `baca ini`, `rate dong`, `menurut lu gimana`) — bot download fotonya, kirim ke Coarena Gemini (`VISION_MODEL`, `gemini-3-8-flash`), lalu jawab dari isi foto. `rate`/`nilai`/`cakep ga` dijawab skor 1-10 + komentar singkat. Foto tanpa caption di DM dideskripsikan; di grup foto tanpa caption diabaikan kecuali di-reply/mention ke bot. Foto di atas 8MB ditolak. Kalau Coarena gagal atau kuncinya belum di-set, bot bilang jujur tidak bisa baca fotonya. Foto user hanya dikirim ke Coarena, tidak ke router/Groq.
- **Balas stiker**: kirim stiker apa pun — bot balas satu kalimat gaul acak, tanpa perlu stikernya di-reply dulu. Antrean balasan yang sama tetap berlaku (jeda 2 detik per pengirim).
- **Kalkulator**: pesan yang isinya hitungan saja (`7x8`, `berapa 25000*3`, `20% dari 150000`, `(2+3) x 4 = ?`, `1,5 juta x 20%`, `100 dibagi 8`) dihitung oleh kode (`src/calc.js`), bukan AI, lalu dijawab hasil + langkahnya. Yang dikenali: angka (titik ribuan / koma desimal, `rb`/`ribu`/`jt`/`juta`/`miliar`), `+ - * / x : ^ %`, kurung, dan kata `kali`/`bagi`/`tambah`/`kurang`/`pangkat`/`persen`/`dari`. Tidak ada `eval`; pesan yang memuat kata lain tetap dijawab AI. Syarat dibalasnya sama seperti jawaban AI (DM, atau di grup saat disapa/berupa pertanyaan). `12:30`, `24/7`, `10/10`, dan tanggal tidak dihitung kecuali diminta (`berapa 10/10`).
- **Cuaca realtime**: pertanyaan cuaca (`hujan`, `cuaca`, `mendung`, `gerimis`, `badai`, juga `panas`/`angin` kalau ada tempat atau kata waktu) dijawab dari data live Open-Meteo (gratis, tanpa API key): hujan atau tidak + curah hujan mm, suhu, kelembapan, angin, jam pengukuran, plus prakiraan hari ini/besok/lusa. Tanpa nama tempat, yang dipakai Debong Tengah, Tegal (`WEATHER_DEFAULT_PLACE` di `src/config.js`). Kalau Open-Meteo gagal atau tempatnya tidak ketemu, bot pindah ke pencarian web; kalau itu juga gagal, bot bilang jujur tidak bisa cek.
- **Info terkini dari internet**: pesan yang menanyakan harga, kurs, cuaca, skor, berita, atau memuat kata waktu (`sekarang`, `hari ini`, `terbaru`, `semalam`, ...) dicari dulu di web (Google News RSS + Bing, gratis, tanpa API key), lalu hasilnya (judul, cuplikan, tanggal, sumber) diberikan ke AI sebagai bahan jawaban. Kalau pencarian gagal untuk pertanyaan harga/kurs/cuaca/skor/berita, bot menjawab jujur tidak bisa mengecek dan tidak mengarang angka. Log: `cari-web: ...`.
  - Foto presiden (`foto presiden kita`) dan pesan apa pun yang menyebut foto + "prabowo" (`bisa kirim fotonya pak prabowo ga?`) selalu foto resmi Prabowo Subianto dari URL tetap di `src/config.js` (`PRESIDENT_PHOTO_URL`), bukan dari AI dan tanpa lewat Wikipedia. Pengecualian: `wakil`, `mantan`, `istri/anak/... prabowo`, dan pertanyaan tentang fotonya.
  - Tokoh lain dicari lewat Wikipedia REST Summary API (bahasa Inggris, lalu Indonesia), tanpa API key; gambarnya `originalimage` yang diperkecil ke lebar 960px. Hanya URL dari jawaban API di domain Wikimedia yang dipakai. Kalau judul persisnya tidak punya gambar, bot mencoba API pencarian Wikipedia (Indonesia, lalu Inggris) dan memakai hasil pertama yang punya gambar; caption menyebut judul artikelnya.
  - Log: `foto-tokoh: pesan="<teks penuh>" subjek="..." url-tetap|wikipedia`.
  - Gambar diunduh dulu lalu dikirim sebagai pesan gambar dengan caption, bukan link. Kalau tidak ada gambar, bot bilang terus terang dan memberi link artikelnya kalau ada.
  - Memakai batas yang sama dengan balasan AI (antre per pengirim: jeda 2 detik, di grup maupun chat pribadi).

- **Nama penanya**: AI menyapa penanya dengan nama WhatsApp-nya. Kalau pengirim tidak punya nama WhatsApp, tiap balasan teks (AI, command, pesan tunggu/error video dan foto) diawali tag `@nomor` ke pengirim.
- **Pesan sementara**: kalau pesan masuk membawa timer pesan sementara, semua balasan bot (teks, gambar, video) dikirim dengan timer yang sama.
- **"Menunggu pesan ini"**: bot menyimpan 1000 pesan terakhir yang dikirimnya (3 hari) di `AUTH_DIR/sent-messages.json` dan mengirim ulang saat HP penerima meminta kunci lagi, juga setelah bot di-restart; log mencatat `retry-decrypt dilayani untuk <nomor> <id pesan>`. Baileys 7 juga membangun ulang sesi enkripsi yang rusak secara otomatis.
- **Satu bot per folder sesi**: bot menolak start kalau proses bot lain masih memakai `AUTH_DIR` yang sama (file `bot.lock`). Dua proses di satu sesi saling menimpa kunci enkripsi dan itu salah satu penyebab "Menunggu pesan ini". Matikan bot dengan Ctrl+C atau `kill <pid>` (bukan `kill -9`) supaya sesi tersimpan rapi.
- Status WhatsApp, daftar siaran (broadcast), dan saluran (channel) tidak pernah dibalas.
- **Keamanan**:
  - Pesan dari bot sendiri dan dari nomor bot diabaikan.
  - Balasan AI tidak dibuang karena jeda, melainkan diantrekan per pengirim dan dikirim berurutan: jeda 2 detik, di grup (`AI_COOLDOWN_MS`) maupun chat pribadi (`DM_COOLDOWN_MS`). Pesan yang antre dicatat di log sebagai `antre-grup` / `antre-dm`.
  - Pesan baru dibuang (dan dicatat sebagai `rate-limit`) hanya kalau harus menunggu lebih dari 60 detik (`REPLY_MAX_WAIT_MS`), supaya spam tidak menumpuk tanpa batas.
  - Bot hanya membalas pesan masuk, tidak pernah memulai chat sendiri.
  - Pesan yang umurnya lebih dari 5 menit diabaikan, jadi tidak ada spam pesan lama saat bot baru nyala.
  - Kalau koneksi putus, bot reconnect otomatis.
  - Setiap balasan dicatat di log: waktu, pengirim, trigger, dan 80 karakter pertama balasan.
- Kalau `GROQ_API_KEY` belum di-set, bot membalas bahwa bot belum dikonfigurasi.

## Kebutuhan

- Ubuntu 24.04 (atau OS lain) dengan **Node.js 20+**
- **ffmpeg** untuk fitur video: `sudo apt update && sudo apt install -y ffmpeg`
- **yt-dlp** untuk download video dari link (Facebook, Instagram, YouTube Shorts, cadangan TikTok): `sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp && sudo chmod a+rx /usr/local/bin/yt-dlp` (butuh `python3`). Tanpa yt-dlp hanya TikTok yang jalan.
- HP dengan WhatsApp (akun mana pun) untuk scan QR — bot tertaut ke akun yang scan
- API key Groq gratis dari https://console.groq.com/keys
- Opsional: API key Coarena (https://coarena.ai) untuk cadangan kalau Groq gagal

## Install

```bash
cd wa-group-bot
npm install
```

## Set GROQ_API_KEY di VPS

API key **jangan** ditulis di kode dan jangan di-commit. Pilih salah satu cara:

**Opsi A — file `.env`** (sudah ada di `.gitignore`):

```bash
cp .env.example .env
nano .env          # isi: GROQ_API_KEY=gsk_xxx...
chmod 600 .env
```

**Opsi B — environment variable** (misalnya kalau pakai pm2):

```bash
export GROQ_API_KEY='gsk_xxx...'
pm2 start index.js --name jirayut --update-env
```

Cara cek key sudah terbaca tanpa menampilkan isinya: `node -e "require('dotenv').config(); console.log(!!process.env.GROQ_API_KEY)"` harus mencetak `true`.

## Link ke WhatsApp (sekali saja)

Login lewat **scan QR** (bot tertaut ke akun yang men-scan), atau **kode pairing** dengan nomor yang **diketik sendiri di konsol** seperti WhatsApp Web (lihat di bawah). Tidak ada nomor yang dicantumkan di kode/`.env`.

1. Jalankan bot (QR dicetak ke stdout, jadi juga masuk ke file log kalau output diarahkan ke sana):
   ```bash
   node index.js                  # atau di VPS (bisa ketik nomor + log ke bot.log):
   touch bot.log && chmod 600 bot.log
   tmux new -d -s bot 'umask 077; node index.js 2>&1 | tee -a bot.log'
   ```
   `tmux attach -t bot` untuk ketik nomor (keluar tanpa mematikan bot: `Ctrl+B` lalu `D`). Dengan `nohup`/pm2 stdin tertutup: QR tetap jalan, tapi nomor tidak bisa diketik.
   QR di log = akses login: siapa pun yang bisa baca log bisa men-scan QR dan menautkan bot ke akunnya. Buat log dengan `umask 077` (seperti di atas) atau `chmod 600 bot.log`.
2. Log menampilkan `Scan QR ini dari HP: ...` diikuti QR. QR berganti tiap ~20 detik; bot otomatis mencetak QR baru, jadi selalu scan QR **terakhir** di log.
   QR digambar besar dengan karakter half-block (▀▄█): tiap modul 2 kolom x 1 baris (persegi di font terminal biasa) plus bingkai putih 4 modul, lebarnya ±130 kolom x 65 baris — perbesar/maximize jendela terminal supaya tidak terpotong/terbungkus. Kalau masih kelihatan ketarik (font konsol lebih tinggi), naikkan `QR_SCALE_X=3`; kalau terlalu lebar untuk layar, pakai `QR_SCALE_X=1 QR_SCALE_Y=1`.
   **QR sebagai gambar asli**: tiap QR baru juga disimpan ke `wa-group-bot/qr.png` (chmod 600) dan disajikan lewat HTTP di port `3000`. Log menampilkan `QR juga bisa dibuka di browser: http://IP-VPS:3000/<token>` — ganti `IP-VPS` dengan IP server, buka di browser (mis. Mac), lalu scan dari HP. Halaman memperbarui gambar tiap 5 detik dan refresh penuh tiap 20 detik; setelah tertaut gambarnya hilang. `<token>` acak baru tiap bot start dan **rahasia** (siapa pun yang punya link bisa menautkan bot); path lain / token salah = 404. Kalau port 3000 tidak terbuka dari luar (`sudo ufw allow 3000/tcp`, atau firewall provider), pakai tunnel SSH dari Mac: `ssh -L 3000:localhost:3000 root@IP-VPS` lalu buka `http://localhost:3000/<token>`.
3. Di HP buka WhatsApp → titik tiga / **Setelan** → **Perangkat tertaut** (Linked devices) → **Tautkan perangkat** → scan QR.
4. Tunggu sampai muncul log `Scan QR berhasil, perangkat tertaut.` dan `Terhubung sebagai ...`. Sesi disimpan di folder `auth_info/`, jadi berikutnya tidak perlu link lagi.
5. Tekan `Ctrl+C`, lalu jalankan dengan pm2 (lihat di bawah).

> Bot tidak pernah meminta password atau kode OTP. Login hanya lewat scan QR / kode pairing yang **dibuat bot** dan diketik di HP pemilik — jangan pernah berikan kode dari SMS/WhatsApp ke siapa pun.
> Folder `auth_info/` berisi sesi login WhatsApp: jangan dibagikan dan jangan di-commit (sudah di `.gitignore`). Bot membuat folder ini dengan permission `700` dan file di dalamnya hanya bisa dibaca user yang menjalankan bot.

**Kode pairing (nomor diketik di konsol)**: selama belum tertaut, tiap koneksi baru log menampilkan `Masukkan nomor WhatsApp: ...`. Di `tmux attach -t bot` ketik nomor akun yang mau ditautkan (`62812...` atau `0812...`) lalu Enter. Bot membuka koneksi baru, minta kode untuk nomor itu, dan mencetak `KODE PAIRING: XXXX-XXXX` ke log **setelah WhatsApp menerima permintaannya**. Di HP nomor itu: **WhatsApp (Business)** → **Perangkat tertaut** → **Tautkan perangkat** → **Tautkan dengan nomor telepon** → ketik kodenya segera (berlaku selama koneksi itu hidup, ~2-3 menit).

- Nomor hanya dipegang di memori sampai permintaan terkirim; tidak disimpan ke kode/`.env`, dan di log hanya tampil tersamar (`6281******8901`). Kode yang tidak dipakai dibuang saat reconnect.
- Tanpa jadwal: kode bisa diminta kapan saja, minimal **2 menit** antar permintaan (lebih cepat = ditolak dengan pesan di log).
- Kalau WhatsApp menolak / membatasi, log menulis `[diag] INDIKASI RATE-LIMIT` dan kode tidak dicetak. Kalau HP bilang "Terlalu banyak upaya", tunggu beberapa jam.

**Kode pairing lewat web (tanpa konsol)**: halaman [4ever.ai.id/wa-pair.html](https://4ever.ai.id/wa-pair.html) → isi nomor + kunci akses → **Minta Kode** → kode tampil besar dengan hitung mundur. VPS tidak butuh port publik: selama belum tertaut, bot cek Worker `wa-pair` tiap 5 detik, minta kode untuk nomor dari halaman, lalu kirim kodenya balik (hanya kalau WhatsApp menerimanya). Aturan sama dengan konsol (jarak min 2 menit, satu permintaan dalam satu waktu) plus nomor yang sama maks 1x per 5 menit. Nomor dihapus dari KV begitu bot mengambilnya.

1. Worker (sekali): di `wa-group-bot/`, `npx wrangler kv namespace create PAIR_KV` → isi `id` di `pair-worker.wrangler.toml`; `npx wrangler secret put PAIR_KEY -c pair-worker.wrangler.toml` (kunci akses halaman: pakai kunci acak yang panjang, mis. `openssl rand -hex 12`; percobaan dibatasi 5 per menit per IP) dan `npx wrangler secret put BOT_SECRET -c pair-worker.wrangler.toml` (`openssl rand -hex 32`); `npx wrangler deploy -c pair-worker.wrangler.toml`.
2. Bot: di `.env` isi `WA_PAIR_URL=https://live.netplix.my.id/wa-pair` dan `WA_PAIR_SECRET=` (sama dengan `BOT_SECRET`), lalu restart. Log menulis `Pairing web aktif`.

> `PAIR_KEY` wajib: tanpa kunci, siapa pun bisa memasukkan nomornya sendiri dan menautkan bot ke akunnya. Bagikan kunci hanya ke pemilik bot.

Di **Perangkat tertaut** bot muncul sebagai **Chrome (Ubuntu)**. File `auth_info/pairing-schedule.json` lama dihapus otomatis saat start.

## Menjalankan

Langsung:

```bash
node index.js      # atau: npm start
```

Dengan pm2 (supaya jalan terus dan auto-restart):

```bash
sudo npm install -g pm2
pm2 start index.js --name jirayut
pm2 logs jirayut     # lihat log balasan
pm2 save
pm2 startup          # ikuti perintah yang dicetak supaya bot nyala lagi setelah VPS reboot
```

Kalau WhatsApp ter-logout (misalnya perangkat dihapus dari HP), bot akan berhenti dengan pesan log. Hapus folder sesi lalu scan ulang:

```bash
pm2 stop jirayut
rm -rf auth_info
node index.js      # scan QR lagi, lalu Ctrl+C
pm2 start jirayut
```

## Konfigurasi opsional

| Env var | Default | Fungsi |
|---|---|---|
| `GROQ_API_KEY` | — | Cadangan AI kalau ai-router gagal (disarankan tetap diisi) |
| `ELEVENLABS_API_KEY` | — | TTS untuk bales voice note (ElevenLabs, suara Jessica cewe imut); kosong = Supertonic lokal dulu, lalu Kokoro lokal, lalu gTTS gratis, kalau itu juga gagal bot jawab teks |
| `ELEVENLABS_VOICE_ID` | `cgSgspJ2msm6clMCkdW9` (Jessica) | Voice ElevenLabs untuk bales VN (premade; override per-deploy) |
| `SUPERTONIC_ENABLED` | `1` | `0` = matikan Supertonic 3 TTS lokal (langsung Kokoro kalau ElevenLabs tidak ada/gagal) |
| `SUPERTONIC_VOICE` | `F1` | Voice Supertonic 3 untuk bales VN (Bahasa Indonesia; preset `M1`-`M5` cowok, `F1`-`F5` cewek) |
| `SUPERTONIC_MODEL_DIR` | `<repo>/supertonic-cache` | Lokasi cache model Supertonic 3 (~400MB, git-ignored; di-download sekali saat deploy) |
| `SUPERTONIC_PYTHON` | — | Path Python dengan paket `supertonic` terinstall (default: `<repo>/.venv-supertonic/bin/python` kalau ada, kalau tidak `python3`) |
| `KOKORO_ENABLED` | `1` | `0` = matikan Kokoro TTS lokal (langsung gTTS kalau ElevenLabs + Supertonic tidak ada/gagal) |
| `KOKORO_VOICE` | `af_heart` | Voice Kokoro (semua en-us/en-gb, tidak ada voice id; `af_heart` cewek paling natural, `am_michael`/`am_fenrir` cowok en-us) |
| `KOKORO_CACHE_DIR` | `<repo>/kokoro-cache` | Lokasi cache model Kokoro (~89MB, git-ignored) |
| `AI_ROUTER_URL` | `https://ai-router.instayul01.workers.dev` | Backend AI utama; `off` = langsung Groq |
| `AI_ROUTER_MODEL` | `gemini-3-flash` | Model di router (`auto`, `gemini-3.1-pro`, `gpt-oss-120b`, ...) |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Model Groq yang dipakai |
| `COARENA_API_KEY` | — | Cadangan AI terakhir kalau Groq gagal/timeout/429 ([Coarena](https://coarena.ai), Bearer token). Kosong = peringatan sekali saat start, bot tetap jalan tanpa Coarena |
| `COARENA_MODEL` | `gemini-3-8-flash` | Model Coarena yang dipakai |
| `POLLINATIONS_TOKEN` | — | Opsional. Token Pollinations supaya pembuatan video tidak kena limit gratis 1 gambar/45 detik |
| `YT_DLP_PATH` | `yt-dlp` | Lokasi program yt-dlp untuk download video dari link |
| `AUTH_DIR` | `./auth_info` | Lokasi penyimpanan sesi WhatsApp |
| `QR_HTTP_PORT` | `3000` | Port halaman QR (gambar PNG); `0` = matikan |
| `QR_HTTP_HOST` | `0.0.0.0` | Alamat listen halaman QR; `127.0.0.1` = hanya lewat tunnel SSH |
| `QR_SCALE_X` / `QR_SCALE_Y` | `2` / `2` | Ukuran modul QR di log (1-4): lebar dalam kolom, tinggi dalam setengah baris |
| `WA_PAIR_URL` / `WA_PAIR_SECRET` | — | Pairing lewat web (Worker `wa-pair`); kosong = mati |
| `BAILEYS_LOG_LEVEL` | `silent` | Log internal Baileys (`info`, `debug`, ...) untuk debugging |

Kata trigger, persona, harga, dan link ada di `src/config.js` dan `src/logic.js`.

Persona: bahasa Jaksel campur Inggris ("gue/lu", "which is", "worth it"), jawaban pendek, dan kata tongkrongan ("plenger", "anjg", "tolol") hanya sebagai candaan saat penanya sendiri bercanda atau ngomong kasar duluan. Bot juga ketawa ala chat ("wkwkwk", "akwokwok", "ngakak", "anjay", "buset") sebagai bumbu, serta menangkap dan sesekali memakai sarkasme bercanda; ketawa, kata kasar, dan sarkasme tidak dipakai saat penanya serius, sedih, atau marah. Jawaban AI yang kaku ("Maaf, bisa dijelaskan lebih spesifik?", "Silakan", "saya tidak dapat") diminta ulang satu kali dengan gaya gaul; kalau tulis ulangnya gagal, jawaban pertama tetap dikirim.

## Test (tanpa login WhatsApp)

```bash
npm run check     # node --check semua file
npm test          # unit test logika trigger/command/rate-limit/AI (fetch di-mock)
npm run dry-run   # simulasi pesan masuk dan keputusan bot
```

## Struktur

```
index.js          koneksi Baileys, QR login, reconnect, shutdown rapi
src/bot.js        isi bot: routing pesan masuk, antrean balasan, satu jalur kirim
src/session.js    simpanan pesan terkirim (retry), penghitung retry, kunci satu-proses, opsi socket
src/ai.js         ai-router dulu, lalu Groq, lalu Coarena sebagai cadangan
src/pairing.js    helper login: kode pairing (nomor dari konsol), nama perangkat, bersihkan sesi setengah jadi, alasan putus
src/qr.js         render QR besar (half-block) untuk log
src/qrserver.js   halaman HTTP + qr.png untuk QR sebagai gambar asli
src/pairweb.js    polling Worker wa-pair untuk pairing lewat web
src/pair-worker.js  Cloudflare Worker wa-pair (deploy: pair-worker.wrangler.toml)
src/config.js     konstanta + persona (system prompt)
src/logic.js      logika murni: trigger, command, filter chat, rate limit, log
src/calc.js       kalkulator: tokenizer + parser angka/operator/kurung, tanpa eval
src/ai.js         panggilan chat completions Groq / Coarena
src/video.js      video: gambar Pollinations + render ffmpeg
src/download.js   download video dari link: tikwm (TikTok) + yt-dlp
src/queue.js      antrean job (1 per waktu)
src/store.js      JsonStore: simpan JSON atomik (temp + rename, mode 600), tahan restart
src/history.js    riwayat chat 50 pesan per chat (memori saja)
src/voice.js      voice note: transcribe Groq Whisper + TTS (ElevenLabs dulu, fallback gTTS)
src/gtts.js       gTTS (Google Translate TTS, gratis tanpa key) + konversi Opus/OGG via ffmpeg
src/kokoro.js     Kokoro TTS lokal gratis (ONNX q8, tanpa key) + konversi Opus/OGG via ffmpeg
src/memory.js     fakta per user (inget/lupain), tolak data sensitif + PII
src/link.js       ringkas link: fetch halaman -> teks -> ringkas AI
src/factcheck.js  cek fakta: pencarian web + AI (BENAR/HOAX/BELUM TERVERIFIKASI)
src/prayer.js     jadwal sholat (Aladhan) + kurs (Frankfurter)
src/sticker.js    gambar -> stiker webp 512x512 (ffmpeg)
src/quiz.js       kuis grup + skor JSON
src/reminder.js   pengingat (WIB) + cek tiap menit
src/flow.js       mesin flow minimal + flow kenalan (nama -> kota -> hobi)
src/confirm.js    konfirmasi sebelum aksi hapus/ubah (sekali pakai, basi 5 menit)
src/usage.js      laporan pemakaian AI (!kuota), 7 hari
src/knowledge.js  RAG lokal kecil (harga token + info bot, pencocokan kata)
src/journal.js    jurnal harian + arsip ringkasan 30 hari (!kemarin, !cari)
src/briefing.js   briefing pagi: jadwal sholat Tegal + candaan (sekali sehari per grup)
src/buttons.js    tombol quick-reply (maks 3) via generateWAMessageFromContent + relayMessage
src/burst.js      agregasi pesan beruntun (1,5 detik, per pengirim per chat)
src/pii.js        redact PII satu arah (regex murni, tanpa service eksternal)
assets/jirayut.jpg  foto identitas bot (dikirim saat ada yang tanya "siapa lu")
test/             unit test + dry-run
test/harness.js   harness bersama (sock + sent + asked tiruan) untuk tes bot-level
```

## Catatan

Baileys adalah library WhatsApp tidak resmi. Pakai dengan wajar (bot ini hanya membalas saat dipanggil dan dibatasi rate limit) supaya nomor tidak kena banned.
