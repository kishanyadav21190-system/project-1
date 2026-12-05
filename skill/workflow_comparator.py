"""Milestone 3: Separate Workflow Comparison Engine for Try It Yourself.

Combines deterministic MediaPipe telemetry gating with selective local VLM
reasoning (`qwen3-vl:2b-instruct` via Ollama, optional Gemini fallback) to verify
whether the learner completed the current expert workflow step.

Key safety & hardware rules:
- Never processes every webcam frame; only evaluates throttled snapshots when
  purposeful hand activity is detected (or when user explicitly clicks Check).
- Never marks a step completed on uncertain detections (confidence < 0.72 or
  detected mistake or missing hands).
- Never stores webcam images/videos on disk beyond the transient inference call.
"""

from __future__ import annotations

import base64
import json
import os
from pathlib import Path
import re
import tempfile
import time
from typing import Any, Iterator

from google.genai import types
from pydantic import BaseModel, Field

import config
import insights
import local_vlm
import workflow_generator

MIN_COMPLETION_CONFIDENCE = float(os.getenv("PRACTICE_CONFIDENCE_THRESHOLD", "0.72"))


class MediaPipeTelemetry(BaseModel):
    handsDetectedCount: int = 0
    poseVisible: bool = False
    handActivityLevel: str = "idle"  # idle | steady | active_manipulation
    bimanualCoordination: bool = False
    workspaceZone: str = "centered"  # centered | left | right | out_of_frame
    dwellSeconds: float = 0.0


class StepComparisonRequest(BaseModel):
    stepNumber: int
    stepTitle: str
    expectedAction: str
    toolsRequired: list[str] = Field(default_factory=list)
    expectedPostureOrHandCue: str = ""
    commonMistakes: list[str] = Field(default_factory=list)
    verificationCriteria: str = ""
    frameBase64: str
    telemetry: MediaPipeTelemetry = Field(default_factory=MediaPipeTelemetry)
    forceCheck: bool = False


class VlmStepVerdictSchema(BaseModel):
    stepCompleted: bool = Field(
        description="True ONLY if the webcam frame clearly shows the verificationCriteria is satisfied."
    )
    confidence: float = Field(
        description="Confidence score between 0.0 and 1.0."
    )
    matchedCriteria: str = Field(
        description="What specific visual evidence matches or does not match the step."
    )
    detectedMistake: str | None = Field(
        default=None,
        description="Short description of any visible mistake or null if none.",
    )
    instructionFeedback: str = Field(
        description="Clear 1-2 sentence real-time coaching instruction or correction for the learner."
    )
    voicePrompt: str = Field(
        description="Short spoken guidance phrase (under 18 words) suitable for text-to-speech."
    )


def _decode_base64_image(data_url_or_b64: str, target_path: Path) -> Path:
    raw = data_url_or_b64.strip()
    if "," in raw and raw.startswith("data:image"):
        raw = raw.split(",", 1)[1]
    img_bytes = base64.b64decode(raw)
    target_path.write_bytes(img_bytes)
    return target_path


def evaluate_learner_step(req: StepComparisonRequest) -> dict[str, Any]:
    """Compare learner webcam snapshot + MediaPipe telemetry against expert step."""
    t0 = time.perf_counter()
    tel = req.telemetry

    # Deterministic MediaPipe gate: avoid wasting VLM cycles when hands are out of view
    if tel.handsDetectedCount == 0 and not req.forceCheck:
        return {
            "stepCompleted": False,
            "status": "NEEDS_CORRECTION",
            "confidence": 0.0,
            "matchedCriteria": "No hands detected in workspace.",
            "detectedMistake": "Hands are not visible in the camera frame.",
            "instructionFeedback": "Position your hands and tools clearly inside the camera frame to continue.",
            "voicePrompt": "Keep both hands inside the camera frame.",
            "usedVlm": False,
            "latencySeconds": round(time.perf_counter() - t0, 3),
        }

    if tel.workspaceZone == "out_of_frame" and not req.forceCheck:
        return {
            "stepCompleted": False,
            "status": "NEEDS_CORRECTION",
            "confidence": 0.15,
            "matchedCriteria": "Hands detected near edge of frame.",
            "detectedMistake": "Work area is too close to the edge of the camera view.",
            "instructionFeedback": "Move your hands and parts toward the center of the camera frame.",
            "voicePrompt": "Center your hands in the camera view.",
            "usedVlm": False,
            "latencySeconds": round(time.perf_counter() - t0, 3),
        }

    tools_str = ", ".join(req.toolsRequired) if req.toolsRequired else "None specified"
    mistakes_str = (
        "; ".join(req.commonMistakes) if req.commonMistakes else "None specified"
    )

    prompt = (
        f"Coach evaluating Step #{req.stepNumber}: {req.stepTitle}\n"
        f"Expected: {req.expectedAction}\n"
        f"Tools: {tools_str} | Cue: {req.expectedPostureOrHandCue or 'Steady hand alignment'}\n"
        f"Mistakes: {mistakes_str}\n"
        f"Criteria: {req.verificationCriteria or req.expectedAction}\n"
        f"MediaPipe: hands={tel.handsDetectedCount}, pose={tel.poseVisible}, "
        f"activity={tel.handActivityLevel}, zone={tel.workspaceZone}, dwell={tel.dwellSeconds:.1f}s\n"
        "Set stepCompleted=true and confidence>=0.8 ONLY if criteria is clearly satisfied; otherwise stepCompleted=false and confidence<0.65.\n"
        'Return ONLY JSON: {"stepCompleted": <boolean>, "confidence": <float 0.0-1.0>, "matchedCriteria": "<string>", "detectedMistake": <string or null>, "instructionFeedback": "<string>", "voicePrompt": "<short spoken cue>"}'
    )

    provider_mode = workflow_generator.get_ai_provider_mode()
    ollama_status = local_vlm.ensure_ollama_running()
    can_use_local = (
        provider_mode != "cloud"
        and ollama_status.get("running")
        and ollama_status.get("modelInstalled")
    )

    with tempfile.TemporaryDirectory(prefix="skilltwin_cmp_") as tmp:
        img_path = _decode_base64_image(req.frameBase64, Path(tmp) / "learner.jpg")

        if can_use_local:
            verdict = local_vlm.chat_structured(
                prompt,
                schema=VlmStepVerdictSchema,
                image_paths=[img_path],
                timeout_seconds=120.0,
                temperature=0.1,
                num_ctx=1024,
                max_tokens=200,
                num_thread=8,
                compact_prompt=True,
            )
            used_provider = f"ollama:{ollama_status['model']}"
        elif provider_mode in {"auto", "cloud"}:
            resp = insights.call_gemini(
                contents=[
                    prompt,
                    types.Part.from_bytes(
                        data=img_path.read_bytes(), mime_type="image/jpeg"
                    ),
                ],
                generation_config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=VlmStepVerdictSchema,
                    temperature=0.1,
                ),
                primary_model=config.GEMINI_VISION_MODEL,
            )
            parsed = getattr(resp, "parsed", None)
            if not isinstance(parsed, VlmStepVerdictSchema):
                raise RuntimeError("Cloud fallback returned invalid comparison verdict.")
            verdict = parsed
            used_provider = f"gemini:{config.GEMINI_VISION_MODEL}"
        else:
            raise local_vlm.LocalVLMError(
                "Local Ollama + qwen3-vl:2b-instruct is unavailable for step comparison."
            )

    confidence = round(max(0.0, min(1.0, float(verdict.confidence))), 3)
    mistake = (verdict.detectedMistake or "").strip() or None
    if mistake and mistake.lower() in {"none", "null", "n/a", "no mistake"}:
        mistake = None

    # Safety & uncertainty gate: NEVER mark completed on uncertain detections
    verified_completed = bool(
        verdict.stepCompleted
        and confidence >= MIN_COMPLETION_CONFIDENCE
        and mistake is None
        and (tel.handsDetectedCount > 0 or req.forceCheck)
    )

    if verified_completed:
        status = "COMPLETED"
    elif mistake is not None:
        status = "NEEDS_CORRECTION"
    else:
        status = "PENDING"

    return {
        "stepCompleted": verified_completed,
        "status": status,
        "confidence": confidence,
        "matchedCriteria": verdict.matchedCriteria.strip(),
        "detectedMistake": mistake,
        "instructionFeedback": verdict.instructionFeedback.strip(),
        "voicePrompt": verdict.voicePrompt.strip(),
        "usedVlm": True,
        "provider": used_provider,
        "latencySeconds": round(time.perf_counter() - t0, 3),
    }


def _parse_streamed_lines(raw_text: str) -> dict[str, Any]:
    """Parse structured key-value lines emitted by stream_evaluate_learner_step."""
    fields: dict[str, str] = {}
    for line in raw_text.splitlines():
        if ":" not in line:
            continue
        key, val = line.split(":", 1)
        fields[key.strip().upper()] = val.strip()

    raw_status = fields.get("STATUS", "PENDING").upper()
    if "COMPLETED" in raw_status:
        status = "COMPLETED"
    elif "CORRECTION" in raw_status or "MISTAKE" in raw_status:
        status = "NEEDS_CORRECTION"
    else:
        status = "PENDING"

    conf_match = re.search(r"([01](?:\.\d+)?)", fields.get("CONFIDENCE", "0.5"))
    confidence = float(conf_match.group(1)) if conf_match else 0.5
    confidence = round(max(0.0, min(1.0, confidence)), 3)

    mistake_val = fields.get("MISTAKE", "").strip()
    mistake: str | None = mistake_val or None
    if mistake and mistake.lower() in {"none", "null", "n/a", "no", "no mistake"}:
        mistake = None

    correction = (
        fields.get("CORRECTION", "").strip()
        or fields.get("FEEDBACK", "").strip()
        or raw_text.strip()
    )
    voice = fields.get("VOICE", "").strip() or correction

    return {
        "status": status,
        "confidence": confidence,
        "detectedMistake": mistake,
        "instructionFeedback": correction,
        "voicePrompt": voice,
    }


def stream_evaluate_learner_step(req: StepComparisonRequest) -> Iterator[str]:
    """Yield NDJSON coaching stream events (`chunk` then `result`) for real-time WebSocket UI."""
    t0 = time.perf_counter()
    tel = req.telemetry

    if tel.handsDetectedCount == 0 and not req.forceCheck:
        res = {
            "stepCompleted": False,
            "status": "NEEDS_CORRECTION",
            "confidence": 0.0,
            "matchedCriteria": "No hands detected in workspace.",
            "detectedMistake": "Hands are not visible in the camera frame.",
            "instructionFeedback": "Position your hands and tools clearly inside the camera frame to continue.",
            "voicePrompt": "Keep both hands inside the camera frame.",
            "usedVlm": False,
            "latencySeconds": round(time.perf_counter() - t0, 3),
        }
        yield json.dumps({"type": "result", "evaluation": res}) + "\n"
        return

    if tel.workspaceZone == "out_of_frame" and not req.forceCheck:
        res = {
            "stepCompleted": False,
            "status": "NEEDS_CORRECTION",
            "confidence": 0.15,
            "matchedCriteria": "Hands detected near edge of frame.",
            "detectedMistake": "Work area is too close to the edge of the camera view.",
            "instructionFeedback": "Move your hands and parts toward the center of the camera frame.",
            "voicePrompt": "Center your hands in the camera view.",
            "usedVlm": False,
            "latencySeconds": round(time.perf_counter() - t0, 3),
        }
        yield json.dumps({"type": "result", "evaluation": res}) + "\n"
        return

    tools_str = ", ".join(req.toolsRequired) if req.toolsRequired else "None specified"
    mistakes_str = "; ".join(req.commonMistakes) if req.commonMistakes else "None specified"

    prompt = (
        f"You are a strict real-time task coach checking Step #{req.stepNumber}: {req.stepTitle}.\n"
        f"Expected: {req.expectedAction}\n"
        f"Tools: {tools_str} | Cue: {req.expectedPostureOrHandCue or 'Steady alignment'}\n"
        f"Common mistakes: {mistakes_str}\n"
        f"Criteria: {req.verificationCriteria or req.expectedAction}\n"
        f"MediaPipe: hands={tel.handsDetectedCount}, activity={tel.handActivityLevel}, zone={tel.workspaceZone}\n\n"
        "Output EXACTLY these 5 lines in order (no markdown):\n"
        "STATUS: COMPLETED or NEEDS_CORRECTION or PENDING\n"
        "CONFIDENCE: <0.00 to 1.00>\n"
        "MISTAKE: <describe visible mistake, or NONE>\n"
        "CORRECTION: <1-2 sentence real-time instruction or correction for the user>\n"
        "VOICE: <short spoken cue under 15 words>"
    )

    provider_mode = workflow_generator.get_ai_provider_mode()
    ollama_status = local_vlm.ensure_ollama_running()
    can_use_local = (
        provider_mode != "cloud"
        and ollama_status.get("running")
        and ollama_status.get("modelInstalled")
    )

    if not can_use_local:
        # Fallback to non-streaming evaluator (cloud fallback or error)
        res = evaluate_learner_step(req)
        yield json.dumps({"type": "result", "evaluation": res}) + "\n"
        return

    with tempfile.TemporaryDirectory(prefix="skilltwin_cmp_stream_") as tmp:
        img_path = _decode_base64_image(req.frameBase64, Path(tmp) / "learner.jpg")
        accumulated = ""
        for piece in local_vlm.stream_chat_text(
            prompt,
            image_paths=[img_path],
            timeout_seconds=120.0,
            temperature=0.1,
            num_ctx=1024,
            max_tokens=180,
            num_thread=8,
        ):
            accumulated += piece
            partial = _parse_streamed_lines(accumulated)
            yield json.dumps(
                {
                    "type": "chunk",
                    "raw": accumulated,
                    "status": partial["status"],
                    "detectedMistake": partial["detectedMistake"],
                    "instructionFeedback": partial["instructionFeedback"],
                }
            ) + "\n"

    parsed = _parse_streamed_lines(accumulated)
    verified_completed = bool(
        parsed["status"] == "COMPLETED"
        and parsed["confidence"] >= MIN_COMPLETION_CONFIDENCE
        and parsed["detectedMistake"] is None
        and (tel.handsDetectedCount > 0 or req.forceCheck)
    )

    final_status = (
        "COMPLETED"
        if verified_completed
        else "NEEDS_CORRECTION"
        if parsed["detectedMistake"] is not None or parsed["status"] == "NEEDS_CORRECTION"
        else "PENDING"
    )

    final_eval = {
        "stepCompleted": verified_completed,
        "status": final_status,
        "confidence": parsed["confidence"],
        "matchedCriteria": parsed["instructionFeedback"],
        "detectedMistake": parsed["detectedMistake"],
        "instructionFeedback": parsed["instructionFeedback"],
        "voicePrompt": parsed["voicePrompt"],
        "usedVlm": True,
        "provider": f"ollama:{ollama_status['model']}",
        "latencySeconds": round(time.perf_counter() - t0, 3),
    }
    yield json.dumps({"type": "result", "evaluation": final_eval}) + "\n"
