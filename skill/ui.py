"""Phase 6: Friendly terminal spinners, progress bars, and elapsed timers.

Uses the `rich` library when USE_RICH_UI is True in config.py, and falls back
cleanly to simple print() lines if rich is unavailable or disabled.
"""

from contextlib import contextmanager
from threading import Lock
import time
from typing import Iterator

import config

try:
    from rich.console import Console
    from rich.progress import (
        BarColumn,
        Progress,
        SpinnerColumn,
        TaskProgressColumn,
        TextColumn,
        TimeElapsedColumn,
    )

    _HAS_RICH = True
    _CONSOLE = Console()
except ImportError:
    _HAS_RICH = False
    _CONSOLE = None  # type: ignore[assignment]

_PRINT_LOCK = Lock()
_PARALLEL_MODE = False


def set_parallel_mode(enabled: bool) -> None:
    """Disable rich Live widgets while two threads output concurrently."""
    global _PARALLEL_MODE
    _PARALLEL_MODE = enabled


def log(message: str) -> None:
    """Thread-safe print helper."""
    with _PRINT_LOCK:
        print(message, flush=True)


def _use_live_rich() -> bool:
    """Return True when rich interactive widgets can render cleanly."""
    return (
        config.USE_RICH_UI
        and _HAS_RICH
        and _CONSOLE is not None
        and _CONSOLE.is_terminal
        and not _PARALLEL_MODE
    )


@contextmanager
def stage_spinner(label: str) -> Iterator[None]:
    """Show a spinner + elapsed timer while a stage runs, then print '... done'."""
    t0 = time.perf_counter()
    if _use_live_rich():
        with Progress(
            SpinnerColumn(),
            TextColumn("[cyan]{task.description}"),
            TimeElapsedColumn(),
            console=_CONSOLE,
            transient=True,
        ) as progress:
            progress.add_task(label, total=None)
            yield
    else:
        log(f"{label}...")
        yield

    elapsed = time.perf_counter() - t0
    log(f"{label}... done ({elapsed:.2f}s)")


class StageProgress:
    """Progress bar + elapsed timer for multi-step stages (frames, transcription)."""

    def __init__(self, description: str, total: float | None = None) -> None:
        self.description = description
        self.total = total
        self._t0 = time.perf_counter()
        self._progress: Progress | None = None
        self._task_id: int | None = None

    def __enter__(self) -> "StageProgress":
        if _use_live_rich():
            columns = [
                SpinnerColumn(),
                TextColumn("[cyan]{task.description}"),
            ]
            if self.total is not None:
                columns.extend([BarColumn(), TaskProgressColumn()])
            columns.append(TimeElapsedColumn())
            self._progress = Progress(*columns, console=_CONSOLE, transient=True)
            self._progress.__enter__()
            self._task_id = self._progress.add_task(self.description, total=self.total)
        else:
            log(f"{self.description}...")
        return self

    def update(self, completed: float, detail: str | None = None) -> None:
        """Update progress bar (or print a clean line in fallback/parallel mode)."""
        if self._progress is not None and self._task_id is not None:
            desc = f"{self.description} ({detail})" if detail else self.description
            self._progress.update(self._task_id, completed=completed, description=desc)
        elif detail:
            log(f"  {detail}")

    def __exit__(self, exc_type, exc_val, exc_tb) -> None:  # type: ignore[no-untyped-def]
        if self._progress is not None:
            self._progress.__exit__(exc_type, exc_val, exc_tb)
        elapsed = time.perf_counter() - self._t0
        if exc_type is None:
            log(f"{self.description}... done ({elapsed:.2f}s)")
