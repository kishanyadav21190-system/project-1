"""Phase 1: Per-video persistent disk cache with integrity and settings checks.

Each processed video gets its own folder under data/cache/<video_id>/ containing:
- metadata.json   (source, duration, language, date, status, settings used)
- transcript.json (language, segments, full_text)
- frames.json     (visual frame descriptions)
- summary.json    (insights: summary, key_concepts, suggested_doubts)
- chroma_ref.json (ChromaDB collection name + chunk count)

Uses chunked SHA-256 hashing for local files so large videos never fill RAM,
detects interrupted/incomplete runs, and warns when config settings changed.
"""

from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil
from typing import Any
from urllib.parse import parse_qs, urlparse

import config


def is_url(text: str) -> bool:
    """Return True when the input looks like an http/https URL."""
    parsed = urlparse(text.strip())
    return parsed.scheme in {"http", "https"} and bool(parsed.netloc)


def extract_youtube_id(url: str) -> str | None:
    """Extract the 11-character YouTube video ID from common YouTube URL formats."""
    parsed = urlparse(url.strip())
    host = parsed.netloc.lower()

    if "youtu.be" in host:
        vid = parsed.path.lstrip("/").split("/")[0]
        return vid or None

    if "youtube.com" in host or "youtube-nocookie.com" in host:
        if parsed.path == "/watch":
            return parse_qs(parsed.query).get("v", [None])[0]
        for prefix in ("/shorts/", "/live/", "/embed/"):
            if parsed.path.startswith(prefix):
                vid = parsed.path[len(prefix) :].split("/")[0]
                return vid or None

    return None


def hash_file_in_chunks(file_path: Path, chunk_size: int = 65536) -> str:
    """Compute SHA-256 hash of a file in 64 KB chunks so large files use tiny RAM."""
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def get_video_id(raw_source: str) -> str:
    """Return YouTube ID for YouTube URLs, or chunked file hash for local files."""
    cleaned = raw_source.strip().strip("\"'")
    if is_url(cleaned):
        yt_id = extract_youtube_id(cleaned)
        if yt_id:
            return f"yt_{yt_id}"
        digest = hashlib.sha256(cleaned.encode("utf-8")).hexdigest()[:12]
        return f"url_{digest}"

    local_path = Path(cleaned).expanduser()
    if local_path.exists() and local_path.is_file():
        resolved = local_path.resolve()
        file_digest = hash_file_in_chunks(resolved)[:16]
        safe_stem = re.sub(r"[^a-zA-Z0-9_-]+", "_", resolved.stem).strip("_")[:20]
        prefix = safe_stem or "file"
        return f"{prefix}_{file_digest}"

    # Fallback when file doesn't exist yet (friendly error raised in audio.py)
    resolved_str = str(local_path.resolve())
    digest = hashlib.sha256(resolved_str.encode("utf-8")).hexdigest()[:12]
    return f"missing_{digest}"


def current_cache_settings() -> dict[str, Any]:
    """Snapshot of settings that affect cached transcripts, frames, or chunks."""
    return {
        "whisper_model": config.WHISPER_MODEL_SIZE,
        "whisper_compute_type": config.WHISPER_COMPUTE_TYPE,
        "embedding_model": config.EMBEDDING_MODEL_NAME,
        "chunk_min_seconds": config.CHUNK_TARGET_MIN_SECONDS,
        "chunk_max_seconds": config.CHUNK_TARGET_MAX_SECONDS,
        "chunk_overlap_seconds": config.CHUNK_OVERLAP_SECONDS,
        "use_visual_branch": config.USE_VISUAL_BRANCH,
        "video_sample_fps": config.VIDEO_SAMPLE_FPS,
        "gemini_vision_model": config.GEMINI_VISION_MODEL,
    }


def get_cache_dir(video_id: str) -> Path:
    """Return the cache folder path for a given video_id."""
    return config.CACHE_DIR / video_id


def _write_json(path: Path, data: Any) -> None:
    """Write JSON atomically using a temporary file so crashes never corrupt files."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp_path.replace(path)


def _read_json(path: Path) -> Any:
    """Read and parse a JSON file cleanly."""
    return json.loads(path.read_text(encoding="utf-8"))


def begin_video_cache(video_id: str, source: str) -> None:
    """Mark a video cache folder as in_progress before processing starts."""
    cdir = get_cache_dir(video_id)
    _write_json(
        cdir / "metadata.json",
        {
            "video_id": video_id,
            "source": source,
            "status": "in_progress",
            "started_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "settings": current_cache_settings(),
        },
    )


def save_video_cache(
    video_id: str,
    title: str,
    source: str,
    is_url_source: bool,
    youtube_url: str | None,
    duration: float,
    language: str,
    speech_segments: list[dict[str, Any]],
    full_transcript: str,
    frame_descriptions: list[dict[str, Any]],
    chunk_count: int,
    insights: dict[str, Any] | None,
) -> Path:
    """Write all per-video cache files and mark metadata.json as complete."""
    cdir = get_cache_dir(video_id)
    cdir.mkdir(parents=True, exist_ok=True)

    _write_json(
        cdir / "transcript.json",
        {
            "language": language,
            "segments": speech_segments,
            "full_text": full_transcript,
        },
    )
    _write_json(cdir / "frames.json", frame_descriptions)
    _write_json(cdir / "summary.json", insights or {})
    _write_json(
        cdir / "chroma_ref.json",
        {
            "collection": config.CHROMA_COLLECTION_NAME,
            "video_id": video_id,
            "chunk_count": chunk_count,
        },
    )
    # Mark complete ONLY after every artifact above is written safely
    _write_json(
        cdir / "metadata.json",
        {
            "video_id": video_id,
            "title": title,
            "source": source,
            "is_url": is_url_source,
            "youtube_url": youtube_url,
            "duration": duration,
            "language": language,
            "date_added": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "status": "complete",
            "settings": current_cache_settings(),
        },
    )
    return cdir


def get_changed_settings(cached_settings: dict[str, Any]) -> list[str]:
    """Return human-readable descriptions of settings that changed since caching."""
    current = current_cache_settings()
    diffs: list[str] = []
    for key, now_val in current.items():
        old_val = cached_settings.get(key)
        if old_val != now_val:
            diffs.append(f"{key}: {old_val!r} -> {now_val!r}")
    return diffs


def inspect_cache(video_id: str) -> tuple[str, list[str]]:
    """Inspect cache status: ('missing' | 'incomplete' | 'outdated' | 'valid', diffs)."""
    if not config.USE_CACHE:
        return "missing", []

    cdir = get_cache_dir(video_id)
    if not cdir.exists():
        return "missing", []

    required_files = [
        "metadata.json",
        "transcript.json",
        "frames.json",
        "summary.json",
        "chroma_ref.json",
    ]
    for name in required_files:
        fpath = cdir / name
        if not fpath.exists() or fpath.stat().st_size == 0:
            return "incomplete", [f"missing {name}"]

    try:
        meta = _read_json(cdir / "metadata.json")
        _read_json(cdir / "transcript.json")
        _read_json(cdir / "frames.json")
        _read_json(cdir / "summary.json")
        chroma_ref = _read_json(cdir / "chroma_ref.json")
    except (json.JSONDecodeError, OSError):
        return "incomplete", ["corrupted JSON file"]

    if meta.get("status") != "complete" or chroma_ref.get("chunk_count", 0) <= 0:
        return "incomplete", ["previous run was interrupted"]

    diffs = get_changed_settings(meta.get("settings") or {})
    if diffs:
        return "outdated", diffs

    return "valid", []


def load_video_cache(video_id: str) -> dict[str, Any]:
    """Load a complete cached video into a record dict matching videos.json."""
    cdir = get_cache_dir(video_id)
    meta = _read_json(cdir / "metadata.json")
    transcript_data = _read_json(cdir / "transcript.json")
    frames_data = _read_json(cdir / "frames.json")
    summary_data = _read_json(cdir / "summary.json")
    chroma_ref = _read_json(cdir / "chroma_ref.json")

    return {
        "video_id": meta["video_id"],
        "title": meta.get("title", "Untitled Video"),
        "source": meta.get("source", ""),
        "is_url": bool(meta.get("is_url", False)),
        "youtube_url": meta.get("youtube_url"),
        "duration": float(meta.get("duration", 0.0)),
        "language": meta.get("language", "en"),
        "date_added": meta.get("date_added", ""),
        "transcript": transcript_data.get("full_text", ""),
        "speech_segments": transcript_data.get("segments", []),
        "frame_descriptions": frames_data,
        "insights": summary_data if summary_data else None,
        "chroma_ref": chroma_ref,
    }


def clear_cache_folder(video_id: str) -> None:
    """Delete a video's cache folder safely."""
    cdir = get_cache_dir(video_id)
    if cdir.exists():
        shutil.rmtree(cdir, ignore_errors=True)
