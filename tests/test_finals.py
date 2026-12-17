import csv
import io
import json
import tempfile
import unittest
from pathlib import Path

import demo
import fulfillment as f
import server


class Finals(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, server, "DATA", server.DATA)
        server.DATA = Path(tmp.name)
        server.init()
        self.db = self.enterContext(server.database())
        self.s = server.create(self.db, "模拟食堂")

    def text(self, value):
        server.ingest(self.db, self.s, value)

    def send(self, op, **kw):
        payload = dict(line="1", op=op, note="测试", **kw)
        server.save(self.db, self.s, *f.step(self.db, self.s, payload))

    def plan(self, free=20):
        self.text("番茄20斤")
        server.change(self.db, self.s, dict(action="confirm"))
        data = dict(owner="甲", free={"1": free}, due="2026-12-16T08:00", revision=0)
        server.save(self.db, self.s, *f.prepare(self.db, self.s, data))

    def test_exact_followups(self):
        self.text("西红柿20斤，鸡蛋2板")
        self.text("番茄少送八斤，鸡蛋照旧")
        self.assertFalse(self.s["pending"])
        self.assertEqual(
            [(r["qty"], r["source_ids"]) for r in self.s["rows"]],
            [(12, [1, 2]), (2, [1, 2])],
        )
        self.assertIn("减去 8斤", self.s["messages"][-1]["changes"][0])
        self.text("西红柿20斤，鸡蛋2板")
        self.text("刚才那个改到八斤")
        self.assertEqual(self.s["pending"][0]["mode"], "duplicate")
        self.assertFalse(self.s["pending"][1]["target"])
        self.assertEqual([r["qty"] for r in self.s["rows"]], [12, 2])
        with self.assertRaises(ValueError):
            server.change(self.db, self.s, dict(action="confirm"))

    def test_absolute_and_relative(self):
        self.text("番茄20斤")
        for phrase, qty in [
            ("番茄减少到十斤", 10),
            ("西红柿减去两斤", 8),
            ("番茄改到12斤", 12),
            ("西红柿减到四斤", 4),
            ("番茄再加半斤", 4.5),
        ]:
            self.text(phrase)
            self.assertEqual(self.s["rows"][0]["qty"], qty, phrase)
        self.assertEqual(self.s["pending"], [])

    def test_questions_conditions_and_mismatch(self):
        self.text("番茄20斤")
        cases = [
            "那个少送八斤",
            "番茄少送20斤",
            "番茄减少25斤",
            "番茄减去8公斤",
            "西红柿不要了？",
            "别取消番茄",
            "如果番茄改到10斤",
            "西红柿少送七八斤",
            "番茄改到-3斤",
            "番茄换成五斤装的10袋",
            "西红柿改到4斤或者6斤",
            "鸡蛋2箱",
            "面条2包特细",
            "撤销刚才那条",
            "鸡蛋照旧",
        ]
        for phrase in cases:
            n = len(self.s["pending"])
            self.text(phrase)
            self.assertEqual(len(self.s["pending"]), n + 1, phrase)
            self.assertEqual([r["qty"] for r in self.s["rows"]], [20])

    def test_cancel_and_undo_id(self):
        self.text("番茄20斤，鸡蛋两板")
        self.text("取消鸡蛋")
        self.assertEqual(len(self.s["rows"]), 1)
        s = server.change(self.db, self.s, dict(action="undo"))
        self.assertEqual(s["rows"][1]["line"], "2")
        self.assertEqual(s["version"], 4)

    def test_change_after_pick(self):
        self.plan()
        self.send("pick", qty=15)
        v = self.s["version"]
        self.send("amend", qty=12)
        self.assertEqual(f.queue(self.db, "2026-12-15T00:00")[0]["status"], "改单待核")
        for op, kw in [
            ("approve", {"back": 2}),
            ("send", {"qty": 1}),
            ("pick", {"qty": 1}),
            ("release", {}),
        ]:
            with self.assertRaises(ValueError):
                self.send(op, **kw)
        self.s = server.load(self.db, self.s["id"])
        self.send("approve", back=3)
        with self.assertRaises(ValueError):
            self.send("approve", back=3)
        t = self.s["plan"]["lines"][0]
        self.assertEqual((t["base"], t["picked"], t["short"]), (12, 12, 0))
        self.assertEqual(f.inventory(self.db)["YL-0101"]["free"], 8)
        old = json.loads(
            self.db.execute(
                "SELECT state FROM history WHERE oid=? AND version=?", (self.s["id"], v)
            ).fetchone()[0]
        )
        self.assertEqual(old["rows"][0]["qty"], 20)
        self.assertEqual(old["plan"]["lines"][0]["picked"], 15)
        self.assertNotIn("复核完成", f.ledger(self.db, old).decode())
        steps = list(
            csv.DictReader(io.StringIO(f.ledger(self.db, self.s).decode("utf-8-sig")))
        )
        self.assertEqual(sum(float(t["拣货变动"]) for t in steps), 12)
        self.send("send", qty=12)
        with self.assertRaises(ValueError):
            self.send("amend", qty=11)

    def test_units_need_explicit_review(self):
        self.text("大米十斤")
        with self.assertRaisesRegex(ValueError, "单位差异"):
            server.change(self.db, self.s, dict(action="confirm"))
        server.change(self.db, self.s, dict(action="confirm", accept_units=True))
        self.assertEqual(f.line_sku(self.s["rows"][0]), "")
        self.assertIn("人工录入", f.export(self.s).decode())

    def test_paused_output_is_not_released(self):
        self.plan()
        self.send("pick", qty=15)
        self.send("amend", qty=12)
        for kind in ("order", "prep", "flow"):
            with self.assertRaisesRegex(ValueError, "暂停"):
                f.export(self.s, kind)
        self.assertIn("提出减量", f.ledger(self.db, self.s).decode())

    def test_revoke_amend(self):
        self.plan()
        self.send("amend", qty=8)
        self.send("reject")
        self.send("pick", qty=20)
        self.assertEqual(f.inventory(self.db)["YL-0101"]["free"], 0)

    def test_receipt_and_change_after_delivery(self):
        self.plan(10)
        req = dict(source="南仓", eta="2026-12-16T06:00", owner="乙")
        self.send("request", **req)
        with self.assertRaises(ValueError):
            self.send("request", **req)
        self.send("receive", qty=3, receipt="AB01")
        with self.assertRaises(ValueError):
            self.send("request", **dict(req, source="北仓"))
        with self.assertRaises(ValueError):
            self.send("receive", qty=3, receipt=" ab01 ")
        self.send("pick", qty=12)
        self.send("send", qty=9)
        self.send("amend", qty=10)
        with self.assertRaises(ValueError):
            self.send("approve", back=2)
        self.send("approve", back=2, adjusted="yes")
        t = self.s["plan"]["lines"][0]
        self.assertEqual(
            (t["base"], t["short"], t["arrived"], t["picked"], t["sent"]),
            (7, 3, 3, 10, 9),
        )
        self.assertEqual(f.inventory(self.db)["YL-0101"]["free"], 3)

    def test_same_example_request_reuses_order(self):
        a = demo.new_case(self.db, dict(token="a"))
        b = demo.new_case(self.db, dict(token="a"))
        c = demo.new_case(self.db, dict(token="c"))
        self.assertEqual(a, b)
        self.assertNotEqual(a["id"], c["id"])
        self.assertIsNone(f.inventory(self.db)["YL-0107"]["free"])

    def test_correction_is_traceable(self):
        row = dict(
            line="005",
            code="C1",
            name="大米",
            qty=100,
            unit="袋",
            spec="25kg/袋",
            sku="YL-0107",
            raw=dict(line="005", name="米", qty="1000", unit="袋"),
        )
        b = dict(customer="学校", external="SC", rows=[row])

        def run(data):
            return f.school(self.db, data, server.create, server.save, server.now)

        s = run(b)
        b.update(revise=s["id"], version=s["version"])
        with self.assertRaises(ValueError):
            run(dict(b, rows=[dict(row, line="006")]))
        b["rows"] = [dict(row, qty=98)]
        s = run(b)
        self.assertEqual(len(s["messages"]), 2)
        self.assertEqual(s["rows"][0]["origin"]["raw"]["qty"], "1000")
        self.assertIn("1000", f.export(s).decode())
