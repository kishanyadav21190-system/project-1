"""Phase 2.3 helper: benchmark Whisper small vs base vs tiny (int8) side by side.

Usage:
    python benchmark_whisper.py path/to/audio.wav [model1 model2 ...]
"""

from pathlib import Path
import sys
import time

import audio
import transcribe


def benchmark_models(
    wav_path: Path,
    models: tuple[str, ...] = ("small", "base", "tiny"),
) -> None:
    """Run each Whisper model size on the same WAV and show time + text diff."""
    dur = audio.get_wav_duration(wav_path)
    print(f"\nBenchmarking Whisper models on {wav_path.name} ({dur:.1f}s)")
    print("-" * 72)

    results = []
    for size in models:
        t0 = time.perf_counter()
        res = transcribe.transcribe_audio(wav_path, duration=dur, model_size=size)
        elapsed = time.perf_counter() - t0
        results.append((size, elapsed, res))

    print("\n=== Whisper Model Comparison (compute_type='int8') ===")
    print(f"{'Model':<8} | {'Time (s)':>9} | {'Lang':<5} | {'Segs':>4} | First 180 chars")
    print("-" * 78)
    for size, elapsed, res in results:
        snippet = res.full_text[:180].replace("\n", " ")
        print(f"{size:<8} | {elapsed:>9.2f} | {res.language:<5} | {len(res.segments):>4} | {snippet}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python benchmark_whisper.py <wav_path>")
        sys.exit(1)
    chosen = tuple(sys.argv[2:]) if len(sys.argv) > 2 else ("small", "base", "tiny")
    benchmark_models(Path(sys.argv[1]), chosen)
