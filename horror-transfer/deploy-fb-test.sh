#!/bin/bash
# Deploy + start FB horror livestream test (1 jam, playlist 3 video di-loop).
# JALANKAN DI KONSOL WEB ALTARE (root shell VPS Helsinki).
# Pemakaian:  bash deploy-fb-test.sh 'rtmps://live-api-s.facebook.com:443/rtmp/<KEY_FB>'
#   Argumen $1 = URL RTMP Facebook LENGKAP (server + key). JANGAN taruh key di chat.
#   File-file transfer HARUS sudah di-upload ke repo di folder horror-transfer/
#   (12 chunk mp4 + horror-engine.tar.gz + md5-video.txt) SEBELUM script ini jalan.
# Konsol sandbox: TIDAK ADA curl/sudo — download pakai python3.
set -u
FB_RTMP="${1:-}"
if [ -z "$FB_RTMP" ]; then echo "PAKAI: bash deploy-fb-test.sh '<URL_RTMP_FB_LENGKAP>'"; exit 1; fi
BASE="https://raw.githubusercontent.com/noorpyz-star/4ever/main/horror-transfer"
cd /root || exit 1
mkdir -p horror-stream/{video,scripts,queue,logs,stories,transfer}
cd horror-stream || exit 1

# 1. Download semua file transfer pakai python3 (urllib).
python3 - "$BASE" <<'PYEOF'
import sys, urllib.request, os
base = sys.argv[1]
files = ["horror-engine.tar.gz", "md5-video.txt"]
for slug in ["kos-nomor-tujuh", "penjaga-malam-stasiun", "warung-kopi-tengah-malam"]:
    for i in range(4):
        files.append(f"{slug}.mp4.part0{i}")
for name in files:
    url = f"{base}/{name}"
    dest = os.path.join("transfer", name)
    print(f"download {name} ...", flush=True)
    urllib.request.urlretrieve(url, dest)
    print(f"  ok {os.path.getsize(dest)} byte", flush=True)
print("semua file ter-download", flush=True)
PYEOF
[ $? -ne 0 ] && { echo "DOWNLOAD GAGAL"; exit 1; }

# 2. Engine + rakit video + verifikasi md5.
tar xzf transfer/horror-engine.tar.gz
for slug in kos-nomor-tujuh penjaga-malam-stasiun warung-kopi-tengah-malam; do
  cat transfer/${slug}.mp4.part0* > video/${slug}.mp4
done
grep -v demo transfer/md5-video.txt > /tmp/md5-check.txt
md5sum -c /tmp/md5-check.txt || { echo "MD5 TIDAK COCOK — video corrupt, STOP"; exit 1; }
echo "md5 OK — 3 video utuh"

# 3. .env.stream (HANYA Facebook; YouTube/TikTok kosong).
printf 'FACEBOOK_RTMP=%s\nYOUTUBE_RTMP=\nTIKTOK_RTMP=\n' "$FB_RTMP" > .env.stream
chmod 600 .env.stream
echo "env ditulis (FACEBOOK_RTMP panjang ${#FB_RTMP} karakter)"

# 4. Cek ffmpeg + bangun playlist (harus 3 video).
ffmpeg -version 2>/dev/null | head -1
python3 scripts/playlist.py build || { echo "BUILD PLAYLIST GAGAL"; exit 1; }

# 5. Start stream SAJA (jangan horror-watch — tidak perlu auto-generate untuk tes 1 jam).
pm2 start ecosystem.config.js --only horror-stream
pm2 save
sleep 25
echo "=== pm2 ==="; pm2 list
echo "=== stream-out.log ==="; tail -40 logs/stream-out.log
echo "=== stream-err.log ==="; tail -5 logs/stream-err.log
echo "SELESAI — cek log di atas: harus ada 'tujuan aktif: Facebook' + baris progress ffmpeg (frame=... bitrate=...)."
