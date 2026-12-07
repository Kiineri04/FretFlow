"""
Internet Guitar Tab Lookup Service (Ultimate Guitar).

Queries public Ultimate Guitar guitar tablature ("Tabs"), strictly verifies
title/artist relevance, cleans markup tags ([tab], [ch]), extracts tuning &
capo metadata, and returns formatted ASCII tablature.
"""

from __future__ import annotations

import html
import json
import re
import urllib.parse
from typing import Any, Dict, List, Tuple

from internet_chords import (
    _http_get_text,
    _score_candidate,
    _token_overlap_score,
    clean_song_query,
)

TAB_VERSION = 1


def _clean_ug_tab_content(raw_content: str) -> str:
    txt = raw_content.replace("\r\n", "\n").replace("\r", "\n")
    txt = re.sub(r"\[/?tab\]", "", txt)
    txt = re.sub(r"\[/?ch\]", "", txt)
    # Trim excess blank lines at start/end while preserving internal ASCII staff formatting
    lines = txt.split("\n")
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    return "\n".join(lines)


def _format_tuning(tuning_meta: Any) -> str:
    if isinstance(tuning_meta, dict):
        name = str(tuning_meta.get("name") or "").strip()
        val = str(tuning_meta.get("value") or "").strip()
        if name and val:
            return f"{name} ({val})"
        return val or name or "Standard (E A D G B E)"
    if isinstance(tuning_meta, str) and tuning_meta.strip():
        return tuning_meta.strip()
    return "Standard (E A D G B E)"


def fetch_guitar_tab(
    title: str, artist_hint: str = "", custom_query: str = ""
) -> Dict[str, Any]:
    """
    Search Ultimate Guitar for ASCII guitar tabs matching the song.
    Returns {found, tabVersion, source, matchedTitle, url, tuning, capo, difficulty, votes, content}.
    """
    q_custom = (custom_query or "").strip()
    if q_custom:
        artist_part = ""
        song_part = q_custom
        queries: List[str] = [q_custom]
    else:
        artist_part, song_part, queries = clean_song_query(title, artist_hint)

    if not queries:
        return {"found": False, "tabVersion": TAB_VERSION, "content": ""}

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
            if not isinstance(item, dict):
                continue
            item_type = str(item.get("type") or "")
            if item_type not in ("Tabs", "Tab"):
                continue
            tab_url = item.get("tab_url")
            if not tab_url or tab_url in seen_urls:
                continue

            cand_artist = str(item.get("artist_name") or "")
            cand_song = str(item.get("song_name") or "")
            if q_custom:
                full_cand = f"{cand_artist} {cand_song}".strip()
                score = max(
                    _token_overlap_score(q_custom, full_cand),
                    _token_overlap_score(q_custom, cand_song),
                )
                min_req = 0.40
            else:
                score = _score_candidate(artist_part, song_part, cand_artist, cand_song)
                min_req = 0.55

            if score >= min_req:
                seen_urls.add(tab_url)
                votes = int(item.get("votes") or 0)
                candidates.append((round(score, 2), votes, item))

        if candidates:
            break

    if not candidates:
        return {"found": False, "tabVersion": TAB_VERSION, "content": ""}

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

        tv = td.get("store", {}).get("page", {}).get("data", {}).get("tab_view", {})
        meta = tv.get("meta", {}) if isinstance(tv.get("meta"), dict) else {}
        raw_content = (
            tv.get("wiki_tab", {}).get("content", "")
            if isinstance(tv.get("wiki_tab"), dict)
            else ""
        )
        cleaned = _clean_ug_tab_content(str(raw_content or ""))
        if len(cleaned) < 40:
            continue

        capo_raw = meta.get("capo")
        capo_int = (
            int(capo_raw) if isinstance(capo_raw, int) and 0 <= capo_raw <= 12 else 0
        )
        return {
            "found": True,
            "tabVersion": TAB_VERSION,
            "source": "Ultimate Guitar",
            "matchedTitle": f"{top.get('artist_name', '')} - {top.get('song_name', '')}".strip(" -"),
            "url": tab_url,
            "tuning": _format_tuning(meta.get("tuning")),
            "capo": capo_int,
            "difficulty": str(meta.get("difficulty") or ""),
            "votes": int(top.get("votes") or 0),
            "content": cleaned,
        }

    return {"found": False, "tabVersion": TAB_VERSION, "content": ""}
