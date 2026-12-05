"""FastAPI AI service bridging the SkillTwin backend with the local-first skill/ pipeline.

Exposes:
- GET  /health   -> Service, Ollama/Qwen3-VL 2B, and Gemini fallback readiness check
- POST /analyze  -> Downloads video, runs OpenCV/FFmpeg keyframe extraction,
                    local Whisper transcription, and Qwen3-VL 2B structured workflow generation
- POST /ask      -> Answers a viewer's question using ChromaDB RAG + local Qwen3-VL 2B (or Gemini if configured)
"""

from __future__ import annotations

import os
from pathlib import Path
import tempfile
import time
from typing import Any
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from google.genai import types
import httpx
from pydantic import BaseModel

import config
import insights
import local_vlm
import qa
import store
import workflow_comparator
import workflow_generator

app = FastAPI(title="SkillTwin Local AI Service", version="2.0.0")


class AnalyzeVideoRequest(BaseModel):
    videoId: str
    videoUrl: str
    title: str
    description: str | None = None


class AskQuestionRequest(BaseModel):
    videoId: str
    skillVideoId: str | None = None
    question: str
    currentSeconds: float | None = None
    title: str | None = None
    transcript: str | None = None
    steps: list[dict[str, Any]] | None = None


def _download_remote_video(video_url: str, target_dir: Path) -> Path:
    """Download a direct video URL (e.g. Cloudinary secure_url) into target_dir."""
    parsed = urlparse(video_url)
    ext = Path(parsed.path).suffix.lower()
    if ext not in {".mp4", ".webm", ".mov", ".mkv", ".m4v"}:
        ext = ".mp4"
    dest = target_dir / f"source{ext}"

    with httpx.Client(timeout=180.0, follow_redirects=True) as client:
        with client.stream("GET", video_url) as resp:
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=502,
                    detail=f"Could not download video from storage (HTTP {resp.status_code}).",
                )
            with dest.open("wb") as fp:
                for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                    if chunk:
                        fp.write(chunk)

    if not dest.exists() or dest.stat().st_size == 0:
        raise HTTPException(status_code=502, detail="Downloaded video file is empty.")
    return dest


@app.on_event("startup")
def _warmup_embedder() -> None:
    if config.PRELOAD_EMBEDDER_AT_STARTUP:
        store.start_embedder_warmup()


@app.get("/health")
def health(deep: bool = False) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "status": "ok",
        "aiProvider": workflow_generator.get_ai_provider_mode(),
        "geminiConfigured": bool(
            config.GEMINI_API_KEY and config.GEMINI_API_KEY != "your_gemini_api_key_here"
        ),
    }
    if deep:
        payload["ollama"] = local_vlm.check_ollama_health()
    return payload


@app.post("/analyze")
def analyze_video(req: AnalyzeVideoRequest) -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="skilltwin_ai_") as tmp:
        local_video = _download_remote_video(req.videoUrl, Path(tmp))
        try:
            return workflow_generator.generate_structured_workflow(
                video_id=req.videoId,
                local_video_path=local_video,
                title=req.title,
                description=req.description,
                source_label=req.videoUrl,
            )
        except local_vlm.LocalVLMError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/ask")
def ask_question(req: AskQuestionRequest) -> dict[str, Any]:
    cleaned_q = req.question.strip()
    if not cleaned_q:
        raise HTTPException(status_code=400, detail="Question cannot be empty.")

    skill_video_id = req.skillVideoId or f"st_{req.videoId}"
    provider_mode = workflow_generator.get_ai_provider_mode()
    t0 = time.perf_counter()

    chunks = store.query_video_chunks(
        video_id=skill_video_id,
        question=cleaned_q,
        top_k=config.TOP_K,
    )

    citations = [
        {
            "start": int(round(c["start"])),
            "end": int(round(c["end"])),
            "timestamp": config.format_timestamp(c["start"]),
            "text": c["text"][:220],
        }
        for c in chunks
    ]

    if chunks:
        context_text = "\n\n".join(
            f"[{config.format_timestamp(c['start'])}-{config.format_timestamp(c['end'])}]\n{c['text']}"
            for c in chunks
        )
    else:
        step_lines = []
        for idx, step in enumerate(req.steps or [], start=1):
            ts = step.get("timestamp", "0:00")
            title = step.get("title", f"Step {idx}")
            action = step.get("expectedAction") or step.get("transcript", "")
            why = step.get("whyNote", "")
            step_lines.append(f"[{ts}] {title}: {action} (Why: {why})")
        context_text = "\n".join(step_lines).strip() or (req.transcript or "").strip()

    if not context_text:
        return {
            "answer": "This video has not finished AI indexing yet. Please try again in a few moments.",
            "citations": [],
            "responseTimeSeconds": round(time.perf_counter() - t0, 3),
        }

    playhead_note = (
        f"The viewer is currently watching at {config.format_timestamp(req.currentSeconds)}.\n"
        if req.currentSeconds is not None
        else ""
    )
    prompt = (
        "Answer ONLY from the video excerpts and workflow steps below. "
        "Do not invent facts; if missing, say so clearly. "
        "Cite relevant timestamps inline like [MM:SS]. "
        "Match the user's language style (English, Roman-script Hinglish, or Hindi).\n"
        f"Video title: {req.title or 'Video'}\n"
        f"{playhead_note}\n"
        f"{context_text[:16000]}\n\nQuestion: {cleaned_q}"
    )

    ollama_status = local_vlm.ensure_ollama_running()
    can_use_local = (
        provider_mode != "cloud"
        and ollama_status.get("running")
        and ollama_status.get("modelInstalled")
    )

    if can_use_local:
        answer_text = local_vlm.chat_text(prompt, max_tokens=config.QA_MAX_OUTPUT_TOKENS)
    elif provider_mode in {"auto", "cloud"}:
        if chunks:
            result = qa.answer_question(
                video_id=skill_video_id,
                question=cleaned_q,
                youtube_url=None,
                stream=False,
            )
            answer_text = result.answer
        else:
            resp = insights.call_gemini(
                contents=prompt,
                generation_config=types.GenerateContentConfig(
                    temperature=0.2,
                    max_output_tokens=config.QA_MAX_OUTPUT_TOKENS,
                ),
                primary_model=config.GEMINI_ANSWER_MODEL,
            )
            answer_text = (resp.text or "").strip() or "I could not generate an answer."
    else:
        raise HTTPException(
            status_code=503,
            detail="Local Ollama + qwen3-vl:2b is not running in AI_PROVIDER=local mode.",
        )

    return {
        "answer": answer_text,
        "citations": citations,
        "responseTimeSeconds": round(time.perf_counter() - t0, 3),
    }


@app.post("/warmup")
def warmup() -> dict[str, Any]:
    warmed = local_vlm.warmup_vlm()
    return {"warmed": warmed}


@app.post("/compare-step")
def compare_step(req: workflow_comparator.StepComparisonRequest) -> dict[str, Any]:
    try:
        return workflow_comparator.evaluate_learner_step(req)
    except local_vlm.LocalVLMError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/compare-step-stream")
def compare_step_stream(req: workflow_comparator.StepComparisonRequest) -> StreamingResponse:
    return StreamingResponse(
        workflow_comparator.stream_evaluate_learner_step(req),
        media_type="application/x-ndjson",
    )


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("SKILL_AI_PORT", "8000"))
    uvicorn.run(app, host="127.0.0.1", port=port)
