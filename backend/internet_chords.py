"""
Internet Guitar Chord Lookup & Less-Barre Chord Optimizer.

Queries open public guitar chord databases (Ultimate Guitar & Chordtela),
strictly verifies title/artist relevance, parses guitar chord shapes & capo
recommendations, and computes less-barre Capo alignments while staying
harmonically locked to the song's audio pitch.
"""

from __future__ import annotations

import difflib
import html
import json
import re
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

NOTE_TO_PC: Dict[str, int] = {
    "C": 0,
    "B#": 0,
    "C#": 1,
    "Db": 1,
    "D": 2,
    "D#": 3,
    "Eb": 3,
    "E": 4,
    "Fb": 4,
    "F": 5,
    "E#": 5,
    "F#": 6,
    "Gb": 6,
    "G": 7,
    "G#": 8,
    "Ab": 8,
    "A": 9,
    "A#": 10,
    "Bb": 10,
    "B": 11,
    "Cb": 11,
}

# Easy open guitar shapes (zero barre required!)
EASY_OPEN_SHAPES = {
    (0, ""),   # C
    (2, ""),   # D
    (4, ""),   # E
    (7, ""),   # G
    (9, ""),   # A
    (9, "m"),  # Am
    (2, "m"),  # Dm
    (4, "m"),  # Em
    (0, "7"),  # C7
    (2, "7"),  # D7
    (4, "7"),  # E7
    (7, "7"),  # G7
    (9, "7"),  # A7
}

GENERIC_CHANNELS = {
    "youtube",
    "topic",
    "official",
    "music",
    "vevo",
    "records",
    "audio",
    "channel",
}

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
)


def parse_simple_chord(raw: str) -> Optional[Tuple[int, str]]:
    """
    Parse any guitar chord string (e.g. 'Cmaj7/G', 'F#m7', 'Dsus4', 'Bb')
    into simplified (root_pc: 0..11, quality: '' | 'm' | '7') matching chord_engine.
    """
    if not raw:
        return None
    s = raw.strip()
    if not s or s in {"N", "N.C.", "NC", "-", "—", "/"}:
        return None

    # Strip slash bass note if any
    main = s.split("/")[0].strip()
    m = re.match(r"^([A-G][#b]?)(.*)$", main)
    if not m:
        return None

    root_name, suffix = m.group(1), (m.group(2) or "").strip()
    root_pc = NOTE_TO_PC.get(root_name)
    if root_pc is None:
        return None

    low = suffix.lower()
    if low.startswith("m") and not low.startswith("maj"):
        quality = "m"
    elif "7" in low and not low.startswith("maj") and not low.startswith("add"):
        quality = "7"
    else:
        quality = ""
    return (root_pc, quality)


def transpose_label(root_pc: int, quality: str, semitones: int) -> Tuple[int, str]:
    if root_pc < 0 or quality == "N":
        return (-1, "N")
    return ((root_pc + semitones) % 12, quality)


def is_easy_open_chord(root_pc: int, quality: str) -> bool:
    return (root_pc % 12, quality) in EASY_OPEN_SHAPES


def compute_barre_pct(beats: List[Dict[str, Any]], capo: int = 0) -> int:
    """Percentage (0..100) of non-'N' beats requiring a barre chord at given capo."""
    total = 0
    barre = 0
    for b in beats:
        ch = b.get("chord")
        if not ch or ch == "N":
            continue
        parsed = parse_simple_chord(ch)
        if not parsed:
            continue
        total += 1
        played_root, qual = transpose_label(parsed[0], parsed[1], -capo)
        if not is_easy_open_chord(played_root, qual):
            barre += 1
    if total == 0:
        return 0
    return int(round((barre / total) * 100))


def find_best_easy_capo(
    beats: List[Dict[str, Any]], internet_capo: Optional[int] = None
) -> Dict[str, Any]:
    """
    Evaluate Capo 0..7 to minimize barre chords.
    Prefers internet_capo if within 5 percentage points of the best barre reduction.
    Only recommends Capo > 0 when rawBarrePct > 15 and reduction >= 12 points.
    """
    raw_pct = compute_barre_pct(beats, capo=0)
    scores = [(capo, compute_barre_pct(beats, capo=capo)) for capo in range(8)]
    best_capo, best_pct = min(scores, key=lambda x: (x[1], x[0]))

    if isinstance(internet_capo, int) and 0 <= internet_capo <= 7:
        ic_pct = scores[internet_capo][1]
        if ic_pct <= best_pct + 5:
            best_capo = internet_capo
            best_pct = ic_pct

    if raw_pct <= 15 or (raw_pct - best_pct) < 12:
        return {
            "recommendedCapo": 0,
            "rawBarrePct": raw_pct,
            "easyBarrePct": raw_pct if raw_pct <= 15 else best_pct,
        }

    return {
        "recommendedCapo": int(best_capo),
        "rawBarrePct": raw_pct,
        "easyBarrePct": best_pct,
    }


def clean_song_query(title: str, artist_hint: str = "") -> Tuple[str, str, List[str]]:
    """
    Strip YouTube noise tags, separate artist/song when 'Artist - Song' is present,
    and produce 1-2 clean search queries. Returns (artist_part, song_part, queries).
    """
    cleaned = title or ""
    cleaned = re.sub(r"[\[\(【『「].*?[\]\)】』」]", " ", cleaned)
    cleaned = re.sub(
        r"\b(official|music video|lyric video|mv|audio|full|hd|4k|ver\.?)\b",
        " ",
        cleaned,
        flags=re.I,
    )
    cleaned = re.sub(r"[|/\\]+", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" -–—_")
    if not cleaned:
        cleaned = (title or "").strip()

    artist_clean = re.sub(
        r"(?:\s*-\s*Topic|\bOfficial\s+YouTube\s+Channel|\bOfficial\s+Channel)\b",
        "",
        artist_hint or "",
        flags=re.I,
    ).strip(" -–—_")
    if artist_clean.lower() in GENERIC_CHANNELS:
        artist_clean = ""

    artist_part = artist_clean
    song_part = cleaned
    if "-" in cleaned:
        parts = [p.strip() for p in cleaned.split("-", 1)]
        if len(parts) == 2 and len(parts[0]) >= 2 and len(parts[1]) >= 2:
            artist_part, song_part = parts[0], parts[1]

    combined = f"{artist_part} {song_part}".strip() if artist_part else song_part
    queries: List[str] = []
    if combined:
        queries.append(combined)
    if song_part and song_part not in queries:
        queries.append(song_part)
    return artist_part, song_part, queries


def _extract_tokens(text: str) -> set:
    low = (text or "").lower()
    latin = set(re.findall(r"[a-z0-9]{2,}", low))
    cjk_runs = re.findall(r"[\u3040-\u30ff\u4e00-\u9fff]{2,}", low)
    cjk_tokens = set(cjk_runs)
    for run in cjk_runs:
        for i in range(len(run) - 1):
            cjk_tokens.add(run[i : i + 2])
    return latin | cjk_tokens


def _token_overlap_score(query: str, candidate_text: str) -> float:
    """Exact + mild spelling-tolerant token overlap in [0.0, 1.0]."""
    q_toks = _extract_tokens(query)
    c_toks = _extract_tokens(candidate_text)
    if not q_toks or not c_toks:
        return 0.0
    hits = 0.0
    for qt in q_toks:
        if qt in c_toks:
            hits += 1.0
        elif len(qt) >= 5 and qt.isascii():
            best_r = max(
                (difflib.SequenceMatcher(None, qt, ct).ratio() for ct in c_toks if ct.isascii()),
                default=0.0,
            )
            if best_r >= 0.80:
                hits += 0.9
    return hits / len(q_toks)


def _score_candidate(
    artist_part: str,
    song_part: str,
    cand_artist: str,
    cand_song: str,
) -> float:
    """
    Strictly require song-title agreement AND (when artist is known) artist agreement,
    so a matching band name alone ('Back Number - Mabataki') or generic title ('Walking...')
    cannot pass as a match.
    """
    full_cand = f"{cand_artist} {cand_song}".strip()
    song_score = max(
        _token_overlap_score(song_part, cand_song),
        _token_overlap_score(song_part, full_cand) * 0.95,
    )
    if song_score < 0.60:
        return 0.0

    if artist_part:
        artist_score = max(
            _token_overlap_score(artist_part, cand_artist),
            _token_overlap_score(artist_part, full_cand) * 0.9,
        )
        if artist_score < 0.50:
            return 0.0
        return 0.6 * song_score + 0.4 * artist_score

    return song_score


def _http_get_text(url: str, timeout: int = 6) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9,ja;q=0.8,id;q=0.7",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _search_ultimate_guitar(
    artist_part: str, song_part: str, queries: List[str]
) -> Optional[Dict[str, Any]]:
    candidates: List[Tuple[float, int, Dict[str, Any]]] = []
    seen_urls = set()

    for q in queries[:2]:
        search_url = (
            "https://www.ultimate-guitar.com/search.php?search_type=title&value="
            + urllib.parse.quote(q)
        )
        try:
            page_html = _http_get_text(search_url, timeout=6)
        except Exception:
            continue

        m = re.search(r'class="js-store"\s+data-content="([^"]+)"', page_html)
        if not m:
            continue

        try:
            store = json.loads(html.unescape(m.group(1)))
        except Exception:
            continue

        results = (
            store.get("store", {})
            .get("page", {})
            .get("data", {})
            .get("results", [])
        )
        for item in results:
            if not isinstance(item, dict) or item.get("type") != "Chords":
                continue
            tab_url = item.get("tab_url")
            if not tab_url or tab_url in seen_urls:
                continue
            score = _score_candidate(
                artist_part,
                song_part,
                str(item.get("artist_name") or ""),
                str(item.get("song_name") or ""),
            )
            if score >= 0.60:
                seen_urls.add(tab_url)
                votes = int(item.get("votes") or 0)
                candidates.append((round(score, 2), votes, item))

        if candidates:
            break

    if not candidates:
        return None

    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    top = candidates[0][2]
    tab_url = str(top["tab_url"])

    try:
        tab_html = _http_get_text(tab_url, timeout=6)
    except Exception:
        return None

    tm = re.search(r'class="js-store"\s+data-content="([^"]+)"', tab_html)
    if not tm:
        return None

    try:
        td = json.loads(html.unescape(tm.group(1)))
    except Exception:
        return None

    tv = td.get("store", {}).get("page", {}).get("data", {}).get("tab_view", {})
    meta = tv.get("meta", {}) if isinstance(tv.get("meta"), dict) else {}
    wiki_content = (
        tv.get("wiki_tab", {}).get("content", "")
        if isinstance(tv.get("wiki_tab"), dict)
        else ""
    )

    raw_chords = [
        ch.strip()
        for ch in re.findall(r"\[ch\]([^\[]+)\[/ch\]", wiki_content)
        if ch.strip()
    ]
    if not raw_chords:
        return None

    capo_raw = meta.get("capo")
    internet_capo = (
        int(capo_raw) if isinstance(capo_raw, int) and 0 <= capo_raw <= 7 else 0
    )

    display_unique = sorted(set(raw_chords))
    return {
        "found": True,
        "source": "Ultimate Guitar",
        "matchedTitle": f"{top.get('artist_name', '')} - {top.get('song_name', '')}".strip(" -"),
        "url": tab_url,
        "internetCapo": internet_capo,
        "rawChords": raw_chords,
        "displayChords": display_unique,
    }


CHORD_TOKEN_RE = re.compile(
    r"\b([A-G][#b]?(?:m|maj7|m7|7|sus[24]|add9)?(?:/[A-G][#b]?)?)\b"
)


def _search_chordtela(
    artist_part: str, song_part: str, queries: List[str]
) -> Optional[Dict[str, Any]]:
    candidates: List[Tuple[float, str, str]] = []

    for q in queries[:2]:
        search_url = "https://www.chordtela.com/?s=" + urllib.parse.quote(q)
        try:
            page_html = _http_get_text(search_url, timeout=6)
        except Exception:
            continue

        matches = re.findall(
            r'<h2[^>]*entry-title[^>]*>.*?href="(https://www\.chordtela\.com/\d{4}/\d{2}/[^"]+)"[^>]*>([^<]+)<',
            page_html,
            flags=re.S | re.I,
        )
        for post_url, post_title in matches:
            title_clean = html.unescape(post_title).strip()
            score = _score_candidate(artist_part, song_part, title_clean, title_clean)
            if score >= 0.60:
                candidates.append((round(score, 2), post_url, title_clean))

        if candidates:
            break

    if not candidates:
        return None

    candidates.sort(key=lambda x: x[0], reverse=True)
    _, post_url, post_title = candidates[0]

    try:
        post_html = _http_get_text(post_url, timeout=6)
    except Exception:
        return None

    pre_m = re.search(r"<pre[^>]*>(.*?)</pre>", post_html, flags=re.S | re.I)
    if not pre_m:
        return None

    pre_txt = html.unescape(re.sub(r"<[^>]+>", " ", pre_m.group(1)))
    capo_m = re.search(r"Capo\s+(?:fret\s*)?(\d)", pre_txt, flags=re.I)
    internet_capo = int(capo_m.group(1)) if capo_m and 0 <= int(capo_m.group(1)) <= 7 else 0

    raw_chords: List[str] = []
    for line in pre_txt.splitlines():
        tokens = line.split()
        if not tokens:
            continue
        line_chords = [t for t in tokens if CHORD_TOKEN_RE.fullmatch(t)]
        # Accept chord lines where most tokens are valid chord symbols
        if line_chords and len(line_chords) >= max(1, int(len(tokens) * 0.6)):
            raw_chords.extend(line_chords)

    if len(raw_chords) < 3:
        return None

    return {
        "found": True,
        "source": "Chordtela",
        "matchedTitle": post_title,
        "url": post_url,
        "internetCapo": internet_capo,
        "rawChords": raw_chords,
        "displayChords": sorted(set(raw_chords)),
    }


def fetch_internet_chords(title: str, artist_hint: str = "") -> Dict[str, Any]:
    """
    Search Ultimate Guitar (then Chordtela fallback) for clean public guitar chords.
    Always returns safely without raising on timeout or parse issues.
    """
    try:
        artist_part, song_part, queries = clean_song_query(title, artist_hint)
        if not queries:
            return {"found": False}

        res = _search_ultimate_guitar(artist_part, song_part, queries)
        if res and res.get("found"):
            return res

        res = _search_chordtela(artist_part, song_part, queries)
        if res and res.get("found"):
            return res
    except Exception:
        pass

    return {"found": False}
