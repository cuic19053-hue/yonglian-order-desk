import json
import sqlite3
import unittest
from unittest.mock import patch

import chat_cli
import chat_trial
import server
from wx_match import orderlike


class Simulation(unittest.TestCase):
    def test_samples(self):
        demo = chat_cli.analyze("school")
        self.assertEqual(
            {m["kind"] for m in demo["events"]}, {"voice", "image", "text", "file"}
        )
        self.assertEqual(demo["analyzed"], 5)
        self.assertEqual(
            [(r["name"], r["qty"]) for r in demo["rows"]],
            [("西红柿", 12), ("鸡蛋", 2), ("土豆", 5), ("黄瓜", 6), ("牛奶", 3)],
        )
        self.assertEqual(demo["pending"][0]["choices"][0], "细面")
        self.assertEqual(demo["rows"][0]["source_ids"], [1, 2])

    def test_mixed_order(self):
        report = chat_cli.analyze("rice")
        self.assertEqual([(v["qty"], v["unit"]) for v in report["rows"]], [(100, "袋")])
        self.assertFalse(report["pending"])

    def test_noisy_audio_and_isolation(self):
        with patch.object(
            chat_cli, "recognize", return_value=("voice", "番茄少送八斤鸡蛋照旧")
        ):
            report = chat_cli.analyze("review", True)
        self.assertEqual(len(report["pending"]), 3)
        self.assertEqual([r["qty"] for r in report["rows"]], [12, 2])
        self.assertIn("ignored", report["events"][-1])
        self.assertTrue(orderlike("番茄照旧"))
        self.assertTrue(orderlike("那个少送两斤"))

    def test_no_autocorrection_for_uncertain_unit(self):
        original = chat_cli.recognize

        def transcribe(path, ext, body):
            return (
                ("voice", "大米再加二十代")
                if ext == "wav"
                else original(path, ext, body)
            )

        with patch.object(chat_cli, "recognize", side_effect=transcribe):
            result = chat_cli.analyze("rice", True)
        self.assertEqual(result["rows"][0]["qty"], 80)
        self.assertTrue(result["pending"])

    def test_no_recognition_no_hidden_fallback(self):
        with patch.object(chat_cli, "recognize", side_effect=ValueError("模型不可用")):
            report = chat_cli.analyze("review", True)
        self.assertIn("error", report["events"][1])
        self.assertEqual(report["events"][1]["text"], "")

    def test_pipe_privacy_and_grouping(self):
        doc = {
            "type": "text",
            "messages": [
                "[2026-12-16 07:55] 模拟甲: 西红柿20斤，鸡蛋2板",
                "[2026-12-16 07:56] 模拟甲: 番茄少送八斤，鸡蛋照旧",
                "[2026-12-16 07:56] 模拟乙: 西红柿10斤",
                "[2026-12-16 07:57] 模拟乙: 谢谢",
                "[2026-12-16 07:58] 模拟乙: 面条2包",
                "无法识别",
            ],
        }
        out = chat_cli.history_summary(doc)
        self.assertEqual(
            [
                out[key]
                for key in [
                    "疑似订货消息",
                    "无法拆分或含引用",
                    "分组",
                    "草稿商品行",
                    "待核项",
                ]
            ],
            [4, 1, 2, 3, 1],
        )
        self.assertNotIn("模拟甲", json.dumps(out, ensure_ascii=False))
        self.assertNotIn("西红柿", json.dumps(out, ensure_ascii=False))
        with self.assertRaises(ValueError):
            chat_cli.history_summary(dict(doc, type=None))

    def test_only_server_preview_can_be_imported(self):
        with self.assertRaises(ValueError):
            chat_trial.preview({"case": "unknown"})
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""CREATE TABLE orders(id INTEGER PRIMARY KEY, customer TEXT,demo INTEGER,state TEXT);
        CREATE TABLE history(oid,version,at,event,changes,state);
        CREATE TABLE examples(token PRIMARY KEY,oid);""")

        def commit(b):
            return chat_trial.commit(db, b, server.create, server.ingest, server.load)

        with self.assertRaises(ValueError):
            commit({"token": "trial-expired"})
        data = chat_trial.preview(dict(case="rice"))
        s = commit({"token": data["token"], "rows": []})
        self.assertEqual(s["rows"][0]["qty"], 100)
        self.assertTrue(s["demo"])
        self.assertFalse(s["confirmed"])
        self.assertEqual(s["id"], commit(data)["id"])
        self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone()[0], 1)
