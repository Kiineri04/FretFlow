# FretFlow — Guitar Play-Along & 6-Stem AI Studio

Aplikasi web lokal untuk berlatih gitar ala **Chordify** dilengkapi pemisah 6 instrumen AI (**Demucs `htdemucs_6s`**) agar kamu bisa mengecilkan/mematikan gitar asli (*Guitar Minus-One*), vokal, drum, bass, piano, atau instrumen lainnya secara real-time.

## Fitur Utama
- **Play-Along Chord Grid ala Chordify**: Timeline kotak ketukan 4/4 yang otomatis tersorot & *auto-scroll* mengikuti lagu, klik kotak mana saja untuk melompat (*seek*), dan dukungan **Edit Chord Manual**.
- **Diagram Fretboard Gitar Interaktif**: Menampilkan posisi jari, fret awal, barre, senar terbuka/mute untuk **Chord Sekarang** dan **Chord Berikutnya**, plus tombol ganti variasi voicing (*Open / Barre*).
- **6-Stem Real-Time AI Mixer**: Pisahkan lagu MP3/WAV/FLAC/M4A menjadi **Vokal, Gitar, Bass, Drum, Piano, Lainnya** dengan slider volume 0–125%, Mute (`M`), Solo (`S`), VU meter real-time, dan preset cepat (*Guitar Minus-One*, *Tanpa Vokal*, *Drum + Bass*, *Fokus Gitar*).
- **Kontrol Latihan Gitar**:
  - **Speed / Tempo Control** (0.5x – 1.25x) dengan *pitch preservation* (nada tidak berubah!).
  - **A-B Loop** visual di waveform & timeline chord untuk mengulang bagian sulit.
  - **Capo (0–11) & Transpose (-6 s/d +6)** lengkap dengan rekomendasi **Auto Easy Capo**.
  - **Metronome Click** tersinkronisasi ketukan lagu.
  - **Lagu Demo 6-Stem Bawaan** untuk langsung mencoba tanpa perlu upload file dulu.

## Cara Menjalankan
Jalankan satu perintah di PowerShell:
```powershell
cd d:\Projects\fretflow
.\start.ps1
```
Lalu buka **http://localhost:3000** di browser.

## Pintasan Keyboard
- `Space` — Play / Pause
- `←` / `→` — Mundur / Maju 5 detik
- `G` — Mute / Unmute stem Gitar (Guitar Minus-One cepat)
- `A` / `B` / `L` — Set titik A, titik B, dan aktifkan A-B Loop
- `M` — Nyalakan / Matikan Metronome Click
