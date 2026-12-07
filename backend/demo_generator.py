"""
Built-in 6-Stem Acoustic Guitar Demo Song Generator.

Synthesizes a pleasant 32-second song (100 BPM, Key of G Major, 4/4 time) with
6 genuinely distinct stems (guitar, bass, drums, piano, vocals-pad, other)
so users can test the chord play-along grid, guitar fretboard diagrams,
6-stem mixer, speed control, capo/transpose, and A-B loop right away!
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import soundfile as sf

from audio_pipeline import STEM_NAMES, compute_waveform_peaks, encode_wav_to_mp3

# Chord progression: 16 bars @ 100 BPM (4 beats per bar = 64 beats = 38.4 seconds)
DEMO_BARS = [
    ("G", [196.00, 246.94, 293.66, 392.00, 493.88, 783.99], 98.00),
    ("D", [146.83, 220.00, 293.66, 369.99, 440.00, 587.33], 73.42),
    ("Em", [164.81, 246.94, 329.63, 392.00, 493.88, 659.25], 82.41),
    ("C", [130.81, 196.00, 261.63, 329.63, 392.00, 523.25], 65.41),
    ("G", [196.00, 246.94, 293.66, 392.00, 493.88, 783.99], 98.00),
    ("D", [146.83, 220.00, 293.66, 369.99, 440.00, 587.33], 73.42),
    ("C", [130.81, 196.00, 261.63, 329.63, 392.00, 523.25], 65.41),
    ("D", [146.83, 220.00, 293.66, 369.99, 440.00, 587.33], 73.42),
    ("Am", [110.00, 220.00, 261.63, 329.63, 440.00, 523.25], 110.00),
    ("Em", [164.81, 246.94, 329.63, 392.00, 493.88, 659.25], 82.41),
    ("C", [130.81, 196.00, 261.63, 329.63, 392.00, 523.25], 65.41),
    ("G", [196.00, 246.94, 293.66, 392.00, 493.88, 783.99], 98.00),
    ("Am", [110.00, 220.00, 261.63, 329.63, 440.00, 523.25], 110.00),
    ("C", [130.81, 196.00, 261.63, 329.63, 392.00, 523.25], 65.41),
    ("D", [146.83, 220.00, 293.66, 369.99, 440.00, 587.33], 73.42),
    ("G", [196.00, 246.94, 293.66, 392.00, 493.88, 783.99], 98.00),
]


def _karplus_strong_pluck(freq: float, n_samples: int, sr: int, decay: float = 0.9965) -> np.ndarray:
    """Fast vectorized-friendly Karplus-Strong plucked acoustic guitar string."""
    period = max(2, int(round(sr / freq)))
    rng = np.random.default_rng(int(freq * 100))
    buf = rng.uniform(-1.0, 1.0, period).astype(np.float64)
    # Warm up excitation by removing DC and harsh highs
    buf -= np.mean(buf)
    buf = 0.5 * (buf + np.roll(buf, 1))

    out = np.zeros(n_samples, dtype=np.float64)
    out[:period] = buf
    # Block-wise Karplus-Strong loop (very fast in numpy!)
    pos = period
    while pos < n_samples:
        step = min(period, n_samples - pos)
        prev = out[pos - period : pos - period + step]
        prev_shift = np.empty_like(prev)
        prev_shift[0] = out[pos - 1]
        prev_shift[1:] = prev[:-1]
        out[pos : pos + step] = decay * 0.5 * (prev + prev_shift)
        pos += step
    return out


def _add_at(target: np.ndarray, sig: np.ndarray, start_idx: int, gain: float = 1.0) -> None:
    if start_idx >= len(target) or start_idx < 0:
        return
    end_idx = min(len(target), start_idx + len(sig))
    target[start_idx:end_idx] += gain * sig[: end_idx - start_idx]


def generate_demo_song(song_id: str, song_dir: Path) -> Dict[str, Any]:
    """Generate 6-stem demo track with exact chord timeline and waveform."""
    sr = 44100
    bpm = 100.0
    beat_sec = 60.0 / bpm  # 0.6s
    beats_per_bar = 4
    total_beats = len(DEMO_BARS) * beats_per_bar
    duration = total_beats * beat_sec
    n_samples = int(round(duration * sr))

    guitar = np.zeros(n_samples, dtype=np.float64)
    bass = np.zeros(n_samples, dtype=np.float64)
    drums = np.zeros(n_samples, dtype=np.float64)
    piano = np.zeros(n_samples, dtype=np.float64)
    vocals = np.zeros(n_samples, dtype=np.float64)
    other = np.zeros(n_samples, dtype=np.float64)

    rng = np.random.default_rng(42)

    # Pre-build drum one-shots
    kick_len = int(0.18 * sr)
    tk = np.linspace(0, 0.18, kick_len, endpoint=False)
    kick_freq = 140.0 * np.exp(-tk * 28.0) + 46.0
    kick = np.sin(2 * np.pi * np.cumsum(kick_freq) / sr) * np.exp(-tk * 16.0)

    snare_len = int(0.14 * sr)
    ts = np.linspace(0, 0.14, snare_len, endpoint=False)
    snare = (
        0.55 * rng.uniform(-1, 1, snare_len) * np.exp(-ts * 26.0)
        + 0.45 * np.sin(2 * np.pi * 190.0 * ts) * np.exp(-ts * 22.0)
    )

    hat_len = int(0.05 * sr)
    th = np.linspace(0, 0.05, hat_len, endpoint=False)
    hat = rng.uniform(-1, 1, hat_len) * np.exp(-th * 75.0)
    # High-pass hi-hat simply
    hat = hat - np.roll(hat, 1)

    shaker_len = int(0.06 * sr)
    tsh = np.linspace(0, 0.06, shaker_len, endpoint=False)
    shaker = (rng.uniform(-1, 1, shaker_len) - np.roll(rng.uniform(-1, 1, shaker_len), 1)) * np.sin(np.pi * tsh / 0.06)

    # Vocal melody notes in G major pentatonic across bars (Hz)
    melody_notes = [
        [392.00, 440.00, 493.88, 587.33],
        [587.33, 523.25, 493.88, 440.00],
        [493.88, 440.00, 392.00, 329.63],
        [392.00, 440.00, 493.88, 440.00],
    ]

    beats_timeline: List[Dict[str, Any]] = []

    for bar_idx, (chord_name, chord_freqs, bass_freq) in enumerate(DEMO_BARS):
        bar_start_sec = bar_idx * beats_per_bar * beat_sec

        # Strumming pattern per bar (in beat offsets): D - D U - U D U
        strum_events = [
            (0.0, 0.85, False),
            (1.0, 0.65, False),
            (1.5, 0.48, True),
            (2.5, 0.50, True),
            (3.0, 0.72, False),
            (3.5, 0.48, True),
        ]
        for beat_off, vel, is_up in strum_events:
            ev_sec = bar_start_sec + beat_off * beat_sec
            freqs = list(reversed(chord_freqs[-4:])) if is_up else chord_freqs
            note_dur = int(min(1.1, beat_sec * 1.6) * sr)
            for s_idx, f in enumerate(freqs):
                pluck = _karplus_strong_pluck(f, note_dur, sr, decay=0.9955)
                delay = int((ev_sec + s_idx * 0.011) * sr)
                _add_at(guitar, pluck, delay, gain=vel * 0.14)

        # Warm electric piano pad on beat 1 and beat 3
        for beat_off in (0.0, 2.0):
            ev_idx = int((bar_start_sec + beat_off * beat_sec) * sr)
            p_len = int(beat_sec * 1.95 * sr)
            tp = np.linspace(0, p_len / sr, p_len, endpoint=False)
            env = np.minimum(1.0, tp / 0.02) * np.exp(-tp * 1.6)
            chord_sig = np.zeros(p_len, dtype=np.float64)
            for f in chord_freqs[:4]:
                chord_sig += np.sin(2 * np.pi * f * tp) + 0.25 * np.sin(2 * np.pi * 2 * f * tp)
            _add_at(piano, chord_sig * env, ev_idx, gain=0.11)

        # Bass groove on beats 1, 2.5, 3
        for beat_off, mult in ((0.0, 1.0), (1.5, 1.0), (2.0, 1.5), (3.0, 1.0)):
            ev_idx = int((bar_start_sec + beat_off * beat_sec) * sr)
            b_len = int(beat_sec * 0.85 * sr)
            tb = np.linspace(0, b_len / sr, b_len, endpoint=False)
            b_env = np.minimum(1.0, tb / 0.015) * np.exp(-tb * 3.2)
            f_b = bass_freq * mult
            b_sig = (
                0.75 * np.sin(2 * np.pi * f_b * tb)
                + 0.25 * np.sin(2 * np.pi * 2 * f_b * tb)
            ) * b_env
            _add_at(bass, b_sig, ev_idx, gain=0.38)

        # Drums + Shaker ("other") per beat
        mel_bar = melody_notes[bar_idx % len(melody_notes)]
        for b_in_bar in range(beats_per_bar):
            beat_index = bar_idx * beats_per_bar + b_in_bar
            t_start = beat_index * beat_sec
            t_end = (beat_index + 1) * beat_sec
            b_idx = int(t_start * sr)
            half_idx = int((t_start + 0.5 * beat_sec) * sr)

            if b_in_bar in (0, 2):
                _add_at(drums, kick, b_idx, gain=0.65)
            if b_in_bar in (1, 3):
                _add_at(drums, snare, b_idx, gain=0.45)
            _add_at(drums, hat, b_idx, gain=0.20)
            _add_at(drums, hat, half_idx, gain=0.14)

            # Shaker on off-beats in "other" stem
            _add_at(other, shaker, half_idx, gain=0.18)

            # Airy synth-vocal melody line
            vf = mel_bar[b_in_bar]
            v_len = int(beat_sec * 0.92 * sr)
            tv = np.linspace(0, v_len / sr, v_len, endpoint=False)
            vibrato = 1.0 + 0.006 * np.sin(2 * np.pi * 5.2 * tv)
            v_env = np.minimum(1.0, tv / 0.06) * np.minimum(1.0, (v_len / sr - tv) / 0.08)
            v_sig = (
                0.65 * np.sin(2 * np.pi * vf * vibrato * tv)
                + 0.22 * np.sin(2 * np.pi * 2 * vf * vibrato * tv)
                + 0.10 * np.sin(2 * np.pi * 3 * vf * tv)
            ) * v_env
            _add_at(vocals, v_sig, b_idx, gain=0.22)

            beats_timeline.append(
                {
                    "index": beat_index,
                    "bar": bar_idx + 1,
                    "beatInBar": b_in_bar + 1,
                    "start": round(t_start, 3),
                    "end": round(t_end, 3),
                    "chord": chord_name,
                    "confidence": 0.98,
                }
            )

    # Save stems & full mix
    song_dir.mkdir(parents=True, exist_ok=True)
    stems_dir = song_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)

    stem_arrays = {
        "vocals": vocals,
        "guitar": guitar,
        "bass": bass,
        "drums": drums,
        "piano": piano,
        "other": other,
    }

    master = sum(stem_arrays.values())
    peak = float(np.max(np.abs(master))) or 1.0
    scale = 0.88 / peak

    for name, arr in stem_arrays.items():
        stereo = np.stack([arr * scale, arr * scale], axis=1).astype(np.float32)
        wav_p = stems_dir / f"{name}.wav"
        mp3_p = stems_dir / f"{name}.mp3"
        sf.write(str(wav_p), stereo, sr, subtype="PCM_16")
        encode_wav_to_mp3(wav_p, mp3_p, bitrate="192k")
        wav_p.unlink(missing_ok=True)

    master_stereo = np.stack([master * scale, master * scale], axis=1).astype(np.float32)
    master_wav = song_dir / "master.wav"
    sf.write(str(master_wav), master_stereo, sr, subtype="PCM_16")
    encode_wav_to_mp3(master_wav, song_dir / "original.mp3", bitrate="192k")
    waveform = compute_waveform_peaks(master_wav, num_bars=600)
    master_wav.unlink(missing_ok=True)

    metadata: Dict[str, Any] = {
        "id": song_id,
        "title": "Acoustic Sunset Groove (Demo 6-Stem)",
        "originalFilename": "demo-acoustic-sunset.mp3",
        "createdAt": int(time.time()),
        "processingSeconds": 1.5,
        "stems": STEM_NAMES,
        "waveform": waveform,
        "bpm": bpm,
        "timeSignature": "4/4",
        "beatsPerBar": 4,
        "key": "G Major",
        "useFlats": False,
        "duration": round(duration, 3),
        "tuningCents": 0.0,
        "uniqueChords": ["Am", "C", "D", "Em", "G"],
        "beats": beats_timeline,
    }

    with open(song_dir / "song.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, ensure_ascii=False, indent=2)

    return metadata
