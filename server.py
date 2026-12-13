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

import wx_orders
from engine import CATALOG, ITEMS, apply, explain, get_row, mutate
from voice_runtime import command as voice_command

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
DATA = Path(os.environ.get("ORDER_DATA", ROOT / ".local"))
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
        if not db.execute("SELECT 1 FROM orders").fetchone():
            create(db, "永联学校食堂", True)


def load(db, id):
    row = db.execute("SELECT state FROM orders WHERE id=?", (id,)).fetchone()
    if not row:
        raise ValueError("找不到这张单")
    return json.loads(row[0])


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
):
    if s["confirmed"]:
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
    )
    if wechat:
        m["wechat"] = wechat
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
            "image": "识别图片",
            "voice": "转写语音",
            "file": "导入记录",
        }[kind],
        m["changes"],
    )


def create(db, customer, demo=False, wx_source=""):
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
    if demo:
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
    op = b["action"]
    if op == "reopen":
        if not s["confirmed"]:
            raise ValueError("已经在复核中")
        s["confirmed"] = False
        return save(db, s, "重新复核", ["保留原确认版本"])
    if s["confirmed"]:
        raise ValueError("请先重新打开草稿")
    if op == "message":
        return ingest(db, s, b["text"])
    if op == "confirm":
        if not s["rows"] or s["pending"]:
            raise ValueError("请先逐条核对所有疑问，订单内容不能为空")
        s["confirmed"] = True
        return save(db, s, "人工确认", [f"已核对 {len(s['rows'])} 项，允许导出"])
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
        return save(db, state, "恢复上个版本", [f"已返回 V{s['version'] - 1} 的内容"])
    if op not in ("review", "edit", "skip"):
        raise ValueError("不支持的操作")
    issue = None
    mid = 0
    if op != "edit":
        issue = next((p for p in s["pending"] if p["id"] == b["pid"]), None)
        if not issue:
            raise ValueError("此项已处理")
        mid = issue["mid"]
        s["pending"].remove(issue)
    if op == "skip":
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
        qty = float(b.get("qty") or 0)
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


def export(s):
    if not s["confirmed"]:
        raise ValueError("请先确认订单")
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(
        [
            "单号",
            "版本",
            "客户",
            "商品编码",
            "商品名称",
            "数量",
            "单位",
            "原消息序号",
            "确认时间",
        ]
    )

    def safe(v):
        return "'" + v if str(v).lstrip().startswith(("=", "+", "-", "@")) else v

    for r in s["rows"]:
        w.writerow(
            [
                f"YR-{s['id']:05}",
                s["version"],
                safe(s["customer"]),
                ITEMS.get(r["name"], {}).get("sku", "人工录入"),
                safe(r["name"]),
                f"{r['qty']:g}",
                safe(r["unit"]),
                "|".join(str(i) for i in r["source_ids"] if i) or "人工",
                s["updated"],
            ]
        )
    return out.getvalue().encode("utf-8-sig")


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
                    kind, txt = recognize(tmp, ext, raw)
                if not txt.strip():
                    raise ValueError("没有识别到内容，请换一份清晰的原件或手动输入")
                b = q
            else:
                b = json.loads(raw)
        with database() as db:
            if post:
                db.execute("BEGIN IMMEDIATE")
                if path == "/api/create":
                    demo = b.get("demo", False)
                    data = create(db, "永联学校食堂" if demo else b["customer"], demo)
                else:
                    s = load(db, int(b["id"]))
                    if s["version"] != int(b["version"]):
                        return self.respond(
                            {"error": "另一页面已更新此订单，请刷新后重试"}, 409
                        )
                    if path == "/api/upload":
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
                        )
                    elif path == "/api/action":
                        data = change(db, s, b)
                    else:
                        return self.send_error(404)
                db.commit()
                return self.respond(data)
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
            if path == "/api/list":
                rows = db.execute("""SELECT id,customer,demo,json_extract(state,'$.confirmed'),json_array_length(state,'$.rows'),
                json_array_length(state,'$.pending'),json_extract(state,'$.updated'),json_extract(state,'$.version')
                FROM orders ORDER BY id DESC""").fetchall()
                return self.respond(rows)
            if path == "/api/products":
                return self.respond(CATALOG)
            oid = (
                int(q.get("id", 0))
                or db.execute("SELECT max(id) FROM orders").fetchone()[0]
            )
            if path == "/api/history":
                rows = db.execute(
                    "SELECT version,at,event,changes FROM history WHERE oid=? ORDER BY version DESC",
                    (oid,),
                ).fetchall()
                return self.respond([[v, t, e, json.loads(ch)] for v, t, e, ch in rows])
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
                return self.send(
                    export(s),
                    "text/csv; charset=utf-8",
                    filename=f"YR-{oid:05}-v{s['version']}.csv",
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


if __name__ == "__main__":
    init()
    threading.Thread(target=wx_orders.cleanup, daemon=True).start()
    port = int(os.environ.get("PORT", "8631"))
    print(f"http://127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), API).serve_forever()
