"""Clean-cache benchmark & quality baseline runner for Phase 0 and Phase 7.

Usage:
    python benchmark.py "<video_path_or_url>" "<q1>" "<q2>" "<q3>"
"""

import shutil
import sys
import time

import audio
import cache
import captions
import chunking
import config
import insights
import main
import qa
import store
import timings
import transcribe
import visual


def clear_video_cache(video_id: str) -> None:
    """Delete any cached audio, frames, cache folder, ChromaDB vectors, or registry."""
    cache.clear_cache_folder(video_id)

    wav = config.AUDIO_DIR / f"{video_id}.wav"
    if wav.exists():
        wav.unlink()

    frame_dir = config.FRAMES_DIR / video_id
    if frame_dir.exists():
        shutil.rmtree(frame_dir)

    collection = store._get_collection()
    existing = collection.get(where={"video_id": video_id})
    if existing and existing.get("ids"):
        collection.delete(where={"video_id": video_id})

    registry = store.load_registry()
    if video_id in registry:
        del registry[video_id]
        store.save_registry(registry)


def run_benchmark(
    source: str,
    questions: list[str],
    run_label: str = "phase0_baseline",
    save_baseline: bool = True,
) -> None:
    """Run the full pipeline on a clean cache and print timings + quality."""
    video_id = audio.make_video_id(source)
    print(f"Clearing existing cache for {video_id}...")
    clear_video_cache(video_id)

    timings.reset_timings()
    total_start = time.perf_counter()

    if config.PRELOAD_EMBEDDER_AT_STARTUP:
        store.start_embedder_warmup()

    speech, frame_descriptions = main.run_ingestion_branches(source, video_id)
    transcript_res = speech.transcript

    merged_segments = chunking.merge_speech_and_visual(
        speech_segments=transcript_res.segments,
        frame_descriptions=frame_descriptions,
    )
    merged_full_text = " ".join(seg.text for seg in merged_segments)
    chunks = chunking.chunk_segments(merged_segments)
    frame_records = [
        {"timestamp": f.timestamp, "text": f.text} for f in frame_descriptions
    ]

    store.store_video_chunks(
        video_id=speech.video_id,
        chunks=chunks,
        language=transcript_res.language,
    )
    chunk_count = len(chunks)
    store.save_video_record(
        video_id=speech.video_id,
        title=speech.title,
        source=speech.source,
        is_url=speech.is_url,
        youtube_url=speech.youtube_url,
        duration=speech.duration,
        language=transcript_res.language,
        transcript=merged_full_text,
        insights=None,
        frame_descriptions=frame_records,
    )
    video_insights = insights.get_or_generate_insights(
        video_id=speech.video_id,
        title=speech.title,
        transcript=merged_full_text,
        language=transcript_res.language,
    )

    if config.USE_CACHE:
        speech_records = [
            {"start": s.start, "end": s.end, "text": s.text}
            for s in transcript_res.segments
        ]
        cache.save_video_cache(
            video_id=speech.video_id,
            title=speech.title,
            source=speech.source,
            is_url_source=speech.is_url,
            youtube_url=speech.youtube_url,
            duration=speech.duration,
            language=transcript_res.language,
            speech_segments=speech_records,
            full_transcript=merged_full_text,
            frame_descriptions=frame_records,
            chunk_count=chunk_count,
            insights=video_insights,
        )

    qa_answers = []
    for q in questions:
        res = qa.answer_question(
            video_id=speech.video_id,
            question=q,
            youtube_url=speech.youtube_url,
            stream=config.STREAM_ANSWERS,
        )
        qa_answers.append(
            {
                "question": q,
                "answer": res.answer,
                "youtube_links": res.youtube_links,
                "ttfw": res.time_to_first_word,
                "total": res.total_time,
            }
        )

    total_elapsed = round(time.perf_counter() - total_start, 3)
    stage_times = timings.get_timings()
    timings.save_timings_log(
        video_id=speech.video_id,
        title=speech.title,
        run_label=run_label,
        total_seconds=total_elapsed,
        stages=stage_times,
    )

    print(timings.format_timing_table(stage_times, total_elapsed))

    # Measure Phase 1 cached load time for the same video
    if config.USE_CACHE:
        t_cache = time.perf_counter()
        _ = cache.load_video_cache(speech.video_id)
        cache_secs = time.perf_counter() - t_cache
        print(f"Cached reload time (cache.load_video_cache): {cache_secs:.3f}s")

    if save_baseline:
        baseline = {
            "video_id": speech.video_id,
            "title": speech.title,
            "source": speech.source,
            "duration": speech.duration,
            "language": transcript_res.language,
            "speech_transcript": transcript_res.full_text,
            "frame_descriptions": frame_records,
            "insights": video_insights,
            "qa_answers": qa_answers,
            "timings": stage_times,
            "total_seconds": total_elapsed,
        }
        timings.save_quality_baseline(baseline)
        print(f"\nSaved quality baseline to: {config.QUALITY_BASELINE_PATH}")

    print("\n--- Quality Summary ---")
    print("Summary:", video_insights.get("summary", ""))
    if frame_records:
        print("\n--- Sample Visual Descriptions (first 3) ---")
        for item in frame_records[:3]:
            print(f"  [{item['timestamp']}s] {item['text']}")
    for idx, item in enumerate(qa_answers, start=1):
        print(f"\nQ{idx}: {item['question']}")
        print(f"A{idx}: {item['answer']}")
        print(f"     [First word: {item['ttfw']:.2f}s | Total: {item['total']:.2f}s]")


if __name__ == "__main__":
    if len(sys.argv) < 5:
        print(
            'Usage: python benchmark.py "<video_path_or_url>" "<q1>" "<q2>" "<q3>" [--save-baseline]'
        )
        sys.exit(1)
    save_flag = "--save-baseline" in sys.argv[5:] or not config.QUALITY_BASELINE_PATH.exists()
    run_label = "phase0_baseline" if save_flag else "benchmark_run"
    run_benchmark(sys.argv[1], sys.argv[2:5], run_label=run_label, save_baseline=save_flag)
