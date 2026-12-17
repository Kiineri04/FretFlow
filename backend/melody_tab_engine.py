"""
AI Melody Tab Transcription Engine v3 for Korda (Melodi Vokal & Melodi Lead).

Pipeline:
  1. True Stem Isolation: Uses Demucs 6-stem vocals.mp3 & guitar.mp3 when saved on disk,
     or runs GPU-accelerated htdemucs_6s in-memory on original.mp3 so Melodi Vokal
     hears ONLY the isolated singer and Melodi Lead hears ONLY the isolated lead guitar
     (without modifying 6-Stem Mixer disk state).
  2. Multi-Harmonic CQT + Vectorized Viterbi HMM Pitch Tracking: Computes 36-bin/octave
     CQT harmonic salience across MIDI 40..84 with adaptive silence/tonality thresholds,
     instrument-specific range priors (vocal D3..G5 vs upper-voice lead guitar), and
     Viterbi decoding to eliminate octave jumps & single-frame glitches.
  3. Calm 8th-Note Quantization + Ergonomic Guitar Fretboard Mapping: Quantizes onto
     clean 8th-note phrasing, ties sustained notes cleanly across beats/barlines, and
     maps concert pitches to optimal guitar (string, fret) positions with Viterbi DP.
"""

from __future__ import annotations

import math
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfiltfilt

MELODY_TAB_VERSION = 3

STD_STRINGS = ["e", "B", "G", "D", "A", "E"]
STD_MIDI = [64, 59, 55, 50, 45, 40]  # string index 0..5 (high e -> low E)

_DEMUCS_MELODY_LOCK = threading.Lock()

NOTE_NAME_TO_PC = {
    "C": 0,
    "C#": 1,
    "Db": 1,
    "D": 2,
    "D#": 3,
    "Eb": 3,
    "E": 4,
    "F": 5,
    "F#": 6,
    "Gb": 6,
    "G": 7,
    "G#": 8,
    "Ab": 8,
    "A": 9,
    "A#": 10,
    "Bb": 10,
    "B": 11,
}


def _resample_to_22k(mono: np.ndarray, sr: int) -> np.ndarray:
    arr = mono.astype(np.float32, copy=False)
    if sr == 44100:
        return resample_poly(arr, 1, 2).astype(np.float32)
    if sr == 22050:
        return arr
    g = math.gcd(22050, int(sr))
    return resample_poly(arr, 22050 // g, int(sr) // g).astype(np.float32)


def _load_audio_22k(path: Path, stereo: bool = False) -> Tuple[Optional[np.ndarray], int]:
    """Load audio quickly via soundfile + resample_poly to 22050 Hz."""
    if not path or not path.exists():
        return None, 22050
    try:
        data, sr = sf.read(str(path), dtype="float32", always_2d=True)
    except Exception:
        try:
            y, sr_out = librosa.load(str(path), sr=22050, mono=(not stereo))
            return y.astype(np.float32), int(sr_out)
        except Exception:
            return None, 22050

    if data.size == 0:
        return None, 22050

    if not stereo or data.shape[1] < 2:
        mono = np.mean(data, axis=1)
        return _resample_to_22k(mono, int(sr)), 22050

    left = _resample_to_22k(data[:, 0], int(sr))
    right = _resample_to_22k(data[:, 1], int(sr))
    return np.stack([left, right], axis=0), 22050


def _isolate_vocal_fallback_22k(stereo_22k: np.ndarray, sr: int = 22050) -> np.ndarray:
    """Fallback STFT Mid-Side vocal isolation if Demucs is unavailable."""
    if stereo_22k.ndim != 2 or stereo_22k.shape[0] < 2:
        mono = stereo_22k.squeeze().astype(np.float32)
    else:
        mid = 0.5 * (stereo_22k[0] + stereo_22k[1])
        side = 0.5 * (stereo_22k[0] - stereo_22k[1])
        S_mid = librosa.stft(mid, n_fft=2048, hop_length=512)
        S_side = librosa.stft(side, n_fft=2048, hop_length=512)
        mag_m = np.abs(S_mid)
        mag_s = np.abs(S_side)
        mask = (mag_m ** 2) / (mag_m ** 2 + 1.6 * (mag_s ** 2) + 1e-8)
        freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)[:, None]
        band = np.where((freqs >= 160.0) & (freqs <= 3600.0), 1.0, 0.08).astype(np.float32)
        mono = librosa.istft(S_mid * mask * band, hop_length=512, length=len(mid)).astype(
            np.float32
        )
    sos = butter(4, [160.0, 3600.0], btype="bandpass", fs=sr, output="sos")
    return sosfiltfilt(sos, mono).astype(np.float32)


def _isolate_lead_fallback_22k(mono_22k: np.ndarray, sr: int = 22050) -> np.ndarray:
    """Fallback bandpass lead isolation if Demucs is unavailable."""
    sos = butter(4, [220.0, 3600.0], btype="bandpass", fs=sr, output="sos")
    return sosfiltfilt(sos, mono_22k).astype(np.float32)


def _get_isolated_vocal_and_guitar_22k(
    song_dir: Path,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], bool]:
    """
    Obtain truly separated vocal & lead guitar 22050 Hz mono waveforms.
    Uses saved 6-stem MP3s if present, or runs in-memory GPU Demucs on original.mp3.
    Returns: (y_vocal_22k, y_lead_22k, used_stems)
    """
    vocals_stem = song_dir / "stems" / "vocals.mp3"
    guitar_stem = song_dir / "stems" / "guitar.mp3"
    other_stem = song_dir / "stems" / "other.mp3"
    orig_mp3 = song_dir / "original.mp3"

    if vocals_stem.exists() and guitar_stem.exists():
        y_voc, _ = _load_audio_22k(vocals_stem, stereo=False)
        y_gtr, _ = _load_audio_22k(guitar_stem, stereo=False)
        if y_gtr is not None and len(y_gtr) > 0 and other_stem.exists():
            p90_g = float(np.percentile(np.abs(y_gtr), 90))
            if p90_g < 0.015:
                y_oth, _ = _load_audio_22k(other_stem, stereo=False)
                if y_oth is not None and len(y_oth) == len(y_gtr):
                    y_gtr = (0.85 * y_oth + 0.5 * y_gtr).astype(np.float32)
        return y_voc, y_gtr, True

    if not orig_mp3.exists():
        return None, None, False

    # Try GPU-accelerated Demucs htdemucs_6s in-memory separation (does NOT write partial stems to disk)
    try:
        import torch
        from demucs.apply import apply_model
        from audio_pipeline import _get_demucs_model

        data, sr = sf.read(str(orig_mp3), dtype="float32", always_2d=True)
        if data.size == 0:
            return None, None, False

        if data.shape[1] == 1:
            stereo = np.repeat(data, 2, axis=1)
        else:
            stereo = data[:, :2]

        with _DEMUCS_MELODY_LOCK:
            model, device = _get_demucs_model()
            model_sr = int(getattr(model, "samplerate", 44100) or 44100)
            if int(sr) != model_sr:
                g = math.gcd(model_sr, int(sr))
                stereo = resample_poly(stereo, model_sr // g, int(sr) // g, axis=0).astype(
                    np.float32
                )

            wav = None
            sources = None
            try:
                wav = torch.from_numpy(stereo.T.copy()).unsqueeze(0).to(device)
                with torch.no_grad():
                    sources = apply_model(
                        model,
                        wav,
                        device=device,
                        shifts=0,
                        split=True,
                        overlap=0.15,
                        progress=False,
                    )[0]
                src_names = list(model.sources)

                voc_mono = (
                    sources[src_names.index("vocals")].mean(dim=0).detach().cpu().numpy()
                    if "vocals" in src_names
                    else None
                )
                gtr_mono = (
                    sources[src_names.index("guitar")].mean(dim=0).detach().cpu().numpy()
                    if "guitar" in src_names
                    else None
                )
                oth_mono = (
                    sources[src_names.index("other")].mean(dim=0).detach().cpu().numpy()
                    if "other" in src_names
                    else None
                )
            finally:
                del wav, sources
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()

        y_voc = _resample_to_22k(voc_mono, model_sr) if voc_mono is not None else None
        y_gtr = _resample_to_22k(gtr_mono, model_sr) if gtr_mono is not None else None
        y_oth = _resample_to_22k(oth_mono, model_sr) if oth_mono is not None else None

        if y_gtr is not None and y_oth is not None:
            p90_g = float(np.percentile(np.abs(y_gtr), 90))
            if p90_g < 0.015:
                y_gtr = (0.85 * y_oth + 0.5 * y_gtr).astype(np.float32)

        if y_voc is not None or y_gtr is not None:
            return y_voc, y_gtr, True
    except Exception:
        pass

    # Safe non-Demucs fallback if GPU/model loading unexpectedly fails
    orig_stereo, sr_22 = _load_audio_22k(orig_mp3, stereo=True)
    if orig_stereo is None:
        return None, None, False
    y_voc = _isolate_vocal_fallback_22k(orig_stereo, sr=sr_22)
    mono_22k = (
        0.5 * (orig_stereo[0] + orig_stereo[1])
        if orig_stereo.ndim == 2 and orig_stereo.shape[0] >= 2
        else orig_stereo.squeeze().astype(np.float32)
    )
    y_gtr = _isolate_lead_fallback_22k(mono_22k, sr=sr_22)
    return y_voc, y_gtr, False


def _parse_key_scale_pcs(key_label: str) -> Set[int]:
    """Convert key label like 'F# Minor' or 'C Major' into 7 diatonic pitch classes."""
    parts = (key_label or "").strip().split()
    if not parts:
        return set()
    root_pc = NOTE_NAME_TO_PC.get(parts[0])
    if root_pc is None:
        return set()
    mode = parts[1].lower() if len(parts) > 1 else "major"
    intervals = [0, 2, 3, 5, 7, 8, 10] if "minor" in mode else [0, 2, 4, 5, 7, 9, 11]
    return {(root_pc + iv) % 12 for iv in intervals}


def _extract_cqt_viterbi_melody(
    y: np.ndarray,
    sr: int = 22050,
    mode: str = "vocal",
    scale_pcs: Optional[Set[int]] = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Track fundamental melody pitch (MIDI 40..84, or -1 for rest) using:
      - 36-bin/octave CQT (3 bins per semitone for +-33 cents vibrato tolerance)
      - Fundamental-capped multi-harmonic salience (h1 + 0.62*h2 + 0.40*h3 + 0.24*h4)
      - Mode-specific register prior (vocal human range vs lead upper voice)
      - Vectorized 46-state Viterbi HMM decoding with explicit unvoiced/rest state
    """
    hop = 512
    n_bins = 76 * 3  # 228 bins from E2 (~82.4 Hz) up to ~6525 Hz (< 11025 Hz Nyquist)
    C = np.abs(
        librosa.cqt(
            y,
            sr=sr,
            hop_length=hop,
            fmin=float(librosa.note_to_hz("E2")),
            n_bins=n_bins,
            bins_per_octave=36,
        )
    )
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)

    n_frames = min(C.shape[1], len(rms), len(onset_env))
    if n_frames == 0:
        return np.zeros(0), np.zeros(0, dtype=np.int32), np.zeros(0)

    C = C[:, :n_frames]
    rms = rms[:n_frames]
    onset_env = onset_env[:n_frames]

    p95_global = float(np.percentile(C, 95)) if C.size > 0 else 1.0
    C_norm = np.log1p(12.0 * C / max(1e-6, p95_global))

    def _band(bin_idx: int) -> np.ndarray:
        lo = max(0, bin_idx - 1)
        hi = min(n_bins - 1, bin_idx + 1)
        return np.maximum(np.maximum(C_norm[lo], C_norm[bin_idx]), C_norm[hi])

    # Candidate semitones: MIDI 40 (E2) .. MIDI 84 (C6) -> 45 pitches
    midi_min = 40
    num_notes = 45
    salience = np.zeros((num_notes, n_frames), dtype=np.float64)

    for k in range(num_notes):
        c_bin = k * 3
        h1 = _band(c_bin)
        h2 = np.minimum(_band(c_bin + 36), 1.8 * h1)
        h3 = np.minimum(_band(c_bin + 57), 1.6 * h1)
        h4 = np.minimum(_band(c_bin + 72), 1.4 * h1)
        score = h1 + 0.62 * h2 + 0.40 * h3 + 0.24 * h4

        midi_val = midi_min + k
        if mode == "vocal":
            # Natural vocal center D3..G5 (50..79)
            if midi_val < 46:
                score *= 0.72
            elif midi_val > 81:
                score *= 0.78
            elif 52 <= midi_val <= 77:
                score *= 1.06
        else:
            # Lead guitar prefers upper melody line over low chord roots
            if midi_val < 48:
                score *= 0.75
            else:
                upper_bias = 1.0 + min(0.18, max(0.0, (midi_val - 52) * 0.008))
                score *= upper_bias

        salience[k] = score

    # Subtle diatonic scale prior when key is known
    mean_peak = float(np.mean(np.max(salience, axis=0))) if n_frames > 0 else 1.0
    if scale_pcs:
        for k in range(num_notes):
            if ((midi_min + k) % 12) in scale_pcs:
                salience[k] += 0.07 * mean_peak

    # Silence + tonal salience floor
    rms_p90 = float(np.percentile(rms, 90)) if n_frames > 0 else 0.05
    rms_floor = max(0.008, (0.11 if mode == "vocal" else 0.14) * rms_p90)
    peak_s = np.max(salience, axis=0)
    s_p90 = float(np.percentile(peak_s, 90)) if n_frames > 0 else 1.0

    num_states = num_notes + 1  # state 0 = Unvoiced / Rest, states 1..45 = MIDI 40..84
    emission = np.empty((num_states, n_frames), dtype=np.float64)

    silent_mask = (rms < rms_floor) | (peak_s < 0.24 * s_p90)
    rest_score = np.where(silent_mask, peak_s + 2.5, 0.42 * s_p90)
    emission[0] = rest_score

    voiced_scores = salience.copy()
    voiced_scores[:, silent_mask] = -5.0
    emission[1:] = voiced_scores

    # Precompute 46x46 transition matrix
    trans = np.zeros((num_states, num_states), dtype=np.float64)
    trans[0, 0] = 0.0
    trans[0, 1:] = -0.48
    trans[1:, 0] = -0.48
    for s1 in range(1, num_states):
        for s2 in range(1, num_states):
            diff = abs(s2 - s1)
            if diff == 0:
                trans[s1, s2] = 0.0
            elif diff <= 4:
                trans[s1, s2] = -0.22 * diff
            elif diff <= 11:
                trans[s1, s2] = -0.95 - 0.10 * diff
            elif diff == 12:
                trans[s1, s2] = -3.4
            else:
                trans[s1, s2] = -4.2

    # Vectorized Viterbi forward pass
    backptr = np.zeros((n_frames, num_states), dtype=np.int16)
    v = emission[:, 0].copy()

    for t in range(1, n_frames):
        scores = v[:, None] + trans
        best_prev = np.argmax(scores, axis=0)
        backptr[t] = best_prev
        v = scores[best_prev, np.arange(num_states)] + emission[:, t]

    path_states = np.zeros(n_frames, dtype=np.int32)
    path_states[-1] = int(np.argmax(v))
    for t in range(n_frames - 1, 0, -1):
        path_states[t - 1] = int(backptr[t, path_states[t]])

    midi_path = np.where(path_states == 0, -1, (midi_min - 1) + path_states).astype(
        np.int32
    )

    # Drop isolated voiced runs shorter than 4 frames (~92ms)
    i = 0
    while i < n_frames:
        if midi_path[i] < 0:
            i += 1
            continue
        j = i
        while j < n_frames and midi_path[j] >= 0:
            j += 1
        if (j - i) < 4:
            midi_path[i:j] = -1
        i = j

    frame_times = librosa.frames_to_time(np.arange(n_frames), sr=sr, hop_length=hop)
    return frame_times, midi_path, onset_env


def _apply_vocal_gate_fallback(
    frame_times: np.ndarray,
    midi_path: np.ndarray,
    lyrics: Any,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> np.ndarray:
    """When Demucs wasn't used, mute non-vocal instrumental sections via lyrics/sections."""
    if len(frame_times) == 0:
        return midi_path

    out = midi_path.copy()
    if isinstance(lyrics, dict) and lyrics.get("synced"):
        lines = lyrics.get("lines") or []
        if len(lines) >= 6:
            in_lyric = np.zeros(len(out), dtype=bool)
            for ln in lines:
                t0 = float(ln.get("time") or 0.0) - 0.35
                t1 = float(ln.get("endTime") or (t0 + 2.0)) + 0.45
                lo = int(np.searchsorted(frame_times, t0, side="left"))
                hi = int(np.searchsorted(frame_times, t1, side="right"))
                if hi > lo:
                    in_lyric[lo:hi] = True
            out[~in_lyric] = -1
            return out

    if sections:
        for sec in sections:
            kind = str(sec.get("kind") or "").lower()
            if kind in {"intro", "solo", "interlude"}:
                s0 = float(sec.get("startTime") or 0.0)
                s1 = float(sec.get("endTime") or 0.0)
                if s1 > s0:
                    lo = int(np.searchsorted(frame_times, s0, side="left"))
                    hi = int(np.searchsorted(frame_times, s1, side="right"))
                    if hi > lo:
                        out[lo:hi] = -1
    return out


def _clamp_guitar_concert_midi(midi_int: int) -> int:
    """Keep true concert pitch; only fold by octave if strictly outside guitar range 40..84."""
    m = int(midi_int)
    while m < 40:
        m += 12
    while m > 84:
        m -= 12
    return m


def _viterbi_guitar_fingering(
    note_events: List[Dict[str, Any]],
    tuning_midi: List[int],
) -> List[Tuple[int, int]]:
    """
    Find ergonomic sequence of (string_idx, fret) positions across melody note events.
    Enforces identical (string, fret) for tied continuation notes.
    """
    if not note_events:
        return []

    candidates_per_note: List[List[Tuple[int, int, float]]] = []
    for ev in note_events:
        target_midi = _clamp_guitar_concert_midi(int(ev["midi"]))
        cands: List[Tuple[int, int, float]] = []
        for s_idx, open_midi in enumerate(tuning_midi):
            fret = target_midi - open_midi
            if 0 <= fret <= 20:
                # Prefer comfortable mid-neck lead box (frets 5..12) and D/G/B/e strings
                box_penalty = (
                    0.0
                    if 4 <= fret <= 12
                    else (1.1 if 1 <= fret <= 3 else (1.5 if fret == 0 else (fret - 12) * 0.7))
                )
                str_penalty = 0.0 if s_idx <= 3 else 0.7
                cands.append((s_idx, fret, box_penalty + str_penalty))
        if not cands:
            cands.append((0, max(0, min(22, target_midi - tuning_midi[0])), 4.0))
        candidates_per_note.append(cands)

    n = len(note_events)
    dp: List[List[float]] = []
    back: List[List[int]] = []

    dp0 = [c[2] for c in candidates_per_note[0]]
    dp.append(dp0)
    back.append([-1] * len(dp0))

    for i in range(1, n):
        prev_cands = candidates_per_note[i - 1]
        cur_cands = candidates_per_note[i]
        is_tie = bool(note_events[i].get("tie"))
        cur_dp = [1e9] * len(cur_cands)
        cur_back = [0] * len(cur_cands)

        for ci, (s2, f2, u_cost) in enumerate(cur_cands):
            best_val = 1e9
            best_pi = 0
            for pi, (s1, f1, _) in enumerate(prev_cands):
                if is_tie and (s1 != s2 or f1 != f2):
                    continue
                if is_tie:
                    trans = 0.0
                else:
                    df = abs(f2 - f1)
                    ds = abs(s2 - s1)
                    hand_bonus = -0.35 if (df <= 3 and f1 > 0 and f2 > 0) else 0.0
                    trans = 1.35 * df + 1.8 * ds + hand_bonus
                cand_val = dp[i - 1][pi] + trans + u_cost
                if cand_val < best_val:
                    best_val = cand_val
                    best_pi = pi

            if is_tie and best_val >= 1e8:
                best_pi = int(np.argmin(dp[i - 1]))
                best_val = dp[i - 1][best_pi] + 50.0 + u_cost

            cur_dp[ci] = best_val
            cur_back[ci] = best_pi

        dp.append(cur_dp)
        back.append(cur_back)

    chosen_idx = [0] * n
    chosen_idx[-1] = int(np.argmin(dp[-1]))
    for i in range(n - 2, -1, -1):
        chosen_idx[i] = back[i + 1][chosen_idx[i + 1]]

    result: List[Tuple[int, int]] = []
    for i in range(n):
        if i > 0 and note_events[i].get("tie"):
            result.append(result[-1])
        else:
            s_idx, fret, _ = candidates_per_note[i][chosen_idx[i]]
            result.append((s_idx, fret))
    return result


def _decompose_slots_to_durations(
    total_slots: int, slots_per_whole: int
) -> List[Tuple[int, bool]]:
    """Break `total_slots` into standard musical durations (1, 2, 4, 8, 16 + dotted)."""
    table: List[Tuple[int, int, bool]] = []
    for dur in (1, 2, 4, 8, 16):
        base_slots = max(1, round(slots_per_whole / dur))
        dotted_slots = round(base_slots * 1.5)
        if dur in (2, 4, 8) and dotted_slots > base_slots:
            table.append((dotted_slots, dur, True))
        table.append((base_slots, dur, False))

    seen_s: Set[int] = set()
    ordered: List[Tuple[int, int, bool]] = []
    for s_len, dur, dotted in sorted(table, key=lambda x: (-x[0], x[1], x[2])):
        if s_len >= 1 and s_len not in seen_s:
            seen_s.add(s_len)
            ordered.append((s_len, dur, dotted))

    out: List[Tuple[int, bool]] = []
    rem = max(1, total_slots)
    while rem > 0:
        picked = None
        for s_len, dur, dotted in ordered:
            if s_len <= rem:
                picked = (s_len, dur, dotted)
                break
        if picked is None:
            out.append((16 if slots_per_whole >= 12 else 8, False))
            break
        out.append((picked[1], picked[2]))
        rem -= picked[0]
    return out


def _quantize_track_to_measures(
    beats: List[Dict[str, Any]],
    beats_per_bar: int,
    bpm: float,
    sections: List[Dict[str, Any]],
    frame_times: np.ndarray,
    midi_path: np.ndarray,
    onset_env: np.ndarray,
    track_id: str,
    track_name: str,
    instrument: str,
) -> Dict[str, Any]:
    """Quantize discrete CQT+Viterbi MIDI frames onto a calm 8th-note grid per bar."""
    subs_per_beat = 2
    slots_per_whole = 4 * subs_per_beat

    bars_map: Dict[int, List[Dict[str, Any]]] = {}
    for b in beats:
        bar_num = int(b.get("bar") or 1)
        bars_map.setdefault(bar_num, []).append(b)
    bar_numbers = sorted(bars_map.keys())

    sec_by_bar: Dict[int, Dict[str, Any]] = {}
    for sec in sections or []:
        sb = int(sec.get("startBar") or 0)
        if sb > 0 and sb not in sec_by_bar:
            sec_by_bar[sb] = sec

    onset_thresh = float(np.percentile(onset_env, 86)) if len(onset_env) > 0 else 1.0

    # Slot quantization: (midi_or_None, is_reattack, t_start, t_end)
    bar_slots: Dict[int, List[Tuple[Optional[int], bool, float, float]]] = {}
    for bar_num in bar_numbers:
        b_list = bars_map[bar_num]
        slots: List[Tuple[Optional[int], bool, float, float]] = []
        for bt in b_list:
            t0 = float(bt.get("start") or 0.0)
            t1 = max(t0 + 0.04, float(bt.get("end") or t0 + 0.5))
            step = (t1 - t0) / subs_per_beat
            for s in range(subs_per_beat):
                st = t0 + s * step
                en = t0 + (s + 1) * step if s < subs_per_beat - 1 else t1
                f_lo = int(np.searchsorted(frame_times, st, side="left"))
                f_hi = int(np.searchsorted(frame_times, en, side="right"))
                if f_hi <= f_lo:
                    slots.append((None, False, st, en))
                    continue

                seg = midi_path[f_lo:f_hi]
                voiced_vals = seg[seg >= 0]
                if len(voiced_vals) < max(1, (f_hi - f_lo) * 0.45):
                    slots.append((None, False, st, en))
                    continue

                uniq, counts = np.unique(voiced_vals, return_counts=True)
                best_midi = int(uniq[int(np.argmax(counts))])
                peak_onset = float(np.max(onset_env[f_lo:f_hi])) if f_hi > f_lo else 0.0
                is_reattack = peak_onset >= onset_thresh
                slots.append((best_midi, is_reattack, st, en))
        bar_slots[bar_num] = slots

    # 3 anti-wobble smoothing passes across each bar's 8th-note slots
    for bar_num in bar_numbers:
        sl = bar_slots[bar_num]
        for i in range(1, len(sl) - 1):
            if sl[i][0] is None and sl[i - 1][0] is not None and sl[i - 1][0] == sl[i + 1][0]:
                sl[i] = (sl[i - 1][0], False, sl[i][2], sl[i][3])
        for i in range(1, len(sl) - 1):
            mc, mp, mn = sl[i][0], sl[i - 1][0], sl[i + 1][0]
            if mc is not None and mp is not None and mp == mn and abs(mc - mp) <= 1:
                sl[i] = (mp, False, sl[i][2], sl[i][3])
        for i in range(len(sl)):
            if sl[i][0] is None:
                continue
            prev_none = i == 0 or sl[i - 1][0] is None
            next_none = i == len(sl) - 1 or sl[i + 1][0] is None
            if prev_none and next_none and not sl[i][1]:
                sl[i] = (None, False, sl[i][2], sl[i][3])

    measures_out: List[Dict[str, Any]] = []
    flat_note_events: List[Dict[str, Any]] = []
    flat_note_targets: List[Tuple[int, int]] = []
    prev_bar_end_midi: Optional[int] = None

    for m_idx, bar_num in enumerate(bar_numbers):
        sl = bar_slots[bar_num]
        m_start = sl[0][2]
        m_end = sl[-1][3]
        sec_info = sec_by_bar.get(bar_num)

        has_any_note = any(item[0] is not None for item in sl)
        if not has_any_note:
            prev_bar_end_midi = None
            m_dict: Dict[str, Any] = {
                "number": bar_num,
                "isEmptyRest": True,
                "startSec": round(m_start, 4),
                "endSec": round(m_end, 4),
                "beats": [
                    {
                        "id": f"{track_id}-m{bar_num}-rest",
                        "duration": 1,
                        "dotted": False,
                        "rest": True,
                        "startSec": round(m_start, 4),
                        "endSec": round(m_end, 4),
                        "notes": [],
                    }
                ],
            }
            if m_idx == 0:
                m_dict["timeSignature"] = [beats_per_bar, 4]
                if bpm > 0:
                    m_dict["tempo"] = int(round(bpm))
            if sec_info:
                m_dict["marker"] = sec_info.get("label")
                m_dict["markerKind"] = sec_info.get("kind")
            measures_out.append(m_dict)
            continue

        runs: List[Dict[str, Any]] = []
        idx = 0
        while idx < len(sl):
            cur_midi = sl[idx][0]
            j = idx + 1
            while j < len(sl):
                nxt_midi, nxt_reattack, _, _ = sl[j]
                if nxt_midi != cur_midi:
                    break
                if cur_midi is not None and nxt_reattack and (j - idx) >= 2:
                    break
                j += 1

            is_cross_bar_tie = (
                cur_midi is not None
                and idx == 0
                and prev_bar_end_midi == cur_midi
                and not sl[0][1]
            )
            runs.append(
                {
                    "midi": cur_midi,
                    "slots": j - idx,
                    "startSec": sl[idx][2],
                    "endSec": sl[j - 1][3],
                    "tieFromPrev": is_cross_bar_tie,
                }
            )
            idx = j

        prev_bar_end_midi = sl[-1][0]

        beats_out: List[Dict[str, Any]] = []
        b_counter = 0
        for run in runs:
            midi_val = run["midi"]
            parts = _decompose_slots_to_durations(run["slots"], slots_per_whole)
            total_run_slots = max(1, run["slots"])
            run_span = max(0.04, run["endSec"] - run["startSec"])
            t_cur = run["startSec"]

            for p_idx, (dur, dotted) in enumerate(parts):
                part_slots = (1.5 if dotted else 1.0) * (slots_per_whole / dur)
                frac = min(1.0, part_slots / total_run_slots)
                p_end = (
                    run["endSec"]
                    if p_idx == len(parts) - 1
                    else min(run["endSec"], t_cur + run_span * frac)
                )

                b_id = f"{track_id}-m{bar_num}-b{b_counter}"
                b_counter += 1

                if midi_val is None:
                    beats_out.append(
                        {
                            "id": b_id,
                            "duration": dur,
                            "dotted": dotted,
                            "rest": True,
                            "startSec": round(t_cur, 4),
                            "endSec": round(p_end, 4),
                            "notes": [],
                        }
                    )
                else:
                    is_tie = bool(run["tieFromPrev"] if p_idx == 0 else True)
                    beats_out.append(
                        {
                            "id": b_id,
                            "duration": dur,
                            "dotted": dotted,
                            "rest": False,
                            "startSec": round(t_cur, 4),
                            "endSec": round(p_end, 4),
                            "notes": [{"string": 0, "fret": 0, "tie": is_tie or None}],
                        }
                    )
                    flat_note_events.append(
                        {
                            "midi": midi_val,
                            "tie": is_tie,
                            "startSec": t_cur,
                            "endSec": p_end,
                        }
                    )
                    flat_note_targets.append((m_idx, len(beats_out) - 1))

                t_cur = p_end

        m_dict = {
            "number": bar_num,
            "isEmptyRest": False,
            "startSec": round(m_start, 4),
            "endSec": round(m_end, 4),
            "beats": beats_out,
        }
        if m_idx == 0:
            m_dict["timeSignature"] = [beats_per_bar, 4]
            if bpm > 0:
                m_dict["tempo"] = int(round(bpm))
        if sec_info:
            m_dict["marker"] = sec_info.get("label")
            m_dict["markerKind"] = sec_info.get("kind")
        measures_out.append(m_dict)

    fingerings = _viterbi_guitar_fingering(flat_note_events, STD_MIDI)

    for ev_idx, ((m_i, b_i), (s_idx, fret)) in enumerate(zip(flat_note_targets, fingerings)):
        note_obj = measures_out[m_i]["beats"][b_i]["notes"][0]
        note_obj["string"] = int(s_idx)
        note_obj["fret"] = int(fret)
        if not note_obj.get("tie"):
            note_obj.pop("tie", None)

        if ev_idx + 1 < len(flat_note_events):
            cur_ev = flat_note_events[ev_idx]
            nxt_ev = flat_note_events[ev_idx + 1]
            if not nxt_ev.get("tie") and (nxt_ev["startSec"] - cur_ev["endSec"]) < 0.05:
                s2, f2 = fingerings[ev_idx + 1]
                dur_sec = cur_ev["endSec"] - cur_ev["startSec"]
                if s2 == s_idx and dur_sec <= 0.36:
                    diff = f2 - fret
                    if diff in (2, 3):
                        note_obj["slide"] = "up"
                    elif diff in (-2, -3):
                        note_obj["slide"] = "down"
                    elif diff in (1, -1):
                        note_obj["hammer"] = True

    return {
        "id": track_id,
        "name": track_name,
        "instrument": instrument,
        "strings": STD_STRINGS,
        "tuningMidi": STD_MIDI,
        "capo": 0,
        "measures": measures_out,
    }


def extract_song_melody_tabs(
    song_dir: Path, song_data: Dict[str, Any]
) -> Dict[str, Any]:
    """
    Extract separated Vocal Melody & Lead Guitar Melody tabs using GPU Demucs +
    Multi-Harmonic CQT Viterbi pitch tracking.
    """
    beats = list(song_data.get("beats") or [])
    if not beats:
        return {"found": False, "melodyVersion": MELODY_TAB_VERSION, "tracks": []}

    bpm = float(song_data.get("bpm") or 120.0)
    beats_per_bar = int(song_data.get("beatsPerBar") or 4)
    sections = list(song_data.get("sections") or [])
    scale_pcs = _parse_key_scale_pcs(str(song_data.get("key") or ""))

    y_vocal, y_lead, used_stems = _get_isolated_vocal_and_guitar_22k(song_dir)
    tracks: List[Dict[str, Any]] = []

    if y_vocal is not None and len(y_vocal) > 0:
        ft_v, mp_v, oe_v = _extract_cqt_viterbi_melody(
            y_vocal, sr=22050, mode="vocal", scale_pcs=scale_pcs
        )
        if not used_stems:
            mp_v = _apply_vocal_gate_fallback(
                ft_v, mp_v, song_data.get("lyrics"), sections=sections
            )
        tracks.append(
            _quantize_track_to_measures(
                beats=beats,
                beats_per_bar=beats_per_bar,
                bpm=bpm,
                sections=sections,
                frame_times=ft_v,
                midi_path=mp_v,
                onset_env=oe_v,
                track_id="melody-vocal",
                track_name="Melodi Vokal",
                instrument="Vocal Melody (Guitar Tab)",
            )
        )

    if y_lead is not None and len(y_lead) > 0:
        ft_l, mp_l, oe_l = _extract_cqt_viterbi_melody(
            y_lead, sr=22050, mode="lead", scale_pcs=scale_pcs
        )
        tracks.append(
            _quantize_track_to_measures(
                beats=beats,
                beats_per_bar=beats_per_bar,
                bpm=bpm,
                sections=sections,
                frame_times=ft_l,
                midi_path=mp_l,
                onset_env=oe_l,
                track_id="melody-lead",
                track_name="Melodi Lead",
                instrument="Lead Guitar Melody",
            )
        )

    if not tracks:
        return {"found": False, "melodyVersion": MELODY_TAB_VERSION, "tracks": []}

    return {
        "found": True,
        "melodyVersion": MELODY_TAB_VERSION,
        "usedStems": used_stems,
        "tempo": int(round(bpm)),
        "tracks": tracks,
    }
