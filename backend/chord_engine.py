"""
Harmonic-stem Beat Tracking & Guitar Chord Recognition Engine.

Uses Demucs harmonic stems (guitar + piano + other + bass) to isolate pitched
instruments from drums/vocals, then performs:
  1. Beat tracking (using drums + full mix onset envelope)
  2. Tuning-aware CQT chromagram + low-octave bass chromagram
  3. Krumhansl-Schmuckler key detection for diatonic prior & enharmonic spelling
  4. Beat-synchronous Viterbi HMM decoding over Major, Minor, and Dom7 templates
"""

from __future__ import annotations

import json
import math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfiltfilt

from internet_chords import (
    fetch_internet_chords,
    find_best_easy_capo,
    is_easy_open_chord,
    parse_simple_chord,
    transpose_label,
)
from section_analyzer import SECTIONS_VERSION, detect_song_sections_v2

SHARP_NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_NOTES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]

# Keys that conventionally use flat accidentals
FLAT_MAJOR_KEYS = {5, 10, 3, 8, 1, 6}   # F, Bb, Eb, Ab, Db, Gb
FLAT_MINOR_KEYS = {2, 7, 0, 5, 10, 3}   # Dm, Gm, Cm, Fm, Bbm, Ebm

# Krumhansl-Kessler key profiles (C major / C minor)
KK_MAJOR = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=np.float64,
)
KK_MINOR = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=np.float64,
)


def _normalize(vec: np.ndarray) -> np.ndarray:
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 1e-8 else vec


def _build_chord_templates() -> Tuple[List[Tuple[int, str]], np.ndarray, np.ndarray, np.ndarray]:
    """
    Build chord templates:
      - 12 Major triads: (root, "")
      - 12 Minor triads: (root, "m")
      - 12 Dominant 7th: (root, "7")
      - 1 No-chord: (-1, "N")
    Returns: (labels, chroma_templates, bass_templates, quality_priors)
    """
    labels: List[Tuple[int, str]] = []
    chroma_templates: List[np.ndarray] = []
    bass_templates: List[np.ndarray] = []
    priors: List[float] = []

    # Major triads (with subtle out-of-chord contrast so relative minor/major separate cleanly!)
    for root in range(12):
        t = np.full(12, -0.10, dtype=np.float64)
        t[root] = 1.0
        t[(root + 4) % 12] = 0.88
        t[(root + 7) % 12] = 0.82
        b = np.zeros(12, dtype=np.float64)
        b[root] = 1.0
        b[(root + 7) % 12] = 0.22
        labels.append((root, ""))
        chroma_templates.append(_normalize(t))
        bass_templates.append(_normalize(b))
        priors.append(0.0)

    # Minor triads
    for root in range(12):
        t = np.full(12, -0.10, dtype=np.float64)
        t[root] = 1.0
        t[(root + 3) % 12] = 0.88
        t[(root + 7) % 12] = 0.82
        b = np.zeros(12, dtype=np.float64)
        b[root] = 1.0
        b[(root + 7) % 12] = 0.22
        labels.append((root, "m"))
        chroma_templates.append(_normalize(t))
        bass_templates.append(_normalize(b))
        priors.append(-0.005)

    # Dominant 7th (requires stronger evidence so clean triads aren't over-classified)
    for root in range(12):
        t = np.full(12, -0.10, dtype=np.float64)
        t[root] = 1.0
        t[(root + 4) % 12] = 0.82
        t[(root + 7) % 12] = 0.74
        t[(root + 10) % 12] = 0.72
        b = np.zeros(12, dtype=np.float64)
        b[root] = 1.0
        b[(root + 7) % 12] = 0.18
        labels.append((root, "7"))
        chroma_templates.append(_normalize(t))
        bass_templates.append(_normalize(b))
        priors.append(-0.09)

    # No-chord state (zero template so it never steals real piano/synth/quiet chords;
    # only wins when true silence is explicitly detected!)
    labels.append((-1, "N"))
    chroma_templates.append(np.zeros(12, dtype=np.float64))
    bass_templates.append(np.zeros(12, dtype=np.float64))
    priors.append(-0.25)

    return (
        labels,
        np.vstack(chroma_templates),
        np.vstack(bass_templates),
        np.array(priors, dtype=np.float64),
    )


def detect_key(chroma_mean: np.ndarray) -> Tuple[int, str, bool]:
    """
    Detect musical key using Krumhansl-Schmuckler correlation.
    Returns (tonic_pc, mode ['major'|'minor'], use_flats).
    """
    best_score = -1e9
    best_tonic = 0
    best_mode = "major"

    c = chroma_mean - np.mean(chroma_mean)
    c_norm = np.linalg.norm(c)
    if c_norm < 1e-8:
        return 0, "major", False

    for tonic in range(12):
        maj_prof = np.roll(KK_MAJOR, tonic)
        maj_prof = maj_prof - np.mean(maj_prof)
        maj_score = float(np.dot(c, maj_prof) / (c_norm * np.linalg.norm(maj_prof)))
        if maj_score > best_score:
            best_score = maj_score
            best_tonic = tonic
            best_mode = "major"

        min_prof = np.roll(KK_MINOR, tonic)
        min_prof = min_prof - np.mean(min_prof)
        min_score = float(np.dot(c, min_prof) / (c_norm * np.linalg.norm(min_prof)))
        if min_score > best_score:
            best_score = min_score
            best_tonic = tonic
            best_mode = "minor"

    use_flats = (
        (best_tonic in FLAT_MAJOR_KEYS)
        if best_mode == "major"
        else (best_tonic in FLAT_MINOR_KEYS)
    )
    return best_tonic, best_mode, use_flats


def _diatonic_bonus(
    labels: List[Tuple[int, str]], tonic: int, mode: str
) -> np.ndarray:
    """Gentle bonus for chords that belong naturally to the detected key."""
    bonus = np.zeros(len(labels), dtype=np.float64)
    if mode == "major":
        # I, ii, iii, IV, V, vi + V7 + borrowed bVII/iv
        diatonic = {
            (tonic, ""),
            ((tonic + 2) % 12, "m"),
            ((tonic + 4) % 12, "m"),
            ((tonic + 5) % 12, ""),
            ((tonic + 7) % 12, ""),
            ((tonic + 7) % 12, "7"),
            ((tonic + 9) % 12, "m"),
        }
        secondary = {
            ((tonic + 10) % 12, ""),
            ((tonic + 5) % 12, "m"),
            ((tonic + 2) % 12, ""),
            ((tonic + 2) % 12, "7"),
            ((tonic + 4) % 12, ""),
            ((tonic + 4) % 12, "7"),
        }
    else:
        # i, III, iv, v, V, V7, VI, VII
        diatonic = {
            (tonic, "m"),
            ((tonic + 3) % 12, ""),
            ((tonic + 5) % 12, "m"),
            ((tonic + 7) % 12, "m"),
            ((tonic + 7) % 12, ""),
            ((tonic + 7) % 12, "7"),
            ((tonic + 8) % 12, ""),
            ((tonic + 10) % 12, ""),
        }
        secondary = {
            ((tonic + 5) % 12, ""),
            ((tonic + 2) % 12, "m"),
        }

    for idx, lab in enumerate(labels):
        if lab in diatonic:
            bonus[idx] = 0.06
        elif lab in secondary:
            bonus[idx] = 0.025
    return bonus


def _viterbi_decode(
    emission_scores: np.ndarray,
    beats_per_bar: int = 4,
    downbeat_change_penalty: float = 0.035,
    weakbeat_change_penalty: float = 0.16,
) -> np.ndarray:
    """
    Decode the most musical chord sequence using Viterbi dynamic programming.
    Penalizes rapid chord switches more strongly on weak beats than on downbeats.
    """
    num_beats, num_states = emission_scores.shape
    if num_beats == 0:
        return np.array([], dtype=np.int64)

    dp = np.zeros((num_beats, num_states), dtype=np.float64)
    backptr = np.zeros((num_beats, num_states), dtype=np.int64)
    dp[0] = emission_scores[0]

    for t in range(1, num_beats):
        is_downbeat = (t % beats_per_bar) == 0
        penalty = downbeat_change_penalty if is_downbeat else weakbeat_change_penalty

        prev = dp[t - 1]
        best_prev_idx = int(np.argmax(prev))
        best_prev_val = prev[best_prev_idx]

        # Option A: switch from best previous state with penalty
        switch_score = best_prev_val - penalty
        for s in range(num_states):
            stay_score = prev[s]
            if stay_score >= switch_score:
                dp[t, s] = stay_score + emission_scores[t, s]
                backptr[t, s] = s
            else:
                dp[t, s] = switch_score + emission_scores[t, s]
                backptr[t, s] = best_prev_idx

    path = np.zeros(num_beats, dtype=np.int64)
    path[-1] = int(np.argmax(dp[-1]))
    for t in range(num_beats - 2, -1, -1):
        path[t] = backptr[t + 1, path[t + 1]]
    return path


def _extend_beat_grid(beat_times: np.ndarray, duration: float, bpm: float) -> np.ndarray:
    """
    Ensure beat timestamps cleanly span from near 0.0s to the end of the track
    so there are no missing intro/outro chords.
    """
    beat_dur = 60.0 / max(bpm, 40.0)
    if len(beat_times) < 2:
        return np.arange(0.0, max(duration, beat_dur), beat_dur)

    beats = list(float(x) for x in beat_times)

    # Prepend intro beats back toward 0.0s
    while beats[0] - beat_dur >= -0.05:
        next_t = max(0.0, beats[0] - beat_dur)
        if abs(next_t - beats[0]) < 0.05:
            break
        beats.insert(0, next_t)
        if next_t == 0.0:
            break

    # If still gap at start > 0.25s, insert 0.0
    if beats[0] > 0.25:
        beats.insert(0, 0.0)

    # Append outro beats up to duration
    while beats[-1] + beat_dur < duration - 0.15:
        beats.append(beats[-1] + beat_dur)

    return np.array(beats, dtype=np.float64)


def _format_chord(label: Tuple[int, str], use_flats: bool) -> str:
    root, quality = label
    if root < 0 or quality == "N":
        return "N"
    names = FLAT_NOTES if use_flats else SHARP_NOTES
    return f"{names[root]}{quality}"


def _format_key(tonic: int, mode: str, use_flats: bool) -> str:
    names = FLAT_NOTES if use_flats else SHARP_NOTES
    return f"{names[tonic]} {'Major' if mode == 'major' else 'Minor'}"


def _load_mono(path: Optional[Path], sr: int, target_len: Optional[int] = None) -> Optional[np.ndarray]:
    if path is None or not path.exists():
        return None
    y: Optional[np.ndarray] = None
    try:
        data, file_sr = sf.read(str(path), dtype="float32")
        if data is not None and len(data) > 0:
            mono = np.mean(data, axis=1, dtype=np.float32) if data.ndim == 2 else data
            if int(file_sr) != int(sr):
                g = math.gcd(int(sr), int(file_sr))
                mono = resample_poly(mono, int(sr) // g, int(file_sr) // g).astype(np.float32)
            y = mono
    except Exception:
        y = None

    if y is None or len(y) == 0:
        y, _ = librosa.load(str(path), sr=sr, mono=True)

    if target_len is not None:
        if len(y) < target_len:
            y = np.pad(y, (0, target_len - len(y)))
        elif len(y) > target_len:
            y = y[:target_len]
    return y


def _fast_hpss(y: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """
    Single shared fast STFT-domain HPSS (~4-5x faster than running librosa.effects.hpss
    separately for beat tracking and chord chroma), returning (y_harm, y_perc).
    """
    D = librosa.stft(y, n_fft=2048, hop_length=1024)
    H, P = librosa.decompose.hpss(D, kernel_size=15)
    y_harm = librosa.istft(H, hop_length=1024, length=len(y)).astype(np.float32)
    y_perc = librosa.istft(P, hop_length=1024, length=len(y)).astype(np.float32)
    return y_harm, y_perc


def _estimate_studio_beat_grid(
    y_rhythm: np.ndarray, sr: int, duration: float
) -> Tuple[float, np.ndarray]:
    """
    Studio-grade unbiased tempo & beat-grid estimator:
      Stage 1: Unbiased multi-lag onset autocorrelation (68..192 BPM, no narrow 120 BPM trap)
      Stage 2: Continuous-time fine (BPM, phase) lock in 0.05 BPM steps across song body
      Stage 3: Uses rock-steady studio click grid when onset lock is strong; falls back
               to unbiased librosa beat_track for free-tempo / rubato performances.
    """
    hop = 256
    fps = sr / hop
    oenv = librosa.onset.onset_strength(
        y=y_rhythm, sr=sr, hop_length=hop, aggregate=np.median
    )
    if len(oenv) < 16 or float(np.max(oenv)) <= 1e-6:
        bpm = 120.0
        return bpm, np.arange(0.0, max(duration, 0.5), 60.0 / bpm)

    oenv = oenv - float(np.min(oenv))
    oenv = oenv / (float(np.max(oenv)) + 1e-8)

    # Stage 1: Unbiased multi-lag autocorrelation coarse BPM (68..192 BPM)
    max_lag = min(len(oenv) - 1, int(fps * 4.2))
    ac = librosa.autocorrelate(oenv, max_size=max_lag)
    ac[: min(len(ac), int(fps * 0.28))] = 0.0

    bpms = np.arange(68.0, 202.0, 0.25)
    scores = np.zeros_like(bpms)

    def ac_interp(lag: float) -> float:
        if lag < 0 or lag >= len(ac) - 1:
            return 0.0
        i0 = int(lag)
        frac = lag - i0
        return float(ac[i0] * (1.0 - frac) + ac[i0 + 1] * frac)

    for i, b in enumerate(bpms):
        p = fps * 60.0 / b
        # Broad flat preference covering both ballads and energetic J-Rock/Pop (82..195 BPM)
        prior = 1.0 if 82.0 <= b <= 195.0 else 0.90
        scores[i] = prior * (
            1.0 * ac_interp(p) + 0.72 * ac_interp(2.0 * p) + 0.45 * ac_interp(4.0 * p)
        )

    coarse_bpm = float(bpms[int(np.argmax(scores))])

    # Half-time octave disambiguation:
    # Fast pop/rock songs (145..196 BPM) often score slightly higher at b/2 (72..98 BPM)
    # because 2p and 4p align with bar accents. Promote to full-time 2*b when the double-time
    # beat pulse is genuinely strong!
    if coarse_bpm <= 98.5 and coarse_bpm * 2.0 <= 200.0:
        p_half = fps * 60.0 / coarse_bpm
        p_full = p_half * 0.5
        ac_half = ac_interp(p_half)
        ac_full = ac_interp(p_full)
        if ac_half > 1e-6 and (ac_full / ac_half) >= 0.58:
            coarse_bpm *= 2.0

    # Stage 2: High-precision continuous-time floating-point (BPM, phase) lock
    # Uses hop=128 (~5.8ms) + linear interpolation so BPM is NEVER quantized 1-2 BPM slow!
    hop_fine = 128
    fps_fine = sr / hop_fine
    oenv_fine = librosa.onset.onset_strength(
        y=y_rhythm, sr=sr, hop_length=hop_fine, aggregate=np.median
    )
    oenv_fine = oenv_fine - float(np.min(oenv_fine))
    oenv_fine = oenv_fine / (float(np.max(oenv_fine)) + 1e-8)

    t_min = min(duration * 0.08, 12.0)
    t_max = max(duration * 0.92, duration - 8.0)
    if t_max <= t_min + 4.0:
        t_min = 0.0
        t_max = duration

    # Narrow 18ms smoothing kernel for crisp drum transient alignment
    kernel = np.array([0.25, 0.75, 1.0, 0.75, 0.25], dtype=np.float64)
    oenv_sm = np.convolve(oenv_fine, kernel, mode="same")
    n_env = len(oenv_sm)

    def sample_oenv(times: np.ndarray) -> float:
        pos = times * fps_fine
        idx0 = np.clip(np.floor(pos).astype(np.int64), 0, n_env - 2)
        frac = np.clip(pos - idx0, 0.0, 1.0)
        vals = oenv_sm[idx0] * (1.0 - frac) + oenv_sm[idx0 + 1] * frac
        return float(np.mean(vals))

    fine_bpms = np.arange(
        max(65.0, coarse_bpm - 3.5), min(204.0, coarse_bpm + 3.5), 0.05
    )
    best_score = -1.0
    best_bpm = coarse_bpm
    best_phase = 0.0

    for b in fine_bpms:
        period = 60.0 / b
        phases = np.linspace(0.0, period, 32, endpoint=False)
        for ph in phases:
            k0 = int(np.ceil((t_min - ph) / period))
            k1 = int(np.floor((t_max - ph) / period))
            if k1 <= k0:
                continue
            times = ph + np.arange(k0, k1 + 1) * period
            sc = sample_oenv(times)
            if sc > best_score:
                best_score = sc
                best_bpm = float(b)
                best_phase = float(ph)

    # Ultra-fine BPM (±0.30 BPM in 0.01 BPM steps) + 1ms phase refinement!
    ultra_bpms = np.arange(best_bpm - 0.30, best_bpm + 0.305, 0.02)
    for b in ultra_bpms:
        period = 60.0 / b
        for dph in np.linspace(-0.015, 0.015, 13):
            ph_mod = (best_phase + dph) % period
            k0 = int(np.ceil((t_min - ph_mod) / period))
            k1 = int(np.floor((t_max - ph_mod) / period))
            if k1 <= k0:
                continue
            times = ph_mod + np.arange(k0, k1 + 1) * period
            sc = sample_oenv(times)
            if sc > best_score:
                best_score = sc
                best_bpm = float(b)
                best_phase = float(ph_mod)

    # Snap near-integer studio BPMs (e.g. 183.98 -> 184.0) ONLY when within 0.06 BPM
    if abs(best_bpm - round(best_bpm)) <= 0.06:
        snapped_bpm = float(round(best_bpm))
        period = 60.0 / snapped_bpm
        # Re-lock exact phase at the snapped integer BPM in 1ms steps!
        best_snap_sc = -1.0
        best_snap_ph = best_phase % period
        for ph in np.linspace(0.0, period, int(round(period * 1000)) // 2 + 1, endpoint=False):
            k0 = int(np.ceil((t_min - ph) / period))
            k1 = int(np.floor((t_max - ph) / period))
            if k1 <= k0:
                continue
            sc = sample_oenv(ph + np.arange(k0, k1 + 1) * period)
            if sc > best_snap_sc:
                best_snap_sc = sc
                best_snap_ph = float(ph)
        if best_snap_sc >= best_score * 0.94:
            best_bpm = snapped_bpm
            best_phase = best_snap_ph
            best_score = best_snap_sc
    else:
        best_bpm = round(best_bpm, 2)

    baseline_mean = float(np.mean(oenv_sm)) + 1e-6
    lock_ratio = best_score / baseline_mean

    # Stage 3: For studio tracks (lock_ratio >= 1.30), emit TRUE floating-point continuous-time grid
    # (ZERO 11.6ms integer-frame quantization, ZERO 2-BPM slowdown!).
    if lock_ratio >= 1.30:
        period = 60.0 / best_bpm
        start_t = best_phase % period
        beat_times = np.arange(start_t, max(duration - 0.05, start_t + period), period)
        return round(best_bpm, 1), beat_times

    # Free-tempo / live acoustic rubato fallback using high-res hop_fine=128
    try:
        _, beat_frames = librosa.beat.beat_track(
            onset_envelope=oenv_fine,
            sr=sr,
            hop_length=hop_fine,
            bpm=best_bpm,
            tightness=300,
            trim=False,
        )
        raw_beats = librosa.frames_to_time(beat_frames, sr=sr, hop_length=hop_fine)
        if len(raw_beats) >= 4:
            return round(best_bpm, 1), _extend_beat_grid(raw_beats, duration, best_bpm)
    except Exception:
        pass

    period = 60.0 / best_bpm
    start_t = best_phase % period
    beat_times = np.arange(start_t, max(duration - 0.05, start_t + period), period)
    return round(best_bpm, 1), beat_times


def _align_downbeat_offset(
    beat_times: np.ndarray,
    chroma_harm: np.ndarray,
    frame_times: np.ndarray,
    beats_per_bar: int = 4,
) -> int:
    """
    Find which beat phase (0..beats_per_bar-1) corresponds to musical Beat 1 (downbeat)
    by maximizing harmonic/chord change magnitude across bar boundaries.
    """
    n = len(beat_times)
    if n < beats_per_bar * 3:
        return 0

    # Compute normalized chroma vector per beat
    beat_chromas = np.zeros((n, 12), dtype=np.float64)
    for i in range(n):
        t0 = beat_times[i]
        t1 = beat_times[i + 1] if i + 1 < n else t0 + 0.5
        mask = (frame_times >= t0) & (frame_times < t1)
        if np.any(mask):
            beat_chromas[i] = _normalize(np.median(chroma_harm[:, mask], axis=1))

    # Measure harmonic flux (chord change strength) entering each beat
    flux = np.zeros(n, dtype=np.float64)
    for i in range(1, n):
        flux[i] = float(np.linalg.norm(beat_chromas[i] - beat_chromas[i - 1]))

    phase_scores = [
        float(np.mean(flux[offset::beats_per_bar])) for offset in range(beats_per_bar)
    ]
    return int(np.argmax(phase_scores))


def _window_max(
    arr: np.ndarray, frame_times: np.ndarray, t0: float, t1: float
) -> float:
    if len(arr) == 0 or len(frame_times) == 0:
        return 0.0
    mask = (frame_times >= t0) & (frame_times < t1)
    if np.any(mask):
        return float(np.max(arr[mask]))
    mid = 0.5 * (t0 + t1)
    idx = int(np.argmin(np.abs(frame_times - mid)))
    return float(arr[idx])


def _compute_groove_features(y_sig: np.ndarray, sr: int, hop_length: int) -> Dict[str, Any]:
    onset_env = librosa.onset.onset_strength(y=y_sig, sr=sr, hop_length=hop_length)
    rms_env = librosa.feature.rms(y=y_sig, hop_length=hop_length)[0]
    y_hf = np.diff(y_sig, prepend=0.0)
    rms_hf = librosa.feature.rms(y=y_hf, hop_length=hop_length)[0]
    frame_times = librosa.frames_to_time(
        np.arange(len(onset_env)), sr=sr, hop_length=hop_length
    )
    onset_scale = max(float(np.percentile(onset_env, 90)), 1e-4) if len(onset_env) else 1.0
    rms_scale = max(float(np.percentile(rms_env, 88)), 1e-4) if len(rms_env) else 1.0
    hf_ratios = rms_hf / (rms_env + 1e-6) if len(rms_env) else np.zeros(1, dtype=np.float64)
    hf_p75 = float(np.percentile(hf_ratios, 75)) if len(hf_ratios) else 0.5
    return {
        "onset": onset_env,
        "rms": rms_env,
        "hf": hf_ratios,
        "times": frame_times,
        "onset_scale": onset_scale,
        "rms_scale": rms_scale,
        "hf_p75": hf_p75,
    }


def extract_beat_sub_groove(
    y_guitar: Optional[np.ndarray],
    y_drums: Optional[np.ndarray],
    y_orig: np.ndarray,
    sr: int,
    chords_timeline: List[Dict[str, Any]],
    hop_length: int = 512,
    y_piano: Optional[np.ndarray] = None,
    y_other: Optional[np.ndarray] = None,
) -> None:
    """
    Analyze per-beat dynamic groove energy and 8th-note sub-beat strumming accents
    ([on_beat, and_beat] using "D", "U", "X", "-"), beat-adaptively blending guitar
    and accompaniment (piano/other/drums/full mix) so non-guitar sections stay rhythmic.
    """
    if not chords_timeline or len(y_orig) == 0:
        return

    guitar_rms = (
        float(np.sqrt(np.mean(y_guitar**2))) if y_guitar is not None else 0.0
    )
    drums_rms = float(np.sqrt(np.mean(y_drums**2))) if y_drums is not None else 0.0
    piano_rms = float(np.sqrt(np.mean(y_piano**2))) if y_piano is not None else 0.0
    other_rms = float(np.sqrt(np.mean(y_other**2))) if y_other is not None else 0.0

    # Accompaniment signal ensures piano/synth/band grooves stay crisp when guitar drops out
    if y_piano is not None and (piano_rms > 0.004 or other_rms > 0.004):
        p_part = y_piano if y_piano is not None else 0.0
        o_part = y_other if y_other is not None else 0.0
        d_part = y_drums if (y_drums is not None and drums_rms > 0.005) else y_orig
        y_accomp = 0.40 * p_part + 0.25 * o_part + 0.25 * d_part + 0.20 * y_orig
    elif y_drums is not None and drums_rms > 0.006:
        y_accomp = 0.42 * y_drums + 0.58 * y_orig
    else:
        y_accomp = y_orig

    acc_feat = _compute_groove_features(y_accomp, sr, hop_length)
    if len(acc_feat["times"]) == 0 or len(acc_feat["rms"]) == 0:
        return

    gtr_feat = (
        _compute_groove_features(
            0.78 * y_guitar + 0.22 * (y_drums if y_drums is not None else y_orig),
            sr,
            hop_length,
        )
        if (y_guitar is not None and guitar_rms > 0.005)
        else None
    )

    for i, b in enumerate(chords_timeline):
        t0 = float(b["start"])
        t1 = float(b["end"])
        dur = max(0.08, t1 - t0)
        t_mid = t0 + 0.5 * dur

        acc_on = _window_max(acc_feat["onset"], acc_feat["times"], max(0.0, t0 - 0.03), t0 + 0.44 * dur) / acc_feat["onset_scale"]
        acc_off = _window_max(acc_feat["onset"], acc_feat["times"], t_mid - 0.03, t1 - 0.02) / acc_feat["onset_scale"]
        acc_rms = _window_max(acc_feat["rms"], acc_feat["times"], t0, t1) / acc_feat["rms_scale"]
        acc_hf = _window_max(acc_feat["hf"], acc_feat["times"], max(0.0, t0 - 0.025), t0 + 0.35 * dur)

        if gtr_feat is not None:
            g_on = _window_max(gtr_feat["onset"], gtr_feat["times"], max(0.0, t0 - 0.03), t0 + 0.44 * dur) / gtr_feat["onset_scale"]
            g_off = _window_max(gtr_feat["onset"], gtr_feat["times"], t_mid - 0.03, t1 - 0.02) / gtr_feat["onset_scale"]
            g_rms = _window_max(gtr_feat["rms"], gtr_feat["times"], t0, t1) / gtr_feat["rms_scale"]
            g_hf = _window_max(gtr_feat["hf"], gtr_feat["times"], max(0.0, t0 - 0.025), t0 + 0.35 * dur)
            on_onset = max(g_on, acc_on)
            off_onset = max(g_off, acc_off)
            beat_rms = max(g_rms, acc_rms)
            on_hf = g_hf if g_rms >= acc_rms * 0.6 else acc_hf
            hf_thresh = max(
                (gtr_feat["hf_p75"] if g_rms >= acc_rms * 0.6 else acc_feat["hf_p75"]) * 1.08,
                0.25,
            )
        else:
            on_onset = acc_on
            off_onset = acc_off
            beat_rms = acc_rms
            on_hf = acc_hf
            hf_thresh = max(acc_feat["hf_p75"] * 1.08, 0.25)

        norm_energy = round(min(1.0, max(0.0, beat_rms)), 2)
        prev_chord = chords_timeline[i - 1].get("chord") if i > 0 else None
        is_change = (prev_chord is None) or (prev_chord != b.get("chord"))
        beat_in_bar = int(b.get("beatInBar", (i % 4) + 1))

        if b.get("chord") == "N" or beat_rms < 0.04:
            b["subSteps"] = ["-", "-"]
            b["energy"] = 0.0
            continue

        if is_change or beat_in_bar == 1:
            step_on = "D"
        elif beat_in_bar in (2, 4) and on_onset >= 0.38 and on_hf >= hf_thresh:
            step_on = "X"
        elif on_onset >= 0.24 or (beat_in_bar == 3 and beat_rms >= 0.14):
            step_on = "D"
        else:
            step_on = "-"

        if off_onset >= 0.32 and beat_rms >= 0.10:
            step_and = "U"
        else:
            step_and = "-"

        b["subSteps"] = [step_on, step_and]
        b["energy"] = norm_energy


def _decode_chords_for_beat_grid(
    beat_times: np.ndarray,
    beat_ends: Optional[np.ndarray],
    duration: float,
    bpm: float,
    y_orig: np.ndarray,
    y_guitar: Optional[np.ndarray],
    y_piano: Optional[np.ndarray],
    y_other: Optional[np.ndarray],
    y_bass: Optional[np.ndarray],
    y_drums: Optional[np.ndarray],
    sr: int = 22050,
    hop_length: int = 512,
    beats_per_bar: int = 4,
    align_downbeat: bool = True,
    internet_ref: Optional[Dict[str, Any]] = None,
    y_harm_precomputed: Optional[np.ndarray] = None,
) -> Dict[str, Any]:
    """
    Shared chord-decoding & accompaniment groove pipeline over a supplied beat grid.
    """
    harmonic_parts = []
    if y_guitar is not None:
        harmonic_parts.append(1.20 * y_guitar)
    if y_piano is not None:
        harmonic_parts.append(1.15 * y_piano)
    if y_other is not None:
        harmonic_parts.append(1.00 * y_other)
    if y_bass is not None:
        harmonic_parts.append(0.60 * y_bass)

    if harmonic_parts:
        y_harm = np.sum(harmonic_parts, axis=0) + 0.15 * y_orig
        if float(np.sqrt(np.mean(y_harm**2))) < 0.004:
            y_harm = y_orig
    else:
        y_harm_hpss = (
            y_harm_precomputed
            if y_harm_precomputed is not None
            else _fast_hpss(y_orig)[0]
        )
        y_harm = 0.78 * y_harm_hpss + 0.22 * y_orig

    # Estimate global song tuning from a centered 50s slice (6x faster, equally accurate)
    mid_idx = len(y_harm) // 2
    half_win = min(mid_idx, sr * 25)
    y_tun = y_harm[mid_idx - half_win : mid_idx + half_win] if half_win > sr * 2 else y_harm
    tuning = float(librosa.estimate_tuning(y=y_tun, sr=sr))
    chroma_harm = librosa.feature.chroma_cqt(
        y=y_harm,
        sr=sr,
        hop_length=hop_length,
        n_chroma=12,
        bins_per_octave=36,
        tuning=tuning,
    )

    if y_bass is not None and float(np.sqrt(np.mean(y_bass**2))) > 0.005:
        y_bass_src = y_bass
    else:
        try:
            sos = butter(4, 240.0 / (0.5 * sr), btype="low", output="sos")
            y_bass_src = sosfiltfilt(sos, y_harm)
        except Exception:
            y_bass_src = y_harm

    chroma_bass = librosa.feature.chroma_cqt(
        y=y_bass_src,
        sr=sr,
        hop_length=hop_length,
        fmin=librosa.note_to_hz("E1"),
        n_octaves=2,
        n_chroma=12,
        bins_per_octave=24,
        tuning=tuning,
    )

    rms_harm = librosa.feature.rms(y=y_harm, hop_length=hop_length)[0]
    rms_orig = librosa.feature.rms(y=y_orig, hop_length=hop_length)[0]
    harm_p85 = float(np.percentile(rms_harm, 85)) if len(rms_harm) else 0.01
    orig_p85 = float(np.percentile(rms_orig, 85)) if len(rms_orig) else 0.01
    harm_silence = max(harm_p85 * 0.03, 0.0015)
    orig_silence = max(orig_p85 * 0.035, 0.0020)

    rms_guitar = (
        librosa.feature.rms(y=y_guitar, hop_length=hop_length)[0]
        if y_guitar is not None
        else None
    )
    rms_piano = (
        librosa.feature.rms(y=y_piano, hop_length=hop_length)[0]
        if y_piano is not None
        else None
    )
    guitar_p80 = (
        float(np.percentile(rms_guitar, 80))
        if (rms_guitar is not None and len(rms_guitar))
        else 0.01
    )
    piano_p80 = (
        float(np.percentile(rms_piano, 80))
        if (rms_piano is not None and len(rms_piano))
        else 0.01
    )

    song_chroma_mean = np.mean(chroma_harm, axis=1)
    tonic, mode, use_flats = detect_key(song_chroma_mean)
    key_label = _format_key(tonic, mode, use_flats)

    labels, chroma_tpl, bass_tpl, quality_priors = _build_chord_templates()
    diatonic_bonus = _diatonic_bonus(labels, tonic, mode)

    frame_times = librosa.frames_to_time(
        np.arange(chroma_harm.shape[1]), sr=sr, hop_length=hop_length
    )

    if align_downbeat:
        downbeat_shift = _align_downbeat_offset(
            beat_times, chroma_harm, frame_times, beats_per_bar=beats_per_bar
        )
        if downbeat_shift > 0 and len(beat_times) > downbeat_shift + beats_per_bar:
            beat_times = beat_times[downbeat_shift:]
            if beat_ends is not None and len(beat_ends) > downbeat_shift:
                beat_ends = beat_ends[downbeat_shift:]

    num_beats = len(beat_times)
    emission_scores = np.zeros((num_beats, len(labels)), dtype=np.float64)
    fill_roles: List[str] = ["guitar"] * num_beats

    for i in range(num_beats):
        t_start = float(beat_times[i])
        if beat_ends is not None and i < len(beat_ends):
            t_end = float(beat_ends[i])
        elif i + 1 < num_beats:
            t_end = float(beat_times[i + 1])
        else:
            t_end = duration
        if t_end <= t_start:
            t_end = min(duration, t_start + (60.0 / max(bpm, 40.0)))

        mask = (frame_times >= t_start) & (frame_times < t_end)
        if not np.any(mask):
            idx_nearest = int(np.argmin(np.abs(frame_times - t_start)))
            c_vec = chroma_harm[:, idx_nearest]
            b_vec = chroma_bass[:, idx_nearest]
            energy = float(rms_harm[idx_nearest])
            orig_energy = float(rms_orig[idx_nearest])
            g_e = float(rms_guitar[idx_nearest]) if rms_guitar is not None else 0.0
            p_e = float(rms_piano[idx_nearest]) if rms_piano is not None else 0.0
        else:
            c_vec = np.median(chroma_harm[:, mask], axis=1)
            b_vec = np.median(chroma_bass[:, mask], axis=1)
            energy = float(np.mean(rms_harm[mask]))
            orig_energy = float(np.mean(rms_orig[mask]))
            g_e = float(np.mean(rms_guitar[mask])) if rms_guitar is not None else 0.0
            p_e = float(np.mean(rms_piano[mask])) if rms_piano is not None else 0.0

        c_norm = _normalize(c_vec)
        b_norm = _normalize(b_vec)
        sim_harm = chroma_tpl @ c_norm
        sim_bass = bass_tpl @ b_norm
        scores = 0.66 * sim_harm + 0.34 * sim_bass + quality_priors + diatonic_bonus

        if energy < harm_silence and orig_energy < orig_silence:
            scores[-1] = 1.5

        if rms_guitar is not None:
            if g_e < max(guitar_p80 * 0.16, 0.005):
                if rms_piano is not None and p_e >= max(piano_p80 * 0.14, 0.004):
                    fill_roles[i] = "piano"
                else:
                    fill_roles[i] = "band"
            else:
                fill_roles[i] = "guitar"
        else:
            fill_roles[i] = "band" if orig_energy < orig_p85 * 0.38 else "guitar"

        emission_scores[i] = scores

    # Verify internet chord match harmonically against audio & bias toward cleaner open chords
    internet_verified = False
    verified_capo: Optional[int] = None
    if internet_ref and internet_ref.get("found") and internet_ref.get("rawChords"):
        parsed_inet = [
            p
            for p in (parse_simple_chord(c) for c in internet_ref["rawChords"])
            if p is not None
        ]
        inet_set = set(parsed_inet)
        if inet_set and num_beats > 0:
            raw_best = np.argmax(emission_scores, axis=1)
            counts: Dict[Tuple[int, str], int] = {}
            for s_idx in raw_best:
                lab = labels[int(s_idx)]
                if lab[0] >= 0 and lab[1] != "N":
                    counts[lab] = counts.get(lab, 0) + 1
            top_audio = {
                lab
                for lab, _ in sorted(counts.items(), key=lambda x: x[1], reverse=True)[:6]
            }

            if top_audio:
                base_shift = int(internet_ref.get("internetCapo") or 0) % 12

                def _overlap_for_shift(k: int) -> float:
                    shifted = {transpose_label(r, q, k) for (r, q) in inet_set}
                    return len(shifted & top_audio) / len(top_audio)

                base_ov = _overlap_for_shift(base_shift)
                best_k, best_ov = max(
                    ((k, _overlap_for_shift(k)) for k in range(12)),
                    key=lambda x: x[1],
                )
                chosen_shift: Optional[int] = None
                if base_ov >= 0.40:
                    chosen_shift = base_shift
                elif best_ov >= 0.45:
                    chosen_shift = best_k

                if chosen_shift is not None:
                    internet_verified = True
                    concert_set = {
                        transpose_label(r, q, chosen_shift) for (r, q) in inet_set
                    }
                    verified_capo = chosen_shift if 0 <= chosen_shift <= 7 else 0
                    internet_bonus = np.zeros(len(labels), dtype=np.float64)
                    for idx_l, lab in enumerate(labels):
                        if lab in concert_set:
                            internet_bonus[idx_l] += 0.085
                            if is_easy_open_chord(
                                (lab[0] - verified_capo) % 12, lab[1]
                            ):
                                internet_bonus[idx_l] += 0.035
                    emission_scores += internet_bonus

    path = _viterbi_decode(emission_scores, beats_per_bar=beats_per_bar)

    chords_timeline: List[Dict[str, Any]] = []
    unique_chords_set = set()
    for i in range(num_beats):
        t_start = float(beat_times[i])
        if beat_ends is not None and i < len(beat_ends):
            t_end = float(beat_ends[i])
        elif i + 1 < num_beats:
            t_end = float(beat_times[i + 1])
        else:
            t_end = duration
        state_idx = int(path[i])
        chord_name = _format_chord(labels[state_idx], use_flats)
        if chord_name != "N":
            unique_chords_set.add(chord_name)

        row = emission_scores[i]
        top_val = float(row[state_idx])
        sorted_vals = np.sort(row)
        second_val = float(sorted_vals[-2]) if len(sorted_vals) > 1 else 0.0
        margin = max(0.0, top_val - second_val)
        conf = round(min(1.0, max(0.25, 0.55 + margin * 2.2)), 2)

        chords_timeline.append(
            {
                "index": i,
                "bar": (i // beats_per_bar) + 1,
                "beatInBar": (i % beats_per_bar) + 1,
                "start": round(t_start, 3),
                "end": round(t_end, 3),
                "chord": chord_name,
                "confidence": conf,
                "fillRole": "rest" if chord_name == "N" else fill_roles[i],
            }
        )

    extract_beat_sub_groove(
        y_guitar=y_guitar,
        y_drums=y_drums,
        y_orig=y_orig,
        sr=sr,
        chords_timeline=chords_timeline,
        hop_length=hop_length,
        y_piano=y_piano,
        y_other=y_other,
    )

    capo_stats = find_best_easy_capo(
        chords_timeline,
        internet_capo=verified_capo if internet_verified else None,
    )
    internet_match = {
        "found": bool(internet_ref and internet_ref.get("found")),
        "verified": bool(internet_verified),
        "source": internet_ref.get("source") if internet_ref else None,
        "matchedTitle": internet_ref.get("matchedTitle") if internet_ref else None,
        "url": internet_ref.get("url") if internet_ref else None,
        "internetCapo": int(internet_ref.get("internetCapo") or 0) if internet_ref else 0,
        "recommendedCapo": capo_stats["recommendedCapo"],
        "rawBarrePct": capo_stats["rawBarrePct"],
        "easyBarrePct": capo_stats["easyBarrePct"],
        "internetChords": (internet_ref.get("displayChords") or [])[:12]
        if internet_ref
        else [],
    }

    return {
        "key": key_label,
        "useFlats": use_flats,
        "tuningCents": round(tuning * 100.0, 1),
        "uniqueChords": sorted(unique_chords_set),
        "beats": chords_timeline,
        "internetMatch": internet_match,
    }


def detect_song_sections(
    beats: List[Dict[str, Any]],
    waveform: Optional[List[float]] = None,
    duration: float = 0.0,
    beats_per_bar: int = 4,
    y_orig: Optional[np.ndarray] = None,
    y_vocals: Optional[np.ndarray] = None,
    sr: int = 22050,
    song_dir: Optional[Path] = None,
    lyrics: Optional[Dict[str, Any]] = None,
    title: str = "",
    artist_hint: str = "",
) -> List[Dict[str, Any]]:
    """
    Detect musical song structure sections (Intro, Verse, Pre-Chorus, Chorus,
    Interlude, Guitar Solo, Bridge, Outro) using hybrid Internet+Audio/Lyrics analysis.
    """
    return detect_song_sections_v2(
        beats=beats,
        waveform=waveform,
        duration=duration,
        beats_per_bar=beats_per_bar,
        y_orig=y_orig,
        y_vocals=y_vocals,
        sr=sr,
        song_dir=song_dir,
        lyrics=lyrics,
        title=title,
        artist_hint=artist_hint,
    )


def reanalyze_chords_and_groove_on_existing_beats(
    song_dir: Path, data: Dict[str, Any], use_internet: bool = False
) -> Dict[str, Any]:
    """
    Re-run full-instrument chord & accompaniment groove detection on a song's
    existing beat grid (preserving BPM & beat boundaries while filling piano/synth parts).
    """
    beats = data.get("beats", [])
    if not beats:
        return data

    guitar_p = song_dir / "stems" / "guitar.mp3"
    piano_p = song_dir / "stems" / "piano.mp3"
    other_p = song_dir / "stems" / "other.mp3"
    bass_p = song_dir / "stems" / "bass.mp3"
    drums_p = song_dir / "stems" / "drums.mp3"
    orig_p = song_dir / "original.mp3"

    primary_p = orig_p if orig_p.exists() else (guitar_p if guitar_p.exists() else None)
    if primary_p is None:
        return data

    sr = 22050
    y_orig = _load_mono(primary_p, sr=sr)
    if y_orig is None or len(y_orig) == 0:
        return data

    n_samples = len(y_orig)
    duration = float(data.get("duration") or (n_samples / sr))
    bpm = float(data.get("bpm") or 120.0)
    beats_per_bar = int(data.get("beatsPerBar") or 4)

    y_guitar = _load_mono(guitar_p, sr=sr, target_len=n_samples) if guitar_p.exists() else None
    y_piano = _load_mono(piano_p, sr=sr, target_len=n_samples) if piano_p.exists() else None
    y_other = _load_mono(other_p, sr=sr, target_len=n_samples) if other_p.exists() else None
    y_bass = _load_mono(bass_p, sr=sr, target_len=n_samples) if bass_p.exists() else None
    y_drums = _load_mono(drums_p, sr=sr, target_len=n_samples) if drums_p.exists() else None
    vocals_p = song_dir / "stems" / "vocals.mp3"
    y_vocals = _load_mono(vocals_p, sr=sr, target_len=n_samples) if vocals_p.exists() else None

    beat_times = np.array([float(b["start"]) for b in beats], dtype=np.float64)
    beat_ends = np.array([float(b["end"]) for b in beats], dtype=np.float64)

    internet_ref = (
        fetch_internet_chords(data.get("title", ""), data.get("channel", ""))
        if use_internet
        else None
    )

    decoded = _decode_chords_for_beat_grid(
        beat_times=beat_times,
        beat_ends=beat_ends,
        duration=duration,
        bpm=bpm,
        y_orig=y_orig,
        y_guitar=y_guitar,
        y_piano=y_piano,
        y_other=y_other,
        y_bass=y_bass,
        y_drums=y_drums,
        sr=sr,
        hop_length=512,
        beats_per_bar=beats_per_bar,
        align_downbeat=False,
        internet_ref=internet_ref,
    )

    new_beats = decoded["beats"]
    for idx, orig_b in enumerate(beats):
        if idx < len(new_beats):
            nb = new_beats[idx]
            orig_b["chord"] = nb["chord"]
            orig_b["confidence"] = nb["confidence"]
            orig_b["fillRole"] = nb["fillRole"]
            orig_b["subSteps"] = nb["subSteps"]
            orig_b["energy"] = nb["energy"]

    data["beats"] = beats
    data["uniqueChords"] = sorted(
        {b["chord"] for b in beats if b.get("chord") and b["chord"] != "N"}
    )
    data["key"] = decoded["key"]
    data["useFlats"] = decoded["useFlats"]
    data["tuningCents"] = decoded["tuningCents"]
    data["internetMatch"] = decoded["internetMatch"]
    data["sections"] = detect_song_sections(
        beats,
        waveform=data.get("waveform"),
        duration=duration,
        beats_per_bar=beats_per_bar,
        y_orig=y_orig,
        y_vocals=y_vocals,
        sr=sr,
        song_dir=song_dir,
        lyrics=data.get("lyrics"),
        title=data.get("title", ""),
        artist_hint=data.get("channel", ""),
    )
    data["sectionsVersion"] = SECTIONS_VERSION
    data["rhythmVersion"] = 2

    song_json = song_dir / "song.json"
    if song_json.exists():
        with open(song_json, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    return data


def enrich_song_with_groove(
    song_dir: Path, data: Dict[str, Any]
) -> Dict[str, Any]:
    """
    Lazily upgrade saved songs to rhythmVersion=2 (full-instrument accompaniment chords
    + per-beat subSteps & groove energy) while preserving manual chord edits.
    """
    try:
        beats = data.get("beats", [])
        if not beats:
            return data

        if data.get("userEdited"):
            changed_ue = False
            if not (isinstance(beats[0], dict) and "subSteps" in beats[0]):
                # Add subSteps without overwriting user-edited chord names
                guitar_p = song_dir / "stems" / "guitar.mp3"
                piano_p = song_dir / "stems" / "piano.mp3"
                other_p = song_dir / "stems" / "other.mp3"
                drums_p = song_dir / "stems" / "drums.mp3"
                orig_p = song_dir / "original.mp3"
                primary_p = orig_p if orig_p.exists() else (guitar_p if guitar_p.exists() else None)
                if primary_p is not None:
                    y_orig = _load_mono(primary_p, sr=22050)
                    if y_orig is not None and len(y_orig) > 0:
                        n = len(y_orig)
                        extract_beat_sub_groove(
                            _load_mono(guitar_p, 22050, n) if guitar_p.exists() else None,
                            _load_mono(drums_p, 22050, n) if drums_p.exists() else None,
                            y_orig,
                            22050,
                            beats,
                            y_piano=_load_mono(piano_p, 22050, n) if piano_p.exists() else None,
                            y_other=_load_mono(other_p, 22050, n) if other_p.exists() else None,
                        )
                        changed_ue = True
            if not data.get("sections") or int(data.get("sectionsVersion") or 0) < SECTIONS_VERSION:
                data["sections"] = detect_song_sections(
                    beats,
                    waveform=data.get("waveform"),
                    duration=float(data.get("duration") or 0),
                    beats_per_bar=int(data.get("beatsPerBar") or 4),
                    song_dir=song_dir,
                    lyrics=data.get("lyrics"),
                    title=data.get("title", ""),
                    artist_hint=data.get("channel", ""),
                )
                data["sectionsVersion"] = SECTIONS_VERSION
                changed_ue = True
            if changed_ue:
                song_json = song_dir / "song.json"
                if song_json.exists():
                    with open(song_json, "w", encoding="utf-8") as f:
                        json.dump(data, f, ensure_ascii=False, indent=2)
            return data

        if int(data.get("rhythmVersion") or 0) >= 2 and isinstance(beats[0], dict) and "subSteps" in beats[0]:
            if not data.get("sections") or int(data.get("sectionsVersion") or 0) < SECTIONS_VERSION:
                data["sections"] = detect_song_sections(
                    beats,
                    waveform=data.get("waveform"),
                    duration=float(data.get("duration") or 0),
                    beats_per_bar=int(data.get("beatsPerBar") or 4),
                    song_dir=song_dir,
                    lyrics=data.get("lyrics"),
                    title=data.get("title", ""),
                    artist_hint=data.get("channel", ""),
                )
                data["sectionsVersion"] = SECTIONS_VERSION
                song_json = song_dir / "song.json"
                if song_json.exists():
                    with open(song_json, "w", encoding="utf-8") as f:
                        json.dump(data, f, ensure_ascii=False, indent=2)
            return data

        return reanalyze_chords_and_groove_on_existing_beats(song_dir, data)
    except Exception:
        return data


def analyze_song_chords(
    original_audio_path: Path,
    stem_paths: Optional[Dict[str, Path]] = None,
    beats_per_bar: int = 4,
    song_title: str = "",
    artist_hint: str = "",
    on_progress: Optional[Callable[[int, str], None]] = None,
) -> Dict[str, Any]:
    """
    Analyze beat grid, BPM, musical key, and beat-aligned chords.
    If Demucs stem_paths are provided, uses harmonic stems for dramatically
    cleaner chord detection and drum stem for tighter beat tracking.
    """
    sr = 22050
    hop_length = 512

    # Overlap internet chord lookup with audio loading + beat/chord DSP!
    inet_executor = ThreadPoolExecutor(max_workers=1) if song_title else None
    inet_future = (
        inet_executor.submit(fetch_internet_chords, song_title, artist_hint)
        if inet_executor is not None
        else None
    )

    try:
        y_orig = _load_mono(original_audio_path, sr=sr)
        if y_orig is None or len(y_orig) == 0:
            raise ValueError("Unable to load audio for chord analysis.")

        duration = float(len(y_orig) / sr)
        n_samples = len(y_orig)

        # Load isolated stems when available
        y_guitar = _load_mono(stem_paths.get("guitar") if stem_paths else None, sr, n_samples)
        y_piano = _load_mono(stem_paths.get("piano") if stem_paths else None, sr, n_samples)
        y_other = _load_mono(stem_paths.get("other") if stem_paths else None, sr, n_samples)
        y_bass = _load_mono(stem_paths.get("bass") if stem_paths else None, sr, n_samples)
        y_drums = _load_mono(stem_paths.get("drums") if stem_paths else None, sr, n_samples)
        y_vocals = _load_mono(stem_paths.get("vocals") if stem_paths else None, sr, n_samples)

        if on_progress:
            on_progress(45, "Memisahkan ritme drum & instrumen harmonik...")

        # 1. Studio-grade unbiased beat tracking & tempo lock (single shared HPSS!)
        y_rhythm = y_orig
        y_harm_hpss: Optional[np.ndarray] = None
        if y_drums is not None and float(np.sqrt(np.mean(y_drums**2))) > 0.01:
            y_rhythm = 0.72 * y_drums + 0.28 * y_orig
        else:
            y_harm_hpss, y_perc = _fast_hpss(y_orig)
            if float(np.sqrt(np.mean(y_perc**2))) > 0.008:
                y_rhythm = 0.65 * y_perc + 0.35 * y_orig

        if on_progress:
            on_progress(62, "Mendeteksi tempo (BPM) & ketukan bar...")
        bpm, beat_times = _estimate_studio_beat_grid(y_rhythm, sr=sr, duration=duration)

        internet_ref = None
        if inet_future is not None:
            try:
                internet_ref = inet_future.result(timeout=8)
            except Exception:
                internet_ref = None

        if on_progress:
            on_progress(75, "Mengenali chord gitar & mencocokkan referensi internet...")

        # 2. Decode full-instrument chords, key, fillRole & beat-adaptive accompaniment groove
        decoded = _decode_chords_for_beat_grid(
            beat_times=beat_times,
            beat_ends=None,
            duration=duration,
            bpm=bpm,
            y_orig=y_orig,
            y_guitar=y_guitar,
            y_piano=y_piano,
            y_other=y_other,
            y_bass=y_bass,
            y_drums=y_drums,
            sr=sr,
            hop_length=hop_length,
            beats_per_bar=beats_per_bar,
            align_downbeat=True,
            internet_ref=internet_ref,
            y_harm_precomputed=y_harm_hpss,
        )

        if on_progress:
            on_progress(88, "Memetakan struktur bagian lagu (Intro / Verse / Chorus)...")

        return {
            "bpm": bpm,
            "timeSignature": f"{beats_per_bar}/4",
            "beatsPerBar": beats_per_bar,
            "key": decoded["key"],
            "useFlats": decoded["useFlats"],
            "duration": round(duration, 3),
            "tuningCents": decoded["tuningCents"],
            "rhythmVersion": 2,
            "internetMatch": decoded["internetMatch"],
            "sectionsVersion": SECTIONS_VERSION,
            "sections": detect_song_sections(
                decoded["beats"],
                duration=duration,
                beats_per_bar=beats_per_bar,
                y_orig=y_orig,
                y_vocals=y_vocals,
                sr=sr,
                title=song_title,
                artist_hint=artist_hint,
            ),
            "uniqueChords": decoded["uniqueChords"],
            "beats": decoded["beats"],
        }
    finally:
        if inet_executor is not None:
            inet_executor.shutdown(wait=False)
