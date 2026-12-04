"""Step 6 & Phase 5: Fast streaming Q&A with timestamp citations and YouTube jump links.

Embeds the user's question, retrieves top-k (default 3) matching chunks from
ChromaDB, streams Gemini's Flash-Lite answer with capped output tokens in the
user's language style (English, Hindi, or Hinglish), and attaches YouTube &t= links.
"""

from dataclasses import dataclass
import re
import time
from typing import Any, Callable

from google.genai import types

import config
from config import format_timestamp
import insights
import store
import timings


@dataclass
class QAResult:
    """Answer text, retrieved chunk metadata, YouTube links, and latency stats."""

    answer: str
    chunks: list[dict[str, Any]]
    youtube_links: list[tuple[str, str]]
    time_to_first_word: float = 0.0
    total_time: float = 0.0


_TIMESTAMP_PATTERN = re.compile(
    r"\[(\d{1,2}:\d{2}(?::\d{2})?)(?:\s*-\s*\d{1,2}:\d{2}(?::\d{2})?)?\]"
)


def _timestamp_to_seconds(ts: str) -> int:
    """Convert MM:SS or HH:MM:SS into integer seconds."""
    parts = [int(p) for p in ts.split(":")]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return 0


def build_youtube_links(answer: str, youtube_url: str | None) -> list[tuple[str, str]]:
    """Extract cited start timestamps from answer and build YouTube &t= links."""
    if not youtube_url:
        return []

    links: list[tuple[str, str]] = []
    seen_seconds: set[int] = set()
    separator = "&" if "?" in youtube_url else "?"

    for start_ts in _TIMESTAMP_PATTERN.findall(answer):
        secs = _timestamp_to_seconds(start_ts)
        if secs in seen_seconds:
            continue
        seen_seconds.add(secs)
        links.append((start_ts, f"{youtube_url}{separator}t={secs}"))

    return links


@timings.timed_stage("answer")
def answer_question(
    video_id: str,
    question: str,
    youtube_url: str | None = None,
    top_k: int = config.TOP_K,
    stream: bool | None = None,
    on_chunk: Callable[[str], None] | None = None,
) -> QAResult:
    """Retrieve top-k chunks and answer strictly from them (streaming by default)."""
    cleaned_q = question.strip()
    if not cleaned_q:
        raise ValueError("Please type a question.")

    t_start = time.perf_counter()
    use_stream = config.STREAM_ANSWERS if stream is None else stream

    chunks = store.query_video_chunks(
        video_id=video_id,
        question=cleaned_q,
        top_k=top_k,
    )
    if not chunks:
        return QAResult(
            answer="No transcript chunks were found for this video.",
            chunks=[],
            youtube_links=[],
            time_to_first_word=round(time.perf_counter() - t_start, 3),
            total_time=round(time.perf_counter() - t_start, 3),
        )

    context_blocks = [
        f"[{format_timestamp(c['start'])}-{format_timestamp(c['end'])}]\n{c['text']}"
        for c in chunks
    ]
    context_text = "\n\n".join(context_blocks)

    # Concise prompt keeps input tokens low for faster time-to-first-word
    prompt = (
        "Answer ONLY from these video excerpts ([Speech] and [Visual]). "
        "Do not guess; if missing, say so without timestamps. "
        "Cite sources inline as [MM:SS-MM:SS]. "
        "Match the user's language style (English, Roman-script Hinglish, or Hindi).\n\n"
        f"{context_text}\n\nQuestion: {cleaned_q}"
    )

    gen_config = types.GenerateContentConfig(
        temperature=0.2,
        max_output_tokens=config.QA_MAX_OUTPUT_TOKENS,
    )

    ttfw: float | None = None
    if use_stream:
        parts: list[str] = []
        for piece in insights.stream_gemini(
            contents=prompt,
            generation_config=gen_config,
            primary_model=config.GEMINI_ANSWER_MODEL,
        ):
            if ttfw is None:
                ttfw = time.perf_counter() - t_start
            parts.append(piece)
            if on_chunk is not None:
                on_chunk(piece)
        answer_text = "".join(parts).strip()
    else:
        response = insights.call_gemini(
            contents=prompt,
            generation_config=gen_config,
            primary_model=config.GEMINI_ANSWER_MODEL,
        )
        ttfw = time.perf_counter() - t_start
        answer_text = (response.text or "").strip()

    if not answer_text:
        answer_text = "I could not generate an answer. Please try rephrasing your question."
        if on_chunk is not None and use_stream:
            on_chunk(answer_text)

    total = time.perf_counter() - t_start
    links = build_youtube_links(answer_text, youtube_url)
    return QAResult(
        answer=answer_text,
        chunks=chunks,
        youtube_links=links,
        time_to_first_word=round(ttfw if ttfw is not None else total, 3),
        total_time=round(total, 3),
    )


def format_qa_result(result: QAResult, already_streamed: bool = False) -> str:
    """Format an answer (unless streamed) and any YouTube timestamp jump links."""
    lines: list[str] = []
    if not already_streamed:
        lines.append(f"\nAnswer:\n{result.answer}")
    if result.youtube_links:
        lines.append("\nJump to cited moments on YouTube:")
        for label, link in result.youtube_links:
            lines.append(f"  - {label} -> {link}")
    return "\n".join(lines)
