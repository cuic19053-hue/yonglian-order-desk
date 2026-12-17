import csv
import hashlib
import io
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import subprocess
import tempfile
import threading
from contextlib import contextmanager
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import fulfillment as flow
import linking
import transfers
import wx_orders
from engine import CATALOG, ITEMS, apply, explain, get_row, mutate
from voice_runtime import command as voice_command

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = Path(os.environ.get("ORDER_DATA", ROOT / ".local"))
SANDBOX = False
LOCK = threading.Lock()


def dump(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


@contextmanager
def database():
    con = sqlite3.connect(DATA / "orders.db", timeout=8)
    try:
        with con:
            yield con
    finally:
        con.close()


def init():
    DATA.mkdir(parents=True, exist_ok=True)
    with database() as db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY, customer TEXT, demo INTEGER, state TEXT);
        CREATE TABLE IF NOT EXISTS history(oid INTEGER,version INTEGER,at TEXT,event TEXT,changes TEXT,state TEXT,PRIMARY KEY(oid,version));
        CREATE TABLE IF NOT EXISTS attachments(token TEXT PRIMARY KEY,oid INTEGER,ext TEXT,body BLOB);
        """)
        wx_orders.setup(db)
        db.execute(
            "CREATE TABLE IF NOT EXISTS examples(token TEXT PRIMARY KEY, oid INTEGER)"
        )
        flow.setup(db)
        if SANDBOX:
            import shift_review
            shift_review.setup(db)
        if not db.execute("SELECT 1 FROM orders").fetchone():
            create(db, "永联学校食堂", True)


def load(db, id):
    row = db.execute("SELECT state FROM orders WHERE id=?", (id,)).fetchone()
    if not row:
        raise ValueError("找不到这张单")
    s = json.loads(row[0])
    # Older orders predate the stable warehouse line key.
    for i, r in enumerate(s["rows"], 1):
        r.setdefault("line", str(i))
    s.setdefault("line_seq", len(s["rows"]))
    return s


def save(db, s, event, changes):
    s["version"] += 1
    s["updated"] = now()
    v = dump(s)
    db.execute("UPDATE orders SET state=? WHERE id=?", (v, s["id"]))
    db.execute(
        "INSERT INTO history VALUES(?,?,?,?,?,?)",
        (s["id"], s["version"], s["updated"], event, dump(changes), v),
    )
    return s


def ingest(
    db,
    s,
    text,
    kind="text",
    url="",
    digest="",
    name="",
    author="",
    clock="",
    sample=False,
    wechat=None,
    manual=False,
    sample_info=None,
    delivery_note=False,
    simulation=False,
    event_id="",
):
    intent = linking.instruction(text, confirmed=s["confirmed"])
    if simulation:
        intent = linking.simulation_intent(s, text, intent)
    if s["confirmed"] and not (delivery_note and intent):
        raise ValueError("请先重新打开草稿")
    if not text.strip() or len(text) > 10000:
        raise ValueError("请提供 1 至 10000 个字符的有效内容")
    if len(s["messages"]) >= 120:
        raise ValueError("一单最多 120 条消息，请另建订单")
    m = dict(
        id=len(s["messages"]) + 1,
        kind=kind,
        text=text.strip(),
        url=url,
        hash=digest,
        name=name,
        author=author or "采购员",
        time=clock or now()[11:16],
        sample=sample,
        manual=manual,
    )
    if event_id:
        m["event_id"] = event_id
    if sample_info:
        m["sample_info"] = sample_info
    if wechat:
        m["wechat"] = wechat
    if intent and intent["kind"] == "cancel":
        m["intent"] = intent
        m["changes"] = linking.request_cancel(s, m, intent)
        if simulation and intent.get("manual"):
            # Leave past deliveries for after-sales review. Freeze open work only.
            line = intent.get("line")
            if not line:
                intent["review"] = True
            elif any(t["line"] == line and t["signed"] < r["qty"]
                     for r, t in zip(s["rows"], s["plan"]["lines"])):
                intent.update(review=True, target=line)
    elif intent:
        m["intent"] = intent
        m["changes"] = [intent.get("reason") or linking.bind(s, intent)]
        if intent["kind"] != "progress" and not intent.get("line") and s["confirmed"]:
            intent["manual"] = True
            if simulation:
                intent["review"] = True
        if (intent["kind"] != "progress" and not intent.get("line")) and not s[
            "confirmed"
        ]:
            s["seq"] += 1
            s["pending"].append(
                dict(
                    id=s["seq"],
                    mid=m["id"],
                    reason=m["changes"][0],
                    raw=m["text"],
                    choices=[],
                    qty=None,
                    unit="",
                    mode="delivery",
                    target="",
                )
            )
    else:
        # Further free-form edits must not silently retain an obsolete SKU or conversion.
        if not s["confirmed"] and "message_rows" in s:
            s["rows"] = s.pop("message_rows")
        apply(s, m)
    # Rank alternatives by confirmed purchases for this customer only.
    if not s["demo"]:
        from collections import Counter

        counts = Counter(
            n
            for (n,) in db.execute(
                """SELECT json_extract(item.value,'$.name')
          FROM orders AS o, json_each(o.state,'$.rows') AS item
          WHERE customer=? AND o.id<>? AND demo=0 AND json_extract(o.state,'$.confirmed')=1
          AND COALESCE(json_extract(o.state,'$.wx_source'),'')=?""",
                (s["customer"], s["id"], s.get("wx_source", "")),
            )
        )
        for issue in s["pending"]:
            if issue["mid"] == m["id"] and len(issue["choices"]) > 1:
                issue["choices"].sort(key=lambda n: -counts[n])
                issue["common"] = [n for n in issue["choices"] if counts[n]]
    s["messages"].append(m)
    return save(
        db,
        s,
        {
            "text": "收到文字",
            "image": "人工抄录图片" if manual else "识别图片",
            "voice": "人工转写语音" if manual else "转写语音",
            "file": "导入记录",
        }[kind],
        m["changes"],
    )


def create(db, customer, demo=False, wx_source="", *, seed_demo=True):
    customer = customer.strip()
    if not 1 <= len(customer) <= 50:
        raise ValueError("请填写客户或群名")
    oid = db.execute(
        "INSERT INTO orders(customer,demo) VALUES(?,?)", (customer, int(demo))
    ).lastrowid
    s = dict(
        id=oid,
        customer=customer,
        demo=demo,
        version=0,
        created=now(),
        updated=now(),
        confirmed=False,
        seq=0,
        rows=[],
        pending=[],
        messages=[],
    )
    if wx_source:
        s["wx_source"] = wx_source
    save(db, s, "新建接单", [customer])
    if demo and seed_demo:
        # Previously recognized receipts avoid cold model startup in the guided case.
        for kind, content, file, t in [
            (
                "image",
                "食堂采购单\n西红柿 20斤\n鸡蛋 2板\n青菜 8斤",
                "list.png",
                "08:31",
            ),
            ("voice", "西红柿改成12斤，另外加5斤土豆", "change.wav", "08:32"),
            ("text", "面条 2 包，明早一起送", "", "08:33"),
        ]:
            ingest(
                db,
                s,
                content,
                kind,
                "/" + file if file else "",
                hashlib.sha256((STATIC / file).read_bytes()).hexdigest()
                if file
                else "",
                file,
                "陈师傅",
                t,
                True,
            )
    return s


def change(db, s, b):
    if b["action"] == "resolve_link" and SANDBOX and s["demo"] and not s.get("external"):
        return save(db, s, *linking.resolve(s, b, db))
    if b["action"] == "acknowledge":
        return save(db, s, *linking.acknowledge(s, b))
    if s.get("plan"):
        raise ValueError("订单已进入配送，请先核对出入库记录")
    if s.get("external"):
        raise ValueError("请从调货配送重新映射平台订单")
    op = b["action"]
    if op == "reopen":
        if not s["confirmed"]:
            raise ValueError("已经在复核中")
        if "message_rows" in s:
            s["rows"] = s.pop("message_rows")
        s["confirmed"] = False
        return save(db, s, "重新复核", ["保留原确认版本"])
    if s["confirmed"]:
        raise ValueError("请先重新打开草稿")
    if op == "message":
        return ingest(db, s, b["text"])
    if op == "confirm":
        if not s["rows"] or s["pending"]:
            raise ValueError("请先逐条核对所有疑问，订单内容不能为空")
        mismatch = [
            f"{r['name']}按{r['unit']}登记，档案为{ITEMS[r['name']]['unit']}"
            for r in s["rows"]
            if r["name"] in ITEMS and ITEMS[r["name"]]["unit"] != r["unit"]
        ]
        if mismatch and b.get("accept_units") is not True:
            raise ValueError("请先核对单位差异或人工修正")
        s["confirmed"] = True
        s["confirmed_at"] = now()
        return save(
            db, s, "人工确认", [f"已核对 {len(s['rows'])} 项，允许导出", *mismatch]
        )
    if op == "undo":
        if s["version"] <= 1:
            raise ValueError("已是首个版本")
        previous = db.execute(
            "SELECT state FROM history WHERE oid=? AND version=?",
            (s["id"], s["version"] - 1),
        ).fetchone()
        state = json.loads(previous[0])
        for m in s["messages"][len(state["messages"]) :]:
            if m.get("wechat"):
                db.execute(
                    "DELETE FROM wx_seen WHERE k=? AND oid=?",
                    (m["wechat"]["id"], s["id"]),
                )
        state["version"] = s["version"]
        state["line_seq"] = max(state.get("line_seq", 0), s.get("line_seq", 0))
        for i, r in enumerate(state["rows"], 1):
            r.setdefault("line", str(i))
        return save(db, state, "恢复上个版本", [f"已返回 V{s['version'] - 1} 的内容"])
    if op not in ("review", "edit", "skip"):
        raise ValueError("不支持的操作")
    if op != "skip" and "message_rows" in s:
        s["rows"] = s.pop("message_rows")
    issue = None
    mid = 0
    if op != "edit":
        issue = next((p for p in s["pending"] if p["id"] == b["pid"]), None)
        if not issue:
            raise ValueError("此项已处理")
        mid = issue["mid"]
        if issue["mode"] == "delivery" and op != "skip":
            raise ValueError("先送要求不能改写订量，请核实后单独录入首批要求")
        s["pending"].remove(issue)
    if op == "skip":
        if issue.get("mode") == "delivery":
            s.setdefault("link_reviews", {})[str(mid)] = "接单台核实，保留原订量"
        return save(db, s, "人工忽略", [issue["reason"] + " · " + issue["raw"][:90]])
    mode = b["mode"]
    target = b.get("target", "").strip()
    if mode in ["replace", "remove"] and not target:
        raise ValueError("请选择原商品")
    if target and op == "edit":
        row = get_row(s, target)
        if not row:
            raise ValueError("原行不存在")
        mid = row["mid"]
    if mode == "remove":
        row = get_row(s, target)
        if not row:
            raise ValueError("请选择待取消的原商品")
        name = target
        qty = row["qty"]
        unit = row["unit"]
    else:
        name = b["name"].strip()
        unit = b["unit"].strip()
        qty = flow.amount(b.get("qty"))
    if mode == "set" and get_row(s, name) and not b.get("overwrite"):
        raise ValueError("已有同名商品，请选择改量或追加")
    changes = [
        mutate(
            s,
            name,
            qty,
            unit,
            mid,
            mode,
            target if mode in ("remove", "replace") else "",
        )
    ]
    if issue:
        changes.insert(0, issue["reason"] + " · " + issue["raw"][:80])
    return save(db, s, "人工复核" if issue else "人工编辑", changes)


def read_rows(boxes):
    lines = []
    for box in sorted(boxes, key=lambda v: v["y"]):
        if (
            not lines
            or abs(lines[-1][0]["y"] - box["y"])
            > max(lines[-1][0]["h"], box["h"]) * 0.55
        ):
            lines.append([])
        lines[-1].append(box)
    return "\n".join(
        " ".join(i["text"] for i in sorted(line, key=lambda r: r["x"]))
        for line in lines
    )


def recognize(file, ext, raw):
    if ext in ["txt", "csv", "log"]:
        for enc in ["utf-8-sig", "gb18030"]:
            try:
                t = raw.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        else:
            raise ValueError("请使用 UTF-8 文本文件")
        if ext == "csv":
            rr = list(csv.reader(io.StringIO(t)))
            if rr and any(
                v in ["商品", "商品名称", "品名", "数量", "消息", "内容"] for v in rr[0]
            ):
                rr = rr[1:]
            t = "\n".join(" ".join(r) for r in rr)
        return "file", t
    with LOCK:
        if ext in ["jpg", "jpeg", "png", "webp", "heic", "bmp", "tiff"]:
            exe = ROOT / ".local/ocr"
            if (
                not exe.exists()
                or exe.stat().st_mtime < (ROOT / "ocr.swift").stat().st_mtime
            ):
                exe.parent.mkdir(exist_ok=True)
                subprocess.run(
                    ["swiftc", str(ROOT / "ocr.swift"), "-o", str(exe)],
                    check=True,
                    capture_output=True,
                    timeout=100,
                )
            result = subprocess.check_output(
                [exe, file], timeout=50, stderr=subprocess.PIPE
            )
            return "image", read_rows(json.loads(result))
        if ext in [
            "m4a",
            "aac",
            "wav",
            "mp3",
            "webm",
            "ogg",
            "mp4",
            "flac",
            "aiff",
            "caf",
        ]:
            result = subprocess.run(
                [
                    *voice_command("mlx-whisper==0.4.3"),
                    str(ROOT / "speech.py"),
                    str(file),
                ],
                check=False,
                env=dict(os.environ, HF_HUB_OFFLINE="1"),
                capture_output=True,
                timeout=120,
            )
            if result.returncode:
                if "90 秒" in result.stderr.decode(errors="replace"):
                    raise ValueError("请上传有声且不超过 90 秒的录音")
                raise ValueError(
                    "语音未能转写，请检查格式和本机 Whisper 环境，或粘贴文字"
                )
            return "voice", json.loads(result.stdout.decode().strip().splitlines()[-1])[
                "text"
            ]
    raise ValueError("暂不支持此格式，可上传采购照片、音频、TXT 或 CSV")


export = flow.export


class API(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(
        self, raw, mime="application/json; charset=utf-8", status=200, filename=""
    ):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; frame-ancestors 'none'",
        )
        if filename:
            self.send_header(
                "Content-Disposition", f'attachment; filename="{filename}"'
            )
        self.end_headers()
        self.wfile.write(raw)

    def respond(self, o, status=200):
        self.send(dump(o).encode(), status=status)

    def dispatch(self, post=False):
        host = self.headers.get("Host", "")
        if host not in (
            f"localhost:{self.server.server_port}",
            f"127.0.0.1:{self.server.server_port}",
        ):
            return self.send_error(403)
        if post and (
            self.headers.get("X-Order-Desk") != "local"
            or self.headers.get("Origin", "http://" + host) != "http://" + host
        ):
            return self.send_error(403)
        url = urlsplit(self.path)
        path = url.path
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        if not post and not path.startswith("/api/"):
            p = STATIC / (path[1:] or "index.html")
            if p.parent != STATIC or not p.is_file():
                return self.send_error(404)
            return self.send(
                p.read_bytes(),
                mimetypes.guess_type(str(p))[0] or "application/octet-stream",
            )
        if post:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 15 * 1024 * 1024:
                raise ValueError("单个文件限 15 MB，不能是空文件")
            raw = self.rfile.read(size)
            if path == "/api/wechat":
                if SANDBOX:
                    raise ValueError("独立演示已禁用真实会话，请用样例或手动录入")
                return self.respond(
                    wx_orders.handle(
                        json.loads(raw), database, load, create, ingest, recognize
                    )
                )
            if path == "/api/upload":
                name = Path(q["name"]).name[:140]
                ext = Path(name).suffix[1:].lower()
                if not re.fullmatch("[a-z0-9]{2,5}", ext):
                    raise ValueError("缺少文件扩展名")
                with tempfile.TemporaryDirectory() as d:
                    tmp = Path(d) / ("in." + ext)
                    tmp.write_bytes(raw)
                    manual = self.headers.get("X-Transcript")
                    if manual:
                        from urllib.parse import unquote

                        txt = unquote(manual)
                        if ext in ("png", "jpg", "jpeg", "heic", "webp"):
                            kind = "image"
                        elif ext in (
                            "m4a",
                            "aac",
                            "wav",
                            "mp3",
                            "webm",
                            "ogg",
                            "mp4",
                            "flac",
                            "aiff",
                            "caf",
                        ):
                            kind = "voice"
                        else:
                            raise ValueError("仅支持图片或语音人工抄录")
                    else:
                        kind, txt = recognize(tmp, ext, raw)
                if not txt.strip():
                    raise ValueError("没有识别到内容，请换一份清晰的原件或手动输入")
                b = q
            else:
                b = json.loads(raw)
        if post and path.startswith("/api/trial/"):
            if not SANDBOX:
                raise ValueError("模拟会话仅在独立模拟库开放")
            import chat_trial

            if path == "/api/trial/analyze":
                return self.respond(chat_trial.preview(b))
        with database() as db:
            if path == "/api/link/shift":
                if not SANDBOX:
                    raise ValueError("回单交班仅限独立模拟库")
                import shift_review
                data = b if post else q
                if post and data.get("action") not in ("preview", "save"):
                    raise ValueError("请指定试算或交班")
                saving = post and data["action"] == "save"
                if not saving:
                    db.execute("PRAGMA query_only=ON")
                db.execute("BEGIN IMMEDIATE" if saving else "BEGIN")
                if not post and "id" not in q:
                    return self.respond(shift_review.directory(db))
                if not post and data.get("action", "read") not in ("read", "stamp"):
                    raise ValueError("请使用只读查询")
                state = load(db, int(data["id"]))
                result = shift_review.handle(db, state, data, now())
                if saving:
                    db.commit()
                return self.respond(result)
            if post and path == "/api/link/receipt":
                if not SANDBOX:
                    raise ValueError("跨车试算仅限独立模拟库")
                import receipt_check

                db.execute("PRAGMA query_only=ON")
                s = load(db, int(b["id"]))
                if s["version"] != b["version"]:
                    return self.respond({"error": f"原单已更新至 V{s['version']}，请重新核对"}, 409)
                return self.respond(receipt_check.preview(s, b))
            if post:
                db.execute("BEGIN IMMEDIATE")
                if path == "/api/trial/import" and SANDBOX:
                    data = chat_trial.commit(db, b, create, ingest, load)
                elif path == "/api/pair" and SANDBOX:
                    from demo import new_pair

                    data = new_pair(db, b)
                elif path == "/api/example" and SANDBOX:
                    from demo import new_case

                    data = new_case(db, b)
                elif path == "/api/receipt-example" and SANDBOX:
                    from demo import receipt_example

                    data = receipt_example(db, b)
                elif path == "/api/transfer":
                    data = transfers.apply(db, b, load, save)
                elif path == "/api/match":
                    data = flow.preview(db, b)
                elif path == "/api/school":
                    data = flow.school(db, b, create, save, now)
                elif path == "/api/goods":
                    data = flow.save_goods(db, b)
                elif path == "/api/create":
                    demo = b.get("demo", False)
                    data = create(db, "永联学校食堂" if demo else b["customer"], demo)
                else:
                    s = load(db, int(b["id"]))
                    simulated = (path == "/api/link/message" and SANDBOX
                                 and s["demo"] and not s.get("external"))
                    event_id = flow.label(b.get("event_id"), 80, True) if simulated else ""
                    if event_id:
                        previous = next((m for m in s["messages"]
                                         if m.get("event_id") == event_id), None)
                        if previous:
                            if previous["text"] != b["text"].strip():
                                raise ValueError("同一消息编号内容不一致，请核对原话")
                            return self.respond(s)
                    if s["version"] != int(b["version"]):
                        return self.respond(
                            {"error": "另一页面已更新此订单，请刷新后重试"}, 409
                        )
                    if simulated:
                        data = ingest(
                            db,
                            s,
                            b["text"],
                            author=s["messages"][-1]["author"]
                            if s["messages"]
                            else "模拟客户",
                            sample=True,
                            delivery_note=True,
                            simulation=True,
                            event_id=event_id,
                        )
                    elif path == "/api/upload":
                        token = secrets.token_hex(16)
                        db.execute(
                            "INSERT INTO attachments VALUES(?,?,?,?)",
                            (token, s["id"], ext, raw),
                        )
                        data = ingest(
                            db,
                            s,
                            txt,
                            kind,
                            "/api/file?key=" + token,
                            hashlib.sha256(raw).hexdigest(),
                            name,
                            manual=bool(manual),
                        )
                    elif path == "/api/remap":
                        event, changes = flow.remap_chat(db, s, b)
                        s["confirmed_at"] = now()
                        data = save(db, s, event, changes)
                    elif path == "/api/dispatch":
                        if b["op"] == "approve" and SANDBOX and s["demo"]:
                            picks = {t["line"]: t["picked"] for t in s.get("plan", {}).get("lines", [])}
                        event, changes = (
                            flow.prepare if b["op"] == "plan" else flow.step
                        )(db, s, b)
                        if b["op"] == "approve":
                            s["confirmed_at"] = now()
                            if SANDBOX and s["demo"]:
                                flow.record_comparison(db, s, b["line"], picks[b["line"]])
                        data = save(db, s, event, changes)
                    elif path == "/api/action":
                        data = change(db, s, b)
                    else:
                        return self.send_error(404)
                db.commit()
                return self.respond(data)
            if path == "/api/info":
                return self.respond({"sandbox": SANDBOX, "edition": "YR-LINK"})
            if path == "/api/file":
                row = db.execute(
                    "SELECT ext,body FROM attachments WHERE token=?", (q["key"],)
                ).fetchone()
                if not row:
                    return self.send_error(404)
                return self.send(
                    row[1],
                    mimetypes.guess_type("x." + row[0])[0]
                    or "application/octet-stream",
                )
            if path == "/api/goods":
                db.execute("BEGIN")
                return self.respond(
                    dict(
                        goods=list(flow.inventory(db).values()),
                        revision=flow.revision(db),
                    )
                )
            if path == "/api/shortages":
                if q.get("csv") in ("demo", "live"):
                    return self.send(
                        transfers.export(db, q["csv"] == "demo"),
                        "text/csv; charset=utf-8",
                        filename=f"shortages-{q['csv']}.csv",
                    )
                return self.respond(transfers.groups(db))
            if path == "/api/queue":
                return self.respond(flow.queue(db, now()[:16].replace(" ", "T")))
            if path == "/api/work" and SANDBOX:
                from worklist import open_work

                db.execute("BEGIN")
                return self.respond(open_work(db))
            if path == "/api/list":
                rows = db.execute("""SELECT id,customer,demo,json_extract(state,'$.confirmed'),json_array_length(state,'$.rows'),
                json_array_length(state,'$.pending'),json_extract(state,'$.updated'),json_extract(state,'$.version')
                FROM orders ORDER BY id DESC""").fetchall()
                return self.respond(rows)
            if path == "/api/link/preview" and SANDBOX:
                row = {"name": q["name"], "unit": q["unit"], "line": "preview"}
                return self.respond(
                    linking.related(db, dict(id=None, demo=True, rows=[row]), "preview")
                )
            if path == "/api/products":
                return self.respond(CATALOG)
            oid = (
                int(q.get("id", 0))
                or db.execute("""SELECT coalesce(
                  max(CASE WHEN json_extract(state,'$.external') IS NULL THEN id END),
                  max(id)) FROM orders""").fetchone()[0]
            )
            if path == "/api/link/basis" and SANDBOX:
                return self.respond(linking.quantity_basis(db, oid, int(q["v"]), q["line"]))
            if path in ("/api/link/watch", "/api/link/related"):
                db.execute("BEGIN")
                current = load(db, oid)
                if path == "/api/link/related":
                    return self.respond(linking.related(db, current, q["line"]))
                return self.respond(linking.watch(db, current))
            if path == "/api/history":
                rows = db.execute(
                    "SELECT version,at,event,changes FROM history WHERE oid=? ORDER BY version DESC",
                    (oid,),
                ).fetchall()
                return self.respond([[v, t, e, json.loads(ch)] for v, t, e, ch in rows])
            if path in ("/api/comparison", "/api/export"):
                db.execute("BEGIN")
                latest = load(db, oid)
                if path == "/api/comparison" and SANDBOX:
                    if latest["version"] != int(q["v"]):
                        raise ValueError("单据有更新，请刷新后重新打开处理记录")
                    raw = flow.comparison_zip(db, latest)
                    pair = latest["comparison"]
                    return self.send(raw, "application/zip",
                        filename=f"YR-{oid:05}-review-V{pair['before']}-V{pair['after']}.zip")
                if (q.get("kind") == "prep" and "v" in q
                        and latest["version"] != int(q["v"])):
                    raise ValueError("备货单版本已过期，请刷新核对。历史备货仅供改单对照")
            if "v" in q:
                r = db.execute(
                    "SELECT state FROM history WHERE oid=? AND version=?",
                    (oid, int(q["v"])),
                ).fetchone()
                if not r:
                    raise ValueError("找不到这个历史版本")
                s = json.loads(r[0])
            else:
                s = load(db, oid)
            if path == "/api/trace":
                return self.respond(
                    [
                        dict(mid=m["id"], segments=explain(m["text"]))
                        for m in s["messages"]
                    ]
                )
            if path == "/api/order":
                return self.respond(s)
            if path == "/api/export":
                if q.get("kind") != "ledger" and flow.unmapped(s, flow.inventory(db)):
                    raise ValueError("存在未核商品规格，请先核对内部商品再导出")
                return self.send(
                    flow.ledger(db, s)
                    if q.get("kind") == "ledger"
                    else export(s, q.get("kind", "order")),
                    "text/csv; charset=utf-8",
                    filename=f"YR-{oid:05}-v{s['version']}-"
                    + {"prep": "prep", "flow": "flow", "ledger": "ledger", "trips": "trips"}.get(
                        q.get("kind"), "order"
                    )
                    + ".csv",
                )
            return self.send_error(404)

    def handle_api(self, post):
        try:
            self.dispatch(post)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (ValueError, KeyError, AttributeError, TypeError, OverflowError) as e:
            self.respond(
                {"error": str(e) if isinstance(e, ValueError) else "请核对输入格式"},
                400,
            )
        except (subprocess.SubprocessError, OSError):
            self.respond(
                {"error": "本机识别失败，请检查文件格式、识别环境或改用文字"}, 422
            )
        except Exception:
            import traceback

            traceback.print_exc()
            self.respond({"error": "处理失败，未写入，请重试"}, 500)

    def do_GET(self):
        self.handle_api(False)

    def do_POST(self):
        self.handle_api(True)


def serve():
    if not SANDBOX:
        threading.Thread(target=wx_orders.cleanup, daemon=True).start()
    port = int(os.environ.get("PORT", "8631"))
    server = ThreadingHTTPServer(("127.0.0.1", port), API)
    print(f"http://127.0.0.1:{server.server_port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    init()
    serve()
