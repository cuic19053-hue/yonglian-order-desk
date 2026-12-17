import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import server as app
import wx_orders as wx


def text(key, name="小刘", day="2026-12-13", content="西红柿20斤"):
    return {
        "id": str(key),
        "rank": [key, key, str(key)],
        "sender": name,
        "cid": "1" * 32,
        "chat": "测试群",
        "author": name,
        "at": day + " 09:03:10",
        "kind": "text",
        "text": content,
        "group": True,
    }


class WX(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.addCleanup(setattr, app, "DATA", app.DATA)
        app.DATA = Path(td.name)
        app.init()
        self.addCleanup(wx.previews.clear)

    def batch(self, *msgs):
        opts = {"chats": ["1" * 32], "start": 1, "end": 10}
        with patch.object(wx, "read", return_value={"rows": list(msgs)}):
            keys = wx.scan(opts, app.database)["rows"]
        return {"items": [{"key": m["key"]} for m in keys if not m["imported"]]}

    def run_batch(self, items):
        return wx.commit(items, app.database, app.load, app.create, app.ingest)

    def order(self, oid):
        with app.database() as db:
            return app.load(db, oid)

    def test_identity(self):
        b = self.batch(text(3, "乙"), text(2, "小刘", "2026-12-12"), text(1))
        self.assertEqual(len(self.run_batch(b)["orders"]), 3)
        self.assertEqual(self.run_batch(b)["skipped"], 3)
        self.assertEqual(self.batch(text(1))["items"], [])

    def test_backfill(self):
        self.run_batch(self.batch(text(3)))
        incoming = self.batch(
            text(4, content="西红柿改成12斤"), text(1, content="西红柿8斤")
        )
        self.assertEqual(len(self.run_batch(incoming)["orders"]), 2)
        self.assertEqual(self.order(2)["rows"][0]["qty"], 12)
        self.assertEqual(self.order(3)["rows"][0]["qty"], 8)

    def test_linked_notes_and_successor(self):
        import linking

        self.run_batch(self.batch(text(1, content="大米100袋")))
        with app.database() as db:
            app.change(db, self.order(2), {"action": "confirm"})
        notes = self.batch(
            text(2, content="先送70袋"), text(3, content="剩下的什么时候到？")
        )
        self.assertEqual(self.run_batch(notes)["orders"][0]["id"], 2)
        self.assertEqual(self.run_batch(notes)["skipped"], 2)
        s = self.order(2)
        self.assertEqual(s["messages"][-1]["intent"]["kind"], "progress")
        self.assertEqual(s["rows"][0]["qty"], 100)
        self.run_batch(self.batch(text(4, "乙", content="大米不要了")))
        with app.database() as db:
            self.assertIsNone(linking.watch(db, s)["successor"])
        self.run_batch(self.batch(text(5, content="土豆3斤")))
        with app.database() as db:
            self.assertEqual(linking.watch(db, s)["successor"], 4)
        self.assertTrue(self.order(2)["confirmed"])

    def test_closed(self):
        self.run_batch(self.batch(text(1)))
        with app.database() as db:
            app.change(db, self.order(2), {"action": "confirm"})
        self.run_batch(self.batch(text(2, content="土豆3斤")))
        self.assertTrue(self.order(2)["confirmed"])
        self.assertEqual(self.order(3)["rows"][0]["name"], "土豆")

    def test_tamper(self):
        b = self.batch(text(1))
        b["items"][0]["text"] = "土豆30000斤"
        self.run_batch(b)
        self.assertEqual(self.order(2)["rows"][0]["qty"], 20)
        with self.assertRaises(ValueError):
            self.run_batch({"items": [{"key": "fake"}]})

    def test_duplicate_id(self):
        b = self.batch(text(1))
        self.run_batch({"items": b["items"] * 2})
        self.assertEqual(len(self.order(2)["messages"]), 1)
        with app.database() as db:
            app.change(db, self.order(2), {"action": "undo"})
        self.assertEqual(len(self.batch(text(1))["items"]), 1)

    def test_delayed_image_and_cached_retry(self):
        self.addCleanup(wx.results.clear)
        msg = dict(text(8), kind="image", text="", ts=8)
        b = self.batch(msg)
        key = b["items"][0]["key"]
        with patch.object(wx, "read", return_value={"reason": "等待原图"}) as worker:
            self.assertEqual(wx.resolve(key, None)["status"], "waiting")
            worker.assert_called_once_with(
                dict(
                    op="image",
                    chats=[msg["cid"]],
                    start=8,
                    end=8,
                    mode="all",
                    mine=True,
                    image="8",
                )
            )
        with self.assertRaises(ValueError):
            self.run_batch(b)
        with patch.object(
            wx,
            "read",
            return_value={"photo": "YWJj", "source": "微信原图", "ext": "jpeg"},
        ) as worker:

            def ocr(p, ext, data):
                self.assertEqual(p.read_bytes(), b"abc")
                self.assertEqual(ext, "jpeg")
                return "image", "青菜20斤"

            self.assertTrue(wx.resolve(key, ocr)["candidate"])
            key2 = self.batch(msg)["items"][0]["key"]
            self.assertEqual(wx.resolve(key2, None)["text"], "青菜20斤")
            self.assertEqual(worker.call_count, 1)
        self.run_batch(b)
        self.assertEqual(self.order(2)["rows"][0]["qty"], 20)
        self.assertFalse(self.order(2)["messages"][0]["wechat"]["corrected"])
        self.assertEqual(self.run_batch(b)["skipped"], 1)
        with app.database() as db:
            self.assertEqual(
                db.execute("SELECT count(*) FROM attachments").fetchone()[0], 0
            )

    def test_unrelated_voice_suppressed_and_correction_explicit(self):
        self.addCleanup(wx.results.clear)
        msg = dict(text(11), kind="voice", text="", ts=11)
        b = self.batch(msg)
        with (
            patch.object(wx, "read", return_value={"audio": "fake"}),
            patch.object(wx, "transcribe", return_value="周末天气不错"),
        ):
            result = wx.resolve(b["items"][0]["key"], None)
        self.assertEqual(result["status"], "filtered")
        self.assertNotIn("text", result)
        with self.assertRaises(ValueError):
            self.run_batch(b)
        with patch.object(wx, "read", return_value={"rows": [msg]}):
            all_key = wx.scan(
                {"chats": [msg["cid"]], "mode": "all", "start": 1, "end": 12},
                app.database,
            )["rows"][0]["key"]
        self.assertEqual(wx.resolve(all_key, None)["text"], "周末天气不错")
        self.run_batch({"items": [{"key": all_key, "text": "大米3袋"}]})
        self.assertTrue(self.order(2)["messages"][0]["wechat"]["corrected"])

    def test_empty_thumbnail_waits_for_original(self):
        msg = dict(text(21), kind="image", text="", ts=21)
        key = self.batch(msg)["items"][0]["key"]
        with patch.object(
            wx,
            "read",
            return_value={"photo": "YWJj", "source": "微信缩略图", "ext": "png"},
        ):
            self.assertEqual(
                wx.resolve(key, lambda *args: ("image", ""))["status"], "waiting"
            )
        self.assertNotIn("21", wx.results)
