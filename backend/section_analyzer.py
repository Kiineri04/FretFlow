"""
Hybrid MIR + Crowd-Verified Song Structure Section Analyzer (sectionsVersion = 3).

Layer 1 (Primary when synced lyrics + internet section tags match):
  Aligns human-annotated section structure from Genius / Ultimate Guitar onto
  LRCLIB synced Romaji lyric timestamps via Monotonic Dynamic Programming, then
  snaps boundaries cleanly to musical bars and detects Intro / Interlude /
  Guitar Solo / Outro gaps from vocal silence.

Layer 2 (Fallback for instrumentals / unannotated tracks):
  Tempo-adaptive Audio Self-Similarity Matrix (CENS Chroma + MFCC Timbre +
  High-Frequency Brightness) with Foote checkerboard novelty + vocal stem
  presence + clique clustering.
"""

from __future__ import annotations

import difflib
import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import librosa
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

from internet_sections import fetch_internet_sections, romaji_key

SECTIONS_VERSION = 3

_LABEL_MAP = {
    "intro": "Intro",
    "verse": "Verse",
    "pre-chorus": "Pre-Chorus",
    "chorus": "Chorus",
    "interlude": "Interlude",
    "solo": "Guitar Solo",
    "bridge": "Bridge",
    "outro": "Outro",
}


def _safe_zscore_1d(arr: np.ndarray) -> np.ndarray:
    arr = np.asarray(arr, dtype=np.float64)
    if arr.size == 0:
        return arr
    std = float(np.std(arr))
    if std <= 1e-8:
        return np.zeros_like(arr)
    return (arr - float(np.mean(arr))) / std


def _l2_normalize_rows(mat: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms = np.where(norms > 1e-8, norms, 1.0)
    return mat / norms


def _foote_checkerboard_novelty(ssm: np.ndarray, L: int) -> np.ndarray:
    """
    Compute normalized Gaussian-tapered Foote checkerboard novelty along the main
    diagonal of an (N, N) cosine self-similarity matrix with half-width L.
    Returns length-N vector where index b measures novelty at the boundary before bar b.
    """
    n = ssm.shape[0]
    nov = np.zeros(n, dtype=np.float64)
    if n < 4 or L < 2:
        return nov

    # Build (2L, 2L) checkerboard kernel centered between L-1 and L
    coords = np.arange(-L, L, dtype=np.float64) + 0.5
    sigma = max(1.0, L * 0.5)
    gx, gy = np.meshgrid(coords, coords)
    gauss = np.exp(-(gx**2 + gy**2) / (2.0 * sigma**2))
    sign_x = np.where(coords < 0, -1.0, 1.0)
    sign_mat = np.outer(sign_x, sign_x)
    kernel = gauss * sign_mat
    kernel /= max(float(np.sum(np.abs(kernel))), 1e-8)

    for b in range(2, n - 1):
        i0 = max(0, b - L)
        i1 = min(n, b + L)
        k_r0 = L - (b - i0)
        k_r1 = L + (i1 - b)
        sub_s = ssm[i0:i1, i0:i1]
        sub_k = kernel[k_r0:k_r1, k_r0:k_r1]
        # Re-normalize local truncated kernel so edges don't deflate
        k_abs = float(np.sum(np.abs(sub_k)))
        if k_abs > 1e-8:
            nov[b] = float(np.sum(sub_s * sub_k) / k_abs)
    return nov


def _resample_chroma_seq(seq: np.ndarray, target_len: int = 16) -> np.ndarray:
    """Resample (T, 12) bar chroma sequence to fixed length (target_len, 12) for progression comparison."""
    if seq.shape[0] == 0:
        return np.zeros((target_len, 12), dtype=np.float64)
    if seq.shape[0] == 1:
        out = np.repeat(seq, target_len, axis=0)
        return _l2_normalize_rows(out)
    xs_old = np.linspace(0.0, 1.0, seq.shape[0])
    xs_new = np.linspace(0.0, 1.0, target_len)
    out = np.empty((target_len, 12), dtype=np.float64)
    for c in range(12):
        out[:, c] = np.interp(xs_new, xs_old, seq[:, c])
    return _l2_normalize_rows(out)


def _chroma_seq_similarity(seq_a: np.ndarray, seq_b: np.ndarray, shifts: Tuple[int, ...] = (0,)) -> float:
    """Cosine similarity between two resampled (16, 12) chroma progressions across pitch shifts."""
    best = -1.0
    for sh in shifts:
        b_shifted = np.roll(seq_b, sh, axis=1) if sh != 0 else seq_b
        sim = float(np.mean(np.sum(seq_a * b_shifted, axis=1)))
        if sim > best:
            best = sim
    return max(0.0, best)


def _norm_lyric_text(text: str) -> str:
    low = (text or "").lower()
    low = re.sub(r"[^a-z0-9\s]", " ", low)
    return re.sub(r"\s+", " ", low).strip()


_COMMON_LYRIC_STOPWORDS = {
    "kono", "sono", "ano", "dono", "koto", "mono", "boku", "kimi", "kun",
    "watashi", "anata", "ima", "nani", "dare", "doko", "itsuka", "kitto",
    "zutto", "mada", "mou", "dake", "demo", "kara", "made", "nara",
    "youni", "mitai", "nanka", "sou", "nai", "iru", "aru", "suru",
    "shita", "tte", "nda", "desu", "masu", "janai", "hontou", "toki",
    "hibi", "sekai", "uta", "oto", "kokoro", "sore", "kore", "are",
    "and", "the", "you", "for", "with", "that", "this", "just", "like",
}


def _lyric_tokens(lines: List[str]) -> set:
    toks = set()
    for ln in lines:
        for w in _norm_lyric_text(ln).split():
            if len(w) >= 3 and w not in _COMMON_LYRIC_STOPWORDS:
                toks.add(w)
    return toks


def _compute_lyric_similarity(lines_a: List[str], lines_b: List[str]) -> float:
    if not lines_a or not lines_b:
        return 0.0
    txt_a = " ".join(_norm_lyric_text(x) for x in lines_a).strip()
    txt_b = " ".join(_norm_lyric_text(x) for x in lines_b).strip()
    if len(txt_a) < 8 or len(txt_b) < 8:
        return 0.0

    # Exact / fuzzy line matches
    line_hits = 0.0
    norm_a = [_norm_lyric_text(x) for x in lines_a if len(_norm_lyric_text(x)) >= 4]
    norm_b = [_norm_lyric_text(x) for x in lines_b if len(_norm_lyric_text(x)) >= 4]
    if norm_a and norm_b:
        for la in norm_a:
            best_r = max((difflib.SequenceMatcher(None, la, lb).ratio() for lb in norm_b), default=0.0)
            if best_r >= 0.72:
                line_hits += best_r
        line_score = line_hits / max(len(norm_a), len(norm_b))
    else:
        line_score = 0.0

    seq_ratio = difflib.SequenceMatcher(None, txt_a, txt_b).ratio()
    tok_a = _lyric_tokens(lines_a)
    tok_b = _lyric_tokens(lines_b)
    if tok_a and tok_b:
        jaccard = len(tok_a & tok_b) / max(1, len(tok_a | tok_b))
        overlap_min = len(tok_a & tok_b) / max(1, min(len(tok_a), len(tok_b)))
        tok_score = 0.65 * jaccard + 0.35 * overlap_min
    else:
        tok_score = 0.0

    return float(max(seq_ratio, 0.55 * line_score + 0.45 * tok_score))


def _load_audio_mono(path: Path, sr: int = 22050, target_len: Optional[int] = None) -> Optional[np.ndarray]:
    if not path.exists():
        return None
    try:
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
            if y is None or len(y) == 0:
                return None
            y = y.astype(np.float32)

        if target_len is not None and len(y) != target_len:
            if len(y) > target_len:
                y = y[:target_len]
            else:
                y = np.pad(y, (0, target_len - len(y)))
        return y
    except Exception:
        return None


def _extract_bar_features(
    bars: List[Dict[str, Any]],
    total_dur: float,
    waveform: Optional[List[float]],
    y_orig: Optional[np.ndarray],
    y_vocals: Optional[np.ndarray],
    sr: int,
    lyrics: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Extract aligned per-bar harmonic (CENS), timbral (MFCC 1..13), intensity (RMS + HF brightness),
    vocal presence, and per-bar lyric lines.
    """
    n_bars = len(bars)
    hop = 512
    bar_starts = np.array([float(b["beats"][0]["start"]) for b in bars], dtype=np.float64)
    bar_ends = np.array([float(b["beats"][-1]["end"]) for b in bars], dtype=np.float64)

    # Fallback bar energy from beat metadata or waveform
    beat_energies = np.zeros(n_bars, dtype=np.float64)
    wf = waveform if isinstance(waveform, list) and len(waveform) > 0 else None
    for idx, bar_obj in enumerate(bars):
        bs = bar_obj["beats"]
        e_vals = [float(x["energy"]) for x in bs if isinstance(x.get("energy"), (int, float))]
        if e_vals:
            beat_energies[idx] = sum(e_vals) / len(e_vals)
        elif wf is not None and total_dur > 0:
            i0 = max(0, min(len(wf) - 1, int((bar_starts[idx] / total_dur) * len(wf))))
            i1 = max(i0 + 1, min(len(wf), int((bar_ends[idx] / total_dur) * len(wf))))
            beat_energies[idx] = float(sum(wf[i0:i1]) / max(1, i1 - i0))
        else:
            beat_energies[idx] = 0.5

    C_bar = np.zeros((n_bars, 12), dtype=np.float64)
    M_bar = np.zeros((n_bars, 13), dtype=np.float64)
    rms_bar = beat_energies.copy()
    hf_bar = beat_energies.copy()
    contrast_bar = np.zeros(n_bars, dtype=np.float64)
    V_audio_est = np.zeros(n_bars, dtype=np.float64)

    if y_orig is not None and len(y_orig) > sr:
        n_fft = 2048
        S_pow = np.abs(librosa.stft(y_orig, n_fft=n_fft, hop_length=hop)) ** 2
        mel_S = librosa.feature.melspectrogram(S=S_pow, sr=sr, n_mels=64, fmax=8000)
        log_mel = librosa.power_to_db(mel_S + 1e-10, ref=np.max)
        mfcc_full = librosa.feature.mfcc(S=log_mel, n_mfcc=14)
        mfcc_13 = mfcc_full[1:14, :]  # drop c0 loudness

        cens = librosa.feature.chroma_cens(y=y_orig, sr=sr, hop_length=hop)
        rms_frames = librosa.feature.rms(S=np.sqrt(S_pow))[0]

        # High-frequency energy (> 3.5 kHz) separates bright dense choruses from brickwalled verses
        freqs = librosa.fft_frequencies(sr=sr, n_fft=n_fft)
        hf_mask = freqs >= 3500.0
        voc_mask = (freqs >= 250.0) & (freqs <= 3200.0)
        hf_frames = np.sqrt(np.mean(S_pow[hf_mask, :], axis=0) + 1e-12) if np.any(hf_mask) else rms_frames
        voc_band_frames = np.sqrt(np.mean(S_pow[voc_mask, :], axis=0) + 1e-12) if np.any(voc_mask) else rms_frames

        n_frames_c = cens.shape[1]
        n_frames_m = mfcc_13.shape[1]
        n_frames_r = len(rms_frames)

        for idx in range(n_bars):
            f0 = max(0, librosa.time_to_frames(bar_starts[idx], sr=sr, hop_length=hop))
            f1 = max(f0 + 1, librosa.time_to_frames(bar_ends[idx], sr=sr, hop_length=hop))

            fc0, fc1 = min(f0, n_frames_c - 1), min(max(f0 + 1, f1), n_frames_c)
            fm0, fm1 = min(f0, n_frames_m - 1), min(max(f0 + 1, f1), n_frames_m)
            fr0, fr1 = min(f0, n_frames_r - 1), min(max(f0 + 1, f1), n_frames_r)

            C_bar[idx] = np.mean(cens[:, fc0:fc1], axis=1)
            M_bar[idx] = np.mean(mfcc_13[:, fm0:fm1], axis=1)
            rms_bar[idx] = float(np.mean(rms_frames[fr0:fr1]))
            hf_bar[idx] = float(np.mean(hf_frames[fr0:fr1]))
            contrast_bar[idx] = float(np.std(log_mel[:, fm0:fm1]))
            V_audio_est[idx] = float(np.mean(voc_band_frames[fr0:fr1]))

        # Z-score MFCC dims across song so each timbre dimension has equal weight
        for d in range(M_bar.shape[1]):
            M_bar[:, d] = _safe_zscore_1d(M_bar[:, d])
    else:
        # Fallback harmonic representation from bar chords if audio isn't on disk
        pitch_map = {
            "C": 0, "B#": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3,
            "E": 4, "Fb": 4, "F": 5, "E#": 5, "F#": 6, "Gb": 6, "G": 7,
            "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11, "Cb": 11,
        }
        for idx, bar_obj in enumerate(bars):
            vec = np.zeros(12, dtype=np.float64)
            for bt in bar_obj["beats"]:
                ch = str(bt.get("chord") or "N")
                m = re.match(r"^([A-G][#b]?)(m|7)?", ch)
                if m and m.group(1) in pitch_map:
                    r = pitch_map[m.group(1)]
                    q = m.group(2) or ""
                    vec[r] += 1.0
                    vec[(r + (3 if q == "m" else 4)) % 12] += 0.7
                    vec[(r + 7) % 12] += 0.7
            C_bar[idx] = vec
            M_bar[idx, 0] = beat_energies[idx]

    C_bar = _l2_normalize_rows(C_bar)
    M_bar = _l2_normalize_rows(M_bar)

    # Normalize intensity components safely to [0, 1] via 95th percentile
    def _norm01(x: np.ndarray) -> np.ndarray:
        hi = float(np.percentile(x, 95)) if x.size else 1.0
        lo = float(np.percentile(x, 5)) if x.size else 0.0
        if hi - lo <= 1e-8:
            return np.full_like(x, 0.5)
        return np.clip((x - lo) / (hi - lo), 0.0, 1.2)

    intensity_bar = 0.50 * _norm01(rms_bar) + 0.35 * _norm01(hf_bar) + 0.15 * _norm01(contrast_bar)

    # Multi-modal Vocal Presence + Lyric Lines + Lyric Gap Cues
    bar_lyrics: List[List[str]] = [[] for _ in range(n_bars)]
    lyric_gap_novelty = np.zeros(n_bars, dtype=np.float64)
    V_lyric = np.zeros(n_bars, dtype=np.float64)
    has_synced_lyrics = False
    last_lyric_bar = -1

    if isinstance(lyrics, dict) and lyrics.get("synced") and isinstance(lyrics.get("lines"), list):
        raw_lines = [
            ln for ln in lyrics["lines"]
            if isinstance(ln, dict) and str(ln.get("text") or "").strip() and isinstance(ln.get("time"), (int, float))
        ]
        raw_lines.sort(key=lambda x: float(x["time"]))
        if len(raw_lines) >= 6:
            has_synced_lyrics = True
            for i, ln in enumerate(raw_lines):
                t_start = float(ln["time"])
                next_t = float(raw_lines[i + 1]["time"]) if i + 1 < len(raw_lines) else total_dur
                raw_end = float(ln.get("endTime") or next_t)
                # Strict 6.0s cap prevents long instrumental solos/outros from inheriting fake vocals
                t_end = min(raw_end, next_t, t_start + 6.0)
                if t_end <= t_start:
                    t_end = min(next_t, t_start + 2.8)
                txt = str(ln["text"]).strip()

                # Assign line text to bar containing its midpoint/start
                mid_t = min(t_start + 0.4, (t_start + t_end) * 0.5)
                b_idx = int(np.searchsorted(bar_ends, mid_t, side="left"))
                b_idx = max(0, min(n_bars - 1, b_idx))
                bar_lyrics[b_idx].append(txt)
                if b_idx > last_lyric_bar:
                    last_lyric_bar = b_idx

                # Accumulate vocal coverage fraction per bar
                for bi in range(n_bars):
                    if bar_ends[bi] <= t_start or bar_starts[bi] >= t_end:
                        continue
                    ov = min(bar_ends[bi], t_end) - max(bar_starts[bi], t_start)
                    dur_b = max(0.2, bar_ends[bi] - bar_starts[bi])
                    V_lyric[bi] = min(1.0, V_lyric[bi] + ov / dur_b)

                # Significant pause before next lyric line (>1.8s) hints phrase/section transition
                if i + 1 < len(raw_lines):
                    pause = next_t - t_end
                    if pause >= 1.8:
                        nb = int(np.searchsorted(bar_ends, next_t, side="left"))
                        if 1 <= nb < n_bars:
                            lyric_gap_novelty[nb] = max(lyric_gap_novelty[nb], min(1.0, pause / 4.0))

    V_stem = np.zeros(n_bars, dtype=np.float64)
    has_vocal_stem = False
    if y_vocals is not None and len(y_vocals) > sr:
        voc_rms = librosa.feature.rms(y=y_vocals, hop_length=hop)[0]
        raw_v = np.zeros(n_bars, dtype=np.float64)
        for idx in range(n_bars):
            f0 = max(0, min(len(voc_rms) - 1, librosa.time_to_frames(bar_starts[idx], sr=sr, hop_length=hop)))
            f1 = max(f0 + 1, min(len(voc_rms), librosa.time_to_frames(bar_ends[idx], sr=sr, hop_length=hop)))
            raw_v[idx] = float(np.mean(voc_rms[f0:f1]))
        p80 = float(np.percentile(raw_v, 80)) if raw_v.size else 0.0
        if p80 > 1e-4:
            has_vocal_stem = True
            # Bars below 10% of vocal stem p80 are instrumental (bleed guard)
            V_stem = np.clip((raw_v / p80 - 0.10) / 0.65, 0.0, 1.0)

    has_reliable_vocals = has_synced_lyrics or has_vocal_stem
    if has_synced_lyrics and has_vocal_stem:
        V_bar = 0.65 * V_lyric + 0.35 * V_stem
    elif has_synced_lyrics:
        V_bar = V_lyric
    elif has_vocal_stem:
        V_bar = V_stem
    else:
        V_bar = _norm01(V_audio_est)

    return {
        "bar_starts": bar_starts,
        "bar_ends": bar_ends,
        "C_bar": C_bar,
        "M_bar": M_bar,
        "intensity_bar": intensity_bar,
        "V_bar": np.clip(V_bar, 0.0, 1.0),
        "has_reliable_vocals": has_reliable_vocals,
        "has_synced_lyrics": has_synced_lyrics,
        "last_lyric_bar": last_lyric_bar,
        "bar_lyrics": bar_lyrics,
        "lyric_gap_novelty": lyric_gap_novelty,
    }


def _compute_combined_novelty(
    feats: Dict[str, Any],
    n_bars: int,
    bar_sec: float,
) -> Tuple[np.ndarray, int]:
    """
    Build 2-bar shingled Chroma & MFCC SSMs, evaluate tempo-adaptive short & long
    Foote checkerboard novelty + intensity + vocal step novelty, and detect the
    dominant 4-bar phrase phase.
    """
    C_bar = feats["C_bar"]
    M_bar = feats["M_bar"]
    intensity = feats["intensity_bar"]
    V_bar = feats["V_bar"]
    has_voc = feats["has_reliable_vocals"]

    # 2-bar shingling captures rhythmic/harmonic motifs across adjacent bars
    C2 = C_bar.copy()
    M2 = M_bar.copy()
    if n_bars >= 3:
        C2[1:] = _l2_normalize_rows(0.55 * C_bar[1:] + 0.45 * C_bar[:-1])
        M2[1:] = _l2_normalize_rows(0.55 * M_bar[1:] + 0.45 * M_bar[:-1])

    S_c = np.clip(C2 @ C2.T, -1.0, 1.0)
    S_m = np.clip(M2 @ M2.T, -1.0, 1.0)

    L_short = max(3, min(8, int(round(6.5 / max(0.3, bar_sec)))))
    L_long = max(6, min(14, int(round(13.0 / max(0.3, bar_sec)))))

    nov_m_short = _safe_zscore_1d(_foote_checkerboard_novelty(S_m, L_short))
    nov_m_long = _safe_zscore_1d(_foote_checkerboard_novelty(S_m, L_long))
    nov_c_short = _safe_zscore_1d(_foote_checkerboard_novelty(S_c, L_short))
    nov_c_long = _safe_zscore_1d(_foote_checkerboard_novelty(S_c, L_long))

    # Local 4-bar intensity step change (helps catch quiet -> loud Chorus drops)
    nov_int = np.zeros(n_bars, dtype=np.float64)
    nov_voc = np.zeros(n_bars, dtype=np.float64)
    w_step = max(3, min(6, L_short))
    for b in range(2, n_bars - 1):
        i0 = max(0, b - w_step)
        i1 = min(n_bars, b + w_step)
        nov_int[b] = abs(float(np.mean(intensity[b:i1])) - float(np.mean(intensity[i0:b])))
        if has_voc:
            nov_voc[b] = abs(float(np.mean(V_bar[b:i1])) - float(np.mean(V_bar[i0:b])))

    nov_int_z = _safe_zscore_1d(nov_int)
    nov_voc_z = _safe_zscore_1d(nov_voc) if has_voc else np.zeros(n_bars, dtype=np.float64)

    nov = (
        0.30 * nov_m_short
        + 0.20 * nov_m_long
        + 0.22 * nov_c_short
        + 0.13 * nov_c_long
        + 0.15 * nov_int_z
    )
    if has_voc:
        nov = 0.85 * nov + 0.15 * nov_voc_z
    if feats["has_synced_lyrics"]:
        nov = nov + 0.20 * feats["lyric_gap_novelty"]

    # Determine dominant 4-bar hypermetric phase
    voc_bars = np.where(V_bar >= 0.20)[0]
    if has_voc and len(voc_bars) > 0:
        anchor_phase = int(voc_bars[0]) % 4
    else:
        phase_scores = [float(np.sum(np.maximum(0.0, nov[p::4]))) for p in range(4)]
        anchor_phase = int(np.argmax(phase_scores))

    # Mild phrase alignment bonus (prefers breaking on hypermetric 4-bar phrase downbeats)
    for b in range(n_bars):
        if b % 4 == anchor_phase:
            nov[b] += 0.25

    return nov, anchor_phase


def _find_structural_boundaries(
    feats: Dict[str, Any],
    nov: np.ndarray,
    anchor_phase: int,
    n_bars: int,
    bar_sec: float,
    total_dur: float,
) -> List[int]:
    """
    Combine hard vocal-activity anchors (Intro end, internal Solos/Interludes, Outro start)
    with checkerboard novelty peak picking and a hard <= 36s segment cap.
    Returns sorted unique boundary bar indices starting at 0 and ending at n_bars.
    """
    V_bar = feats["V_bar"]
    has_voc = feats["has_reliable_vocals"]
    bar_starts = feats["bar_starts"]
    bar_ends = feats["bar_ends"]

    anchors: List[int] = [0, n_bars]
    min_bars = max(4, int(round(10.0 / max(0.3, bar_sec))))
    min_bars_inst = max(3, int(round(5.0 / max(0.3, bar_sec))))

    if has_voc:
        # Smooth V_bar lightly across 3 bars only when looking for sustained instrumental regions
        voc_idx = np.where(V_bar >= 0.18)[0]
        if len(voc_idx) > 0:
            v_start = int(voc_idx[0])
            v_end = int(voc_idx[-1]) + 1
            if v_start >= 2 and float(bar_starts[v_start] - bar_starts[0]) >= 4.5:
                anchors.append(v_start)
            if n_bars - v_end >= 2 and float(total_dur - bar_starts[v_end]) >= 5.5:
                anchors.append(v_end)

            # Detect internal instrumental spans (V_bar < 0.12 for >= 6.0s and >= 3 bars)
            b = v_start
            while b < v_end:
                if V_bar[b] < 0.12:
                    run_s = b
                    while b < v_end and V_bar[b] < 0.12:
                        b += 1
                    run_e = b
                    run_dur = float(bar_ends[run_e - 1] - bar_starts[run_s])
                    if (run_e - run_s) >= min_bars_inst and run_dur >= 6.0:
                        if run_s - v_start >= min_bars_inst:
                            anchors.append(run_s)
                        if v_end - run_e >= min_bars_inst:
                            anchors.append(run_e)
                else:
                    b += 1
    else:
        # Without reliable vocal data, check if opening bars are noticeably quiet (Intro)
        int_arr = feats["intensity_bar"]
        p50 = float(np.median(int_arr))
        first_loud = next((i for i in range(n_bars) if int_arr[i] >= p50 * 0.72), 0)
        if first_loud >= 2 and float(bar_starts[first_loud] - bar_starts[0]) >= 4.5 and first_loud <= n_bars // 4:
            anchors.append(first_loud)

    anchors = sorted(set(anchors))
    boundaries: List[int] = list(anchors)

    # Helper to detect instrumental runs so we don't chop a solo needlessly
    def _is_inst_span(s_i: int, e_i: int) -> bool:
        if not has_voc:
            return False
        return float(np.mean(V_bar[s_i:e_i] >= 0.18)) < 0.15

    max_sec = 42.0
    for idx in range(len(anchors) - 1):
        seg_s, seg_e = anchors[idx], anchors[idx + 1]
        seg_dur = float(bar_ends[seg_e - 1] - bar_starts[seg_s])
        if seg_e - seg_s < min_bars * 2 or seg_dur < 20.0:
            continue
        if _is_inst_span(seg_s, seg_e) and seg_dur <= 45.0:
            continue

        # Candidate local maxima inside (seg_s + min_bars .. seg_e - min_bars)
        cand_peaks: List[Tuple[float, int]] = []
        lo_b = seg_s + min_bars
        hi_b = seg_e - min_bars
        for b in range(lo_b, hi_b + 1):
            if b - 1 >= 0 and b + 1 < n_bars:
                if nov[b] >= nov[b - 1] and nov[b] >= nov[b + 1] and nov[b] >= 0.20:
                    cand_peaks.append((float(nov[b]), b))

        cand_peaks.sort(key=lambda x: x[0], reverse=True)
        span_bounds = [seg_s, seg_e]

        for score, pk in cand_peaks:
            # Find surrounding current sub-span containing pk
            pos = next(i for i in range(len(span_bounds) - 1) if span_bounds[i] <= pk <= span_bounds[i + 1])
            left_b, right_b = span_bounds[pos], span_bounds[pos + 1]
            left_dur = float(bar_ends[pk - 1] - bar_starts[left_b])
            right_dur = float(bar_ends[right_b - 1] - bar_starts[pk])
            if (pk - left_b) >= min_bars and (right_b - pk) >= min_bars and left_dur >= 10.0 and right_dur >= 10.0:
                cur_dur = float(bar_ends[right_b - 1] - bar_starts[left_b])
                if score >= 0.60 or (cur_dur >= 28.0 and score >= 0.28):
                    span_bounds.append(pk)
                    span_bounds.sort()

        # Hard max duration enforcement: recursively split any remaining span > 36s!
        changed = True
        while changed:
            changed = False
            span_bounds.sort()
            for i in range(len(span_bounds) - 1):
                lb, rb = span_bounds[i], span_bounds[i + 1]
                dur_lr = float(bar_ends[rb - 1] - bar_starts[lb])
                if dur_lr > max_sec and (rb - lb) >= min_bars * 2:
                    search_l = lb + min_bars
                    search_r = rb - min_bars
                    best_b = search_l
                    best_score = -1e9
                    mid_b = 0.5 * (lb + rb)
                    for b in range(search_l, search_r + 1):
                        # Combine novelty with mild centrality + 4-bar phase preference
                        dist_pen = 0.35 * abs(b - mid_b) / max(1.0, (rb - lb) * 0.5)
                        phase_bon = 0.25 if (b % 4 == anchor_phase) else 0.0
                        sc = float(nov[b]) + phase_bon - dist_pen
                        if sc > best_score:
                            best_score = sc
                            best_b = b
                    span_bounds.append(best_b)
                    changed = True
                    break

        boundaries.extend(span_bounds)

    boundaries = sorted(set(boundaries))
    # Cap total sections to <= 12 by pruning weakest non-anchor internal boundaries if overly fragmented
    anchor_set = set(anchors)
    while len(boundaries) - 1 > 12:
        removable = [
            (float(nov[boundaries[i]]), i)
            for i in range(1, len(boundaries) - 1)
            if boundaries[i] not in anchor_set
        ]
        if not removable:
            break
        removable.sort(key=lambda x: x[0])
        _, drop_idx = removable[0]
        left_b, right_b = boundaries[drop_idx - 1], boundaries[drop_idx + 1]
        if float(bar_ends[right_b - 1] - bar_starts[left_b]) > 42.0:
            # Find next removable boundary that doesn't violate 42s, else stop pruning
            dropped = False
            for _, di in removable[1:]:
                lb2, rb2 = boundaries[di - 1], boundaries[di + 1]
                if float(bar_ends[rb2 - 1] - bar_starts[lb2]) <= 42.0:
                    boundaries.pop(di)
                    dropped = True
                    break
            if not dropped:
                break
        else:
            boundaries.pop(drop_idx)

    return boundaries


def _build_segment_descriptors(
    boundaries: List[int],
    feats: Dict[str, Any],
    total_dur: float,
) -> List[Dict[str, Any]]:
    bar_starts = feats["bar_starts"]
    bar_ends = feats["bar_ends"]
    C_bar = feats["C_bar"]
    M_bar = feats["M_bar"]
    intensity = feats["intensity_bar"]
    V_bar = feats["V_bar"]
    bar_lyrics = feats["bar_lyrics"]

    segs: List[Dict[str, Any]] = []
    for i in range(len(boundaries) - 1):
        s_i, e_i = boundaries[i], boundaries[i + 1]
        dur_s = float(bar_ends[e_i - 1] - bar_starts[s_i])
        lyr_lines: List[str] = []
        for k in range(s_i, e_i):
            lyr_lines.extend(bar_lyrics[k])
        voc_cov = float(np.mean(V_bar[s_i:e_i] >= 0.16)) if e_i > s_i else 0.0
        voc_mean = float(np.mean(V_bar[s_i:e_i])) if e_i > s_i else 0.0
        mfcc_mean = np.mean(M_bar[s_i:e_i], axis=0)
        nrm = float(np.linalg.norm(mfcc_mean))
        if nrm > 1e-8:
            mfcc_mean = mfcc_mean / nrm

        segs.append(
            {
                "idx": i,
                "s_i": s_i,
                "e_i": e_i,
                "len_bars": e_i - s_i,
                "startTime": float(bar_starts[s_i]),
                "endTime": float(bar_ends[e_i - 1]),
                "dur": dur_s,
                "startFrac": float(bar_starts[s_i]) / max(1.0, total_dur),
                "intensity": float(np.mean(intensity[s_i:e_i])),
                "voc_cov": voc_cov,
                "voc_mean": voc_mean,
                "lyric_lines": lyr_lines,
                "chroma_seq": _resample_chroma_seq(C_bar[s_i:e_i], 16),
                "mfcc_mean": mfcc_mean,
            }
        )
    return segs


def _label_segments(
    segs: List[Dict[str, Any]],
    feats: Dict[str, Any],
    total_dur: float,
) -> List[str]:
    n_seg = len(segs)
    if n_seg == 0:
        return []

    has_voc = feats["has_reliable_vocals"]
    has_lyrics = feats["has_synced_lyrics"]
    last_lyric_bar = int(feats.get("last_lyric_bar", -1))
    kinds: List[Optional[str]] = [None] * n_seg
    med_int = float(np.median([s["intensity"] for s in segs])) if segs else 0.5

    def _is_inst(s: Dict[str, Any]) -> bool:
        if has_lyrics:
            return s["voc_cov"] < 0.22 and len(s["lyric_lines"]) == 0
        if has_voc:
            return s["voc_cov"] < 0.22
        return False

    # First & last actual vocal segments so leading/trailing instrumental regions never become Interlude/Solo
    first_real_voc = next((i for i, s in enumerate(segs) if not _is_inst(s)), None)
    last_real_voc = next(
        (i for i in range(n_seg - 1, -1, -1) if not _is_inst(segs[i])),
        None,
    )

    # 1. Label Intro, Outro, Interlude, Guitar Solo based on vocal coverage & position
    for i, s in enumerate(segs):
        inst_flag = _is_inst(s)
        if n_seg >= 3:
            if (first_real_voc is not None and i < first_real_voc) or (
                i == 0 and (inst_flag or (not has_voc and (s["intensity"] < med_int * 0.78 or s["dur"] <= 14.0)))
            ):
                kinds[i] = "intro"
                continue
            if (
                (last_real_voc is not None and i > last_real_voc)
                or (has_lyrics and last_lyric_bar >= 0 and s["s_i"] > last_lyric_bar and s["startFrac"] >= 0.72 and len(s["lyric_lines"]) == 0)
                or (i == n_seg - 1 and (inst_flag or (not has_voc and s["intensity"] < med_int * 0.72 and s["dur"] <= 20.0)))
            ):
                kinds[i] = "outro"
                continue
        if has_voc and 0 < i < n_seg - 1 and inst_flag:
            if s["startFrac"] >= 0.45 and (s["intensity"] >= med_int * 0.85 or s["dur"] >= 9.0):
                kinds[i] = "solo"
            else:
                kinds[i] = "interlude"

    vocal_indices = [i for i, k in enumerate(kinds) if k is None]
    if not vocal_indices:
        return [k or "verse" for k in kinds]

    # 2. Pairwise structural similarity across vocal segments (star/clique neighborhoods, NO transitive chaining!)
    n_v = len(vocal_indices)
    sim_h0: Dict[Tuple[int, int], float] = {}
    sim_ht: Dict[Tuple[int, int], float] = {}
    sim_tm: Dict[Tuple[int, int], float] = {}
    sim_ly: Dict[Tuple[int, int], float] = {}
    strong_adj: Dict[int, List[int]] = {vi: [] for vi in vocal_indices}

    p70_int = float(np.percentile([segs[i]["intensity"] for i in vocal_indices], 70))
    for a_idx in range(n_v):
        ia = vocal_indices[a_idx]
        sa = segs[ia]
        for b_idx in range(a_idx + 1, n_v):
            ib = vocal_indices[b_idx]
            sb = segs[ib]
            sh0 = _chroma_seq_similarity(sa["chroma_seq"], sb["chroma_seq"], shifts=(0,))
            sht = _chroma_seq_similarity(sa["chroma_seq"], sb["chroma_seq"], shifts=(-2, -1, 0, 1, 2))
            stm = float(np.dot(sa["mfcc_mean"], sb["mfcc_mean"]))
            sly = _compute_lyric_similarity(sa["lyric_lines"], sb["lyric_lines"]) if has_lyrics else 0.0

            sim_h0[(ia, ib)] = sim_h0[(ib, ia)] = sh0
            sim_ht[(ia, ib)] = sim_ht[(ib, ia)] = sht
            sim_tm[(ia, ib)] = sim_tm[(ib, ia)] = stm
            sim_ly[(ia, ib)] = sim_ly[(ib, ia)] = sly

            same_struct = False
            if has_lyrics:
                if sly >= 0.44 and (sh0 >= 0.65 or stm >= 0.35):
                    same_struct = True
                elif sly >= 0.32 and sh0 >= 0.88 and stm >= 0.52:
                    same_struct = True
                elif sh0 >= 0.86 and stm >= 0.68 and min(sa["intensity"], sb["intensity"]) >= p70_int:
                    same_struct = True
            else:
                if sh0 >= 0.83 and stm >= 0.68:
                    same_struct = True
                elif (sa["startFrac"] >= 0.68 or sb["startFrac"] >= 0.68) and sht >= 0.86 and stm >= 0.72:
                    same_struct = True

            if same_struct:
                strong_adj[ia].append(ib)
                strong_adj[ib].append(ia)

    # Build dense clique-like clusters anchored at each seed (avoids multi-hop chaining!)
    candidate_clusters: List[List[int]] = []
    seen_sets = set()
    for seed in vocal_indices:
        if not strong_adj[seed]:
            continue
        # Rank neighbors by affinity to seed and keep only those mutually compatible with core
        nbrs = sorted(
            strong_adj[seed],
            key=lambda j: (sim_ly.get((seed, j), 0.0) + 0.4 * sim_tm.get((seed, j), 0.0) + 0.3 * sim_h0.get((seed, j), 0.0)),
            reverse=True,
        )
        clique = [seed]
        for j in nbrs:
            # Must resemble ALL current clique members at least weakly (prevents chaining!)
            compatible = True
            for c_mem in clique:
                ly_cm = sim_ly.get((j, c_mem), 0.0)
                h0_cm = sim_h0.get((j, c_mem), 0.0)
                tm_cm = sim_tm.get((j, c_mem), 0.0)
                if has_lyrics:
                    if ly_cm < 0.28 and not (h0_cm >= 0.86 and tm_cm >= 0.60):
                        compatible = False
                        break
                else:
                    if h0_cm < 0.78 or tm_cm < 0.58:
                        compatible = False
                        break
            if compatible:
                clique.append(j)
        if len(clique) >= 2:
            key = tuple(sorted(clique))
            if key not in seen_sets:
                seen_sets.add(key)
                candidate_clusters.append(list(key))

    # 3. Identify Chorus cluster
    first_voc_idx = vocal_indices[0]
    p80_int = float(np.percentile([segs[i]["intensity"] for i in vocal_indices], 80))
    chorus_cluster: List[int] = []

    if candidate_clusters:
        best_score = -1e9
        for comp in candidate_clusters:
            mean_int = float(np.mean([segs[i]["intensity"] for i in comp])) / max(p80_int, 1e-4)
            pair_lys = [
                sim_ly[(comp[x], comp[y])]
                for x in range(len(comp))
                for y in range(x + 1, len(comp))
            ]
            mean_ly = float(np.mean(pair_lys)) if pair_lys else 0.0
            mean_dur = float(np.mean([segs[i]["dur"] for i in comp]))
            mean_nl = float(np.mean([len(segs[i]["lyric_lines"]) for i in comp]))
            span_frac = segs[comp[-1]]["startFrac"] - segs[comp[0]]["startFrac"]

            count_bon = 0.45 if 2 <= len(comp) <= 4 else 0.10
            span_bon = 0.55 if span_frac >= 0.30 else 0.0
            # Real choruses are sustained multi-line hooks (>=13s), not tiny 1-line punchlines!
            dur_pen = -1.50 if (len(vocal_indices) >= 4 and (mean_dur < 13.0 or (has_lyrics and mean_nl < 1.8))) else 0.0
            first_pen = -0.55 if (comp[0] == first_voc_idx and segs[comp[0]]["intensity"] < p80_int * 0.96) else 0.0
            late_bon = 0.35 if any(segs[i]["startFrac"] >= 0.72 for i in comp) else 0.0

            score = 2.4 * mean_ly + 1.05 * mean_int + count_bon + span_bon + late_bon + first_pen + dur_pen
            if score > best_score:
                best_score = score
                chorus_cluster = list(comp)

        # Promote any unclustered late high-intensity vocal section (e.g. modulated Last Chorus!)
        if chorus_cluster:
            c_set = set(chorus_cluster)
            for vi in vocal_indices:
                if vi in c_set or segs[vi]["dur"] < 12.0:
                    continue
                if segs[vi]["startFrac"] >= 0.65 and segs[vi]["intensity"] >= med_int * 0.92:
                    avg_ly = float(np.mean([sim_ly[(vi, ci)] for ci in chorus_cluster]))
                    avg_ht = float(np.mean([sim_ht[(vi, ci)] for ci in chorus_cluster]))
                    avg_tm = float(np.mean([sim_tm[(vi, ci)] for ci in chorus_cluster]))
                    if (has_lyrics and avg_ly >= 0.25 and avg_tm >= 0.45) or (avg_ht >= 0.84 and avg_tm >= 0.68):
                        chorus_cluster.append(vi)
                        c_set.add(vi)
            chorus_cluster.sort()
    else:
        # Fallback for short TV-size OPs (~90s) or non-repeating streams
        late_vocs = [vi for vi in vocal_indices if segs[vi]["startFrac"] >= 0.42]
        pool = late_vocs if late_vocs else vocal_indices
        best_c = max(pool, key=lambda vi: segs[vi]["intensity"])
        chorus_cluster = [best_c]

    for ci in chorus_cluster:
        kinds[ci] = "chorus"

    # Optional final winding-down vocal tag at very end of song -> Outro
    chorus_set = set(chorus_cluster)
    last_chorus = max(chorus_cluster) if chorus_cluster else -1
    if last_chorus >= 0:
        for vi in reversed(vocal_indices):
            if vi <= last_chorus:
                break
            if kinds[vi] is None and vi >= n_seg - 2 and segs[vi]["dur"] <= 14.0 and segs[vi]["intensity"] < med_int * 0.92:
                kinds[vi] = "outro"

    # 4. Label remaining vocal sections by musical position between Choruses
    chorus_sorted = sorted(i for i, k in enumerate(kinds) if k == "chorus")
    verse1_idx: Optional[int] = None

    def _assign_between(gap_indices: List[int], region_idx: int, is_final_gap: bool) -> None:
        nonlocal verse1_idx
        unlabeled = [i for i in gap_indices if kinds[i] is None]
        if not unlabeled:
            return
        if len(unlabeled) == 1:
            ui = unlabeled[0]
            if region_idx == 0:
                kinds[ui] = "verse"
                if verse1_idx is None:
                    verse1_idx = ui
            elif is_final_gap and segs[ui]["startFrac"] >= 0.50:
                # Contrasting section before the final Chorus is typically Bridge unless matching Verse 1
                v1_ly = sim_ly.get((ui, verse1_idx), 0.0) if verse1_idx is not None else 0.0
                v1_h0 = sim_h0.get((ui, verse1_idx), 0.0) if verse1_idx is not None else 0.0
                if (has_lyrics and v1_ly >= 0.25) or (not has_lyrics and v1_h0 >= 0.82):
                    kinds[ui] = "verse"
                else:
                    kinds[ui] = "bridge"
            elif segs[ui]["startFrac"] >= 0.60 and (region_idx >= 2 or total_dur < 135.0):
                kinds[ui] = "bridge"
            else:
                kinds[ui] = "verse"
                if verse1_idx is None:
                    verse1_idx = ui
        else:
            # 2+ unlabeled sections in a span: first -> Verse (or Bridge if late & contrasting), last -> Pre-Chorus
            first_u = unlabeled[0]
            last_u = unlabeled[-1]
            if region_idx == 0:
                for u in unlabeled[:-1]:
                    kinds[u] = "verse"
                    if verse1_idx is None:
                        verse1_idx = u
                kinds[last_u] = "pre-chorus"
            elif is_final_gap and segs[first_u]["startFrac"] >= 0.52:
                v1_h0 = sim_h0.get((first_u, verse1_idx), 0.0) if verse1_idx is not None else 0.0
                kinds[first_u] = "verse" if v1_h0 >= 0.82 else "bridge"
                for u in unlabeled[1:-1]:
                    kinds[u] = "pre-chorus" if len(unlabeled) == 3 else "verse"
                kinds[last_u] = "pre-chorus"
            else:
                for u in unlabeled[:-1]:
                    kinds[u] = "verse"
                kinds[last_u] = "pre-chorus"

    if not chorus_sorted:
        _assign_between(vocal_indices, 0, False)
    else:
        prev_c = -1
        for r_idx, c_pos in enumerate(chorus_sorted):
            gap = [i for i in vocal_indices if prev_c < i < c_pos and i not in chorus_set]
            is_final = (r_idx == len(chorus_sorted) - 1) and (r_idx >= 1)
            _assign_between(gap, r_idx, is_final)
            prev_c = c_pos
        # Any unlabeled vocal segments after final chorus
        tail = [i for i in vocal_indices if i > prev_c and kinds[i] is None]
        for ti in tail:
            kinds[ti] = "bridge" if (ti < n_seg - 1 and segs[ti]["dur"] >= 10.0) else "outro"

    return [k or "verse" for k in kinds]


def _text_match_score(a: str, b: str) -> float:
    if not a or not b:
        return 0.0
    seq = difflib.SequenceMatcher(None, a, b).ratio()
    if len(a) >= 10 and len(b) > len(a) + 3:
        pref = difflib.SequenceMatcher(None, a, b[: len(a) + 2]).ratio()
        seq = max(seq, 0.92 * pref)
    elif len(b) >= 10 and len(a) > len(b) + 3:
        pref = difflib.SequenceMatcher(None, a[: len(b) + 2], b).ratio()
        seq = max(seq, 0.92 * pref)
    return float(seq)


def _format_sections_output(
    merged: List[Dict[str, Any]],
    bars: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    totals: Dict[str, int] = {}
    for item in merged:
        k = item["kind"]
        totals[k] = totals.get(k, 0) + 1

    counters: Dict[str, int] = {}
    out: List[Dict[str, Any]] = []
    for idx, item in enumerate(merged):
        k = item["kind"]
        counters[k] = counters.get(k, 0) + 1
        base_lbl = _LABEL_MAP.get(k, "Section")
        label = f"{base_lbl} {counters[k]}" if totals[k] > 1 else base_lbl

        s_bar = bars[item["s_i"]]["bar"]
        e_bar = bars[item["e_i"] - 1]["bar"]
        s_time = float(bars[item["s_i"]]["beats"][0]["start"])
        e_time = float(bars[item["e_i"] - 1]["beats"][-1]["end"])
        out.append(
            {
                "id": f"sec-{idx}",
                "label": label,
                "kind": k,
                "startBar": int(s_bar),
                "endBar": int(e_bar),
                "startTime": round(s_time, 2),
                "endTime": round(e_time, 2),
            }
        )
    return out


def _align_internet_sections(
    title: str,
    artist_hint: str,
    bars: List[Dict[str, Any]],
    total_dur: float,
    lyrics: Optional[Dict[str, Any]],
) -> Optional[List[Dict[str, Any]]]:
    """
    Layer 1: Fetch human-annotated section structure (Genius / Ultimate Guitar)
    and align its lyric sections onto LRCLIB synced lines via Monotonic DP, then
    snap to musical bars and extract instrumental Intro/Interlude/Solo/Outro gaps.
    """
    if not title or not isinstance(lyrics, dict) or not lyrics.get("synced"):
        return None
    raw_lines = [
        ln
        for ln in (lyrics.get("lines") or [])
        if isinstance(ln, dict)
        and str(ln.get("text") or "").strip()
        and isinstance(ln.get("time"), (int, float))
    ]
    raw_lines.sort(key=lambda x: float(x["time"]))
    M = len(raw_lines)
    if M < 6:
        return None

    internet_data = fetch_internet_sections(title, artist_hint)
    if not internet_data:
        return None

    raw_secs = internet_data.get("sections", [])
    vocal_secs: List[Dict[str, Any]] = []
    inst_before: List[Optional[str]] = []
    pending_inst: Optional[str] = None

    for sec in raw_secs:
        k = sec.get("kind")
        lines = sec.get("lines") or []
        if k in ("interlude", "solo") or (k not in ("intro", "outro") and not lines):
            if vocal_secs:
                pending_inst = "solo" if k == "solo" else "interlude"
            continue
        if k in ("intro", "outro"):
            continue
        if not lines:
            continue
        vocal_secs.append(sec)
        inst_before.append(pending_inst)
        pending_inst = None

    K = len(vocal_secs)
    if K < 2 or K > M:
        return None

    lyr_keys = [romaji_key(str(ln["text"])) for ln in raw_lines]
    sec_first_keys = [romaji_key(str(s["lines"][0])) for s in vocal_secs]
    sec_open2_keys = [romaji_key(" ".join(str(x) for x in s["lines"][:2])) for s in vocal_secs]

    # Precompute start-line match score S[k][m]
    S = np.zeros((K, M), dtype=np.float64)
    for k in range(K):
        fk = sec_first_keys[k]
        o2 = sec_open2_keys[k]
        for m in range(M):
            lk = lyr_keys[m]
            lk2 = (lyr_keys[m] + lyr_keys[m + 1]) if m + 1 < M else lk
            s1 = _text_match_score(fk, lk)
            s2 = _text_match_score(o2, lk2) if len(vocal_secs[k]["lines"]) >= 2 else s1
            S[k, m] = max(s1, 0.96 * s2)

    # Monotonic DP with proportional position tie-breaker
    dp = np.full((K, M), -1e9, dtype=np.float64)
    back = np.full((K, M), -1, dtype=np.int32)

    for m in range(M - (K - 1)):
        pos_pen = 0.08 * abs((m / max(1, M)) - 0.0)
        dp[0, m] = S[0, m] - pos_pen

    for k in range(1, K):
        prev_lines = len(vocal_secs[k - 1]["lines"])
        # Require at least 2 lines separation if previous section has >= 3 lines and budget permits
        step_min = 2 if (prev_lines >= 3 and (M - K) >= 3) else 1
        best_prev_val = -1e9
        best_prev_idx = -1
        for m in range(k, M):
            cand_p = m - step_min
            if cand_p >= (k - 1) and dp[k - 1, cand_p] > best_prev_val:
                best_prev_val = dp[k - 1, cand_p]
                best_prev_idx = cand_p
            elif m - 1 >= (k - 1) and best_prev_idx < 0:
                best_prev_val = dp[k - 1, m - 1]
                best_prev_idx = m - 1

            if best_prev_idx >= 0 and best_prev_val > -1e8:
                pos_pen = 0.08 * abs((m / max(1, M)) - (k / max(1, K)))
                dp[k, m] = best_prev_val + S[k, m] - pos_pen
                back[k, m] = best_prev_idx

    last_m = int(np.argmax(dp[K - 1]))
    if dp[K - 1, last_m] < -1e7:
        return None

    matched_m = [0] * K
    cur_m = last_m
    for k in range(K - 1, -1, -1):
        matched_m[k] = cur_m
        cur_m = int(back[k, cur_m]) if k > 0 else 0

    scores = [float(S[k, matched_m[k]]) for k in range(K)]
    avg_sc = sum(scores) / K
    good_frac = sum(1 for sc in scores if sc >= 0.42) / K
    if avg_sc < 0.45 or good_frac < 0.60:
        return None

    n_bars = len(bars)
    bar_starts = np.array([float(b["beats"][0]["start"]) for b in bars], dtype=np.float64)
    bar_ends = np.array([float(b["beats"][-1]["end"]) for b in bars], dtype=np.float64)
    bar_sec = total_dur / max(1, n_bars)

    def _time_to_bar_downbeat(t: float) -> int:
        idx = int(np.searchsorted(bar_ends, t, side="right"))
        idx = max(0, min(n_bars - 1, idx))
        if t - bar_starts[idx] > 0.60 * bar_sec and idx + 1 < n_bars:
            return idx + 1
        return idx

    # Snap vocal start times to bar indices & enforce strictly increasing boundaries
    voc_bar_starts: List[int] = []
    for k in range(K):
        b_idx = _time_to_bar_downbeat(float(raw_lines[matched_m[k]]["time"]))
        if voc_bar_starts and b_idx <= voc_bar_starts[-1]:
            b_idx = min(n_bars - 1, voc_bar_starts[-1] + 1)
        voc_bar_starts.append(b_idx)

    # Compute each vocal section's actual sung end time (using 6.0s single-line cap)
    voc_end_times: List[float] = []
    for k in range(K):
        end_line_idx = (matched_m[k + 1] - 1) if (k + 1 < K) else (M - 1)
        end_line_idx = max(matched_m[k], end_line_idx)
        ln = raw_lines[end_line_idx]
        t_s = float(ln["time"])
        nxt_t = float(raw_lines[end_line_idx + 1]["time"]) if end_line_idx + 1 < M else total_dur
        raw_e = float(ln.get("endTime") or nxt_t)
        t_e = min(raw_e, nxt_t, t_s + 6.0)
        if t_e <= t_s:
            t_e = min(nxt_t, t_s + 2.8)
        voc_end_times.append(t_e)

    merged: List[Dict[str, Any]] = []

    # Intro before first vocal section
    b0 = voc_bar_starts[0]
    if b0 >= 2 and float(bar_starts[b0] - bar_starts[0]) >= 4.0:
        merged.append({"s_i": 0, "e_i": b0, "kind": "intro"})

    # Vocal sections + detected internal instrumental Interludes / Guitar Solos
    for k in range(K):
        cur_s = voc_bar_starts[k] if merged else 0
        if k + 1 < K:
            nxt_s = voc_bar_starts[k + 1]
            t_end_k = voc_end_times[k]
            gap_sec = float(bar_starts[nxt_s] - t_end_k)
            inst_bar = _time_to_bar_downbeat(max(t_end_k - 0.25 * bar_sec, bar_starts[cur_s]))
            has_hint = inst_before[k + 1] is not None
            if (nxt_s - cur_s) >= 2 and (nxt_s - inst_bar) >= 2 and inst_bar > cur_s and (gap_sec >= 5.5 or (has_hint and gap_sec >= 3.5)):
                merged.append({"s_i": cur_s, "e_i": inst_bar, "kind": vocal_secs[k]["kind"]})
                inst_kind = (
                    "solo"
                    if (inst_before[k + 1] == "solo" or (bar_starts[inst_bar] / max(1.0, total_dur) >= 0.48 and gap_sec >= 7.5))
                    else "interlude"
                )
                merged.append({"s_i": inst_bar, "e_i": nxt_s, "kind": inst_kind})
            else:
                if nxt_s > cur_s:
                    merged.append({"s_i": cur_s, "e_i": nxt_s, "kind": vocal_secs[k]["kind"]})
        else:
            # Final vocal section + optional Outro after singing ends
            t_end_last = voc_end_times[k]
            outro_bar = _time_to_bar_downbeat(t_end_last)
            if outro_bar > cur_s and (n_bars - outro_bar) >= 2 and float(total_dur - bar_starts[outro_bar]) >= 5.0:
                merged.append({"s_i": cur_s, "e_i": outro_bar, "kind": vocal_secs[k]["kind"]})
                merged.append({"s_i": outro_bar, "e_i": n_bars, "kind": "outro"})
            elif n_bars > cur_s:
                merged.append({"s_i": cur_s, "e_i": n_bars, "kind": vocal_secs[k]["kind"]})

    if not merged:
        return None

    # Merge consecutive identical structural kinds (safety cleanup)
    clean_merged: List[Dict[str, Any]] = []
    for item in merged:
        if item["e_i"] <= item["s_i"]:
            continue
        if clean_merged and clean_merged[-1]["kind"] == item["kind"] and item["kind"] in ("intro", "outro", "interlude", "solo", "verse"):
            clean_merged[-1]["e_i"] = item["e_i"]
        else:
            clean_merged.append(item)

    if len(clean_merged) < 2:
        return None
    return _format_sections_output(clean_merged, bars)


def detect_song_sections_v2(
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
    Interlude, Guitar Solo, Bridge, Outro) aligned on bar boundaries.
    """
    if not beats:
        return []

    bars: List[Dict[str, Any]] = []
    cur_bar_num: Optional[int] = None
    cur_beats: List[Dict[str, Any]] = []
    for b in beats:
        bn = int(b.get("bar") or 1)
        if cur_bar_num is None or bn != cur_bar_num:
            if cur_beats:
                bars.append({"bar": cur_bar_num, "beats": cur_beats})
            cur_bar_num = bn
            cur_beats = [b]
        else:
            cur_beats.append(b)
    if cur_beats and cur_bar_num is not None:
        bars.append({"bar": cur_bar_num, "beats": cur_beats})

    n_bars = len(bars)
    if n_bars == 0:
        return []

    total_dur = float(duration or beats[-1].get("end") or 1.0)
    if n_bars < 8 or total_dur < 18.0:
        return [
            {
                "id": "sec-0",
                "label": "Full Song",
                "kind": "verse",
                "startBar": int(bars[0]["bar"]),
                "endBar": int(bars[-1]["bar"]),
                "startTime": round(float(bars[0]["beats"][0]["start"]), 2),
                "endTime": round(float(bars[-1]["beats"][-1]["end"]), 2),
            }
        ]

    # Layer 1: Human-annotated Internet section tags aligned onto synced LRCLIB lyrics via Monotonic DP
    if title and lyrics:
        try:
            aligned = _align_internet_sections(
                title=title,
                artist_hint=artist_hint,
                bars=bars,
                total_dur=total_dur,
                lyrics=lyrics,
            )
            if aligned:
                del beats_per_bar
                return aligned
        except Exception:
            pass

    # Layer 2: Multi-modal Audio SSM + Vocal Presence + Repetition Clustering fallback
    if y_orig is None and song_dir is not None:
        orig_p = Path(song_dir) / "original.mp3"
        if orig_p.exists():
            y_orig = _load_audio_mono(orig_p, sr=sr)
        elif (Path(song_dir) / "stems" / "guitar.mp3").exists():
            y_orig = _load_audio_mono(Path(song_dir) / "stems" / "guitar.mp3", sr=sr)

    if y_vocals is None and song_dir is not None:
        voc_p = Path(song_dir) / "stems" / "vocals.mp3"
        if voc_p.exists():
            t_len = len(y_orig) if y_orig is not None else None
            y_vocals = _load_audio_mono(voc_p, sr=sr, target_len=t_len)

    bar_sec = total_dur / max(1, n_bars)
    feats = _extract_bar_features(
        bars=bars,
        total_dur=total_dur,
        waveform=waveform,
        y_orig=y_orig,
        y_vocals=y_vocals,
        sr=sr,
        lyrics=lyrics,
    )
    nov, anchor_phase = _compute_combined_novelty(feats, n_bars, bar_sec)
    boundaries = _find_structural_boundaries(feats, nov, anchor_phase, n_bars, bar_sec, total_dur)
    segs = _build_segment_descriptors(boundaries, feats, total_dur)
    kinds = _label_segments(segs, feats, total_dur)

    # Merge consecutive identical spans (prevents Verse 2/3/4/5 fragmentation & merges adjacent Outro pieces)
    merged: List[Dict[str, Any]] = []
    for seg, k in zip(segs, kinds):
        if merged and merged[-1]["kind"] == k and k in ("intro", "outro", "interlude", "solo", "verse"):
            merged[-1]["e_i"] = seg["e_i"]
        else:
            merged.append({"s_i": seg["s_i"], "e_i": seg["e_i"], "kind": k})

    del beats_per_bar
    return _format_sections_output(merged, bars)
