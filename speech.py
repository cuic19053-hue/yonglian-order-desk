"""Local MLX Whisper worker. No file is sent to an online ASR service."""

import json
import os
import subprocess
import sys
from pathlib import Path

import mlx_whisper
import numpy as np


def transcribe(source):
    root = (
        Path.home()
        / ".cache/huggingface/hub/models--mlx-community--whisper-medium/snapshots"
    )
    path = os.environ.get("ORDER_WHISPER_MODEL") or next(
        (str(p.parent) for p in root.glob("*/weights.npz")), None
    )
    if not path:
        raise RuntimeError("需要本机 Whisper 权重")
    # Limit the input to local audio. Do not silently truncate a long order.
    pcm = subprocess.check_output(
        [
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
            source,
            "-t",
            "91",
            "-ar",
            "16000",
            "-ac",
            "1",
            "-f",
            "f32le",
            "-",
        ],
        timeout=30,
    )
    audio = np.frombuffer(pcm, np.float32).copy()
    if not 3200 <= len(audio) <= 90 * 16000 or np.max(np.abs(audio)) < 0.002:
        raise ValueError("录音为空、过短或超过 90 秒")
    segments = mlx_whisper.transcribe(
        audio,
        path_or_hf_repo=path,
        language="zh",
        temperature=0.0,
        condition_on_previous_text=False,
        verbose=None,
    )["segments"]
    return "".join(
        s["text"] for s in segments if s.get("no_speech_prob", 0) < 0.8
    ).strip()


if __name__ == "__main__":
    print(json.dumps({"text": transcribe(sys.argv[1])}, ensure_ascii=False))
