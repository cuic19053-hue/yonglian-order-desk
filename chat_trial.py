"""Sandbox bridge to the sample CLI. A preview is ephemeral until explicitly imported."""

import json
import os
import secrets
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from pathlib import Path

from chat_cli import CASES

previews = OrderedDict()
cache_lock = threading.Lock()
recognition_lock = threading.Lock()
TTL = 1200


def preview(b):
    case = b.get("case")
    if case not in CASES:
        raise ValueError("请选择模拟会话")
    local = b.get("local") is True
    args = [
        sys.executable,
        "-X", "utf8",
        str(Path(__file__).with_name("chat_cli.py")),
        "--case",
        case,
    ]
    if local:
        args.append("--recognize")
    if local and not recognition_lock.acquire(blocking=False):
        raise ValueError("本机正在识别其他样例，请稍后重试")
    try:
        # The parent interpreter's -X utf8 is not inherited by a Windows child.
        result = subprocess.run(args, capture_output=True, check=True, timeout=300,
                                env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        report = json.loads(result.stdout)
    except (OSError, ValueError, subprocess.SubprocessError):
        raise ValueError("未能完成模拟会话分析，请重试或使用样例标注") from None
    finally:
        if local:
            recognition_lock.release()
    if any(m.get("error") for m in report["events"]):
        return report
    token = "trial-" + secrets.token_urlsafe(24)
    with cache_lock:
        previews[token] = (time.monotonic(), report)
        while len(previews) > 64:
            previews.popitem(last=False)
    return {**report, "token": token}


def commit(db, b, create, ingest, load):
    token = b.get("token", "")
    if not isinstance(token, str) or not token.startswith("trial-"):
        raise ValueError("请先读取会话")
    previous = db.execute("SELECT oid FROM examples WHERE token=?", (token,)).fetchone()
    if previous:
        return load(db, previous[0])
    with cache_lock:
        stamp, report = previews.get(token, (0, None))
    if not report or time.monotonic() - stamp > TTL:
        raise ValueError("预览已过期，请重新分析")
    s = create(db, report["chat"] + " · " + report["buyer"], demo=True, seed_demo=False)
    for m in report["events"]:
        if "mid" not in m:
            continue
        ingest(
            db,
            s,
            m["text"],
            kind=m["kind"],
            url=m.get("url", ""),
            digest=m.get("hash", ""),
            name=m.get("name", ""),
            author=m["author"],
            clock=m["time"],
            sample=True,
            sample_info={
                "case": report["case"],
                "source": m["source"],
                "seconds": m.get("seconds"),
            },
        )
    if s["rows"] != report["rows"] or s["pending"] != report["pending"]:
        raise ValueError("草稿与预览不一致，请重新分析")
    db.execute("INSERT INTO examples VALUES(?,?)", (token, s["id"]))
    return s
