"""
Synced Lyrics Lookup Service powered by the public LRCLIB API.

Searches LRCLIB cleanly using cleaned song title + artist tokens, scores matches
by title/artist relevance + syncedLRC availability + duration proximity, and parses
[mm:ss.xx] timestamps into structured time-aligned lyric lines.
"""

from __future__ import annotations

import json
import re
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from internet_chords import (
    _score_candidate,
    _token_overlap_score,
    clean_song_query,
)

LRC_TIMESTAMP_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
LRC_META_RE = re.compile(r"^\[[a-zA-Z]+:[^\]]*\]$")
JP_CHAR_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")
LRCLIB_USER_AGENT = "Korda/1.0 (https://github.com/Kiineri04/Korda)"

_KAKASI = None


def _get_kakasi():
    global _KAKASI
    if _KAKASI is None:
        import pykakasi

        _KAKASI = pykakasi.kakasi()
    return _KAKASI


def japanese_to_romaji(text: str) -> str:
    """
    Convert Japanese (Kanji/Hiragana/Katakana) text to readable spaced Hepburn Romaji.
    Leaves non-Japanese (English/Indonesian) lines completely untouched.
    """
    if not text or not JP_CHAR_RE.search(text):
        return text

    try:
        kks = _get_kakasi()
        chunks = kks.convert(text)
    except Exception:
        return text

    tokens: List[str] = []
    for item in chunks:
        orig = str(item.get("orig") or "")
        hep = str(item.get("hepburn") or orig).strip()
        if not hep:
            continue
        if orig == "は" and hep == "ha":
            hep = "wa"
        elif orig == "へ" and hep == "he":
            hep = "e"
        elif orig == "を":
            hep = "wo"
        elif orig == "。":
            hep = "."
        elif orig == "、":
            hep = ","
        elif orig == "？":
            hep = "?"
        elif orig == "！":
            hep = "!"
        elif orig == "　":
            continue
        tokens.append(hep)

    joined = " ".join(tokens)
    joined = re.sub(r"\s+([,.!?;:)\]」』'’])", r"\1", joined)
    joined = re.sub(r"([(\[「『])\s+", r"\1", joined)
    joined = re.sub(r"\s{2,}", " ", joined).strip()
    if joined and joined[0].isalpha():
        joined = joined[0].upper() + joined[1:]
    return joined or text


def parse_lrc_lines(synced_lrc: str, duration: float = 0.0) -> List[Dict[str, Any]]:
    """Parse LRC text into sorted [{'time', 'endTime', 'text'}, ...]."""
    raw_entries: List[Tuple[float, str]] = []

    for raw_line in (synced_lrc or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        tags = list(LRC_TIMESTAMP_RE.finditer(line))
        if not tags:
            continue

        text = LRC_TIMESTAMP_RE.sub("", line).strip()
        if not text or LRC_META_RE.match(line):
            continue

        for m in tags:
            mins = int(m.group(1))
            secs = int(m.group(2))
            frac_str = m.group(3) or "0"
            # Support both centiseconds (.xx) and milliseconds (.xxx)
            if len(frac_str) == 3:
                frac = int(frac_str) / 1000.0
            elif len(frac_str) == 2:
                frac = int(frac_str) / 100.0
            else:
                frac = int(frac_str) / 10.0
            t = mins * 60.0 + secs + frac
            raw_entries.append((t, text))

    if not raw_entries:
        return []

    raw_entries.sort(key=lambda x: x[0])
    out: List[Dict[str, Any]] = []
    for idx, (t, text) in enumerate(raw_entries):
        if idx + 1 < len(raw_entries):
            end_t = max(t + 0.25, raw_entries[idx + 1][0])
        else:
            end_t = max(t + 5.0, float(duration or 0.0))
        out.append(
            {
                "time": round(t, 2),
                "endTime": round(end_t, 2),
                "text": text,
            }
        )
    return out


def auto_align_lyrics_offset(
    song_dir: Optional[Path],
    lines: List[Dict[str, Any]],
    song_duration: float,
) -> Tuple[List[Dict[str, Any]], float]:
    """
    Align LRC timestamps against real song vocal activity (isolated stems/vocals.mp3
    or vocal-bandpass original.mp3) so MVs with 15-30s intros sync automatically!
    Returns (shifted_lines, applied_offset_sec).
    """
    if not song_dir or not lines:
        return lines, 0.0

    try:
        import librosa
        import numpy as np
        from scipy.signal import butter, sosfiltfilt

        vp = song_dir / "stems" / "vocals.mp3"
        op = song_dir / "original.mp3"
        using_vocals_stem = vp.exists()
        audio_path = vp if using_vocals_stem else (op if op.exists() else None)
        if audio_path is None:
            return lines, 0.0

        sr = 11025
        y, _ = librosa.load(str(audio_path), sr=sr, mono=True)
        if len(y) < sr * 10:
            return lines, 0.0

        if not using_vocals_stem:
            sos = butter(
                4,
                [300.0 / (0.5 * sr), 3200.0 / (0.5 * sr)],
                btype="bandpass",
                output="sos",
            )
            y = sosfiltfilt(sos, y)

        hop = int(sr * 0.1)  # 10 Hz (0.1s resolution)
        rms = librosa.feature.rms(y=y, frame_length=hop * 2, hop_length=hop)[0]
        if len(rms) < 100:
            return lines, 0.0

        p75 = float(np.percentile(rms, 75)) + 1e-6
        v_aud = np.clip((rms / p75) - 0.35, -0.5, 1.0)
        n_f = len(v_aud)

        max_t = max(
            float(lines[-1]["endTime"]),
            float(song_duration or 0.0),
            float(len(y) / sr),
        ) + 6.0
        v_lrc = np.full(int(max_t * 10) + 10, -0.35, dtype=np.float64)
        for ln in lines:
            i0 = max(0, int(float(ln["time"]) * 10))
            i1 = min(
                len(v_lrc),
                int(min(float(ln["endTime"]), float(ln["time"]) + 6.0) * 10),
            )
            if i1 > i0:
                v_lrc[i0:i1] = 1.0

        best_s = 0.0
        best_sc = -1e9
        zero_sc = 0.0
        for s10 in range(-150, 451):  # -15.0s .. +45.0s
            a0 = max(0, s10)
            l0 = max(0, -s10)
            length = min(n_f - a0, len(v_lrc) - l0)
            if length < 200:
                continue
            sc = float(np.dot(v_aud[a0 : a0 + length], v_lrc[l0 : l0 + length])) / length
            if s10 == 0:
                zero_sc = sc
            if sc > best_sc:
                best_sc = sc
                best_s = s10 / 10.0

        min_shift = 0.4 if using_vocals_stem else 1.0
        min_gain = 0.035 if using_vocals_stem else 0.045
        if abs(best_s) < min_shift or (best_sc - zero_sc) < min_gain:
            return lines, 0.0

        shifted: List[Dict[str, Any]] = []
        for ln in lines:
            new_t = max(0.0, float(ln["time"]) + best_s)
            new_end = max(new_t + 0.25, float(ln["endTime"]) + best_s)
            item = dict(ln)
            item["time"] = round(new_t, 2)
            item["endTime"] = round(new_end, 2)
            shifted.append(item)

        return shifted, round(best_s, 1)
    except Exception:
        return lines, 0.0


def fetch_lrclib_lyrics(
    title: str,
    artist_hint: str = "",
    duration: float = 0.0,
    custom_query: str = "",
    song_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    Search LRCLIB for synced (or plain fallback) lyrics, auto-convert to Romaji,
    and automatically align against audio vocal energy for YouTube MV intros.
    """
    try:
        custom_clean = (custom_query or "").strip()
        if custom_clean:
            artist_part, song_part, _ = clean_song_query(custom_clean, "")
            queries = [custom_clean]
        else:
            artist_part, song_part, queries = clean_song_query(title, artist_hint)

        if not queries:
            return {"found": False, "synced": False, "lines": [], "lyricsVersion": 3}

        all_items: List[Dict[str, Any]] = []
        seen_ids = set()

        for q in queries[:2]:
            url = "https://lrclib.net/api/search?q=" + urllib.parse.quote(q)
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": LRCLIB_USER_AGENT,
                    "Accept": "application/json",
                },
            )
            try:
                with urllib.request.urlopen(req, timeout=7) as resp:
                    payload = json.loads(resp.read().decode("utf-8", errors="ignore"))
                if isinstance(payload, list):
                    for item in payload:
                        if not isinstance(item, dict):
                            continue
                        item_id = item.get("id")
                        if item_id in seen_ids:
                            continue
                        seen_ids.add(item_id)
                        all_items.append(item)
            except Exception:
                continue

            # If we already found a native-Romaji synced hit, stop querying further
            if any(
                isinstance(it, dict)
                and it.get("syncedLyrics")
                and len(JP_CHAR_RE.findall(str(it.get("syncedLyrics") or ""))) < 10
                for it in all_items
            ):
                break

        if not all_items:
            return {"found": False, "synced": False, "lines": [], "lyricsVersion": 3}

        best_item: Optional[Dict[str, Any]] = None
        best_score = -1.0

        for item in all_items:
            track = str(item.get("trackName") or "")
            artist = str(item.get("artistName") or "")
            synced_lrc = str(item.get("syncedLyrics") or "").strip()
            plain_lrc = str(item.get("plainLyrics") or "").strip()
            if not synced_lrc and not plain_lrc:
                continue

            cand_label = f"{artist} {track}".strip()
            if custom_clean:
                rel = max(
                    _token_overlap_score(custom_clean, cand_label),
                    _score_candidate(artist_part, song_part, artist, track),
                )
            else:
                rel = _score_candidate(artist_part, song_part, artist, track)
                if rel <= 0.0 and not artist_part:
                    rel = _token_overlap_score(song_part, cand_label) * 0.8

            min_rel = 0.25 if custom_clean else 0.50
            if rel < min_rel:
                continue

            sample_txt = synced_lrc or plain_lrc
            is_native_romaji = len(JP_CHAR_RE.findall(sample_txt)) < 10

            score = rel
            if synced_lrc:
                score += 0.35
            if is_native_romaji and rel >= 0.55:
                score += 0.55

            cand_dur = item.get("duration")
            if duration > 0 and isinstance(cand_dur, (int, float)) and cand_dur > 0:
                diff = abs(float(cand_dur) - float(duration))
                if diff <= 4.0:
                    score += 0.35
                elif diff <= 12.0:
                    score += 0.22
                elif diff <= 28.0:
                    score += 0.08
                elif diff > 45.0:
                    score -= 0.25

            if score > best_score:
                best_score = score
                best_item = item

        if not best_item:
            return {"found": False, "synced": False, "lines": [], "lyricsVersion": 3}

        synced_lrc = str(best_item.get("syncedLyrics") or "").strip()
        plain_lrc = str(best_item.get("plainLyrics") or "").strip()
        lines = parse_lrc_lines(synced_lrc, duration=duration) if synced_lrc else []

        if lines:
            has_jp = any(JP_CHAR_RE.search(line["text"]) for line in lines)
            romaji_mode = "converted" if has_jp else "native"
            if has_jp:
                for line in lines:
                    line["jpText"] = line["text"]
                    line["text"] = japanese_to_romaji(line["text"])

            lines, auto_offset = auto_align_lyrics_offset(
                song_dir=song_dir,
                lines=lines,
                song_duration=duration,
            )

            plain_out = (
                "\n".join(japanese_to_romaji(ln) if ln.strip() else "" for ln in plain_lrc.splitlines())
                if plain_lrc and has_jp
                else (plain_lrc or "\n".join(l["text"] for l in lines))
            )

            return {
                "found": True,
                "synced": True,
                "lyricsVersion": 3,
                "romajiMode": romaji_mode,
                "autoOffsetSec": auto_offset,
                "source": "LRCLIB",
                "trackName": str(best_item.get("trackName") or ""),
                "artistName": str(best_item.get("artistName") or ""),
                "lines": lines,
                "plainText": plain_out,
            }

        if plain_lrc:
            has_jp = bool(JP_CHAR_RE.search(plain_lrc))
            romaji_mode = "converted" if has_jp else "native"
            plain_out = (
                "\n".join(japanese_to_romaji(ln) if ln.strip() else "" for ln in plain_lrc.splitlines())
                if has_jp
                else plain_lrc
            )
            return {
                "found": True,
                "synced": False,
                "lyricsVersion": 3,
                "romajiMode": romaji_mode,
                "autoOffsetSec": 0.0,
                "source": "LRCLIB",
                "trackName": str(best_item.get("trackName") or ""),
                "artistName": str(best_item.get("artistName") or ""),
                "lines": [],
                "plainText": plain_out,
            }
    except Exception:
        pass

    return {"found": False, "synced": False, "lines": [], "lyricsVersion": 3}
