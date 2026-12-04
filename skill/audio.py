"""Step 1: Audio acquisition from a local video/audio file or a URL.

Automatically detects whether the user gave a local file path or a web URL:
- Local file: extracts audio to a 16 kHz mono WAV file using ffmpeg.
- URL (YouTube, etc.): downloads audio with yt-dlp, then converts it to 16 kHz mono WAV.

Uses imageio-ffmpeg so it works on macOS and Windows without Homebrew or admin setup,
and falls back to a system-installed ffmpeg if needed.
"""

from dataclasses import dataclass
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave

import imageio_ffmpeg
import yt_dlp

import cache
import config
import timings
import ui


class AudioError(Exception):
    """Friendly error raised when audio cannot be loaded or converted."""


@dataclass
class AudioResult:
    """Metadata and local WAV path produced by Step 1."""

    video_id: str
    title: str
    source: str
    is_url: bool
    youtube_url: str | None
    audio_path: Path
    duration: float


def get_ffmpeg_path() -> str:
    """Return a working path to ffmpeg, preferring imageio-ffmpeg."""
    try:
        bundled = imageio_ffmpeg.get_ffmpeg_exe()
        if bundled and Path(bundled).exists():
            return bundled
    except Exception:
        pass

    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg

    raise AudioError(
        "Could not find ffmpeg. Please ensure 'imageio-ffmpeg' is installed "
        "in your virtual environment or install ffmpeg on your system."
    )


def is_url(text: str) -> bool:
    """Return True when the input looks like an http/https URL."""
    return cache.is_url(text)


def extract_youtube_id(url: str) -> str | None:
    """Extract the 11-character YouTube video ID from common YouTube URL formats."""
    return cache.extract_youtube_id(url)


def canonical_youtube_url(url: str) -> str | None:
    """Return a clean https://www.youtube.com/watch?v=... URL if input is YouTube."""
    vid = extract_youtube_id(url)
    if not vid:
        return None
    return f"https://www.youtube.com/watch?v={vid}"


def make_video_id(source: str) -> str:
    """Create a stable, filesystem-safe ID using YouTube ID or chunked file hash."""
    return cache.get_video_id(source)


def get_wav_duration(wav_path: Path) -> float:
    """Read duration in seconds from a WAV file and verify it is non-empty."""
    if not wav_path.exists() or wav_path.stat().st_size == 0:
        raise AudioError("The converted audio file is empty.")

    try:
        with wave.open(str(wav_path), "rb") as wf:
            frames = wf.getnframes()
            rate = wf.getframerate()
    except wave.Error as exc:
        raise AudioError(f"Invalid WAV audio file: {exc}") from exc

    if frames <= 0 or rate <= 0:
        raise AudioError("The audio file has 0 seconds of audio.")

    return round(frames / float(rate), 2)


@timings.timed_stage("audio_extract")
def convert_to_wav(input_path: Path, output_wav: Path, ffmpeg_exe: str) -> float:
    """Convert any audio/video file to 16 kHz mono 16-bit PCM WAV using ffmpeg."""
    output_wav.parent.mkdir(parents=True, exist_ok=True)

    command = [
        ffmpeg_exe,
        "-y",  # Overwrite output if it already exists
        "-i",
        str(input_path),
        "-vn",  # Drop video stream
        "-ac",
        "1",  # Mono (1 audio channel)
        "-ar",
        "16000",  # 16 kHz sample rate (expected by Whisper)
        "-acodec",
        "pcm_s16le",
        str(output_wav),
    ]

    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode != 0:
        stderr = (result.stderr or "").strip()
        if "does not contain any stream" in stderr.lower():
            raise AudioError("This file does not contain an audio track.")
        last_line = stderr.splitlines()[-1] if stderr else "Unknown ffmpeg error"
        raise AudioError(f"Could not extract audio with ffmpeg: {last_line}")

    return get_wav_duration(output_wav)


@timings.timed_stage("download")
def _download_url_audio(url: str, temp_dir: Path, ffmpeg_exe: str) -> tuple[Path, str]:
    """Download the best audio stream from a URL into temp_dir using yt-dlp."""
    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": str(temp_dir / "%(id)s.%(ext)s"),
        "ffmpeg_location": ffmpeg_exe,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            if not info:
                raise AudioError("Could not read video information from that URL.")
            downloaded = Path(ydl.prepare_filename(info))
            title = str(info.get("title") or "Untitled Video").strip()
    except yt_dlp.utils.DownloadError as exc:
        msg = str(exc).lower()
        if any(word in msg for word in ("getaddrinfo", "nodename", "timed out", "connection", "network")):
            raise AudioError(
                "Could not download the URL. Please check your internet connection and try again."
            ) from exc
        if "certificate_verify_failed" in msg or "ssl" in msg:
            raise AudioError(
                "SSL certificate check failed while downloading the URL. "
                "If you are on macOS, try running Python's 'Install Certificates.command' "
                "or check if a proxy/VPN is blocking the connection."
            ) from exc
        raise AudioError(f"Could not download audio from URL: {exc}") from exc
    except Exception as exc:
        raise AudioError(f"Unexpected error downloading URL: {exc}") from exc

    if not downloaded.exists():
        # Fallback in case yt-dlp wrote with a slightly different extension
        candidates = [p for p in temp_dir.iterdir() if p.is_file()]
        if not candidates:
            raise AudioError("yt-dlp finished, but no audio file was saved.")
        downloaded = candidates[0]

    return downloaded, title


def prepare_audio(raw_input: str) -> AudioResult:
    """Given a local file path or URL, produce a 16 kHz mono WAV and metadata."""
    cleaned = raw_input.strip().strip("\"'")
    if not cleaned:
        raise AudioError("Please enter a file path or video URL.")

    ffmpeg_exe = get_ffmpeg_path()
    video_id = make_video_id(cleaned)
    output_wav = config.AUDIO_DIR / f"{video_id}.wav"

    if is_url(cleaned):
        yt_url = canonical_youtube_url(cleaned)
        source = yt_url or cleaned
        with tempfile.TemporaryDirectory() as tmp:
            with ui.stage_spinner("Downloading audio from URL"):
                downloaded_path, title = _download_url_audio(cleaned, Path(tmp), ffmpeg_exe)
            with ui.stage_spinner("Extracting 16 kHz mono audio"):
                duration = convert_to_wav(downloaded_path, output_wav, ffmpeg_exe)

        return AudioResult(
            video_id=video_id,
            title=title,
            source=source,
            is_url=True,
            youtube_url=yt_url,
            audio_path=output_wav,
            duration=duration,
        )

    # Local file path
    local_path = Path(cleaned).expanduser()
    if not local_path.exists():
        raise AudioError(f"File not found: {local_path}")
    if not local_path.is_file():
        raise AudioError(f"That path is a folder, not a file: {local_path}")

    resolved_path = local_path.resolve()
    with ui.stage_spinner(f"Extracting audio from {resolved_path.name}"):
        duration = convert_to_wav(resolved_path, output_wav, ffmpeg_exe)

    return AudioResult(
        video_id=video_id,
        title=resolved_path.stem,
        source=str(resolved_path),
        is_url=False,
        youtube_url=None,
        audio_path=output_wav,
        duration=duration,
    )
