"""Run only demo.py, with a fresh loopback port and a disposable in-project store."""
import json
import os
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]


class Demo:
    def __init__(self, url):
        self.url = url

    def call(self, route, body=None, *, expect=200):
        request = Request(
            self.url + "/api/" + route,
            json.dumps(body).encode() if body is not None else None,
            {"X-Order-Desk": "local"},
        )
        try:
            response = urlopen(request, timeout=15)
        except HTTPError as e:
            response = e
        with response:
            raw = response.read()
            if expect is not None and response.status != expect:
                raise AssertionError((route, response.status, raw.decode()))
            if response.headers.get_content_type() == "text/csv":
                return raw.decode("utf-8-sig")
            if response.headers.get_content_type() == "application/zip":
                return raw
            return json.loads(raw)

    def rice(self):
        p = self.call("trial/analyze", {"case": "rice", "local": False})
        return self.call("trial/import", {"token": p["token"]})

    def update(self, s, route="dispatch", *, expect=200, **kw):
        return self.call(route, dict(id=s["id"], version=s["version"], **kw), expect=expect)

    def message(self, s, text, event_id=None, *, expect=200):
        data = {"text": text}
        if event_id:
            data["event_id"] = event_id
        return self.update(s, "link/message", expect=expect, **data)

    def plan(self, s, free=70):
        s = self.update(s, "action", action="confirm")
        return self.update(s, op="plan", owner="模拟计调", due="2026-12-20T15:00",
                           free={r["line"]: free for r in s["rows"]})

    def step(self, s, op, qty=0, *, line="1", expect=200, **kw):
        return self.update(s, op=op, line=line, qty=qty, note="模拟凭证", expect=expect, **kw)


@contextmanager
def running_demo(root=ROOT, folder=None):
    (ROOT / ".local").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / ".local") as temp:
        proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", "demo.py"], cwd=root,
            env={**os.environ, "YR_DEMO_DIR": str(folder or temp), "PORT": "0",
                 "WECHAT_CLI_PYTHON": "", "PYTHONUTF8": "1"},
            stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )
        try:
            url = proc.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:"), url
            app = Demo(url)
            assert app.call("info")["sandbox"] is True
            yield app
        finally:
            proc.terminate()
            proc.wait(timeout=10)
            proc.stdout.close()
