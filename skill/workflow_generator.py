"""Milestone 1: Local-first structured expert workflow generator.

Combines:
1. Local speech transcription (faster-whisper CPU int8)
2. Local keyframe extraction (OpenCV + FFmpeg)
3. Local vision-language analysis & workflow synthesis (Ollama + qwen3-vl:2b)
4. Local vector indexing (ChromaDB + multilingual MiniLM embeddings)

Cloud AI (Gemini) is strictly an optional fallback when AI_PROVIDER=auto|cloud.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from google.genai import types
from pydantic import BaseModel, Field

import audio
import captions
import chunking
import config
import frame_extractor
import insights
import local_vlm
import store
from transcribe import TranscriptSegment
import visual


def get_ai_provider_mode() -> str:
    """Return 'local' (default), 'auto', or 'cloud'."""
    mode = os.getenv("AI_PROVIDER", "local").strip().lower()
    return mode if mode in {"local", "auto", "cloud"} else "local"


class SingleFrameObservationSchema(BaseModel):
    action_description: str = Field(
        description="Factual 1-2 sentence description of hands, tools, objects, text, and action shown."
    )
    visible_tools: list[str] = Field(
        default_factory=list,
        description="Tools, parts, labels, or equipment visible in this frame.",
    )


class WorkflowStepSchema(BaseModel):
    title: str = Field(description="Concise imperative step title (3 to 7 words).")
    seconds: int = Field(description="Start timestamp of this step in integer seconds (>= 0).")
    endSeconds: int = Field(description="End timestamp of this step in integer seconds.")
    expectedAction: str = Field(
        description="Clear physical action the learner must perform in this step."
    )
    toolsRequired: list[str] = Field(
        default_factory=list,
        description="Tools or parts needed for this step.",
    )
    expectedPostureOrHandCue: str = Field(
        description="Observable hand, grip, alignment, or body posture cue."
    )
    commonMistakes: list[str] = Field(
        default_factory=list,
        description="1 to 3 common mistakes a learner might make in this step.",
    )
    verificationCriteria: str = Field(
        description="Observable completion check confirming this step succeeded."
    )
    transcript: str = Field(
        description="Instructional narration or visual summary for this step."
    )
    whyNote: str = Field(
        description="Concise 1-sentence safety or quality reason why this step matters."
    )


class StructuredWorkflowSchema(BaseModel):
    summary: str = Field(
        description="Concise 2-4 sentence overview of the expert demonstration."
    )
    tools: list[str] = Field(
        description="2 to 8 key tools, parts, or materials used in the task."
    )
    steps: list[WorkflowStepSchema] = Field(
        description="3 to 10 chronological structured workflow steps covering start to finish."
    )
    suggested_questions: list[str] = Field(
        description="4 to 6 questions a learner watching this video might ask."
    )


def _describe_frames_with_local_vlm(
    frames: list[frame_extractor.ExtractedFrame],
    language: str,
) -> tuple[list[visual.FrameDescription], list[str]]:
    """Run Qwen3-VL 2B one 320px keyframe at a time for fast, reliable CPU execution."""
    descriptions: list[visual.FrameDescription] = []
    detected_tools: list[str] = []

    total = len(frames)
    for idx, frame in enumerate(frames, start=1):
        print(
            f"[workflow] Analyzing keyframe {idx}/{total} @ {frame.timestamp_label}...",
            flush=True,
        )
        prompt = (
            f"Inspect this single keyframe from an expert demonstration video at {frame.timestamp:.1f}s ({frame.timestamp_label}).\n"
            "Describe what hands/people/objects/labels are shown and the exact action being performed.\n"
            "List any visible tools, parts, or equipment.\n"
            f"Respond in language '{language}' (or English if clearer)."
        )

        obs = local_vlm.chat_structured(
            prompt,
            schema=SingleFrameObservationSchema,
            image_paths=[frame.image_path],
            timeout_seconds=180.0,
            temperature=0.15,
            num_ctx=1024,
            max_tokens=260,
        )

        text = obs.action_description.strip()
        if text:
            descriptions.append(
                visual.FrameDescription(timestamp=frame.timestamp, text=text)
            )
        for tool in obs.visible_tools:
            clean = tool.strip()
            if clean and clean not in detected_tools:
                detected_tools.append(clean)

    return descriptions, detected_tools


def _synthesize_workflow_prompt(
    title: str,
    description: str | None,
    language: str,
    duration: float,
    timeline_lines: list[str],
    visual_tools: list[str],
) -> str:
    timeline_text = "\n".join(timeline_lines).strip()
    if len(timeline_text) > 16000:
        timeline_text = timeline_text[:16000]

    tools_hint = ", ".join(visual_tools) if visual_tools else "None pre-detected"
    return (
        "You are creating a structured training workflow from an expert demonstration video.\n"
        f"Video title: {title}\n"
        f"Context notes: {description or 'None'}\n"
        f"Language: {language}\n"
        f"Total duration: {max(1, int(round(duration)))} seconds\n"
        f"Tools spotted in keyframes: {tools_hint}\n\n"
        "Requirements:\n"
        "1. Base every step strictly on the timestamped [Speech] and [Visual] timeline below.\n"
        "2. Create 3 to 8 chronological steps covering the full video.\n"
        "3. Every step MUST include: title, integer seconds, integer endSeconds, expectedAction, "
        "toolsRequired, expectedPostureOrHandCue, commonMistakes (1-2 realistic errors), "
        "verificationCriteria, transcript, and whyNote.\n"
        "4. Keep steps unambiguous so a learner's webcam performance can later be checked against them.\n\n"
        f"Timeline:\n{timeline_text}"
    )


def generate_structured_workflow(
    *,
    video_id: str,
    local_video_path: Path,
    title: str,
    description: str | None = None,
    source_label: str | None = None,
    max_frames: int = 3,
    provider_override: str | None = None,
) -> dict[str, Any]:
    """Run Milestone 1 end-to-end on a local video file and return structured workflow."""
    provider_mode = (provider_override or get_ai_provider_mode()).lower()
    skill_video_id = f"st_{video_id}"

    # 1. Extract keyframes locally with OpenCV + FFmpeg (280px keeps CPU VLM fast)
    print(f"[workflow] Stage 1/4: Extracting up to {max_frames} keyframes...", flush=True)
    extraction = frame_extractor.extract_keyframes(
        local_video_path,
        video_id=skill_video_id,
        max_frames=max_frames,
        max_dim=280,
    )
    duration = extraction.duration_seconds

    # 2. Extract speech transcript locally with faster-whisper (graceful if silent)
    print("[workflow] Stage 2/4: Transcribing speech (if present)...", flush=True)
    speech_segments: list[TranscriptSegment] = []
    language = "en"
    try:
        speech = captions.acquire_speech_transcript(str(local_video_path))
        speech_segments = speech.transcript.segments
        language = speech.transcript.language or "en"
        duration = max(duration, speech.duration or 0.0)
    except (audio.AudioError, Exception):
        speech_segments = []

    # When speech narration is already dense, keep just 2 anchor keyframes for tool/posture cues
    frames_for_vlm = extraction.frames
    word_count = sum(len((s.text or "").split()) for s in speech_segments)
    if duration > 0 and word_count >= 20 and (word_count / duration) * 60.0 >= 45.0 and len(frames_for_vlm) > 2:
        frames_for_vlm = [frames_for_vlm[0], frames_for_vlm[len(frames_for_vlm) // 2]]
        print(f"[workflow] Dense speech detected ({word_count} words); sampling {len(frames_for_vlm)} anchor frames for visual tools.", flush=True)

    # 3. Describe extracted keyframes using local Qwen3-VL 2B (or optional cloud fallback)
    frame_descriptions: list[visual.FrameDescription] = []
    visual_tools: list[str] = []
    used_provider = "ollama:qwen3-vl:2b"

    ollama_status = local_vlm.ensure_ollama_running()
    can_use_local = ollama_status.get("running") and ollama_status.get("modelInstalled")

    if provider_mode == "cloud":
        can_use_local = False

    if can_use_local:
        print("[workflow] Stage 3/4: Running local Qwen3-VL 2B keyframe analysis...", flush=True)
        frame_descriptions, visual_tools = _describe_frames_with_local_vlm(
            frames_for_vlm,
            language=language,
        )
        used_provider = f"ollama:{ollama_status['model']}"
    elif provider_mode == "auto":
        frame_batch = [(f.timestamp, f.image_path) for f in frames_for_vlm]
        if frame_batch:
            frame_descriptions = visual._describe_frame_batch(frame_batch, language)
        used_provider = f"gemini:{config.GEMINI_VISION_MODEL}"
    elif provider_mode == "local":
        raise local_vlm.LocalVLMError(
            "Local Ollama + qwen3-vl:2b is required in AI_PROVIDER=local mode, "
            f"but status is: {ollama_status}"
        )

    # 4. Merge speech + visual into timeline and chunk for ChromaDB Q&A
    merged_segments = chunking.merge_speech_and_visual(
        speech_segments=speech_segments,
        frame_descriptions=frame_descriptions,
    )
    if not merged_segments:
        raise RuntimeError("No speech or visual content could be extracted from this video.")

    if duration <= 0:
        duration = max((seg.end for seg in merged_segments), default=30.0)

    merged_full_text = " ".join(seg.text for seg in merged_segments)
    chunks = chunking.chunk_segments(merged_segments)
    chunk_count = store.store_video_chunks(
        video_id=skill_video_id,
        chunks=chunks,
        language=language,
    )

    frame_records = [
        {"timestamp": f.timestamp, "text": f.text} for f in frame_descriptions
    ]
    store.save_video_record(
        video_id=skill_video_id,
        title=title,
        source=source_label or str(local_video_path),
        is_url=bool(source_label and source_label.startswith("http")),
        youtube_url=None,
        duration=duration,
        language=language,
        transcript=merged_full_text,
        insights=None,
        frame_descriptions=frame_records,
    )

    # 5. Synthesize structured workflow JSON
    timeline_lines = [
        f"[{config.format_timestamp(seg.start)}] {seg.text}" for seg in merged_segments
    ]
    synth_prompt = _synthesize_workflow_prompt(
        title=title,
        description=description,
        language=language,
        duration=duration,
        timeline_lines=timeline_lines,
        visual_tools=visual_tools,
    )

    print("[workflow] Stage 4/4: Synthesizing structured workflow JSON...", flush=True)
    if can_use_local:
        workflow = local_vlm.chat_structured(
            synth_prompt,
            schema=StructuredWorkflowSchema,
            timeout_seconds=240.0,
            temperature=0.2,
            num_ctx=3072,
            max_tokens=1600,
        )
    else:
        resp = insights.call_gemini(
            contents=synth_prompt,
            generation_config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=StructuredWorkflowSchema,
                temperature=0.2,
            ),
        )
        parsed = getattr(resp, "parsed", None)
        if not isinstance(parsed, StructuredWorkflowSchema):
            raise RuntimeError("Cloud fallback returned invalid structured workflow format.")
        workflow = parsed

    max_sec = max(int(round(duration)), 1)
    sorted_steps = sorted(workflow.steps, key=lambda s: max(0, s.seconds))
    formatted_steps = []
    for idx, step in enumerate(sorted_steps, start=1):
        start_sec = max(0, min(max_sec, int(step.seconds)))
        next_start = (
            max(start_sec + 1, min(max_sec, int(sorted_steps[idx].seconds)))
            if idx < len(sorted_steps)
            else max_sec
        )
        end_sec = max(start_sec + 1, min(max_sec, int(step.endSeconds or next_start)))
        formatted_steps.append(
            {
                "id": f"step-{idx}",
                "stepNumber": idx,
                "title": step.title.strip() or f"Step {idx}",
                "timestamp": config.format_timestamp(start_sec),
                "seconds": start_sec,
                "endSeconds": end_sec,
                "expectedAction": step.expectedAction.strip(),
                "toolsRequired": [t.strip() for t in step.toolsRequired if t.strip()],
                "expectedPostureOrHandCue": step.expectedPostureOrHandCue.strip(),
                "commonMistakes": [m.strip() for m in step.commonMistakes if m.strip()],
                "verificationCriteria": step.verificationCriteria.strip(),
                "transcript": step.transcript.strip(),
                "whyNote": step.whyNote.strip(),
                "boxes": [],
            }
        )

    merged_tools = []
    for t in [*workflow.tools, *visual_tools]:
        clean = t.strip()
        if clean and clean.lower() not in {"none", "n/a", "na", "null"} and clean not in merged_tools:
            merged_tools.append(clean)

    return {
        "workflowVersion": 1,
        "provider": used_provider,
        "skillVideoId": skill_video_id,
        "language": language,
        "duration": round(duration, 2),
        "extractedFramesCount": len(extraction.frames),
        "extractedFrames": [
            {
                "index": f.index,
                "timestamp": f.timestamp,
                "timestampLabel": f.timestamp_label,
                "motionScore": f.motion_score,
                "reason": f.reason,
                "imagePath": str(f.image_path),
            }
            for f in extraction.frames
        ],
        "summary": workflow.summary.strip(),
        "tools": merged_tools[:10],
        "steps": formatted_steps,
        "suggestedQuestions": [
            q.strip() for q in workflow.suggested_questions if q.strip()
        ][:6],
        "transcript": merged_full_text,
        "chunkCount": chunk_count,
    }
