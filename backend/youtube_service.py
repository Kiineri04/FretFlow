"""
YouTube Search & Audio Download Service powered by yt-dlp.
Supports searching songs by keyword OR pasting a direct YouTube URL.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import yt_dlp

from audio_pipeline import find_ffmpeg

YOUTUBE_URL_RE = re.compile(
    r"(?:https?://)?(?:www\.|m\.|music\.)?(?:youtube\.com/(?:watch\?v=|shorts/|embed/)|youtu\.be/)([A-Za-z0-9_-]{11})"
)


def extract_video_id(text: str) -> Optional[str]:
    m = YOUTUBE_URL_RE.search(text.strip())
    return m.group(1) if m else None


def _pick_thumbnail(entry: Dict[str, Any], video_id: str) -> str:
    thumbs = entry.get("thumbnails")
    if isinstance(thumbs, list) and thumbs:
        for t in reversed(thumbs):
            url = t.get("url")
            if url:
                return str(url)
    if entry.get("thumbnail"):
        return str(entry["thumbnail"])
    return f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"


def search_youtube(query: str, limit: int = 8) -> List[Dict[str, Any]]:
    """
    Search YouTube videos by keyword, or fetch metadata if query is a YouTube URL.
    """
    q = query.strip()
    if not q:
        return []

    direct_id = extract_video_id(q)
    ydl_opts: Dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "extract_flat": "in_playlist" if not direct_id else False,
        "noplaylist": True,
        "socket_timeout": 15,
    }

    target = f"https://www.youtube.com/watch?v={direct_id}" if direct_id else f"ytsearch{limit}:{q}"

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(target, download=False)

    if not info:
        return []

    raw_entries = [info] if direct_id else (info.get("entries") or [])
    results: List[Dict[str, Any]] = []

    for entry in raw_entries:
        if not entry:
            continue
        vid = entry.get("id") or direct_id
        if not vid or len(str(vid)) != 11:
            continue

        # Skip live streams
        if entry.get("is_live") or entry.get("live_status") == "is_live":
            continue

        duration = entry.get("duration")
        duration_sec = int(duration) if isinstance(duration, (int, float)) else 0
        # Skip ultra-long compilations (> 15 minutes) to keep AI processing fast
        if duration_sec > 900:
            continue

        results.append(
            {
                "videoId": str(vid),
                "title": str(entry.get("title") or "Untitled Video"),
                "channel": str(
                    entry.get("channel")
                    or entry.get("uploader")
                    or "YouTube"
                ),
                "duration": duration_sec,
                "thumbnail": _pick_thumbnail(entry, str(vid)),
                "url": f"https://www.youtube.com/watch?v={vid}",
            }
        )

    return results


def download_youtube_audio(
    video_id: str,
    output_dir: Path,
    song_id: str,
    on_progress: Optional[Callable[[int, str], None]] = None,
) -> Path:
    """
    Download best audio stream for a YouTube video into output_dir.
    Returns the path to the downloaded file.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_path = find_ffmpeg()
    ffmpeg_dir = str(Path(ffmpeg_path).parent)

    out_tmpl = str(output_dir / f"{song_id}.%(ext)s")
    downloaded_file: Dict[str, Optional[Path]] = {"path": None}

    def hook(d: Dict[str, Any]) -> None:
        if d.get("status") == "downloading" and on_progress:
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            done = d.get("downloaded_bytes") or 0
            if total > 0:
                ratio = min(1.0, done / total)
                pct = 2 + int(ratio * 10)  # maps download to 2%..12%
                on_progress(pct, f"Mengunduh audio YouTube ({int(ratio * 100)}%)...")
        elif d.get("status") == "finished":
            fn = d.get("filename")
            if fn:
                downloaded_file["path"] = Path(fn)
            if on_progress:
                on_progress(12, "Audio YouTube selesai diunduh...")

    ydl_opts: Dict[str, Any] = {
        "format": "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
        "outtmpl": out_tmpl,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "ffmpeg_location": ffmpeg_dir,
        "progress_hooks": [hook],
        "retries": 3,
        "socket_timeout": 20,
    }

    url = f"https://www.youtube.com/watch?v={video_id}"
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=True)
        if downloaded_file["path"] is None and info:
            prepared = Path(ydl.prepare_filename(info))
            if prepared.exists():
                downloaded_file["path"] = prepared

    if downloaded_file["path"] and downloaded_file["path"].exists():
        return downloaded_file["path"]

    # Fallback glob in case yt-dlp changed extension
    matches = sorted(output_dir.glob(f"{song_id}.*"))
    if matches:
        return matches[0]

    raise RuntimeError("Gagal menemukan file audio hasil unduhan YouTube.")
