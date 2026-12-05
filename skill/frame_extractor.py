"""Milestone 1: Keyframe & motion extraction using OpenCV + FFmpeg.

Samples frames efficiently on CPU without decoding unnecessary frames, detects
meaningful visual/action changes, enforces min/max time gaps, and resizes
keyframes to <= 512px JPEG for fast local Qwen3-VL 2B inference.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import shutil
import subprocess
import re
from typing import Literal

import cv2
import numpy as np

import audio
import config


FrameReason = Literal["start", "scene_change", "interval", "end"]


@dataclass
class ExtractedFrame:
    index: int
    timestamp: float
    timestamp_label: str
    image_path: Path
    motion_score: float
    reason: FrameReason


@dataclass
class FrameExtractionResult:
    video_path: Path
    duration_seconds: float
    fps: float
    width: int
    height: int
    frames: list[ExtractedFrame]


def _probe_duration_ffmpeg(video_path: Path) -> float:
    ffmpeg_exe = audio.get_ffmpeg_path()
    proc = subprocess.run(
        [ffmpeg_exe, "-i", str(video_path)],
        capture_output=True,
        text=True,
    )
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
    if not match:
        return 0.0
    hours, minutes, secs = match.groups()
    return round(int(hours) * 3600 + int(minutes) * 60 + float(secs), 2)


def _resize_frame(frame: np.ndarray, max_dim: int) -> np.ndarray:
    h, w = frame.shape[:2]
    longest = max(h, w)
    if longest <= max_dim or longest == 0:
        return frame
    scale = max_dim / float(longest)
    new_w = max(2, int(round(w * scale)))
    new_h = max(2, int(round(h * scale)))
    return cv2.resize(frame, (new_w, new_h), interpolation=cv2.INTER_AREA)


def _to_tiny_gray(frame: np.ndarray) -> np.ndarray:
    small = cv2.resize(frame, (160, 90), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    return cv2.GaussianBlur(gray, (5, 5), 0)


def _transcode_for_opencv(video_path: Path, temp_mp4: Path) -> Path:
    ffmpeg_exe = audio.get_ffmpeg_path()
    result = subprocess.run(
        [
            ffmpeg_exe,
            "-y",
            "-i",
            str(video_path),
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(temp_mp4),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 or not temp_mp4.exists():
        raise RuntimeError(f"FFmpeg could not decode video: {result.stderr[-300:]}")
    return temp_mp4


def extract_keyframes(
    video_path: Path,
    video_id: str,
    *,
    max_frames: int = 10,
    max_dim: int = config.FRAME_MAX_DIM,
    sample_step_seconds: float = 0.5,
    min_gap_seconds: float = 2.0,
    max_gap_seconds: float = 5.0,
    scene_threshold: float = 0.02,
) -> FrameExtractionResult:
    """Extract representative keyframes from a local video file."""
    resolved = video_path.expanduser().resolve()
    if not resolved.exists() or not resolved.is_file():
        raise FileNotFoundError(f"Video file not found: {resolved}")

    frame_dir = config.FRAMES_DIR / video_id
    if frame_dir.exists():
        shutil.rmtree(frame_dir)
    frame_dir.mkdir(parents=True, exist_ok=True)

    cap = cv2.VideoCapture(str(resolved))
    transcoded_path: Path | None = None
    if not cap.isOpened():
        cap.release()
        transcoded_path = frame_dir / "_normalized.mp4"
        _transcode_for_opencv(resolved, transcoded_path)
        cap = cv2.VideoCapture(str(transcoded_path))

    if not cap.isOpened():
        raise RuntimeError(f"OpenCV could not open video: {resolved}")

    try:
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        if fps <= 0 or fps > 240:
            fps = 30.0
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)

        ffmpeg_duration = _probe_duration_ffmpeg(resolved)
        estimated_duration = (
            round(total_frames / fps, 2) if total_frames > 0 else ffmpeg_duration
        )
        duration = max(ffmpeg_duration, estimated_duration)

        stride = max(1, int(round(fps * sample_step_seconds)))
        candidates: list[tuple[float, np.ndarray, float, FrameReason]] = []

        prev_gray: np.ndarray | None = None
        last_selected_ts = -999.0
        last_valid_frame: tuple[float, np.ndarray] | None = None
        frame_idx = 0

        while True:
            grabbed = cap.grab()
            if not grabbed:
                break

            if frame_idx % stride == 0:
                ok, frame = cap.retrieve()
                if ok and frame is not None:
                    pos_msec = float(cap.get(cv2.CAP_PROP_POS_MSEC) or 0.0)
                    ts = round(pos_msec / 1000.0, 2) if pos_msec > 0 else round(frame_idx / fps, 2)
                    last_valid_frame = (ts, frame)

                    tiny_gray = _to_tiny_gray(frame)
                    if prev_gray is None:
                        candidates.append((ts, frame.copy(), 1.0, "start"))
                        prev_gray = tiny_gray
                        last_selected_ts = ts
                    else:
                        diff = cv2.absdiff(tiny_gray, prev_gray)
                        motion_score = round(float(np.mean(diff)) / 255.0, 4)
                        gap = ts - last_selected_ts

                        if gap >= min_gap_seconds and motion_score >= scene_threshold:
                            candidates.append((ts, frame.copy(), motion_score, "scene_change"))
                            prev_gray = tiny_gray
                            last_selected_ts = ts
                        elif gap >= max_gap_seconds:
                            candidates.append((ts, frame.copy(), motion_score, "interval"))
                            prev_gray = tiny_gray
                            last_selected_ts = ts

            frame_idx += 1

        if last_valid_frame is not None:
            end_ts, end_frame = last_valid_frame
            if duration <= 0:
                duration = end_ts
            if not candidates or (end_ts - candidates[-1][0] >= 1.5):
                candidates.append((end_ts, end_frame.copy(), 0.0, "end"))

        if len(candidates) > max_frames:
            # Always keep first & last frame, evenly subsample the middle
            indices = [0]
            if max_frames > 2:
                step = (len(candidates) - 2) / float(max_frames - 1)
                for i in range(1, max_frames - 1):
                    idx = min(len(candidates) - 2, max(1, int(round(i * step))))
                    if idx not in indices:
                        indices.append(idx)
            if (len(candidates) - 1) not in indices:
                indices.append(len(candidates) - 1)
            candidates = [candidates[i] for i in sorted(indices)]

        extracted: list[ExtractedFrame] = []
        for idx, (ts, frame, motion_score, reason) in enumerate(candidates, start=1):
            resized = _resize_frame(frame, max_dim=max_dim)
            out_path = frame_dir / f"keyframe_{idx:03d}.jpg"
            cv2.imwrite(str(out_path), resized, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
            extracted.append(
                ExtractedFrame(
                    index=idx,
                    timestamp=ts,
                    timestamp_label=config.format_timestamp(ts),
                    image_path=out_path,
                    motion_score=motion_score,
                    reason=reason,
                )
            )

        return FrameExtractionResult(
            video_path=resolved,
            duration_seconds=round(duration, 2),
            fps=round(fps, 2),
            width=width,
            height=height,
            frames=extracted,
        )
    finally:
        cap.release()
        if transcoded_path and transcoded_path.exists():
            transcoded_path.unlink(missing_ok=True)
