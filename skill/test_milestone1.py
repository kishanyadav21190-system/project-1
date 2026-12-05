r"""Milestone 1 Verification Script:
1. Checks Ollama + qwen3-vl:2b health
2. Uses a provided video path OR generates a synthetic 3-step workbench demo MP4 via OpenCV
3. Runs OpenCV + FFmpeg keyframe extraction (frame_extractor.py)
4. Runs local Qwen3-VL 2B structured workflow generation (workflow_generator.py)
5. Prints & validates the generated structured workflow JSON

Usage:
    .\.venv\Scripts\python.exe test_milestone1.py [optional_video_path]
"""

from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile

import cv2
import numpy as np

import frame_extractor
import local_vlm
import workflow_generator


def create_sample_demo_video(output_path: Path) -> Path:
    """Create a clear 12-second 3-step visual assembly demonstration MP4."""
    width, height, fps = 640, 360, 10
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(output_path), fourcc, fps, (width, height))
    if not writer.isOpened():
        raise RuntimeError("Could not open OpenCV VideoWriter for sample video.")

    total_frames = 12 * fps
    for idx in range(total_frames):
        sec = idx / fps
        frame = np.full((height, width, 3), (32, 34, 40), dtype=np.uint8)

        # Workbench surface
        cv2.rectangle(frame, (40, 40), (600, 320), (55, 58, 68), 2)
        cv2.putText(
            frame,
            f"BENCH DEMO  t={sec:04.1f}s",
            (55, 72),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.65,
            (220, 220, 230),
            2,
        )

        if sec < 4.0:
            # Step 1: Place blue panel onto gray fixture
            cv2.rectangle(frame, (180, 140), (460, 280), (110, 110, 120), -1)
            cv2.putText(frame, "FIXTURE", (275, 298), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (230, 230, 230), 1)
            panel_y = int(95 + min(1.0, sec / 2.5) * 55)
            cv2.rectangle(frame, (205, panel_y), (435, panel_y + 110), (210, 130, 60), -1)
            cv2.putText(frame, "PANEL", (285, panel_y + 62), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
            cv2.putText(frame, "Place panel onto fixture", (55, 345), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (120, 220, 160), 2)
        elif sec < 8.0:
            # Step 2: Insert four fasteners
            cv2.rectangle(frame, (180, 140), (460, 280), (110, 110, 120), -1)
            cv2.rectangle(frame, (205, 150), (435, 260), (210, 130, 60), -1)
            for cx, cy in [(225, 170), (415, 170), (225, 240), (415, 240)]:
                cv2.circle(frame, (cx, cy), 9, (220, 220, 240), -1)
            cv2.putText(frame, "M4 FASTENERS", (255, 212), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
            cv2.putText(frame, "Insert 4 M4 fasteners by hand", (55, 345), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (120, 220, 160), 2)
        else:
            # Step 3: Tighten with red torque wrench + green check
            cv2.rectangle(frame, (180, 140), (460, 280), (110, 110, 120), -1)
            cv2.rectangle(frame, (205, 150), (435, 260), (210, 130, 60), -1)
            for cx, cy in [(225, 170), (415, 170), (225, 240), (415, 240)]:
                cv2.circle(frame, (cx, cy), 9, (80, 220, 120), -1)
            # Torque wrench graphic
            cv2.rectangle(frame, (395, 120), (545, 150), (60, 60, 235), -1)
            cv2.putText(frame, "TORQUE WRENCH 1.5 Nm", (360, 110), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (140, 180, 255), 2)
            cv2.putText(frame, "Tighten fasteners to 1.5 Nm", (55, 345), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (120, 220, 160), 2)

        writer.write(frame)

    writer.release()
    return output_path


def main() -> None:
    health = local_vlm.ensure_ollama_running()
    print("=== 1. Ollama & Local VLM Health ===")
    print(json.dumps(health, indent=2))
    if not health.get("running") or not health.get("modelInstalled"):
        print("\nERROR: Ollama or qwen3-vl:2b is not ready. Run `ollama pull qwen3-vl:2b` and ensure `ollama serve` is running.")
        sys.exit(1)

    with tempfile.TemporaryDirectory(prefix="skilltwin_m1_test_") as tmp:
        if len(sys.argv) > 1:
            video_path = Path(sys.argv[1]).expanduser().resolve()
            title = video_path.stem.replace("_", " ").title()
        else:
            video_path = create_sample_demo_video(Path(tmp) / "sample_panel_demo.mp4")
            title = "Panel Assembly Bench Demo"

        print(f"\n=== 2. Extracting Keyframes from: {video_path} ===")
        extraction = frame_extractor.extract_keyframes(
            video_path,
            video_id="milestone1_test",
            max_frames=6,
        )
        print(
            f"Duration: {extraction.duration_seconds}s | Resolution: {extraction.width}x{extraction.height} | "
            f"Extracted {len(extraction.frames)} keyframes:"
        )
        for f in extraction.frames:
            print(f"  - #{f.index} @ {f.timestamp_label} ({f.timestamp}s) [{f.reason}, motion={f.motion_score}] -> {f.image_path.name}")

        print("\n=== 3. Generating Structured Workflow with Local Qwen3-VL 2B ===")
        workflow = workflow_generator.generate_structured_workflow(
            video_id="milestone1_test",
            local_video_path=video_path,
            title=title,
            description="Benchmarking Milestone 1 local-first structured workflow extraction.",
            max_frames=3,
            provider_override="local",
        )

        print(json.dumps(
            {
                "workflowVersion": workflow["workflowVersion"],
                "provider": workflow["provider"],
                "duration": workflow["duration"],
                "extractedFramesCount": workflow["extractedFramesCount"],
                "summary": workflow["summary"],
                "tools": workflow["tools"],
                "steps": workflow["steps"],
                "suggestedQuestions": workflow["suggestedQuestions"],
            },
            indent=2,
        ))
        assert len(workflow["steps"]) >= 2, "Expected at least 2 workflow steps"
        assert workflow["provider"].startswith("ollama:"), "Expected local Ollama provider"
        print("\nMILESTONE_1_TEST_PASSED")


if __name__ == "__main__":
    main()
