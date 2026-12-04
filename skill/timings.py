"""Reusable stage-timing utilities using time.perf_counter().

Tracks how long each pipeline stage takes (download, audio_extract, whisper,
frames, vision, embed, summary, answer) and appends results to data/timings.jsonl.
"""

from contextlib import contextmanager
from datetime import datetime
from functools import wraps
import json
from threading import Lock
import time
from typing import Any, Callable, Iterator, TypeVar

import config

_F = TypeVar("_F", bound=Callable[..., Any])
_LOCK = Lock()
_CURRENT_STAGES: dict[str, float] = {}

STAGE_ORDER = [
    "download",
    "audio_extract",
    "whisper",
    "frames",
    "vision",
    "embed",
    "summary",
    "answer",
]


def reset_timings() -> None:
    """Clear recorded stage timings for the start of a new video run."""
    with _LOCK:
        _CURRENT_STAGES.clear()


def add_stage_time(stage: str, elapsed_seconds: float) -> None:
    """Add elapsed seconds to a stage (accumulates if a stage runs in parts)."""
    with _LOCK:
        _CURRENT_STAGES[stage] = round(
            _CURRENT_STAGES.get(stage, 0.0) + max(0.0, elapsed_seconds), 3
        )


def get_timings() -> dict[str, float]:
    """Return a copy of the current stage timings in seconds."""
    with _LOCK:
        return dict(_CURRENT_STAGES)


@contextmanager
def measure_stage(stage: str) -> Iterator[None]:
    """Context manager that times a code block and records it under `stage`."""
    start = time.perf_counter()
    try:
        yield
    finally:
        add_stage_time(stage, time.perf_counter() - start)


def timed_stage(stage: str) -> Callable[[_F], _F]:
    """Decorator that times a function call and records it under `stage`."""

    def decorator(func: _F) -> _F:
        @wraps(func)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            with measure_stage(stage):
                return func(*args, **kwargs)

        return wrapper  # type: ignore[return-value]

    return decorator


def save_timings_log(
    video_id: str,
    title: str,
    run_label: str,
    total_seconds: float,
    stages: dict[str, float] | None = None,
) -> dict[str, Any]:
    """Append one timing run record to data/timings.jsonl."""
    recorded = stages if stages is not None else get_timings()
    entry = {
        "timestamp": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "video_id": video_id,
        "title": title,
        "run_label": run_label,
        "total_seconds": round(total_seconds, 3),
        "stages": recorded,
    }
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    with config.TIMINGS_LOG_PATH.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return entry


def format_timing_table(
    stages: dict[str, float],
    total_seconds: float,
    mark_top_n: int = 2,
) -> str:
    """Format a readable stage-timing table and mark the slowest stages."""
    # Sort stages by STAGE_ORDER first, then any extra keys
    ordered_keys = [k for k in STAGE_ORDER if k in stages] + [
        k for k in stages if k not in STAGE_ORDER
    ]
    # Pick top N slowest positive stages (excluding 'answer' if comparing ingestion)
    ranked = sorted(
        [(k, stages[k]) for k in ordered_keys if stages[k] > 0],
        key=lambda item: item[1],
        reverse=True,
    )
    slowest_names = {name for name, _ in ranked[:mark_top_n]}

    lines = [
        "\n=== Pipeline Timing Table ===",
        f"{'Stage':<15} | {'Time (s)':>9} | Note",
        "-" * 44,
    ]
    for name in ordered_keys:
        secs = stages[name]
        note = "<-- SLOWEST TARGET" if name in slowest_names else ""
        lines.append(f"{name:<15} | {secs:>9.2f} | {note}")
    lines.append("-" * 44)
    lines.append(f"{'TOTAL':<15} | {total_seconds:>9.2f} |")
    return "\n".join(lines)


def save_quality_baseline(payload: dict[str, Any]) -> None:
    """Save the Phase 0 quality baseline (transcript, frames, summary, 3 Q&As)."""
    config.DATA_DIR.mkdir(parents=True, exist_ok=True)
    config.QUALITY_BASELINE_PATH.write_text(
        json.dumps(payload, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )


def load_quality_baseline() -> dict[str, Any] | None:
    """Load the saved Phase 0 quality baseline if it exists."""
    if not config.QUALITY_BASELINE_PATH.exists():
        return None
    return json.loads(config.QUALITY_BASELINE_PATH.read_text(encoding="utf-8"))
