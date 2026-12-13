"""Launch the local voice worker even after a uv cache cleanup."""

from pathlib import Path


def command(package):
    exe = Path(__file__).resolve().parent / ".local/voice/bin/python"
    if exe.is_file():
        return [str(exe)]
    return [
        "uv",
        "run",
        "--offline",
        "--no-project",
        "--python",
        "3.12",
        "--with",
        package,
        "python",
    ]
