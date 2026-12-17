"""
AI Melody Tab Transcription Engine for Korda (Melodi Vokal & Melodi Lead).

Extracts single-note melody tablature directly from each song's audio:
  - Track 1: Melodi Vokal (Demucs vocals.mp3 if present, else STFT Mid-Side
    spectral center isolation + 160–3600 Hz vocal band from original.mp3)
  - Track 2: Melodi Lead (Demucs guitar.mp3 if present, else HPSS harmonic
    component + 210 Hz high-pass filter from original.mp3)
  - Pitch tracking via fast YIN + adaptive RMS/flatness voicing mask +
    octave stabilization + key-aware rhythmic quantization
  - Ergonomic guitar fretboard mapping via Viterbi DP over (string, fret)
    keeping tied notes locked to identical frets and annotating slides / H-P.
"""

from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import butter, medfilt, resample_poly, sosfiltfilt

MELODY_TAB_VERSION = 2

STD_STRINGS = ["e", "B", "G", "D", "A", "E"]
STD_MIDI = [64, 59, 55, 50, 45, 40]  # string index 0..5 (high e -> low E)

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
        arr = np.mean(data, axis=1).astype(np.float32)
        if sr == 44100:
            arr = resample_poly(arr, 1, 2).astype(np.float32)
        elif sr != 22050:
            g = math.gcd(22050, int(sr))
            arr = resample_poly(arr, 22050 // g, int(sr) // g).astype(np.float32)
        return arr, 22050

    left = data[:, 0]
    right = data[:, 1]
    if sr == 44100:
        left = resample_poly(left, 1, 2)
        right = resample_poly(right, 1, 2)
    elif sr != 22050:
        g = math.gcd(22050, int(sr))
        left = resample_poly(left, 22050 // g, int(sr) // g)
        right = resample_poly(right, 22050 // g, int(sr) // g)
    return np.stack([left.astype(np.float32), right.astype(np.float32)], axis=0), 22050


def _isolate_vocal_from_stereo(stereo_22k: np.ndarray, sr: int = 22050) -> np.ndarray:
    """
    Fast Mid-Side STFT spectral mask + 160–3600 Hz bandpass to isolate center-panned lead vocals.
    """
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


def _isolate_lead_from_mono(mono_22k: np.ndarray, sr: int = 22050) -> np.ndarray:
    """Fast bandpass (220–3600 Hz) to isolate lead melodic register above bass/kick."""
    sos = butter(4, [220.0, 3600.0], btype="bandpass", fs=sr, output="sos")
    return sosfiltfilt(sos, mono_22k).astype(np.float32)


def _apply_vocal_lyric_gate(
    frame_times: np.ndarray,
    voiced_mask: np.ndarray,
    lyrics: Any,
    sections: Optional[List[Dict[str, Any]]] = None,
) -> np.ndarray:
    """Gate non-stem vocal frames to synced lyric windows or mute instrumental sections."""
    if len(frame_times) == 0:
        return voiced_mask

    if isinstance(lyrics, dict) and lyrics.get("synced"):
        lines = lyrics.get("lines") or []
        if len(lines) >= 6:
            in_lyric = np.zeros_like(voiced_mask, dtype=bool)
            for ln in lines:
                t0 = float(ln.get("time") or 0.0) - 0.35
                t1 = float(ln.get("endTime") or (t0 + 2.0)) + 0.45
                lo = int(np.searchsorted(frame_times, t0, side="left"))
                hi = int(np.searchsorted(frame_times, t1, side="right"))
                if hi > lo:
                    in_lyric[lo:hi] = True
            return voiced_mask & in_lyric

    # Without synced lyrics, silence instrumental intro/solo/interlude windows
    if sections:
        gated = voiced_mask.copy()
        for sec in sections:
            kind = str(sec.get("kind") or "").lower()
            if kind in {"intro", "solo", "interlude"}:
                s0 = float(sec.get("startTime") or 0.0)
                s1 = float(sec.get("endTime") or 0.0)
                if s1 > s0:
                    lo = int(np.searchsorted(frame_times, s0, side="left"))
                    hi = int(np.searchsorted(frame_times, s1, side="right"))
                    if hi > lo:
                        gated[lo:hi] = False
        return gated

    return voiced_mask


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


def _extract_pitch_frames(
    y: np.ndarray,
    sr: int,
    is_isolated_stem: bool,
    fmin: float,
    fmax: float,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Track fundamental melody pitch (f0 -> float MIDI) + voicing mask + onset envelope.
    """
    hop = 512
    f0 = librosa.yin(y, fmin=fmin, fmax=fmax, sr=sr, frame_length=2048, hop_length=hop)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    flatness = librosa.feature.spectral_flatness(y=y, n_fft=2048, hop_length=hop)[0]
    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=hop)

    n_frames = min(len(f0), len(rms), len(flatness), len(onset_env))
    f0 = f0[:n_frames]
    rms = rms[:n_frames]
    flatness = flatness[:n_frames]
    onset_env = onset_env[:n_frames]

    p90 = float(np.percentile(rms, 90)) if n_frames > 0 else 0.05
    rms_thresh = max(0.010, (0.15 if is_isolated_stem else 0.26) * p90)
    flat_thresh = 0.18 if is_isolated_stem else 0.085

    voiced = (
        np.isfinite(f0)
        & (f0 > fmin + 2.0)
        & (f0 < fmax - 15.0)
        & (rms >= rms_thresh)
        & (flatness <= flat_thresh)
    )

    midi_frames = np.full(n_frames, np.nan, dtype=np.float32)
    valid_idx = np.where(voiced)[0]
    if len(valid_idx) > 0:
        midi_frames[valid_idx] = 69.0 + 12.0 * np.log2(np.maximum(1e-3, f0[valid_idx]) / 440.0)

    # Smooth contiguous voiced runs (5-frame median) & suppress isolated 1-2 frame spikes
    i = 0
    while i < n_frames:
        if not voiced[i]:
            i += 1
            continue
        j = i
        while j < n_frames and voiced[j]:
            j += 1
        run_len = j - i
        if run_len < 4:
            voiced[i:j] = False
            midi_frames[i:j] = np.nan
        else:
            seg = midi_frames[i:j]
            k = 9 if run_len >= 9 else (5 if run_len >= 5 else 3)
            midi_frames[i:j] = medfilt(seg, kernel_size=k).astype(np.float32)
        i = j

    # Octave stabilization against neighborhood median (+/- 12 semitone jumps)
    voiced_indices = np.where(voiced)[0]
    if len(voiced_indices) >= 12:
        half_win = 16
        for k_pos, f_idx in enumerate(voiced_indices):
            lo = max(0, k_pos - half_win)
            hi = min(len(voiced_indices), k_pos + half_win + 1)
            local_med = float(np.median(midi_frames[voiced_indices[lo:hi]]))
            cur_val = float(midi_frames[f_idx])
            if abs((cur_val + 12.0) - local_med) + 2.5 < abs(cur_val - local_med):
                midi_frames[f_idx] = cur_val + 12.0
            elif abs((cur_val - 12.0) - local_med) + 2.5 < abs(cur_val - local_med):
                midi_frames[f_idx] = cur_val - 12.0

    frame_times = librosa.frames_to_time(np.arange(n_frames), sr=sr, hop_length=hop)
    return frame_times, midi_frames, voiced, onset_env


def _fold_midi_for_guitar(midi_int: int) -> int:
    """Fold detected vocal/lead MIDI smoothly into comfortable guitar fretboard range (50..78)."""
    m = int(midi_int)
    while m < 45:
        m += 12
    while m > 81:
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
        target_midi = _fold_midi_for_guitar(int(ev["midi"]))
        cands: List[Tuple[int, int, float]] = []
        for s_idx, open_midi in enumerate(tuning_midi):
            fret = target_midi - open_midi
            if 0 <= fret <= 17:
                # Prefer comfortable lead guitar box (frets 5..12) and strings G/B/D/e
                box_penalty = 0.0 if 3 <= fret <= 12 else (1.4 if fret == 0 else (fret - 12) * 0.9)
                str_penalty = 0.0 if s_idx in (0, 1, 2, 3) else 0.7
                cands.append((s_idx, fret, box_penalty + str_penalty))
        if not cands:
            # Octave fallback if out of 0..17 range
            shifted = target_midi + (12 if target_midi < tuning_midi[-1] else -12)
            for s_idx, open_midi in enumerate(tuning_midi):
                fret = shifted - open_midi
                if 0 <= fret <= 17:
                    cands.append((s_idx, fret, 2.5))
        if not cands:
            cands.append((2, 7, 5.0))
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
                # Fallback if tie target couldn't match string/fret exactly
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

    # Post-pass: guarantee exact identical (string, fret) on any tie continuation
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
    """
    Break a run of `total_slots` into Songsterr musical durations (duration, dotted).
    Supported values: 1, 2, 4, 8, 16 (and dotted variants).
    """
    table: List[Tuple[int, int, bool]] = []
    for dur in (1, 2, 4, 8, 16):
        base_slots = max(1, round(slots_per_whole / dur))
        dotted_slots = round(base_slots * 1.5)
        if dur in (2, 4, 8) and dotted_slots > base_slots:
            table.append((dotted_slots, dur, True))
        table.append((base_slots, dur, False))

    # Deduplicate and sort descending by slot length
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
    midi_frames: np.ndarray,
    voiced_mask: np.ndarray,
    onset_env: np.ndarray,
    scale_pcs: Set[int],
    track_id: str,
    track_name: str,
    instrument: str,
) -> Dict[str, Any]:
    """Quantize frame-level melody pitch into rhythmic guitar tab measures."""
    # Clean 8th-note base grid (max 8 slots per 4/4 bar) for calm, readable phrasing
    subs_per_beat = 2
    slots_per_bar = beats_per_bar * subs_per_beat
    slots_per_whole = 4 * subs_per_beat

    # Group input beats by bar number
    bars_map: Dict[int, List[Dict[str, Any]]] = {}
    for b in beats:
        bar_num = int(b.get("bar") or 1)
        bars_map.setdefault(bar_num, []).append(b)
    bar_numbers = sorted(bars_map.keys())

    # Section start lookup by bar number
    sec_by_bar: Dict[int, Dict[str, Any]] = {}
    for sec in sections or []:
        sb = int(sec.get("startBar") or 0)
        if sb > 0 and sb not in sec_by_bar:
            sec_by_bar[sb] = sec

    onset_thresh = float(np.percentile(onset_env, 86)) if len(onset_env) > 0 else 1.0

    # Pre-quantize every bar into slot tuples: (midi_or_None, is_reattack, t_start, t_end)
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

                v_slice = voiced_mask[f_lo:f_hi]
                if np.sum(v_slice) < max(1, (f_hi - f_lo) * 0.45):
                    slots.append((None, False, st, en))
                    continue

                m_vals = midi_frames[f_lo:f_hi][v_slice]
                med_m = float(np.median(m_vals))
                rounded = int(round(med_m))

                # Scale-aware subtle nudge only when fractional pitch is near .5 boundary
                if scale_pcs and (rounded % 12) not in scale_pcs and abs(med_m - rounded) >= 0.34:
                    alt = math.floor(med_m) if med_m < rounded else math.ceil(med_m)
                    if (int(alt) % 12) in scale_pcs:
                        rounded = int(alt)

                peak_onset = float(np.max(onset_env[f_lo:f_hi])) if f_hi > f_lo else 0.0
                is_reattack = peak_onset >= onset_thresh
                slots.append((rounded, is_reattack, st, en))
        bar_slots[bar_num] = slots

    # Anti-wobble passes so vibrato/micro-glitches stay readable like Songsterr tabs
    for bar_num in bar_numbers:
        sl = bar_slots[bar_num]
        # Pass 1: Bridge tiny 1-slot dropout between identical pitches
        for i in range(1, len(sl) - 1):
            if sl[i][0] is None and sl[i - 1][0] is not None and sl[i - 1][0] == sl[i + 1][0]:
                sl[i] = (sl[i - 1][0], False, sl[i][2], sl[i][3])
        # Pass 2: Flatten 1-slot +/-1..2 semitone pitch wobble between identical flanking notes
        for i in range(1, len(sl) - 1):
            m_cur = sl[i][0]
            m_prev = sl[i - 1][0]
            m_next = sl[i + 1][0]
            if (
                m_cur is not None
                and m_prev is not None
                and m_prev == m_next
                and abs(m_cur - m_prev) <= 2
            ):
                sl[i] = (m_prev, False, sl[i][2], sl[i][3])
        # Pass 3: Drop weak isolated 1-slot blips surrounded by silence
        for i in range(len(sl)):
            if sl[i][0] is None:
                continue
            prev_none = (i == 0 or sl[i - 1][0] is None)
            next_none = (i == len(sl) - 1 or sl[i + 1][0] is None)
            if prev_none and next_none and not sl[i][1]:
                sl[i] = (None, False, sl[i][2], sl[i][3])

    # Build measures & track note events for Viterbi guitar fingering
    measures_out: List[Dict[str, Any]] = []
    flat_note_events: List[Dict[str, Any]] = []
    flat_note_targets: List[Tuple[int, int]] = []  # (measure_idx, beat_idx)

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

        # Merge contiguous runs within the bar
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
                p_end = run["endSec"] if p_idx == len(parts) - 1 else min(run["endSec"], t_cur + run_span * frac)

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

    # Solve ergonomic fretboard (string, fret) sequence with Viterbi DP
    fingerings = _viterbi_guitar_fingering(flat_note_events, STD_MIDI)

    for ev_idx, ((m_i, b_i), (s_idx, fret)) in enumerate(zip(flat_note_targets, fingerings)):
        note_obj = measures_out[m_i]["beats"][b_i]["notes"][0]
        note_obj["string"] = int(s_idx)
        note_obj["fret"] = int(fret)
        if not note_obj.get("tie"):
            note_obj.pop("tie", None)

        # Annotate quick same-string slides or legato hammer-ons/pull-offs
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
    Extract both Vocal Melody & Lead Guitar Melody tabs from a processed Korda song.
    """
    beats = list(song_data.get("beats") or [])
    if not beats:
        return {"found": False, "melodyVersion": MELODY_TAB_VERSION, "tracks": []}

    bpm = float(song_data.get("bpm") or 120.0)
    beats_per_bar = int(song_data.get("beatsPerBar") or 4)
    sections = list(song_data.get("sections") or [])
    scale_pcs = _parse_key_scale_pcs(str(song_data.get("key") or ""))

    vocals_stem = song_dir / "stems" / "vocals.mp3"
    guitar_stem = song_dir / "stems" / "guitar.mp3"
    orig_mp3 = song_dir / "original.mp3"

    used_stems = bool(vocals_stem.exists() or guitar_stem.exists())

    # Load original.mp3 ONCE only if needed by either vocal or lead fallback
    orig_stereo: Optional[np.ndarray] = None
    orig_sr = 22050
    need_orig = (not vocals_stem.exists()) or (not guitar_stem.exists())
    if need_orig and orig_mp3.exists():
        orig_stereo, orig_sr = _load_audio_22k(orig_mp3, stereo=True)

    # 1. Vocal Melody Source
    y_vocal: Optional[np.ndarray] = None
    vocal_isolated = False
    if vocals_stem.exists():
        y_vocal, _ = _load_audio_22k(vocals_stem, stereo=False)
        vocal_isolated = True
    elif orig_stereo is not None:
        y_vocal = _isolate_vocal_from_stereo(orig_stereo, sr=orig_sr)

    # 2. Lead Guitar / Lead Melody Source
    y_lead: Optional[np.ndarray] = None
    lead_isolated = False
    if guitar_stem.exists():
        y_lead, _ = _load_audio_22k(guitar_stem, stereo=False)
        lead_isolated = True
    elif orig_stereo is not None:
        mono_22k = (
            0.5 * (orig_stereo[0] + orig_stereo[1])
            if orig_stereo.ndim == 2 and orig_stereo.shape[0] >= 2
            else orig_stereo.squeeze().astype(np.float32)
        )
        y_lead = _isolate_lead_from_mono(mono_22k, sr=orig_sr)

    tracks: List[Dict[str, Any]] = []

    with ThreadPoolExecutor(max_workers=2) as pool:
        fut_v = (
            pool.submit(
                _extract_pitch_frames,
                y_vocal,
                22050,
                vocal_isolated,
                135.0,
                1050.0,
            )
            if y_vocal is not None and len(y_vocal) > 0
            else None
        )
        fut_l = (
            pool.submit(
                _extract_pitch_frames,
                y_lead,
                22050,
                lead_isolated,
                165.0,
                1150.0,
            )
            if y_lead is not None and len(y_lead) > 0
            else None
        )

        if fut_v is not None:
            ft_v, mf_v, vm_v, oe_v = fut_v.result()
            if not vocal_isolated:
                vm_v = _apply_vocal_lyric_gate(
                    ft_v, vm_v, song_data.get("lyrics"), sections=sections
                )
            tracks.append(
                _quantize_track_to_measures(
                    beats=beats,
                    beats_per_bar=beats_per_bar,
                    bpm=bpm,
                    sections=sections,
                    frame_times=ft_v,
                    midi_frames=mf_v,
                    voiced_mask=vm_v,
                    onset_env=oe_v,
                    scale_pcs=scale_pcs,
                    track_id="melody-vocal",
                    track_name="Melodi Vokal",
                    instrument="Vocal Melody (Guitar Tab)",
                )
            )

        if fut_l is not None:
            ft_l, mf_l, vm_l, oe_l = fut_l.result()
            tracks.append(
                _quantize_track_to_measures(
                    beats=beats,
                    beats_per_bar=beats_per_bar,
                    bpm=bpm,
                    sections=sections,
                    frame_times=ft_l,
                    midi_frames=mf_l,
                    voiced_mask=vm_l,
                    onset_env=oe_l,
                    scale_pcs=scale_pcs,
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
