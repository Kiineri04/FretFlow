"""
Human-Annotated Internet Song Structure Lookup (Genius & Ultimate Guitar).

Fetches crowd-verified section tags ([Intro], [Verse], [Pre-Chorus], [Chorus],
[Bridge], [Instrumental Interlude], [Guitar Solo], [Outro]) along with the
lyric lines under each section, and provides normalized Romaji keys so
section_analyzer can align them via Monotonic Dynamic Programming onto
LRCLIB synced lyrics and musical bars.
"""

from __future__ import annotations

import html
import json
import re
import urllib.parse
from html.parser import HTMLParser
from typing import Any, Dict, List, Optional, Tuple

from internet_chords import (
    _http_get_text,
    _score_candidate,
    _token_overlap_score,
    clean_song_query,
)

_KAKASI_CONVERTER = None
_KANA_KANJI_RE = re.compile(r"[\u3040-\u30ff\u4e00-\u9fff]")

_CHORD_TOKEN_RE = re.compile(
    r"^[A-G][#b]?(?:m|maj|min|dim|aug|sus|add|M)?\d*(?:\([^)]*\))?(?:/[A-G][#b]?)?$"
)


def _get_kakasi():
    global _KAKASI_CONVERTER
    if _KAKASI_CONVERTER is None:
        try:
            import pykakasi

            _KAKASI_CONVERTER = pykakasi.kakasi()
        except Exception:
            _KAKASI_CONVERTER = False
    return _KAKASI_CONVERTER


def _to_romaji(text: str) -> str:
    if not text:
        return ""
    if not _KANA_KANJI_RE.search(text):
        return text
    kks = _get_kakasi()
    if not kks:
        return text
    try:
        items = kks.convert(text)
        return " ".join(it.get("hepburn") or it.get("orig") or "" for it in items)
    except Exception:
        return text


def romaji_key(text: str) -> str:
    """
    Normalize Japanese/Romaji text into a compact phonetic key so LRCLIB
    pykakasi-converted lines and Genius Romanized lines match reliably.
    """
    if not text:
        return ""
    rom = _to_romaji(text).lower()
    rom = re.sub(r"[^a-z0-9]+", " ", rom).strip()
    if not rom:
        return ""
    # Normalize Japanese particle & long vowel variants
    rom = re.sub(r"\bwo\b", "o", rom)
    rom = re.sub(r"\bwa\b", "ha", rom) if False else rom  # keep wa; LRCLIB/Genius both use wa
    s = rom.replace(" ", "")
    s = s.replace("wo", "o")
    s = s.replace("tsu", "tu").replace("chi", "ti").replace("shi", "si")
    s = s.replace("fu", "hu").replace("dzu", "zu").replace("ji", "zi")
    s = s.replace("ou", "o").replace("uu", "u").replace("oo", "o").replace("ei", "e")
    # Collapse doubled consonants (e.g. 'kotto' / 'koto', 'nn' / 'n')
    s = re.sub(r"([a-z])\1+", r"\1", s)
    return s


def classify_section_header(raw: str) -> Optional[str]:
    """
    Map bracketed section headers (e.g. 'Pre-Chorus 1', 'Instrumental Interlude',
    'Guitar Solo', 'Break') into canonical FretFlow kinds, or None if noise.
    """
    if not raw:
        return None
    low = re.sub(r"\s+", " ", raw.strip().lower())
    # Ignore non-section markup/metadata tags
    if low in {"ch", "/ch", "tab", "/tab", "guide", "tuning", "capo"}:
        return None
    if re.search(r"歌詞|tuning|capo\s*\d", low):
        return None

    if re.search(r"\b(pre[-\s]*chorus|prechorus|b[\s-]*melody|build[\s-]*up|pre[-\s]*hook)\b", low):
        return "pre-chorus"
    if re.search(r"\b(post[-\s]*chorus)\b", low):
        return "chorus"
    if re.search(r"\b(chorus|hook|refrain|サビ)\b", low):
        return "chorus"
    if re.search(r"\b(verse|stanza|[ab]メロ|aメロ)\b", low):
        return "verse"
    if re.search(r"\b(guitar\s*solo|solo|ギターソロ)\b", low):
        return "solo"
    if re.search(r"\b(instrumental|interlude|break|間奏|inst\.?)\b", low):
        return "interlude"
    if re.search(r"\b(bridge|c[\s-]*melody|middle\s*8|cメロ)\b", low):
        return "bridge"
    if re.search(r"\b(intro|opening|イントロ)\b", low):
        return "intro"
    if re.search(r"\b(outro|ending|coda|アウトロ)\b", low):
        return "outro"
    return None


class _GeniusLyricsParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.depth = 0
        self.skip_depth = 0
        self.chunks: List[str] = []

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        attrs_d = dict(attrs)
        if tag == "div" and attrs_d.get("data-lyrics-container") == "true":
            self.depth = 1
            self.skip_depth = 0
        elif self.depth > 0:
            if tag == "div":
                if self.skip_depth > 0 or attrs_d.get("data-exclude-from-selection") == "true":
                    self.skip_depth += 1
                else:
                    self.depth += 1
            elif tag == "br" and self.skip_depth == 0:
                self.chunks.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "div" and self.depth > 0:
            if self.skip_depth > 0:
                self.skip_depth -= 1
            else:
                self.depth -= 1
                if self.depth == 0:
                    self.chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self.depth > 0 and self.skip_depth == 0:
            self.chunks.append(data)


def _parse_bracketed_sections(text: str, is_ug: bool = False) -> List[Dict[str, Any]]:
    """Split bracket-tagged lyrics/tab text into ordered classified sections."""
    sections: List[Dict[str, Any]] = []
    current: Optional[Dict[str, Any]] = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue

        if is_ug:
            line = re.sub(r"\[/?tab\]", "", line)
            line = re.sub(r"\[/?ch\]", "", line).strip()
            if not line:
                continue

        # Header line e.g. "[Pre-Chorus]" or "[Verse 1: Member]"
        hm = re.match(r"^\[([^\]]+)\]\s*(.*)$", line)
        if hm:
            header_raw = hm.group(1).split(":")[0].strip()
            kind = classify_section_header(header_raw)
            if kind is not None:
                current = {"kind": kind, "rawHeader": hm.group(1).strip(), "lines": []}
                sections.append(current)
                trailing = hm.group(2).strip()
                if trailing and not _is_chord_only_line(trailing):
                    current["lines"].append(trailing)
                continue

        if current is None:
            continue

        if is_ug and _is_chord_only_line(line):
            continue
        # Strip inline annotations like "(Oh!)"? Keep words, only drop empty brackets
        if len(line) >= 2:
            current["lines"].append(line)

    return sections


def _is_chord_only_line(line: str) -> bool:
    tokens = [t.strip("()|,.") for t in line.split() if t.strip("()|,.")]
    if not tokens:
        return True
    chord_hits = sum(1 for t in tokens if _CHORD_TOKEN_RE.match(t))
    return (chord_hits / len(tokens)) >= 0.60


def _score_genius_hit(artist_part: str, song_part: str, hit_result: Dict[str, Any]) -> Tuple[float, int]:
    title = str(hit_result.get("title") or "")
    full_title = str(hit_result.get("full_title") or "")
    artist_names = str(hit_result.get("artist_names") or "")

    # Strip "(Romanized)" suffix when matching title tokens
    title_clean = re.sub(r"\((?:romanized|english translation|romaji)[^)]*\)", "", title, flags=re.I).strip()
    full_clean = re.sub(r"\((?:romanized|english translation|romaji)[^)]*\)", "", full_title, flags=re.I).strip()

    song_score = max(
        _token_overlap_score(song_part, title_clean),
        _token_overlap_score(song_part, full_clean) * 0.95,
    )
    if song_score < 0.60:
        return 0.0, 0

    if artist_part:
        artist_score = max(
            _token_overlap_score(artist_part, artist_names),
            _token_overlap_score(artist_part, full_clean) * 0.95,
        )
        if artist_score < 0.45:
            return 0.0, 0
        total_score = 0.6 * song_score + 0.4 * artist_score
    else:
        total_score = song_score

    is_rom = 1 if ("romanized" in title.lower() or "romanized" in full_title.lower() or "romanizations" in artist_names.lower()) else 0
    return total_score, is_rom


def _fetch_genius_sections(
    artist_part: str, song_part: str, queries: List[str]
) -> Optional[Dict[str, Any]]:
    search_queries: List[str] = []
    if artist_part and song_part:
        search_queries.append(f"{artist_part} {song_part} romanized")
    for q in queries:
        if q and q not in search_queries:
            search_queries.append(q)

    candidates: List[Tuple[int, float, Dict[str, Any]]] = []
    seen_urls = set()

    for q in search_queries[:3]:
        url = "https://genius.com/api/search/multi?per_page=5&q=" + urllib.parse.quote(q)
        try:
            raw = _http_get_text(url, timeout=6)
            data = json.loads(raw)
        except Exception:
            continue

        for sec in data.get("response", {}).get("sections", []):
            if sec.get("type") != "song":
                continue
            for hit in sec.get("hits", []):
                res = hit.get("result")
                if not isinstance(res, dict):
                    continue
                hit_url = str(res.get("url") or "")
                if not hit_url or hit_url in seen_urls:
                    continue
                # Skip translation-only pages in non-Japanese languages if possible
                if "english-translation" in hit_url.lower() or "translations" in hit_url.lower():
                    continue
                sc, is_rom = _score_genius_hit(artist_part, song_part, res)
                if sc >= 0.60:
                    seen_urls.add(hit_url)
                    candidates.append((is_rom, round(sc, 3), res))

    if not candidates:
        return None

    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)

    for _, _, cand in candidates[:2]:
        cand_url = str(cand["url"])
        try:
            page_html = _http_get_text(cand_url, timeout=6)
        except Exception:
            continue

        parser = _GeniusLyricsParser()
        parser.feed(page_html)
        raw_txt = html.unescape("".join(parser.chunks))
        parsed = _parse_bracketed_sections(raw_txt, is_ug=False)
        vocal_with_lines = [s for s in parsed if s["kind"] in ("verse", "pre-chorus", "chorus", "bridge") and s["lines"]]
        if len(parsed) >= 3 and len(vocal_with_lines) >= 2:
            return {
                "source": "Genius",
                "matchedTitle": str(cand.get("full_title") or cand.get("title") or ""),
                "url": cand_url,
                "sections": parsed,
            }

    return None


def _fetch_ug_sections(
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

        results = store.get("store", {}).get("page", {}).get("data", {}).get("results", [])
        for item in results:
            if not isinstance(item, dict) or item.get("type") != "Chords":
                continue
            tab_url = item.get("tab_url")
            if not tab_url or tab_url in seen_urls:
                continue
            sc = _score_candidate(
                artist_part,
                song_part,
                str(item.get("artist_name") or ""),
                str(item.get("song_name") or ""),
            )
            if sc >= 0.60:
                seen_urls.add(tab_url)
                candidates.append((round(sc, 2), int(item.get("votes") or 0), item))
        if candidates:
            break

    if not candidates:
        return None

    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    for _, _, top in candidates[:2]:
        tab_url = str(top["tab_url"])
        try:
            tab_html = _http_get_text(tab_url, timeout=6)
        except Exception:
            continue
        tm = re.search(r'class="js-store"\s+data-content="([^"]+)"', tab_html)
        if not tm:
            continue
        try:
            td = json.loads(html.unescape(tm.group(1)))
        except Exception:
            continue

        wiki_content = (
            td.get("store", {}).get("page", {}).get("data", {}).get("tab_view", {}).get("wiki_tab", {}).get("content", "")
        )
        if not wiki_content:
            continue

        parsed = _parse_bracketed_sections(wiki_content, is_ug=True)
        vocal_with_lines = [s for s in parsed if s["kind"] in ("verse", "pre-chorus", "chorus", "bridge") and s["lines"]]
        if len(parsed) >= 3 and len(vocal_with_lines) >= 2:
            return {
                "source": "Ultimate Guitar",
                "matchedTitle": f"{top.get('artist_name', '')} - {top.get('song_name', '')}".strip(" -"),
                "url": tab_url,
                "sections": parsed,
            }

    return None


def _quality_rank(res: Optional[Dict[str, Any]]) -> Tuple[int, int, int]:
    if not res:
        return (0, 0, 0)
    secs = res.get("sections", [])
    vocal_cnt = sum(1 for s in secs if s["kind"] in ("verse", "pre-chorus", "chorus", "bridge") and s["lines"])
    has_rich = 1 if any(s["kind"] in ("pre-chorus", "bridge") for s in secs) and any(s["kind"] == "chorus" for s in secs) else 0
    return (has_rich, vocal_cnt, len(secs))


def fetch_internet_sections(title: str, artist_hint: str = "") -> Optional[Dict[str, Any]]:
    """
    Query Genius and Ultimate Guitar for crowd-verified song section headings
    and lyric lines. Returns the richer result or None if unavailable.
    """
    if not title:
        return None
    artist_part, song_part, queries = clean_song_query(title, artist_hint)
    if not song_part and not queries:
        return None

    genius_res = _fetch_genius_sections(artist_part, song_part, queries)
    ug_res = _fetch_ug_sections(artist_part, song_part, queries)

    if genius_res and ug_res:
        return genius_res if _quality_rank(genius_res) >= _quality_rank(ug_res) else ug_res
    return genius_res or ug_res
