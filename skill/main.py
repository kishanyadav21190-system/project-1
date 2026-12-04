"""Main entry point for video-qa: startup menu and interactive Q&A loop.

Run with:
    python main.py
"""

from concurrent.futures import ThreadPoolExecutor
import sys
import time
from typing import Any

import audio
import cache
import captions
import chunking
import config
import insights
import qa
import store
import timings
import transcribe
import ui
import visual


def _safe_input(prompt: str) -> str | None:
    """Read user input cleanly, returning None on EOF (Ctrl+D) or Ctrl+C."""
    try:
        return input(prompt)
    except (EOFError, KeyboardInterrupt):
        print()
        return None


def _run_question_loop(
    record: dict[str, Any],
    bg_insights: insights.BackgroundInsightsTask | None = None,
) -> bool:
    """Run the Q&A loop for a video. Return True to quit app, False to go back."""
    video_id = record["video_id"]
    title = record.get("title", "Untitled Video")
    youtube_url = record.get("youtube_url")

    # Load saved insights if present, or generate once if missing and no background task
    video_insights = record.get("insights")
    if not video_insights and bg_insights is None:
        try:
            video_insights = insights.get_or_generate_insights(
                video_id=video_id,
                title=title,
                transcript=record.get("transcript", ""),
                language=record.get("language", "en"),
            )
            record["insights"] = video_insights
        except insights.GeminiError as exc:
            print(f"\nCould not generate insights right now: {exc}")
            video_insights = {}

    def _resolve_insights() -> tuple[dict[str, Any] | None, str | None]:
        """Check if background insights are ready, returning (insights, status_msg)."""
        nonlocal video_insights
        if video_insights:
            return video_insights, None
        if bg_insights is None:
            return {}, None
        if not bg_insights.is_ready():
            return (
                None,
                "Summary and suggested doubts are still being prepared in the background. "
                "Please try again in a few seconds!",
            )
        try:
            video_insights = bg_insights.get_result(wait=True) or {}
            record["insights"] = video_insights
            return video_insights, None
        except insights.GeminiError as exc:
            return None, f"Background summary could not be generated: {exc}"

    # Ensure the embedding model & ChromaDB are ready BEFORE the user asks Q1
    store.ensure_embedder_ready()

    print(f"\n=== Now chatting with: {title} ===")
    if bg_insights is not None and not bg_insights.is_ready():
        print("(Summary & suggested doubts are generating in the background — you can ask questions right away!)")
    print("Type your question (English, Hindi, or Hinglish).")
    print("Commands: /doubts  /summary  /back  /quit")

    try:
        while True:
            raw = _safe_input("\nAsk a question> ")
            if raw is None:
                return True

            text = raw.strip()
            if not text:
                continue

            cmd = text.lower()
            if cmd in {"/quit", "/exit"}:
                return True
            if cmd == "/back":
                return False
            if cmd == "/doubts":
                resolved, msg = _resolve_insights()
                if msg:
                    print(f"\n{msg}")
                else:
                    print(insights.format_doubts(resolved or {}))
                continue
            if cmd == "/summary":
                resolved, msg = _resolve_insights()
                if msg:
                    print(f"\n{msg}")
                else:
                    print(insights.format_insights(resolved or {}))
                continue

            try:
                if config.STREAM_ANSWERS:
                    print("\nAnswer:")
                    result = qa.answer_question(
                        video_id=video_id,
                        question=text,
                        youtube_url=youtube_url,
                        stream=True,
                        on_chunk=lambda piece: print(piece, end="", flush=True),
                    )
                    print()
                    extra = qa.format_qa_result(result, already_streamed=True)
                    if extra:
                        print(extra)
                else:
                    result = qa.answer_question(
                        video_id=video_id,
                        question=text,
                        youtube_url=youtube_url,
                        stream=False,
                    )
                    print(qa.format_qa_result(result, already_streamed=False))
                print(
                    f"  [First word: {result.time_to_first_word:.2f}s | "
                    f"Total: {result.total_time:.2f}s]"
                )
            except (insights.GeminiError, store.StoreError, ValueError) as exc:
                print(f"\nError: {exc}")
    finally:
        if bg_insights is not None:
            if not bg_insights.is_ready():
                print("\nFinishing background summary save...")
            bg_insights.shutdown(wait=True)


def run_ingestion_branches(
    raw_source: str,
    video_id: str,
) -> tuple[captions.SpeechAcquisition, list[visual.FrameDescription]]:
    """Run audio/captions and visual branches either in parallel or sequentially."""
    cleaned = raw_source.strip().strip("\"'")

    # For YouTube URLs with captions enabled, check captions quickly first so we
    # never waste time downloading 360p video when rich captions already exist.
    if config.USE_CAPTIONS and audio.is_url(cleaned) and audio.extract_youtube_id(cleaned):
        speech = captions.acquire_speech_transcript(cleaned)
        frame_descriptions: list[visual.FrameDescription] = []
        if config.USE_VISUAL_BRANCH:
            frame_descriptions = visual.process_visual(
                raw_source=cleaned,
                video_id=video_id,
                language=speech.transcript.language,
                duration=speech.duration,
                speech_segments=speech.transcript.segments,
            )
        return speech, frame_descriptions

    if config.PARALLEL and config.USE_VISUAL_BRANCH:
        ui.log("Running audio and visual branches in parallel...")
        ui.set_parallel_mode(True)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                audio_future = pool.submit(captions.acquire_speech_transcript, cleaned)
                visual_future = pool.submit(
                    visual.process_visual,
                    cleaned,
                    video_id,
                    "en",
                    None,
                    None,
                )
                speech = audio_future.result()
                try:
                    frame_descriptions = visual_future.result()
                except visual.VisualError as exc:
                    ui.log(f"\nVisual branch warning: {exc}")
                    frame_descriptions = []
        finally:
            ui.set_parallel_mode(False)
        return speech, frame_descriptions

    speech = captions.acquire_speech_transcript(cleaned)
    frame_descriptions = []
    if config.USE_VISUAL_BRANCH:
        try:
            frame_descriptions = visual.process_visual(
                raw_source=cleaned,
                video_id=speech.video_id,
                language=speech.transcript.language,
                duration=speech.duration,
                speech_segments=speech.transcript.segments,
            )
        except visual.VisualError as exc:
            print(f"\nVisual branch warning: {exc}")
    return speech, frame_descriptions


def _process_new_video(
    raw_source: str,
    run_label: str = "new_video",
) -> tuple[dict[str, Any] | None, insights.BackgroundInsightsTask | None]:
    """Run Steps 1-5 on a new video and return (saved_record, optional_bg_task)."""
    timings.reset_timings()
    total_start = time.perf_counter()
    candidate_id = audio.make_video_id(raw_source)
    if config.USE_CACHE:
        cache.begin_video_cache(candidate_id, raw_source)

    try:
        speech, frame_descriptions = run_ingestion_branches(raw_source, candidate_id)
    except (audio.AudioError, transcribe.TranscriptionError) as exc:
        if config.USE_CACHE:
            cache.clear_cache_folder(candidate_id)
        print(f"\nAudio/Transcription error: {exc}")
        return None, None
    except visual.VisualError as exc:
        print(f"\nVisual branch warning: {exc}")
        return None, None

    transcript_res = speech.transcript
    merged_segments = chunking.merge_speech_and_visual(
        speech_segments=transcript_res.segments,
        frame_descriptions=frame_descriptions,
    )
    if not merged_segments:
        print("\nError: No speech or visual content could be extracted from this video.")
        return None, None

    merged_full_text = " ".join(seg.text for seg in merged_segments)
    chunks = chunking.chunk_segments(merged_segments)
    if not chunks:
        print("\nError: Could not create any transcript chunks from the video.")
        return None, None

    frame_records = [
        {"timestamp": f.timestamp, "text": f.text} for f in frame_descriptions
    ]
    speech_records = [
        {"start": s.start, "end": s.end, "text": s.text} for s in transcript_res.segments
    ]

    try:
        chunk_count = store.store_video_chunks(
            video_id=speech.video_id,
            chunks=chunks,
            language=transcript_res.language,
        )
        record = store.save_video_record(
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
    except store.StoreError as exc:
        print(f"\nStorage error: {exc}")
        return None, None

    def _finalize_cache(generated_insights: dict[str, Any]) -> None:
        if config.USE_CACHE:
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
                insights=generated_insights,
            )

    if config.BACKGROUND_SUMMARY:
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

        bg_task = insights.BackgroundInsightsTask(
            video_id=speech.video_id,
            title=speech.title,
            transcript=merged_full_text,
            language=transcript_res.language,
            on_complete=_finalize_cache,
        )
        return record, bg_task

    try:
        video_insights = insights.get_or_generate_insights(
            video_id=speech.video_id,
            title=speech.title,
            transcript=merged_full_text,
            language=transcript_res.language,
        )
        record["insights"] = video_insights
        print(insights.format_insights(video_insights))
        _finalize_cache(video_insights)
    except insights.GeminiError as exc:
        print(f"\nNote: Video was processed and saved, but insights failed: {exc}")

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

    return record, None


def _load_cached_and_enter_qa(video_id: str) -> bool:
    """Load a complete cached video in ~1s, print timing, and enter Q&A."""
    t0 = time.perf_counter()
    record = cache.load_video_cache(video_id)
    load_secs = round(time.perf_counter() - t0, 3)
    timings.save_timings_log(
        video_id=video_id,
        title=record.get("title", "Untitled"),
        run_label="cached_load",
        total_seconds=load_secs,
        stages={},
    )
    print(
        f"\nLoaded from cache in {load_secs:.2f}s: {record.get('title')} "
        "(skipped download, audio extract, Whisper, vision, embed, and summary)."
    )
    if record.get("insights"):
        print(insights.format_insights(record["insights"]))
    return _run_question_loop(record)


def _handle_add_video() -> bool:
    """Prompt for a file path or URL, check cache/duplicates, and enter Q&A."""
    raw = _safe_input("\nEnter a local video/audio file path or URL: ")
    if raw is None:
        return True

    cleaned = raw.strip().strip("\"'")
    if not cleaned:
        print("No input provided. Returning to menu.")
        return False

    candidate_id = audio.make_video_id(cleaned)
    cache_status, diffs = cache.inspect_cache(candidate_id)

    if cache_status == "valid":
        return _load_cached_and_enter_qa(candidate_id)

    if cache_status == "outdated":
        print("\nCache found, but config settings changed since it was built:")
        for diff in diffs:
            print(f"  - {diff}")
        choice = _safe_input("Rebuild cache with current settings? [Y/n]: ")
        if choice is None:
            return True
        if choice.strip().lower() in {"", "y", "yes"}:
            cache.clear_cache_folder(candidate_id)
        else:
            return _load_cached_and_enter_qa(candidate_id)

    elif cache_status == "incomplete":
        print(
            f"\nDetected incomplete cache ({', '.join(diffs)}). "
            "Cleaning up and rebuilding safely..."
        )
        cache.clear_cache_folder(candidate_id)

    else:
        # Backward compatibility for videos saved in videos.json before Phase 1
        existing = store.get_video_record(candidate_id)
        if existing:
            print(
                f"\nThis video is already saved:\n"
                f"  Title: {existing.get('title')}\n"
                f"  Source: {existing.get('source')}"
            )
            choice = _safe_input("Reuse saved transcript without re-processing? [Y/n]: ")
            if choice is None:
                return True
            if choice.strip().lower() in {"", "y", "yes"}:
                if existing.get("insights"):
                    print(insights.format_insights(existing["insights"]))
                return _run_question_loop(existing)

    record, bg_task = _process_new_video(cleaned)
    if record is None:
        return False
    return _run_question_loop(record, bg_insights=bg_task)


def _handle_pick_saved() -> bool:
    """List saved videos and let the user pick one without re-transcribing."""
    try:
        records = store.list_video_records()
    except store.StoreError as exc:
        print(f"\nError loading saved videos: {exc}")
        return False

    if not records:
        print("\nNo saved videos yet. Pick option 1 to add your first video!")
        return False

    print("\n--- Saved Videos ---")
    for idx, rec in enumerate(records, start=1):
        title = rec.get("title", "Untitled")
        source = rec.get("source", "")
        lang = rec.get("language", "?")
        dur = config.format_timestamp(float(rec.get("duration", 0.0)))
        print(f"  {idx}. {title} | {source} ({lang}, {dur})")

    raw = _safe_input("\nPick a video number (or 0 to go back): ")
    if raw is None:
        return True

    choice = raw.strip()
    if choice in {"0", "b", "back", ""}:
        return False

    if not choice.isdigit():
        print("Please enter a valid number.")
        return False

    index = int(choice)
    if index < 1 or index > len(records):
        print(f"Please choose a number between 1 and {len(records)}.")
        return False

    selected = records[index - 1]
    vid = selected["video_id"]
    cache_status, diffs = cache.inspect_cache(vid)

    if cache_status == "valid":
        return _load_cached_and_enter_qa(vid)

    if cache_status == "outdated":
        print("\nSaved cache is outdated because settings changed:")
        for diff in diffs:
            print(f"  - {diff}")
        rebuild = _safe_input("Rebuild now? [Y/n]: ")
        if rebuild is None:
            return True
        if rebuild.strip().lower() in {"", "y", "yes"}:
            cache.clear_cache_folder(vid)
            rebuilt, bg_task = _process_new_video(selected["source"])
            if rebuilt is None:
                return False
            return _run_question_loop(rebuilt, bg_insights=bg_task)
        return _load_cached_and_enter_qa(vid)

    if cache_status == "incomplete":
        print(
            f"\nDetected incomplete cache ({', '.join(diffs)}). Rebuilding safely..."
        )
        cache.clear_cache_folder(vid)
        rebuilt, bg_task = _process_new_video(selected["source"])
        if rebuilt is None:
            return False
        return _run_question_loop(rebuilt, bg_insights=bg_task)

    print(f"\nLoaded saved video (no re-transcription needed): {selected.get('title')}")
    if selected.get("insights"):
        print(insights.format_insights(selected["insights"]))
    return _run_question_loop(selected)


def main() -> None:
    """Display the main menu loop until the user chooses to quit."""
    print("========================================")
    print("        video-qa (Video Assistant)      ")
    print("========================================")

    # Start loading the embedding model once at startup in the background
    # (Whisper remains lazy-loaded only when captions are unavailable).
    if config.PRELOAD_EMBEDDER_AT_STARTUP:
        store.start_embedder_warmup()

    if not config.GEMINI_API_KEY or config.GEMINI_API_KEY == "your_gemini_api_key_here":
        print(
            "\nWarning: GEMINI_API_KEY is not set in .env.\n"
            "You can browse saved videos, but insights and Q&A need a key in .env."
        )

    while True:
        print("\nMain Menu:")
        print("  1. Add a new video (file path or URL)")
        print("  2. Pick from saved videos")
        print("  3. Quit")

        raw = _safe_input("\nChoose an option (1-3): ")
        if raw is None:
            print("Goodbye!")
            sys.exit(0)

        choice = raw.strip()
        if choice == "1":
            should_quit = _handle_add_video()
        elif choice == "2":
            should_quit = _handle_pick_saved()
        elif choice == "3":
            print("Goodbye!")
            break
        else:
            print("Invalid choice. Please enter 1, 2, or 3.")
            continue

        if should_quit:
            print("Goodbye!")
            break


if __name__ == "__main__":
    main()
