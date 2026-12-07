"""
Audio Processing Pipeline:
  1. FFmpeg normalization to 44.1kHz stereo WAV
  2. 6-Stem Separation using Meta AI Demucs (htdemucs_6s) with GPU/CUDA auto-detection
  3. MP3 encoding for fast browser streaming & low disk footprint
  4. Waveform peak generation for interactive canvas scrubbing
  5. Harmonic-stem beat tracking & chord recognition
"""

from __future__ import annotations

import json
import shutil
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import numpy as np
import soundfile as sf

from chord_engine import analyze_song_chords

STEM_NAMES = ["vocals", "guitar", "bass", "drums", "piano", "other"]

# Cached Demucs model instance so consecutive songs separate instantly without reload
_DEMUCS_MODEL = None
_DEMUCS_DEVICE = None


def find_ffmpeg() -> str:
    import os

    path = shutil.which("ffmpeg")
    if path:
        return path
    # Check common WinGet / Windows install paths
    candidates = [
        Path.home() / "AppData/Local/Microsoft/WinGet/Links/ffmpeg.exe",
        Path("C:/ffmpeg/bin/ffmpeg.exe"),
        Path("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
    ]
    winget_pkgs = Path.home() / "AppData/Local/Microsoft/WinGet/Packages"
    if winget_pkgs.exists():
        candidates.extend(winget_pkgs.glob("Gyan.FFmpeg*/**/bin/ffmpeg.exe"))

    for c in candidates:
        if c.exists():
            ffmpeg_dir = str(c.parent)
            if ffmpeg_dir not in os.environ.get("PATH", ""):
                os.environ["PATH"] = ffmpeg_dir + os.pathsep + os.environ.get("PATH", "")
            return str(c)
    raise RuntimeError(
        "FFmpeg tidak ditemukan di PATH. Pastikan FFmpeg sudah terpasang."
    )


def convert_to_wav(input_path: Path, output_wav: Path, sr: int = 44100) -> None:
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-ar",
        str(sr),
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        str(output_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg WAV conversion failed: {proc.stderr[-400:]}")


def convert_to_mono_wav(input_path: Path, output_wav: Path, sr: int = 22050) -> None:
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-ar",
        str(sr),
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        str(output_wav),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg mono WAV conversion failed: {proc.stderr[-400:]}")


def encode_wav_to_mp3(input_wav: Path, output_mp3: Path, bitrate: str = "192k") -> None:
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_wav),
        "-c:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        "-q:a",
        "2",
        str(output_mp3),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg MP3 encoding failed: {proc.stderr[-400:]}")


def encode_audio_to_mp3(input_path: Path, output_mp3: Path, bitrate: str = "128k") -> None:
    ffmpeg = find_ffmpeg()
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(input_path),
        "-c:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        "-compression_level",
        "5",
        str(output_mp3),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg direct MP3 encoding failed: {proc.stderr[-400:]}")


def compute_waveform_peaks_from_array(mono: np.ndarray, num_bars: int = 600) -> List[float]:
    """Compute normalized RMS/peak envelope directly from a 1D float array."""
    total = len(mono)
    if total == 0:
        return [0.0] * num_bars

    chunk_size = max(1, total // num_bars)
    trimmed = mono[: chunk_size * num_bars]
    chunks = trimmed.reshape(-1, chunk_size)
    peaks = np.max(np.abs(chunks), axis=1)

    max_peak = float(np.max(peaks)) if len(peaks) else 1.0
    if max_peak > 1e-6:
        peaks = peaks / max_peak

    return [round(float(p), 3) for p in peaks]


def compute_waveform_peaks(audio_wav_path: Path, num_bars: int = 600) -> List[float]:
    """Compute normalized RMS/peak envelope for UI waveform rendering."""
    data, _ = sf.read(str(audio_wav_path), dtype="float32")
    if data.ndim == 2:
        mono = np.mean(data, axis=1)
    else:
        mono = data
    return compute_waveform_peaks_from_array(mono, num_bars=num_bars)


def _get_demucs_model():
    global _DEMUCS_MODEL, _DEMUCS_DEVICE
    if _DEMUCS_MODEL is not None:
        return _DEMUCS_MODEL, _DEMUCS_DEVICE

    import torch
    from demucs.pretrained import get_model

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = get_model("htdemucs_6s")
    model.to(device)
    model.eval()
    _DEMUCS_MODEL = model
    _DEMUCS_DEVICE = device
    return model, device


def separate_six_stems(
    input_wav: Path,
    stems_dir: Path,
    on_progress: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Path]:
    """
    Separate a 44.1kHz stereo WAV into 6 stems using Demucs htdemucs_6s:
    drums, bass, other, vocals, guitar, piano.
    """
    import torch
    from demucs.apply import apply_model

    stems_dir.mkdir(parents=True, exist_ok=True)

    if on_progress:
        on_progress(15, "Memuat model AI Demucs 6-Stem (htdemucs_6s)...")

    model, device = _get_demucs_model()
    device_label = "GPU CUDA" if device == "cuda" else "CPU"

    if on_progress:
        on_progress(25, f"Memisahkan 6 instrumen di {device_label}...")

    wav_np, sr = sf.read(str(input_wav), dtype="float32")
    if wav_np.ndim == 1:
        wav_np = np.stack([wav_np, wav_np], axis=1)
    elif wav_np.shape[1] > 2:
        wav_np = wav_np[:, :2]

    # Resample if needed to match model.samplerate (44100)
    if sr != model.samplerate:
        import librosa
        ch0 = librosa.resample(wav_np[:, 0], orig_sr=sr, target_sr=model.samplerate)
        ch1 = librosa.resample(wav_np[:, 1], orig_sr=sr, target_sr=model.samplerate)
        wav_np = np.stack([ch0, ch1], axis=1)
        sr = model.samplerate

    # Shape: [batch=1, channels=2, samples]
    wav_tensor = torch.from_numpy(wav_np.T.copy()).unsqueeze(0)

    # Normalize audio as Demucs expects
    ref = wav_tensor.mean(dim=1, keepdim=True)
    ref_mean = ref.mean()
    ref_std = ref.std() + 1e-8
    wav_norm = (wav_tensor - ref_mean) / ref_std

    # Run Demucs with split=True so 6GB VRAM GPUs handle long songs cleanly
    with torch.no_grad():
        sources = apply_model(
            model,
            wav_norm.to(device),
            device=device,
            shifts=1,
            split=True,
            overlap=0.25,
            progress=False,
        )[0]  # Shape: [num_sources, channels=2, samples]

    sources = sources * ref_std + ref_mean
    sources_np = sources.cpu().numpy()

    if device == "cuda":
        torch.cuda.empty_cache()

    if on_progress:
        on_progress(68, "Mengonversi 6 stem ke MP3 berkualitas tinggi...")

    stem_wav_paths: Dict[str, Path] = {}
    stem_mp3_paths: Dict[str, Path] = {}

    for idx, stem_name in enumerate(model.sources):
        stem_audio = sources_np[idx].T  # [samples, 2]
        # Prevent clipping
        peak = float(np.max(np.abs(stem_audio)))
        if peak > 0.99:
            stem_audio = stem_audio / peak * 0.99

        wav_out = stems_dir / f"{stem_name}.wav"
        mp3_out = stems_dir / f"{stem_name}.mp3"
        sf.write(str(wav_out), stem_audio, sr, subtype="PCM_16")
        encode_wav_to_mp3(wav_out, mp3_out, bitrate="192k")
        stem_wav_paths[stem_name] = wav_out
        stem_mp3_paths[stem_name] = mp3_out

    return stem_wav_paths


def process_uploaded_song(
    song_id: str,
    title: str,
    original_filename: str,
    raw_upload_path: Path,
    song_dir: Path,
    on_progress: Optional[Callable[[int, str], None]] = None,
    extra_metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Full end-to-end processing pipeline for an uploaded song."""
    t0 = time.time()
    song_dir.mkdir(parents=True, exist_ok=True)
    stems_dir = song_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)

    # Step 1: Normalize to WAV & create playable original.mp3
    if on_progress:
        on_progress(5, "Menyiapkan audio & konversi format...")

    master_wav = song_dir / "master.wav"
    original_mp3 = song_dir / "original.mp3"
    convert_to_wav(raw_upload_path, master_wav, sr=44100)
    encode_wav_to_mp3(master_wav, original_mp3, bitrate="192k")

    # Step 2: Waveform peaks
    if on_progress:
        on_progress(12, "Menganalisis bentuk gelombang (waveform)...")
    waveform = compute_waveform_peaks(master_wav, num_bars=600)

    # Step 3: 6-Stem Separation (Demucs)
    stem_wav_paths = separate_six_stems(master_wav, stems_dir, on_progress=on_progress)

    # Step 4: Harmonic-Stem Beat & Chord Detection
    if on_progress:
        on_progress(82, "Mendeteksi ketukan (BPM), tangga nada, & progresi chord...")

    analysis = analyze_song_chords(
        original_audio_path=master_wav,
        stem_paths=stem_wav_paths,
        beats_per_bar=4,
        song_title=title,
        artist_hint=(extra_metadata or {}).get("channel", ""),
    )

    # Clean up large temporary WAV files (keep compact MP3s only!)
    if on_progress:
        on_progress(95, "Menyimpan proyek lagu...")

    for wav_p in list(stem_wav_paths.values()) + [master_wav]:
        try:
            if wav_p.exists():
                wav_p.unlink()
        except OSError:
            pass
    try:
        if raw_upload_path.exists():
            raw_upload_path.unlink()
    except OSError:
        pass

    elapsed = round(time.time() - t0, 1)

    metadata: Dict[str, Any] = {
        "id": song_id,
        "title": title,
        "originalFilename": original_filename,
        "createdAt": int(time.time()),
        "processingSeconds": elapsed,
        "mode": "stems",
        "hasStems": True,
        "stems": STEM_NAMES,
        "waveform": waveform,
        **analysis,
        **(extra_metadata or {}),
    }

    with open(song_dir / "song.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, ensure_ascii=False, indent=2)

    if on_progress:
        on_progress(100, f"Selesai diproses dalam {elapsed} detik!")

    return metadata


def process_fast_chord_only(
    song_id: str,
    title: str,
    raw_audio_path: Path,
    song_dir: Path,
    on_progress: Optional[Callable[[int, str], None]] = None,
    extra_metadata: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Fast Mode pipeline (~5-8s total):
    Encodes compact original.mp3 directly from raw_audio_path in parallel with
    22.05 kHz mono analysis + waveform computation so the user hits Play ASAP
    with exact 0.000 ms Web Audio sync.
    """
    t0 = time.time()
    song_dir.mkdir(parents=True, exist_ok=True)
    temp_wav = song_dir / "_fast_temp_22k.wav"
    original_mp3 = song_dir / "original.mp3"

    try:
        with ThreadPoolExecutor(max_workers=1) as mp3_pool:
            mp3_future = mp3_pool.submit(
                encode_audio_to_mp3, raw_audio_path, original_mp3, "128k"
            )
            try:
                if on_progress:
                    on_progress(20, "Menyiapkan audio 22kHz & mengompresi MP3 secara paralel...")
                convert_to_mono_wav(raw_audio_path, temp_wav, sr=22050)

                if on_progress:
                    on_progress(32, "Membuat waveform & memulai analisis chord...")
                mono_data, _ = sf.read(str(temp_wav), dtype="float32")
                if mono_data.ndim == 2:
                    mono_data = np.mean(mono_data, axis=1, dtype=np.float32)
                waveform = compute_waveform_peaks_from_array(mono_data, num_bars=600)

                analysis = analyze_song_chords(
                    original_audio_path=temp_wav,
                    stem_paths=None,
                    beats_per_bar=4,
                    song_title=title,
                    artist_hint=(extra_metadata or {}).get("channel", ""),
                    on_progress=on_progress,
                )
            finally:
                # Always wait for background MP3 ffmpeg before raw_audio_path can be unlinked!
                mp3_future.result()
    finally:
        # Remove temporary WAV & raw download; keep only compact original.mp3 (~3 MB)
        for p in (temp_wav, raw_audio_path):
            try:
                if p.exists():
                    p.unlink()
            except OSError:
                pass

    elapsed = round(time.time() - t0, 1)

    metadata: Dict[str, Any] = {
        "id": song_id,
        "title": title,
        "originalFilename": "original.mp3",
        "createdAt": int(time.time()),
        "processingSeconds": elapsed,
        "mode": "fast-audio",
        "hasStems": False,
        "hasOriginalAudio": True,
        "stems": [],
        "waveform": waveform,
        **analysis,
        **(extra_metadata or {}),
    }

    with open(song_dir / "song.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, ensure_ascii=False, indent=2)

    if on_progress:
        on_progress(100, f"Siap dimainkan dalam {elapsed} detik! (Sync 0 ms)")

    return metadata
