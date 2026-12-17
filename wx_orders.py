"""Preview stays in memory; explicit imports are idempotent, in chronological order."""

import base64
import hashlib
import json
import os
import re
import secrets
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict
from pathlib import Path

from linking import instruction
from voice_runtime import command as voice_command
from wx_match import orderlike

ROOT = Path(__file__).resolve().parent
cli_python = Path(os.environ.get("WECHAT_CLI_PYTHON") or "")
reader_lock = threading.Lock()
preview_lock = threading.Lock()
previews = OrderedDict()
# Store successful recognition only, never media bytes. Multiple tabs can request
# the same message while an overlapping sync poll is already resolving it.
results = OrderedDict()
media_lock = threading.Lock()
TTL = 1200
PAGE = 300


def setup(db):
    db.executescript("""
     CREATE TABLE IF NOT EXISTS wx_seen(k TEXT PRIMARY KEY,oid INTEGER NOT NULL);
     CREATE TABLE IF NOT EXISTS wx_routes(route TEXT PRIMARY KEY,oid INTEGER NOT NULL,last_rank TEXT);
    """)


def read(b):
    if not cli_python.is_absolute() or not cli_python.is_file():
        raise ValueError("默认关闭本机微信读取。仅在获授权后配置 WECHAT_CLI_PYTHON 绝对路径。")
    with reader_lock:
        try:
            r = subprocess.run(
                [cli_python, ROOT / "wx_reader.py"],
                input=json.dumps(b).encode(),
                capture_output=True,
                timeout=90,
                check=True,
            )
            data = json.loads(r.stdout)
        except (subprocess.SubprocessError, OSError, ValueError):
            raise ValueError(
                "读取微信超时或连接失败，请缩小范围并检查本机 wechat-cli"
            ) from None
    if data.get("error"):
        raise ValueError(data["error"])
    return data


def expire():
    with preview_lock:
        cutoff = time.monotonic() - TTL
        while previews and (
            next(iter(previews.values()))[0] < cutoff or len(previews) > 8000
        ):
            previews.popitem(last=False)
        while results and (
            next(iter(results.values()))[0] < cutoff or len(results) > 1500
        ):
            results.popitem(last=False)


def cleanup():
    while True:
        time.sleep(30)
        expire()


def cached(keys):
    expire()
    with preview_lock:
        if not keys or any(k not in previews for k in keys):
            raise ValueError("预览已过期，请重新读取")
        return [previews[k][1].copy() for k in dict.fromkeys(keys)]


def route_for(m):
    return hashlib.sha256(
        (m["cid"] + "|" + m["sender"] + "|" + m["at"][:10]).encode()
    ).hexdigest()


def scan(b, database):
    ids = b.get("chats", [])
    if (
        not isinstance(ids, list)
        or not ids
        or not all(isinstance(x, str) and re.fullmatch("[a-f0-9]{32}", x) for x in ids)
    ):
        raise ValueError("请先选择会话")
    start = int(b["start"])
    end = int(b["end"])
    if start < 0 or end < start:
        raise ValueError("请核对起止时间")
    before = b.get("before")
    if before:
        if not isinstance(before, list) or len(before) != 3:
            raise ValueError("请重新读取消息")
        before = [int(before[0]), int(before[1]), str(before[2])]
    mode = "all" if b.get("mode") == "all" else "orders"
    data = read(
        dict(
            op="scan",
            start=start,
            end=end,
            chats=ids,
            limit=PAGE + 1,
            mine=bool(b.get("mine")),
            mode=mode,
            before=before,
        )
    )
    rows = data["rows"]
    data["before"] = None
    if len(rows) > PAGE:
        del rows[PAGE:]
        stamp, seq, key = rows[-1]["rank"]
        data["before"] = [stamp, str(seq), key]
    expire()
    with database() as db, preview_lock:
        cutoff = time.monotonic()
        ret = []
        for m in rows:
            seen = db.execute(
                "SELECT oid FROM wx_seen WHERE k=?", (m["id"],)
            ).fetchone()
            key = secrets.token_urlsafe(20)
            if not seen:
                previews[key] = (cutoff, dict(m, mode=mode))
            ret.append(
                dict(
                    key=key,
                    ref=m["id"],
                    stream=route_for(m),
                    ts=m["rank"][0],
                    at=m["at"],
                    chat=m["chat"],
                    author=m["author"],
                    kind=m["kind"],
                    text=m["text"],
                    imported=seen[0] if seen else None,
                )
            )
        data["rows"] = ret
    return data


def transcribe(audio, recognize):
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "record.silk"
        f.write_bytes(base64.b64decode(audio, validate=True))
        out = Path(td) / "record.wav"
        code = """import pilk,sys,wave,pathlib
src,dst=sys.argv[1:];pcm=src+'.pcm'
pilk.decode(src,pcm,pcm_rate=24000)
with wave.open(dst,'wb') as w:
 w.setnchannels(1);w.setframerate(24000);w.setsampwidth(2)
 w.writeframes(pathlib.Path(pcm).read_bytes())"""
        subprocess.run(
            [
                *voice_command("pilk==0.2.4"),
                "-c",
                code,
                str(f),
                str(out),
            ],
            check=True,
            capture_output=True,
            timeout=35,
        )
        _, txt = recognize(out, "wav", out.read_bytes())
        return txt


def recognize_photo(a, recognize):
    raw = base64.b64decode(a["photo"], validate=True)
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "photo"
        f.write_bytes(raw)
        _, txt = recognize(f, a["ext"], raw)
        return txt


def recognize_message(m, recognize):
    # Only the server-side preview may choose a message, conversation or time.
    kind = m["kind"]
    a = read(
        dict(
            op=kind,
            chats=[m["cid"]],
            start=m["ts"],
            end=m["ts"],
            mode="all",
            mine=True,
            **{kind: m["id"]},
        )
    )
    if kind == "voice":
        if not a.get("audio"):
            return dict(status="waiting", note="等待电脑微信加载语音")
        txt, source = transcribe(a["audio"], recognize), "微信语音"
    else:
        if not a.get("photo"):
            return dict(
                status="waiting", note=a.get("reason") or "等待电脑微信加载图片"
            )
        txt, source = recognize_photo(a, recognize), a["source"]
    txt = txt.strip()
    if not txt:
        if source == "微信缩略图":
            return dict(status="waiting", note="缩略图看不清，等待电脑微信加载大图")
        return dict(status="empty", source=source, note="没有识别到文字")
    if len(txt) > 10000:
        return dict(status="error", note="识别结果超过一万字，请核对原消息")
    return dict(status="ready", source=source, text=txt, candidate=bool(orderlike(txt)))


def resolve(key, recognize):
    with media_lock:
        m = cached([key])[0]
        if m["kind"] not in ("image", "voice"):
            raise ValueError("仅处理微信图片和语音")
        with preview_lock:
            hit = results.get(m["id"])
        if hit:
            result = hit[1]
        else:
            try:
                result = recognize_message(m, recognize)
            except (OSError, ValueError, subprocess.SubprocessError):
                label = "语音转写" if m["kind"] == "voice" else "图片识别"
                result = dict(
                    status="error",
                    note=label + "暂时失败，请检查电脑微信和本机识别服务",
                )
            if result["status"] in ("ready", "empty"):
                with preview_lock:
                    results[m["id"]] = (time.monotonic(), result)
        # Never return the transcript of unrelated voice notes in orders mode.
        if (
            m["mode"] == "orders"
            and result["status"] == "ready"
            and not result["candidate"]
        ):
            result = dict(status="filtered", note="未发现订单内容")
        with preview_lock:
            if key not in previews:
                raise ValueError("预览已过期，请重新读取")
            previews[key][1].update(result)
        return result


def commit(b, database, load, create, ingest):
    entries = b.get("items", [])
    if not entries or len(entries) > 8000:
        raise ValueError("请先勾选待导入的消息")
    entries = {it["key"]: it.get("text") for it in entries}
    group = cached(list(entries))
    for item, edited in zip(group, entries.values(), strict=True):
        if item["kind"] != "text":
            if item.get("status") != "ready":
                raise ValueError("此消息还没有可用的识别结果")
            if edited is not None:
                item["corrected"] = edited.strip() != item["text"]
                item["text"] = edited.strip()
        if not item["text"].strip() or len(item["text"]) > 10000:
            raise ValueError("单条内容需为 1 到 10000 字，请核对消息内容")
    counts = {}
    skipped = 0
    states = {}
    latest = {}
    backfills = {}
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        for m in sorted(group, key=lambda x: x["rank"]):
            if db.execute("SELECT 1 FROM wx_seen WHERE k=?", (m["id"],)).fetchone():
                skipped += 1
                continue
            # A sender in one group, on one day, can only update their own open draft.
            route = route_for(m)
            if route not in states:
                old = db.execute(
                    "SELECT oid,last_rank FROM wx_routes WHERE route=?", (route,)
                ).fetchone()
                states[route] = load(db, old[0]) if old else None
                latest[route] = json.loads(old[1]) if old else []
            # Historical messages never rewind the current live order, even
            # when a single import straddles the cutoff in wx_routes.
            older = m["rank"] < latest[route]
            stream = backfills if older else states
            s = stream.get(route)
            note = bool(s and s["confirmed"] and instruction(m["text"], confirmed=True))
            if not s or (s["confirmed"] and not note) or len(s["messages"]) >= 120:
                title = m["chat"][:30] + (
                    " · " + m["author"][:16] if m["group"] else ""
                )
                s = stream[route] = create(db, title, wx_source=m["sender"])
            if not older:
                s["wx_route"] = route
            meta = dict(id=m["id"], at=m["at"], kind=m["kind"], group=m["group"])
            if m.get("source"):
                meta.update(source=m["source"], corrected=m.get("corrected", False))
            s = ingest(
                db,
                s,
                m["text"],
                author=m["author"],
                clock=m["at"][5:16],
                wechat=meta,
                delivery_note=note,
            )
            db.execute("INSERT INTO wx_seen VALUES (?,?)", (m["id"], s["id"]))
            if not older:
                db.execute(
                    "INSERT OR REPLACE INTO wx_routes VALUES (?,?,?)",
                    (route, s["id"], json.dumps(m["rank"])),
                )
                latest[route] = m["rank"]
            counts.setdefault(
                s["id"], {"id": s["id"], "customer": s["customer"], "n": 0}
            )["n"] += 1
    return dict(orders=list(counts.values()), skipped=skipped)


def handle(b, database, load, create, ingest, recognize):
    op = b["op"]
    if op == "sessions":
        return read({"op": op})
    if op == "scan":
        return scan(b, database)
    if op == "resolve":
        return resolve(b["key"], recognize)
    if op == "commit":
        return commit(b, database, load, create, ingest)
    raise ValueError("未知的微信读取操作")
