#!/usr/bin/env python3
"""Render teks jadi WAV pakai Supertonic 3 (lokal, ONNX, tanpa cloud).

Dipakai bot WA lewat src/supertonic.js (child_process): satu proses = satu render.
Model (~400MB ONNX) harus SUDAH ada di --model-dir (di-download sekali saat deploy
lewat `python3 scripts/supertonic-tts.py --download --model-dir <dir>`); saat render
auto_download dimatikan supaya tidak ada download 400MB diam-diam di tengah balasan.

Penggunaan:
  # render (teks dibaca dari stdin, WAV ditulis ke --out):
  echo "halo bro" | python3 scripts/supertonic-tts.py \
      --model-dir supertonic-cache --voice M1 --lang id --out /tmp/out.wav
  # download model sekali (deploy):
  python3 scripts/supertonic-tts.py --download --model-dir supertonic-cache

Keluar 0 kalau sukses (satu baris JSON ke stdout: {"ok": true, "duration_s": ...}),
bukan 0 kalau gagal (pesan error ke stderr). Jangan print apa pun lain ke stdout.
"""
import argparse
import json
import sys


def parse_args():
    ap = argparse.ArgumentParser(description="Supertonic 3 TTS (lokal, Bahasa Indonesia)")
    ap.add_argument("--model-dir", required=True, help="Direktori model Supertonic 3")
    ap.add_argument("--voice", default="M1", help="Preset voice: M1-M5, F1-F5 (default M1)")
    ap.add_argument("--lang", default="id", help="Kode bahasa, default id (Indonesia)")
    ap.add_argument("--out", help="Path file WAV hasil render")
    ap.add_argument("--speed", type=float, default=1.05, help="Kecepatan bicara (default 1.05)")
    ap.add_argument("--download", action="store_true", help="Download model saja, lalu keluar")
    return ap.parse_args()


def main():
    args = parse_args()
    try:
        from supertonic import TTS
    except ImportError as exc:
        print(f"supertonic SDK tidak terinstall: {exc}", file=sys.stderr)
        return 1

    if args.download:
        # Download model ke model-dir (sekali saat deploy).
        tts = TTS(model_dir=args.model_dir, auto_download=True)
        print(json.dumps({"ok": True, "model_dir": str(tts.model_dir), "sample_rate": tts.sample_rate}))
        return 0

    if not args.out:
        print("--out wajib diisi saat render", file=sys.stderr)
        return 1
    text = sys.stdin.read().strip()
    if not text:
        print("teks kosong", file=sys.stderr)
        return 1

    # auto_download=False: model harus sudah ada; gagal cepat kalau belum di-download.
    tts = TTS(model_dir=args.model_dir, auto_download=False)
    try:
        style = tts.get_voice_style(voice_name=args.voice)
    except Exception:
        # Voice tidak dikenal: jatuh ke M1 (default) daripada gagal total.
        print(f"voice {args.voice} tidak dikenal, pakai M1", file=sys.stderr)
        style = tts.get_voice_style(voice_name="M1")
    wav, duration = tts.synthesize(text, voice_style=style, lang=args.lang, speed=args.speed)
    tts.save_audio(wav, args.out)
    # Durasi dari bentuk array wav (synthesize mengembalikan duration sebagai array
    # yang tidak bisa di-float langsung) — fallback: baca file WAV yang disimpan.
    import numpy as np
    try:
        dur_s = float(np.asarray(wav).reshape(-1).shape[0]) / float(getattr(tts, "sample_rate", 24000))
    except Exception:
        import wave as _wave
        with _wave.open(args.out, "rb") as _w:
            dur_s = _w.getnframes() / float(_w.getframerate())
    print(json.dumps({"ok": True, "duration_s": round(dur_s, 2), "out": args.out}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
