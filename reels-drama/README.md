# Reels Drama — "Kopi Pukul Tujuh"

Serial drama pendek 10 episode untuk Reels Facebook. Romansa sehari-hari, aman untuk Facebook (tanpa SARA, politik, kekerasan, atau adegan dewasa).

- **Format:** 10 episode × ±15 detik (2 shot × 8 detik), vertikal 9:16, cerita bersambung.
- **Gaya:** live-action fotorealistis, orang sungguhan, video gerak penuh. Bukan kartun, bukan 3D, bukan gambar diam yang digerakkan.
- **Bahasa:** narasi Bahasa Indonesia; prompt video Bahasa Inggris.
- **Suara:** voiceover ElevenLabs di setiap reel. Klip video dibuat tanpa dialog lisan (visual + suara ambient saja).

## Isi folder

| File | Isi |
|---|---|
| `naskah.md` | Judul, alur, arahan suara per episode, aksi, dan baris voiceover (VO) per shot |
| `prompt-video.md` | 20 prompt video siap salin (satu per shot) |
| `storyboard.md` | Tabel storyboard: lokasi, visual, kamera, voiceover |

## Sinopsis

Raka menjaga gerobak kopi kecil di samping stasiun. Laras, pegawai kontrak yang selalu mengejar kereta pukul tujuh, suatu pagi kekurangan uang kecil dan disuruh bayar besok. Dari utang dua ribu rupiah itu tumbuh kebiasaan, lalu perasaan, sampai tawaran kerja di Surabaya memaksa keduanya jujur.

| Ep | Judul | Inti cerita |
|---|---|---|
| 1 | Kopi Pertama | Laras buru-buru mengejar kereta pagi dan mampir ke gerobak kopi Raka. Uang kecilnya kurang; Raka menyuruhnya bayar besok saja. |
| 2 | Nama di Gelas | Laras menepati janji dan membayar utangnya. Raka menulis namanya di gelas untuk pertama kali. |
| 3 | Kursi Kosong | Sudah tiga hari Laras tidak muncul. Raka tetap menyiapkan kopinya setiap pukul tujuh. |
| 4 | Hujan Sore | Sore hari saat hujan, Laras akhirnya muncul dengan wajah lesu: kontrak kerjanya tidak diperpanjang. |
| 5 | Resep Rahasia | Raka mengajak Laras membantu di gerobak sambil mencari kerja. Percobaan latte art pertamanya gagal total. |
| 6 | Papan Tulis | Laras menggambar ulang papan menu gerobak. Paginya antrean pembeli jadi panjang. |
| 7 | Telepon dari Surabaya | Laras mendapat tawaran kerja desain di Surabaya. Raka mendengarnya tanpa sengaja. |
| 8 | Pura-pura Baik | Raka menyuruh Laras mengambil tawaran itu dan menyembunyikan perasaannya. Laras kecewa karena tidak ditahan. |
| 9 | Stasiun | Hari keberangkatan. Di stasiun Laras menemukan gelas bertulisan tangan Raka di tasnya, sementara Raka berlari mengejar. |
| 10 | Kopi Pukul Tujuh | Kereta berangkat dan Raka mengira ia terlambat. Ternyata Laras tidak naik. Mereka kembali ke gerobak, kali ini berdua. |

## Tokoh (deskripsi tetap, dipakai kata per kata di semua prompt)

**Raka (pria, 26)**

```text
RAKA, a 26-year-old Indonesian man with warm tan skin, an oval face, thick straight eyebrows, clean-shaven, short neat black hair parted on the side, slim build, wearing a dark navy long-sleeve shirt with sleeves rolled to the elbows, a brown canvas barista apron, and a black wristwatch on his left wrist
```

**Laras (wanita, 24)**

```text
LARAS, a 24-year-old Indonesian woman with light tan skin, a round face, a small mole under her right eye, straight shoulder-length black hair tucked behind her left ear, slender build, wearing a cream knit cardigan over a white blouse, a long sage-green pleated skirt, and a small brown leather sling bag
```

**Lokasi utama (gerobak kopi)**

```text
a small wooden coffee cart with a striped yellow awning, a silver espresso machine and a hanging chalkboard menu, parked on a tree-lined sidewalk beside a commuter train station in Jakarta
```

**Gaya visual (penutup tiap prompt)**

```text
Photorealistic live-action footage of real people, natural skin texture, cinematic 35mm look, shallow depth of field, natural lighting, realistic motion, vertical 9:16. No text overlays, no subtitles, no watermark, not animation, not 3D, not cartoon.
```

Pakaian kedua tokoh sengaja sama di semua episode walau ceritanya beberapa hari, supaya model video tidak mengubah penampilan mereka. Tambahan properti per adegan (celemek cadangan Laras, koper abu-abu) ditulis di prompt shot yang bersangkutan.

## Cara generate

1. Buka Google Flow, pilih model Veo 3.1, rasio 9:16, durasi 8 detik, audio aktif (untuk suara ambient).
2. Salin satu blok dari `prompt-video.md` apa adanya untuk tiap klip. Jangan ringkas deskripsi tokoh.
3. Supaya wajah lebih konsisten: simpan satu frame Raka dan satu frame Laras dari klip pertama yang bagus, lalu pakai sebagai gambar referensi ("ingredients") untuk klip berikutnya kalau fiturnya tersedia.
4. Gabungkan Shot 1 + Shot 2 tiap episode menjadi satu reel ±15 detik (potong 0,5 detik di awal/akhir kalau perlu).
5. Buat voiceover di ElevenLabs dari baris **VO** di `naskah.md`: satu file audio per shot, ikuti arahan suara episode itu (narator, tone, tempo). Pakai satu suara pria untuk Raka dan satu suara wanita untuk Laras di semua episode.
6. Tempel voiceover di atas klip, kecilkan suara ambient klip saat narator bicara.
7. Tambahkan subtitle Bahasa Indonesia saat edit, ambil dari baris VO. Prompt sengaja melarang teks di dalam video karena model sering salah mengeja.

## Catatan

- Suara akhir hanya dari ElevenLabs. Jangan pakai TTS lain atau suara bicara bawaan Veo untuk versi yang diunggah.
- Kalau Veo tetap membuat tokohnya berbicara, generate ulang atau matikan audio klip dan pakai ambient terpisah.
- Tulisan pada gelas dan papan tulis (nama "Laras", "jangan lupa pulang", nama gerobak) tidak diminta ke model; dibacakan lewat voiceover atau ditempel saat edit.
- Tiap baris VO dirancang muat dalam 8 detik, tapi durasinya belum diukur dengan suara ElevenLabs. Kalau kepanjangan, naikkan sedikit kecepatan bicara atau pendekkan kalimatnya.
- Prompt ini belum dicoba di Veo/Flow; hasil dan konsistensi wajah perlu dicek pada klip pertama.
