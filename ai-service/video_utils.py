"""Small, dependency-free helpers for sampled video timestamps and frames."""

import math
from typing import Any, Iterator, Tuple


def sample_rate_frames(fps: float, interval_seconds: float) -> int:
    if not math.isfinite(fps) or fps <= 0:
        fps = 30.0
    if not math.isfinite(interval_seconds) or not 0.1 <= interval_seconds <= 30:
        raise ValueError("Sample interval must be between 0.1 and 30 seconds.")
    return max(1, round(fps * interval_seconds))


def format_video_timestamp(frame_number: int, fps: float) -> str:
    safe_fps = fps if math.isfinite(fps) and fps > 0 else 30.0
    milliseconds = max(0, round(frame_number / safe_fps * 1000))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, millis = divmod(remainder, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{millis:03d}"


def iter_sampled_frames(capture: Any, fps: float, interval_seconds: float) -> Iterator[Tuple[int, Any]]:
    sample_rate = sample_rate_frames(fps, interval_seconds)
    frame_number = 0
    while capture.isOpened():
        read_ok, frame = capture.read()
        if not read_ok:
            break
        if frame_number % sample_rate == 0:
            yield frame_number, frame
        frame_number += 1
