"""Step 3: Group timed transcript segments into overlapping chunks.

Groups Whisper segments into chunks of roughly 30-45 seconds (configurable in
config.py) with a small overlap so answers near chunk boundaries keep context.
"""

from dataclasses import dataclass
from typing import TYPE_CHECKING

import config
from transcribe import TranscriptSegment

if TYPE_CHECKING:
    from visual import FrameDescription


@dataclass
class TranscriptChunk:
    """A timed group of transcript segments ready for embedding."""

    index: int
    start: float
    end: float
    text: str


def merge_speech_and_visual(
    speech_segments: list[TranscriptSegment],
    frame_descriptions: list["FrameDescription"] | None = None,
) -> list[TranscriptSegment]:
    """Merge speech segments and visual frame descriptions in time order."""
    merged: list[TranscriptSegment] = []

    for seg in speech_segments:
        text = seg.text.strip()
        if text:
            merged.append(
                TranscriptSegment(start=seg.start, end=seg.end, text=f"[Speech] {text}")
            )

    for frame in frame_descriptions or []:
        text = frame.text.strip()
        if text:
            merged.append(
                TranscriptSegment(
                    start=frame.timestamp,
                    end=round(frame.timestamp + 1.0, 2),
                    text=f"[Visual] {text}",
                )
            )

    merged.sort(key=lambda item: (item.start, item.end))
    return merged


def chunk_segments(
    segments: list[TranscriptSegment],
    min_seconds: float = config.CHUNK_TARGET_MIN_SECONDS,
    max_seconds: float = config.CHUNK_TARGET_MAX_SECONDS,
    overlap_seconds: float = config.CHUNK_OVERLAP_SECONDS,
) -> list[TranscriptChunk]:
    """Merge consecutive TranscriptSegments into overlapping time-bounded chunks."""
    if not segments:
        return []

    chunks: list[TranscriptChunk] = []
    start_idx = 0
    total = len(segments)

    while start_idx < total:
        chunk_start = segments[start_idx].start
        end_idx = start_idx

        while end_idx < total:
            candidate_end = segments[end_idx].end
            elapsed = candidate_end - chunk_start

            # Always include at least one segment; stop adding once we pass max_seconds
            if end_idx > start_idx and elapsed > max_seconds:
                break

            end_idx += 1

            # Once we have reached the target minimum duration, stop cleanly if the
            # next segment would push us over max_seconds.
            if (candidate_end - chunk_start) >= min_seconds and end_idx < total:
                next_elapsed = segments[end_idx].end - chunk_start
                if next_elapsed > max_seconds:
                    break

        chunk_slice = segments[start_idx:end_idx]
        chunk_end = chunk_slice[-1].end
        chunk_text = " ".join(seg.text for seg in chunk_slice).strip()

        chunks.append(
            TranscriptChunk(
                index=len(chunks),
                start=round(chunk_start, 2),
                end=round(chunk_end, 2),
                text=chunk_text,
            )
        )

        # If we reached the last segment, we are done (no trailing stub chunk).
        if end_idx >= total:
            break

        # Step backward from end_idx to create a small time overlap for the next chunk.
        next_start = end_idx
        if overlap_seconds > 0:
            overlap_cutoff = chunk_end - overlap_seconds
            probe = end_idx - 1
            while probe > start_idx and segments[probe].end > overlap_cutoff:
                next_start = probe
                probe -= 1

        # Guarantee forward progress even if a single segment is very long.
        start_idx = max(start_idx + 1, next_start)

    return chunks
