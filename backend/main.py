"""
Korda FastAPI Backend Server
Handles audio upload, async Demucs 6-stem separation & chord detection jobs,
saved song library, stem streaming, chord edits, and built-in demo song creation.
"""

from __future__ import annotations

import json
import shutil
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

from audio_pipeline import (
    STEM_NAMES,
    convert_to_wav,
    encode_wav_to_mp3,
    process_fast_chord_only,
    process_uploaded_song,
)
from chord_engine import (
    SECTIONS_VERSION,
    detect_song_sections,
    enrich_song_with_groove,
    reanalyze_chords_and_groove_on_existing_beats,
)
from demo_generator import generate_demo_song
from gp_parser import parse_guitar_pro_file
from lyrics_service import fetch_lrclib_lyrics
from melody_tab_engine import MELODY_TAB_VERSION, extract_song_melody_tabs
from tab_service import TAB_VERSION, fetch_guitar_tab
from youtube_service import (
    download_youtube_audio,
    extract_video_id,
    search_youtube,
)

BASE_DIR = Path(__file__).resolve().parent
STORAGE_DIR = BASE_DIR / "storage"
SONGS_DIR = STORAGE_DIR / "songs"
UPLOADS_DIR = STORAGE_DIR / "uploads"

SONGS_DIR.mkdir(parents=True, exist_ok=True)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Korda Guitar Studio API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# In-memory job tracker
JOBS: Dict[str, Dict[str, Any]] = {}
JOBS_LOCK = threading.Lock()


def _update_job(job_id: str, **fields: Any) -> None:
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(fields)


def _run_processing_job(
    job_id: str,
    song_id: str,
    title: str,
    original_filename: str,
    raw_upload_path: Path,
) -> None:
    def on_progress(pct: int, msg: str) -> None:
        _update_job(job_id, progress=pct, message=msg)

    try:
        _update_job(job_id, status="processing", progress=3, message="Memulai analisis audio...")
        song_dir = SONGS_DIR / song_id
        metadata = process_uploaded_song(
            song_id=song_id,
            title=title,
            original_filename=original_filename,
            raw_upload_path=raw_upload_path,
            song_dir=song_dir,
            on_progress=on_progress,
        )
        _update_job(
            job_id,
            status="completed",
            progress=100,
            message="Selesai!",
            songId=song_id,
            song=metadata,
        )
    except Exception as exc:
        _update_job(
            job_id,
            status="failed",
            message=f"Gagal memproses lagu: {exc}",
            error=str(exc),
        )


def _load_song_json(song_id: str) -> Dict[str, Any]:
    path = SONGS_DIR / song_id / "song.json"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Lagu tidak ditemukan")
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    # Backfill mode / hasStems / hasOriginalAudio for older saved songs
    stems_exist = (SONGS_DIR / song_id / "stems" / "guitar.mp3").exists()
    orig_exists = (SONGS_DIR / song_id / "original.mp3").exists()
    if "hasStems" not in data:
        data["hasStems"] = stems_exist
    data["hasOriginalAudio"] = orig_exists or bool(data.get("youtubeId"))
    if "mode" not in data:
        data["mode"] = "stems" if stems_exist else "fast-audio"
    return data


@app.get("/api/health")
def health_check() -> Dict[str, Any]:
    cuda_available = False
    gpu_name = None
    try:
        import torch
        cuda_available = torch.cuda.is_available()
        if cuda_available:
            gpu_name = torch.cuda.get_device_name(0)
    except Exception:
        pass

    return {
        "status": "ok",
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "stems": STEM_NAMES,
    }


@app.get("/api/songs")
def list_songs() -> List[Dict[str, Any]]:
    songs = []
    for song_folder in SONGS_DIR.iterdir():
        meta_path = song_folder / "song.json"
        if meta_path.is_file():
            try:
                with open(meta_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                stems_exist = (song_folder / "stems" / "guitar.mp3").exists()
                songs.append(
                    {
                        "id": data["id"],
                        "title": data["title"],
                        "bpm": data.get("bpm"),
                        "key": data.get("key"),
                        "duration": data.get("duration"),
                        "createdAt": data.get("createdAt", 0),
                        "uniqueChords": data.get("uniqueChords", []),
                        "youtubeId": data.get("youtubeId"),
                        "thumbnail": data.get("thumbnail"),
                        "channel": data.get("channel"),
                        "hasStems": data.get("hasStems", stems_exist),
                        "mode": data.get("mode", "stems" if stems_exist else "youtube-stream"),
                    }
                )
            except Exception:
                continue
    songs.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
    return songs


@app.post("/api/songs/upload")
async def upload_song(file: UploadFile = File(...)) -> Dict[str, Any]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="File audio tidak valid")

    allowed_ext = {".mp3", ".wav", ".flac", ".m4a", ".ogg", ".aac", ".webm"}
    ext = Path(file.filename).suffix.lower()
    if ext not in allowed_ext:
        raise HTTPException(
            status_code=400,
            detail=f"Format '{ext}' tidak didukung. Gunakan MP3, WAV, FLAC, M4A, atau OGG.",
        )

    song_id = uuid.uuid4().hex[:12]
    job_id = uuid.uuid4().hex[:12]
    raw_path = UPLOADS_DIR / f"{song_id}{ext}"

    with open(raw_path, "wb") as out_f:
        shutil.copyfileobj(file.file, out_f)

    title = Path(file.filename).stem.replace("_", " ").replace("-", " ").strip() or "Untitled Track"

    with JOBS_LOCK:
        JOBS[job_id] = {
            "jobId": job_id,
            "songId": song_id,
            "title": title,
            "status": "queued",
            "progress": 0,
            "message": "File diterima, menunggu proses AI...",
        }

    worker = threading.Thread(
        target=_run_processing_job,
        args=(job_id, song_id, title, file.filename, raw_path),
        daemon=True,
    )
    worker.start()

    return {"jobId": job_id, "songId": song_id, "title": title}


class YouTubeImportRequest(BaseModel):
    videoId: str
    title: str = ""
    channel: str = "YouTube"
    thumbnail: str = ""
    mode: str = "fast"  # "fast" (chord-only, stream YouTube, 0 MB audio saved) or "stems" (full 6-stem AI)


def _run_youtube_job(
    job_id: str,
    song_id: str,
    video_id: str,
    title: str,
    channel: str,
    thumbnail: str,
    mode: str = "fast",
) -> None:
    def on_progress(pct: int, msg: str) -> None:
        _update_job(job_id, progress=pct, message=msg)

    try:
        _update_job(
            job_id,
            status="processing",
            progress=2,
            message="Mengambil stream audio YouTube untuk analisis..."
            if mode == "fast"
            else "Mengunduh audio dari YouTube untuk 6-Stem AI...",
        )
        raw_path = download_youtube_audio(
            video_id=video_id,
            output_dir=UPLOADS_DIR,
            song_id=song_id,
            on_progress=on_progress,
        )
        song_dir = SONGS_DIR / song_id
        extra = {
            "source": "youtube",
            "youtubeId": video_id,
            "youtubeUrl": f"https://www.youtube.com/watch?v={video_id}",
            "channel": channel,
            "thumbnail": thumbnail
            or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        }
        if mode == "fast":
            metadata = process_fast_chord_only(
                song_id=song_id,
                title=title or f"YouTube ({video_id})",
                raw_audio_path=raw_path,
                song_dir=song_dir,
                on_progress=on_progress,
                extra_metadata=extra,
            )
        else:
            metadata = process_uploaded_song(
                song_id=song_id,
                title=title or f"YouTube ({video_id})",
                original_filename=f"{video_id}.mp3",
                raw_upload_path=raw_path,
                song_dir=song_dir,
                on_progress=on_progress,
                extra_metadata=extra,
            )
        _update_job(
            job_id,
            status="completed",
            progress=100,
            message="Selesai!",
            songId=song_id,
            song=metadata,
        )
    except Exception as exc:
        _update_job(
            job_id,
            status="failed",
            message=f"Gagal memproses lagu YouTube: {exc}",
            error=str(exc),
        )


@app.get("/api/youtube/search")
def youtube_search(q: str = Query(..., min_length=1)) -> Dict[str, Any]:
    try:
        items = search_youtube(q, limit=8)
    except Exception as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Gagal mencari di YouTube: {exc}",
        )

    # Mark songs that are already cached in local library
    for item in items:
        cached_id = f"yt-{item['videoId']}"
        song_dir = SONGS_DIR / cached_id
        exists = (song_dir / "song.json").exists()
        item["cachedSongId"] = cached_id if exists else None
        item["cachedHasStems"] = (
            exists and (song_dir / "stems" / "guitar.mp3").exists()
        )

    return {"query": q, "results": items}


@app.post("/api/songs/youtube")
def import_youtube_song(req: YouTubeImportRequest) -> Dict[str, Any]:
    vid = extract_video_id(req.videoId) or req.videoId.strip()
    if len(vid) != 11:
        raise HTTPException(status_code=400, detail="Video ID YouTube tidak valid")

    req_mode = "stems" if req.mode == "stems" else "fast"
    song_id = f"yt-{vid}"
    song_json_path = SONGS_DIR / song_id / "song.json"

    # Instant return if already processed (unless user explicitly requested stems upgrade)
    if song_json_path.exists():
        existing = _load_song_json(song_id)
        if req_mode == "fast" or existing.get("hasStems"):
            return {
                "alreadyProcessed": True,
                "songId": song_id,
                "song": existing,
            }

    job_id = uuid.uuid4().hex[:12]
    title = req.title.strip() or f"YouTube ({vid})"

    with JOBS_LOCK:
        JOBS[job_id] = {
            "jobId": job_id,
            "songId": song_id,
            "title": title,
            "status": "queued",
            "progress": 1,
            "message": "Menganalisis chord YouTube (Mode Cepat)..."
            if req_mode == "fast"
            else "Menyiapkan pemisahan 6-Stem AI...",
        }

    worker = threading.Thread(
        target=_run_youtube_job,
        args=(job_id, song_id, vid, title, req.channel, req.thumbnail, req_mode),
        daemon=True,
    )
    worker.start()

    return {
        "alreadyProcessed": False,
        "jobId": job_id,
        "songId": song_id,
        "title": title,
    }


@app.post("/api/songs/{song_id}/separate-stems")
def upgrade_song_stems(song_id: str) -> Dict[str, Any]:
    """Upgrade a fast YouTube-stream song to full 6-Stem AI Mixer."""
    existing = _load_song_json(song_id)
    if existing.get("hasStems"):
        return {"alreadyProcessed": True, "songId": song_id, "song": existing}

    vid = existing.get("youtubeId")
    if not vid:
        raise HTTPException(
            status_code=400,
            detail="Lagu ini tidak memiliki sumber YouTube untuk dipisahkan ulang.",
        )

    job_id = uuid.uuid4().hex[:12]
    title = existing.get("title", f"YouTube ({vid})")
    channel = existing.get("channel", "YouTube")
    thumbnail = existing.get("thumbnail", "")

    with JOBS_LOCK:
        JOBS[job_id] = {
            "jobId": job_id,
            "songId": song_id,
            "title": title,
            "status": "queued",
            "progress": 1,
            "message": "Mengaktifkan 6-Stem AI Mixer (Demucs GPU)...",
        }

    worker = threading.Thread(
        target=_run_youtube_job,
        args=(job_id, song_id, vid, title, channel, thumbnail, "stems"),
        daemon=True,
    )
    worker.start()

    return {
        "alreadyProcessed": False,
        "jobId": job_id,
        "songId": song_id,
        "title": title,
    }


@app.delete("/api/songs/{song_id}/stems")
def clear_song_stems_cache(song_id: str) -> Dict[str, Any]:
    """Delete heavy 6-stem MP3s (~30 MB) to free disk space while keeping compact original.mp3 (~3 MB) for 0ms sync!"""
    data = _load_song_json(song_id)
    if not data.get("youtubeId"):
        raise HTTPException(
            status_code=400,
            detail="Cache stem hanya bisa dihapus untuk lagu yang bersumber dari YouTube.",
        )

    song_dir = SONGS_DIR / song_id
    stems_dir = song_dir / "stems"
    if stems_dir.exists():
        shutil.rmtree(stems_dir, ignore_errors=True)

    data["mode"] = "fast-audio"
    data["hasStems"] = False
    data["hasOriginalAudio"] = (song_dir / "original.mp3").exists() or bool(data.get("youtubeId"))
    data["stems"] = []
    with open(song_dir / "song.json", "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    return data


@app.post("/api/songs/demo")
def create_demo_song() -> Dict[str, Any]:
    song_id = "demo-sunset-groove"
    song_dir = SONGS_DIR / song_id
    if (song_dir / "song.json").exists():
        data = _load_song_json(song_id)
    else:
        data = generate_demo_song(song_id=song_id, song_dir=song_dir)
    return enrich_song_with_groove(song_dir, data)


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> Dict[str, Any]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job tidak ditemukan")
    return job


@app.get("/api/songs/{song_id}")
def get_song(song_id: str) -> Dict[str, Any]:
    data = _load_song_json(song_id)
    data = enrich_song_with_groove(SONGS_DIR / song_id, data)
    cached_lyr = data.get("lyrics")
    if isinstance(cached_lyr, dict) and int(cached_lyr.get("lyricsVersion") or 0) < 3:
        data.pop("lyrics", None)
    return data


@app.delete("/api/songs/{song_id}")
def delete_song(song_id: str) -> Dict[str, str]:
    song_dir = SONGS_DIR / song_id
    if not song_dir.exists():
        raise HTTPException(status_code=404, detail="Lagu tidak ditemukan")
    shutil.rmtree(song_dir, ignore_errors=True)
    return {"status": "deleted", "id": song_id}


class ChordBeatUpdate(BaseModel):
    index: int
    chord: str


class ChordUpdatePayload(BaseModel):
    updates: List[ChordBeatUpdate]


@app.patch("/api/songs/{song_id}/chords")
def update_song_chords(song_id: str, payload: ChordUpdatePayload) -> Dict[str, Any]:
    song_path = SONGS_DIR / song_id / "song.json"
    data = _load_song_json(song_id)
    beats = data.get("beats", [])

    for upd in payload.updates:
        if 0 <= upd.index < len(beats):
            beats[upd.index]["chord"] = upd.chord.strip() or "N"

    unique = sorted({b["chord"] for b in beats if b.get("chord") and b["chord"] != "N"})
    data["beats"] = beats
    data["uniqueChords"] = unique
    data["userEdited"] = True

    with open(song_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    return data


@app.post("/api/songs/{song_id}/reanalyze-rhythm")
def reanalyze_song_rhythm(song_id: str) -> Dict[str, Any]:
    """Re-detect full-instrument chords (piano/synth/band fill) on the existing beat grid."""
    data = _load_song_json(song_id)
    data["userEdited"] = False
    data["rhythmVersion"] = 0
    return reanalyze_chords_and_groove_on_existing_beats(SONGS_DIR / song_id, data)


@app.post("/api/songs/{song_id}/optimize-internet")
def optimize_song_internet(song_id: str) -> Dict[str, Any]:
    """Compare against public internet chords and optimize for easier less-barre guitar shapes."""
    data = _load_song_json(song_id)
    data["userEdited"] = False
    data["rhythmVersion"] = 0
    return reanalyze_chords_and_groove_on_existing_beats(
        SONGS_DIR / song_id, data, use_internet=True
    )


class LyricsSearchPayload(BaseModel):
    query: str = ""


class TabSearchPayload(BaseModel):
    query: str = ""


@app.get("/api/songs/{song_id}/lyrics")
def get_song_lyrics(song_id: str) -> Dict[str, Any]:
    """Fetch cached v3 auto-synced Romaji lyrics (or upgrade/search LRCLIB on first open)."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)
    cached = data.get("lyrics")
    if isinstance(cached, dict) and int(cached.get("lyricsVersion") or 0) >= 3:
        if (
            data.get("beats")
            and cached.get("synced")
            and len(cached.get("lines") or []) >= 6
            and int(data.get("sectionsVersion") or 0) < SECTIONS_VERSION
        ):
            data["sections"] = detect_song_sections(
                data["beats"],
                waveform=data.get("waveform"),
                duration=float(data.get("duration") or 0),
                beats_per_bar=int(data.get("beatsPerBar") or 4),
                song_dir=song_dir,
                lyrics=cached,
                title=data.get("title", ""),
                artist_hint=data.get("channel", ""),
            )
            data["sectionsVersion"] = SECTIONS_VERSION
            if song_path.exists():
                with open(song_path, "w", encoding="utf-8") as f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
        if data.get("sections"):
            return {**cached, "sections": data["sections"]}
        return cached

    lyr = fetch_lrclib_lyrics(
        title=data.get("title", ""),
        artist_hint=data.get("channel", ""),
        duration=float(data.get("duration") or 0.0),
        song_dir=song_dir,
    )
    data["lyrics"] = lyr
    if data.get("beats") and lyr.get("synced") and len(lyr.get("lines") or []) >= 6:
        data["sections"] = detect_song_sections(
            data["beats"],
            waveform=data.get("waveform"),
            duration=float(data.get("duration") or 0),
            beats_per_bar=int(data.get("beatsPerBar") or 4),
            song_dir=song_dir,
            lyrics=lyr,
            title=data.get("title", ""),
            artist_hint=data.get("channel", ""),
        )
        data["sectionsVersion"] = SECTIONS_VERSION
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    if data.get("sections"):
        return {**lyr, "sections": data["sections"]}
    return lyr


@app.post("/api/songs/{song_id}/lyrics")
def search_song_lyrics(song_id: str, payload: LyricsSearchPayload) -> Dict[str, Any]:
    """Search LRCLIB with a custom title/query and auto-align with song audio."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)
    lyr = fetch_lrclib_lyrics(
        title=data.get("title", ""),
        artist_hint=data.get("channel", ""),
        duration=float(data.get("duration") or 0.0),
        custom_query=payload.query,
        song_dir=song_dir,
    )
    data["lyrics"] = lyr
    if data.get("beats") and lyr.get("synced") and len(lyr.get("lines") or []) >= 6:
        data["sections"] = detect_song_sections(
            data["beats"],
            waveform=data.get("waveform"),
            duration=float(data.get("duration") or 0),
            beats_per_bar=int(data.get("beatsPerBar") or 4),
            song_dir=song_dir,
            lyrics=lyr,
            title=data.get("title", ""),
            artist_hint=data.get("channel", ""),
        )
        data["sectionsVersion"] = SECTIONS_VERSION
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    if data.get("sections"):
        return {**lyr, "sections": data["sections"]}
    return lyr


@app.get("/api/songs/{song_id}/tab")
def get_song_tab(song_id: str) -> Dict[str, Any]:
    """Fetch cached Guitar Tab or query Ultimate Guitar on first request."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)
    cached = data.get("guitarTab")
    if isinstance(cached, dict) and int(cached.get("tabVersion") or 0) >= TAB_VERSION:
        return cached

    tab = fetch_guitar_tab(
        title=data.get("title", ""),
        artist_hint=data.get("channel", ""),
    )
    data["guitarTab"] = tab
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    return tab


@app.post("/api/songs/{song_id}/tab")
def search_song_tab(song_id: str, payload: TabSearchPayload) -> Dict[str, Any]:
    """Search Ultimate Guitar for ASCII guitar tabs using a custom query."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)
    tab = fetch_guitar_tab(
        title=data.get("title", ""),
        artist_hint=data.get("channel", ""),
        custom_query=payload.query,
    )
    data["guitarTab"] = tab
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    return tab


@app.get("/api/songs/{song_id}/tab/gp")
def get_song_gp_tab(song_id: str) -> Dict[str, Any]:
    """Return cached parsed Guitar Pro (.gp3/.gp4/.gp5) multi-track tab if uploaded."""
    _load_song_json(song_id)
    gp_path = SONGS_DIR / song_id / "gp_tab.json"
    if gp_path.exists():
        with open(gp_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return {"found": False, "tracks": []}


@app.post("/api/songs/{song_id}/tab/upload-gp")
async def upload_song_gp_tab(
    song_id: str, file: UploadFile = File(...)
) -> Dict[str, Any]:
    """Upload and parse a local .gp3 / .gp4 / .gp5 Guitar Pro file for a song."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)

    orig_name = file.filename or "tab.gp5"
    ext = Path(orig_name).suffix.lower() or ".gp5"
    tmp_path = UPLOADS_DIR / f"gp_{uuid.uuid4().hex[:10]}{ext}"

    try:
        content = await file.read()
        with open(tmp_path, "wb") as f:
            f.write(content)

        parsed = parse_guitar_pro_file(tmp_path, original_filename=orig_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        tmp_path.unlink(missing_ok=True)

    gp_path = song_dir / "gp_tab.json"
    with open(gp_path, "w", encoding="utf-8") as f:
        json.dump(parsed, f, ensure_ascii=False)

    data["hasGpTab"] = True
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    return parsed


@app.delete("/api/songs/{song_id}/tab/gp")
def delete_song_gp_tab(song_id: str) -> Dict[str, Any]:
    """Remove uploaded Guitar Pro tab data from a song."""
    song_dir = SONGS_DIR / song_id
    song_path = song_dir / "song.json"
    data = _load_song_json(song_id)

    gp_path = song_dir / "gp_tab.json"
    gp_path.unlink(missing_ok=True)

    data["hasGpTab"] = False
    if song_path.exists():
        with open(song_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)

    return {"deleted": True}


@app.get("/api/songs/{song_id}/tab/melody")
def get_song_melody_tab(song_id: str) -> Dict[str, Any]:
    """Fetch cached AI Vocal & Lead Melody tabs (or extract on first open)."""
    song_dir = SONGS_DIR / song_id
    data = _load_song_json(song_id)
    melody_path = song_dir / "melody_tab.json"
    has_stems_now = bool(
        (song_dir / "stems" / "vocals.mp3").exists()
        or (song_dir / "stems" / "guitar.mp3").exists()
    )

    if melody_path.exists():
        try:
            with open(melody_path, "r", encoding="utf-8") as f:
                cached = json.load(f)
            if (
                isinstance(cached, dict)
                and cached.get("found")
                and int(cached.get("melodyVersion") or 0) >= MELODY_TAB_VERSION
                and (not has_stems_now or cached.get("usedStems"))
            ):
                return cached
        except Exception:
            pass

    result = extract_song_melody_tabs(song_dir, data)
    if result.get("found"):
        with open(melody_path, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
    return result


@app.post("/api/songs/{song_id}/tab/melody")
def reanalyze_song_melody_tab(song_id: str) -> Dict[str, Any]:
    """Force fresh AI extraction of Vocal & Lead Melody tabs."""
    song_dir = SONGS_DIR / song_id
    data = _load_song_json(song_id)
    melody_path = song_dir / "melody_tab.json"

    result = extract_song_melody_tabs(song_dir, data)
    if result.get("found"):
        with open(melody_path, "w", encoding="utf-8") as f:
            json.dump(result, f, ensure_ascii=False)
    return result


@app.get("/api/songs/{song_id}/stems/{stem_name}")
def get_stem_audio(song_id: str, stem_name: str):
    if stem_name == "original":
        audio_path = SONGS_DIR / song_id / "original.mp3"
        # Auto-fetch compact original.mp3 on-the-fly for older fast-mode YouTube songs!
        if not audio_path.exists():
            data = _load_song_json(song_id)
            vid = data.get("youtubeId")
            if vid:
                raw_p = download_youtube_audio(vid, UPLOADS_DIR, f"{song_id}_orig")
                tmp_wav = SONGS_DIR / song_id / "_orig_tmp.wav"
                try:
                    convert_to_wav(raw_p, tmp_wav, sr=44100)
                    encode_wav_to_mp3(tmp_wav, audio_path, bitrate="128k")
                finally:
                    tmp_wav.unlink(missing_ok=True)
                    raw_p.unlink(missing_ok=True)
    elif stem_name in STEM_NAMES:
        audio_path = SONGS_DIR / song_id / "stems" / f"{stem_name}.mp3"
    else:
        raise HTTPException(status_code=400, detail="Nama stem tidak valid")

    if not audio_path.exists():
        raise HTTPException(status_code=404, detail="File audio stem tidak ditemukan")

    return FileResponse(
        path=str(audio_path),
        media_type="audio/mpeg",
        filename=audio_path.name,
        headers={"Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600"},
    )
