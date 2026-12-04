"""Phase 2: Fetch YouTube captions first before downloading audio or running Whisper.

Inspects available subtitle tracks first, downloads ONLY the single best
manual or native auto-generated track (avoiding 429 rate limits from fetching
auto-translated languages), validates timestamps & quality, and falls back to
Whisper with a clear reason if captions are missing or poor.
"""

from dataclasses import dataclass
import html
import re

import requests
import yt_dlp

import audio
import config
import timings
import transcribe
from transcribe import TranscriptResult, TranscriptSegment
import ui


@dataclass
class CaptionResult:
    """Metadata and timestamped segments parsed from YouTube captions."""

    video_id: str
    title: str
    source: str
    youtube_url: str
    duration: float
    language: str
    is_auto: bool
    segments: list[TranscriptSegment]
    full_text: str


@dataclass
class SpeechAcquisition:
    """Unified output whether speech came from YouTube captions or Whisper."""

    video_id: str
    title: str
    source: str
    is_url: bool
    youtube_url: str | None
    duration: float
    transcript: TranscriptResult
    used_captions: bool


_VTT_TIME_RE = re.compile(
    r"(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})"
)
_TAG_RE = re.compile(r"<[^>]+>")
_NOISE_MARKER_RE = re.compile(r"^\[.*\]$|^♪+$")


def _hms_to_seconds(h: str | None, m: str, s: str, ms: str) -> float:
    """Convert VTT time parts into seconds."""
    hours = int(h) if h else 0
    return round(hours * 3600 + int(m) * 60 + int(s) + int(ms) / 1000.0, 2)


def parse_vtt_segments(vtt_text: str) -> list[TranscriptSegment]:
    """Parse WebVTT text into clean, deduplicated TranscriptSegments."""
    lines = vtt_text.splitlines()
    raw_cues: list[TranscriptSegment] = []
    idx = 0

    while idx < len(lines):
        match = _VTT_TIME_RE.search(lines[idx])
        if not match:
            idx += 1
            continue

        start = _hms_to_seconds(match.group(1), match.group(2), match.group(3), match.group(4))
        end = _hms_to_seconds(match.group(5), match.group(6), match.group(7), match.group(8))
        idx += 1

        cue_lines: list[str] = []
        while idx < len(lines) and lines[idx].strip():
            cleaned = _TAG_RE.sub("", lines[idx])
            cleaned = html.unescape(cleaned).strip()
            if cleaned:
                cue_lines.append(cleaned)
            idx += 1

        # Keep newline between VTT lines so the rolling-duplicate filter below can split lines
        text = "\n".join(cue_lines).strip()
        if text and (end - start) >= 0.05:
            raw_cues.append(TranscriptSegment(start=start, end=end, text=text))

    # YouTube auto-captions often repeat the previous line as a scrolling cue.
    segments: list[TranscriptSegment] = []
    seen_recent: list[str] = []
    for cue in raw_cues:
        parts = [p.strip() for p in cue.text.splitlines() if p.strip()]
        fresh_parts: list[str] = []
        for part in parts:
            if part not in seen_recent:
                fresh_parts.append(part)
                seen_recent.append(part)
                if len(seen_recent) > 4:
                    seen_recent.pop(0)
        joined = " ".join(fresh_parts).strip()
        if not joined:
            continue
        if segments and segments[-1].text == joined:
            segments[-1].end = cue.end
            continue
        segments.append(TranscriptSegment(start=cue.start, end=cue.end, text=joined))

    return segments


def check_caption_quality(
    segments: list[TranscriptSegment],
    duration: float,
    is_auto: bool,
    caption_lang: str,
    video_lang: str | None,
) -> tuple[bool, str]:
    """Validate timestamps and quality; return (is_good, reason)."""
    if not segments:
        return False, "Captions file contained no timestamped text."

    if not all(seg.end > seg.start >= 0 for seg in segments):
        return False, "Captions did not include valid timestamps."

    texts = [seg.text.strip() for seg in segments if seg.text.strip()]
    if not texts:
        return False, "Captions contained empty text."

    noise_count = sum(1 for t in texts if _NOISE_MARKER_RE.match(t))
    if noise_count / len(texts) > 0.4:
        return False, "Captions are mostly music/sound markers instead of speech."

    full_text = " ".join(texts)
    if "\ufffd" in full_text:
        return False, "Captions contain corrupted/garbled characters."

    words = re.findall(r"\w+", full_text)
    if duration > 20.0:
        wpm = (len(words) / duration) * 60.0
        if wpm < config.CAPTION_MIN_WORDS_PER_MINUTE:
            return (
                False,
                f"Auto-captions too sparse ({wpm:.1f} words/min < {config.CAPTION_MIN_WORDS_PER_MINUTE:g}).",
            )

    if len(words) >= 30:
        unique_ratio = len({w.lower() for w in words}) / len(words)
        if unique_ratio < 0.22:
            return False, "Captions look repetitive/looped."

    if is_auto:
        vlang = (video_lang or "").lower().split("-")[0]
        clang = caption_lang.lower().split("-")[0]
        if vlang in {"hi", "ur"} and clang not in {"hi", "ur"}:
            return (
                False,
                f"Video language is '{vlang}', but only '{clang}' auto-captions exist (often garbled).",
            )
        if clang in {"hi", "ur"}:
            avg_len = sum(len(w) for w in words) / max(1, len(words))
            if avg_len < 2.2:
                return (
                    False,
                    "Auto-generated Hindi/Hinglish captions appear fragmented/poor quality.",
                )

    return True, "ok"


def _select_single_track(
    manual_subs: dict,
    auto_subs: dict,
    video_lang: str | None,
) -> tuple[str, list[dict], bool] | None:
    """Pick ONE best subtitle track without triggering auto-translation 429s."""
    preferred = ("en", "en-US", "en-GB", "en-IN", "hi", "hi-IN")

    # 1. Prefer creator-uploaded manual subtitles
    for lang in preferred:
        if lang in manual_subs:
            return lang, manual_subs[lang], False
    for key, entries in manual_subs.items():
        if key.lower().split("-")[0] in {"en", "hi"}:
            return key, entries, False

    # 2. Fall back to native auto-generated captions (prefer video's own language)
    if auto_subs:
        # YouTube marks original auto-caption keys with '-orig' or exact video_lang
        for key, entries in auto_subs.items():
            if key.endswith("-orig"):
                return key, entries, True
        if video_lang and video_lang in auto_subs:
            return video_lang, auto_subs[video_lang], True
        vbase = (video_lang or "").lower().split("-")[0]
        for key, entries in auto_subs.items():
            if vbase and key.lower().split("-")[0] == vbase:
                return key, entries, True
        for lang in preferred:
            if lang in auto_subs:
                return lang, auto_subs[lang], True

    return None


def _download_vtt_text(track_entries: list[dict]) -> str | None:
    """Download the single .vtt subtitle URL directly with requests."""
    vtt_url = None
    for entry in track_entries:
        if entry.get("ext") == "vtt" and entry.get("url"):
            vtt_url = entry["url"]
            break
    if not vtt_url and track_entries:
        vtt_url = track_entries[0].get("url")
    if not vtt_url:
        return None

    resp = requests.get(vtt_url, timeout=15)
    resp.raise_for_status()
    return resp.text


@timings.timed_stage("download")
def fetch_youtube_captions(url: str) -> tuple[CaptionResult | None, str]:
    """Try fetching one YouTube subtitle/auto-caption track without audio download."""
    if not config.USE_CAPTIONS:
        return None, "USE_CAPTIONS is disabled in config.py."

    yt_url = audio.canonical_youtube_url(url)
    video_id = audio.make_video_id(url)
    if not yt_url:
        return None, "Not a YouTube URL."

    ydl_opts = {
        "skip_download": True,
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
    }
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(yt_url, download=False)
    except Exception as exc:
        return None, f"Could not fetch YouTube metadata ({exc})."

    if not info:
        return None, "Could not read YouTube metadata."

    title = str(info.get("title") or "Untitled Video").strip()
    duration = round(float(info.get("duration") or 0.0), 2)
    video_lang = info.get("language")

    selection = _select_single_track(
        manual_subs=info.get("subtitles") or {},
        auto_subs=info.get("automatic_captions") or {},
        video_lang=video_lang,
    )
    if selection is None:
        return None, "No English/Hindi YouTube captions available for this video."

    chosen_lang, track_entries, is_auto = selection
    try:
        vtt_text = _download_vtt_text(track_entries)
    except requests.HTTPError as exc:
        status = exc.response.status_code if exc.response is not None else "?"
        return None, f"YouTube caption download returned HTTP {status}."
    except Exception as exc:
        return None, f"Could not download YouTube caption track ({exc})."

    if not vtt_text:
        return None, "Selected caption track had no downloadable VTT URL."

    segments = parse_vtt_segments(vtt_text)
    clean_lang = chosen_lang.replace("-orig", "").lower().split("-")[0]
    is_good, reason = check_caption_quality(
        segments=segments,
        duration=duration,
        is_auto=is_auto,
        caption_lang=clean_lang,
        video_lang=video_lang,
    )
    if not is_good:
        return None, reason

    full_text = " ".join(seg.text for seg in segments)
    return (
        CaptionResult(
            video_id=video_id,
            title=title,
            source=yt_url,
            youtube_url=yt_url,
            duration=duration,
            language=clean_lang,
            is_auto=is_auto,
            segments=segments,
            full_text=full_text,
        ),
        "ok",
    )


def acquire_speech_transcript(raw_source: str) -> SpeechAcquisition:
    """Try YouTube captions first (Phase 2), falling back to audio + Whisper."""
    cleaned = raw_source.strip().strip("\"'")
    if config.USE_CAPTIONS and audio.is_url(cleaned) and audio.extract_youtube_id(cleaned):
        with ui.stage_spinner("Checking YouTube captions"):
            cap, reason = fetch_youtube_captions(cleaned)
        if cap is not None:
            kind = "auto-generated" if cap.is_auto else "manual"
            ui.log(
                f"Using YouTube captions ({cap.language}, {kind}, "
                f"{len(cap.segments)} lines) — skipped audio download & Whisper!"
            )
            return SpeechAcquisition(
                video_id=cap.video_id,
                title=cap.title,
                source=cap.source,
                is_url=True,
                youtube_url=cap.youtube_url,
                duration=cap.duration,
                transcript=TranscriptResult(
                    language=cap.language,
                    language_probability=1.0,
                    segments=cap.segments,
                    full_text=cap.full_text,
                ),
                used_captions=True,
            )
        ui.log(f"Falling back to Whisper: {reason}")

    aud = audio.prepare_audio(cleaned)
    tr = transcribe.transcribe_audio(aud.audio_path, duration=aud.duration)
    return SpeechAcquisition(
        video_id=aud.video_id,
        title=aud.title,
        source=aud.source,
        is_url=aud.is_url,
        youtube_url=aud.youtube_url,
        duration=aud.duration,
        transcript=tr,
        used_captions=False,
    )
