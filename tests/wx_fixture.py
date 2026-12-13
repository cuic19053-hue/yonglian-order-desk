"""Isolated HTTP fixture; real OCR and real SILK transcription, no user records."""

import base64
import hashlib
import os
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server
import wx_images
import wx_orders
from voice_runtime import command


def sample_voice():
    code = """import sys,wave,pilk,pathlib
with wave.open(sys.argv[1],"rb") as w:
    pcm=pathlib.Path(sys.argv[2])
    pcm.write_bytes(w.readframes(w.getnframes()))
    pilk.encode(str(pcm),sys.argv[3],pcm_rate=w.getframerate(),tencent=True)"""
    with tempfile.TemporaryDirectory() as td:
        out = Path(td) / "change.silk"
        subprocess.run(
            [
                *command("pilk==0.2.4"),
                "-c",
                code,
                server.STATIC / "change.wav",
                Path(td) / "rec.pcm",
                out,
            ],
            check=True,
            capture_output=True,
        )
        return base64.b64encode(out.read_bytes()).decode()


attempts = 0


def fixture(payload):
    global attempts
    one, two = "1" * 32, "2" * 32
    if payload["op"] == "sessions":
        return dict(
            chats=[
                dict(id=one, group=True, name="永联学校采购群", time="08:12"),
                dict(id=two, group=False, name="测试采购员", time="08:14"),
            ]
        )
    if payload["op"] == "voice":
        assert payload["voice"] in ("3", "6")
        return dict(audio=voice)
    if payload["op"] == "image":
        assert payload["image"] in ("1", "5")
        attempts += 1
        ts = payload["start"]
        chat = payload["chats"][0]
        lid = int(payload["image"])
        with tempfile.TemporaryDirectory() as td:
            if lid == 5:
                folder = (
                    Path(td)
                    / "msg"
                    / "file"
                    / datetime.fromtimestamp(ts).strftime("%Y-%m")
                )
                folder.mkdir(parents=True)
                data = (server.STATIC / "list.png").read_bytes()
                (folder / "采购单.png").write_bytes(data)
                xml = f"<msg><appmsg><type>6</type><title>采购单.png</title><md5>{hashlib.md5(data).hexdigest()}</md5></appmsg></msg>"
                return wx_images.image(td, chat, lid, ts, b"", xml, 49)
            sub = hashlib.md5(chat.encode()).hexdigest()
            folder = (
                Path(td)
                / "cache"
                / datetime.fromtimestamp(ts).strftime("%Y-%m")
                / "Message"
                / sub
                / "ImageTemp"
            )
            folder.mkdir(parents=True)
            if attempts > 1:
                (folder / f"{lid}_{ts}_hd_temp").write_bytes(
                    (server.STATIC / "list.png").read_bytes()
                )
            return wx_images.image(td, chat, lid, ts, b"", "", 3)
    rows = []

    def append(chat, author, msg, key, typ="text"):
        if chat not in payload["chats"]:
            return
        rows.append(
            dict(
                id=str(key),
                cid=chat,
                chat="学校采购群" if chat == one else "小王",
                author=author,
                group=chat == one,
                sender=chat + author,
                kind=typ,
                at="2026-12-13 08:01:0" + str(key),
                rank=[key, key, str(key)],
                ts=key,
                text=msg,
            )
        )

    append(two, "小王", "", 6, "voice")
    append(two, "小王", "", 5, "image")
    append(one, "陈师傅", "", 3, "voice")
    append(one, "李老师", "细面2包", 2)
    append(one, "陈师傅", "", 1, "image")
    return dict(rows=rows, missing=0, unavailable=0)


if __name__ == "__main__":
    voice = sample_voice()
    wx_orders.read = fixture
    server.DATA = Path(os.environ["ORDER_DATA"])
    server.init()
    srv = server.ThreadingHTTPServer(("127.0.0.1", 18754), server.API)
    print("ready", flush=True)
    srv.serve_forever()
