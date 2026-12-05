"""Step 2: Local speech-to-text transcription using faster-whisper.

Runs on CPU with int8 quantization for low RAM usage, auto-detects language,
skips silence with VAD filtering, shows progress, and applies a Roman-script
initial_prompt when Hindi/Hinglish speech is detected.
"""

from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import config
from config import format_timestamp
import timings
import ui

if TYPE_CHECKING:
    from faster_whisper import WhisperModel


class TranscriptionError(Exception):
    """Friendly error raised when audio cannot be transcribed or has no speech."""


@dataclass
class TranscriptSegment:
    """A single timed speech segment from Whisper."""

    start: float
    end: float
    text: str


@dataclass
class TranscriptResult:
    """Full transcription output for a video."""

    language: str
    language_probability: float
    segments: list[TranscriptSegment]
    full_text: str


_MODEL_CACHE: dict[tuple[str, str, str], Any] = {}


def _get_model(model_size: str | None = None) -> "WhisperModel":
    """Load and cache the faster-whisper model lazily."""
    from faster_whisper import WhisperModel

    size = model_size or config.WHISPER_MODEL_SIZE
    key = (
        size,
        config.WHISPER_DEVICE,
        config.WHISPER_COMPUTE_TYPE,
    )
    if key not in _MODEL_CACHE:
        try:
            with ui.stage_spinner(
                f"Loading Whisper '{size}' model ({config.WHISPER_DEVICE.upper()}, {config.WHISPER_COMPUTE_TYPE})"
            ):
                _MODEL_CACHE[key] = WhisperModel(
                    size,
                    device=config.WHISPER_DEVICE,
                    compute_type=config.WHISPER_COMPUTE_TYPE,
                    cpu_threads=config.WHISPER_CPU_THREADS,
                )
        except Exception as exc:
            raise TranscriptionError(
                f"Could not load Whisper model '{size}': {exc}"
            ) from exc
    return _MODEL_CACHE[key]


@timings.timed_stage("whisper")
def transcribe_audio(
    audio_path: Path,
    duration: float | None = None,
    model_size: str | None = None,
) -> TranscriptResult:
    """Transcribe a 16 kHz mono WAV file and return timed segments."""
    if not audio_path.exists() or audio_path.stat().st_size == 0:
        raise TranscriptionError(f"Audio file is missing or empty: {audio_path}")

    model = _get_model(model_size=model_size)
    ui.log("Detecting language and transcribing speech...")

    try:
        segments_iter, info = model.transcribe(
            str(audio_path),
            language=None,
            beam_size=config.WHISPER_BEAM_SIZE,
            vad_filter=config.WHISPER_VAD_FILTER,
        )

        detected_lang = (info.language or "en").lower()
        lang_prob = round(float(getattr(info, "language_probability", 0.0)), 2)

        # If Hindi/Urdu is detected, re-create the lazy transcription stream with
        # a Roman-script Hinglish initial_prompt to discourage Devanagari output.
        if detected_lang in {"hi", "ur"} and config.HINGLISH_INITIAL_PROMPT:
            ui.log(
                f"Detected language '{detected_lang}' ({lang_prob:.0%}); "
                "using Roman-script (Hinglish) prompt..."
            )
            segments_iter, info = model.transcribe(
                str(audio_path),
                language=detected_lang,
                initial_prompt=config.HINGLISH_INITIAL_PROMPT,
                beam_size=config.WHISPER_BEAM_SIZE,
                vad_filter=config.WHISPER_VAD_FILTER,
            )
        else:
            ui.log(f"Detected language: '{detected_lang}' (confidence {lang_prob:.0%})")

        segments: list[TranscriptSegment] = []
        total_dur = duration or float(getattr(info, "duration", 0.0) or 0.0)

        with ui.StageProgress(
            "Transcribing speech",
            total=total_dur if total_dur > 0 else None,
        ) as prog:
            for seg in segments_iter:
                text = (seg.text or "").strip()
                if not text:
                    continue
                start = round(float(seg.start), 2)
                end = round(float(seg.end), 2)
                segments.append(TranscriptSegment(start=start, end=end, text=text))
                ts_info = f"[{format_timestamp(start)} -> {format_timestamp(end)}] {text[:45]}"
                prog.update(completed=min(end, total_dur) if total_dur > 0 else len(segments), detail=ts_info)

    except TranscriptionError:
        raise
    except Exception as exc:
        raise TranscriptionError(f"Transcription failed: {exc}") from exc

    if not segments:
        ui.log("No spoken words detected in audio; will rely on visual frames if available.")
        return TranscriptResult(
            language=detected_lang,
            language_probability=lang_prob,
            segments=[],
            full_text="",
        )

    full_text = " ".join(seg.text for seg in segments)
    return TranscriptResult(
        language=detected_lang,
        language_probability=lang_prob,
        segments=segments,
        full_text=full_text,
    )
