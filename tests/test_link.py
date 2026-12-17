"""Link a conversation and a warehouse line using only disposable orders."""

import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

import fulfillment as flow
import linking
import server


class Link(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, server, "DATA", server.DATA)
        server.DATA = Path(tmp.name)
        server.init()
        self.db = self.enterContext(server.database())
        self.s = server.create(self.db, "甲食堂")

    def add(self, text):
        server.ingest(self.db, self.s, text, delivery_note=True)
        return self.s["messages"][-1]

    def confirm(self, text):
        self.add(text)
        server.change(self.db, self.s, {"action": "confirm"})

    def plan(self):
        b = dict(
            owner="计调甲",
            due="2026-12-18T12:00",
            free={"1": 70, "2": 2},
            revision=flow.revision(self.db),
        )
        server.save(self.db, self.s, *flow.prepare(self.db, self.s, b))
        return self.s["plan"]["lines"]

    def step(self, op, line="1", **kw):
        cmd = dict(line=line, op=op, note="模拟凭证", **kw)
        server.save(self.db, self.s, *flow.step(self.db, self.s, cmd))

    def test_partial_is_not_a_quantity_change(self):
        self.add("大米100袋，鸡蛋2板")
        rows = deepcopy(self.s["rows"])
        for raw, line, qty in [
            ("大米先送七十袋", "1", 70),
            ("先送60袋大米", "1", 60),
            ("先送鸡蛋1板", "2", 1),
            ("先送70袋吧", "1", 70),
        ]:
            note = self.add(raw)["intent"]
            self.assertEqual((note["line"], note["qty"]), (line, qty))
        self.assertEqual(self.s["rows"], rows)
        self.assertFalse(self.s["pending"])
        self.assertNotIn("plan", self.s)

    def test_unbound_requests_cannot_overwrite_goods(self):
        self.add("先送2板鸡蛋")
        self.assertFalse(self.s["rows"])
        self.add("西红柿20斤，土豆5斤")
        for text in (
            "先送3斤",
            "西红柿先送30斤",
            "西红柿先送20公斤",
            "先送西红柿10斤吗？",
            "先送10斤西红柿，或改成15斤",
        ):
            self.assertIn("待核", self.add(text)["changes"][0])
        self.assertEqual([r["qty"] for r in self.s["rows"]], [20, 5])
        with self.assertRaisesRegex(ValueError, "核对"):
            server.change(self.db, self.s, {"action": "confirm"})
        with self.assertRaisesRegex(ValueError, "不能改写"):
            server.change(
                self.db,
                self.s,
                dict(action="review", pid=self.s["pending"][0]["id"], mode="set"),
            )

    def test_cancel_before_reservation_requires_review(self):
        self.confirm("大米100袋，鸡蛋2板")
        self.add("取消鸡蛋")
        self.assertFalse(self.s["confirmed"])
        p = self.s["pending"][0]
        self.assertEqual(p["mode"], "remove")
        with self.assertRaises(ValueError):
            self.plan()
        server.change(
            self.db,
            self.s,
            dict(action="review", pid=p["id"], target=p["target"], mode=p["mode"]),
        )
        self.assertEqual([r["name"] for r in self.s["rows"]], ["大米"])

    def test_cancel_frozen_until_physical_return_once(self):
        self.confirm("大米100袋，鸡蛋2板")
        t, egg = self.plan()
        self.step("pick", line="2", qty=2)
        self.add("鸡蛋不要了")
        self.assertEqual(flow.inventory(self.db)["YL-0102"]["free"], 0)
        for op, args in [("send", dict(qty=1)), ("approve", dict(back=1))]:
            with self.assertRaises(ValueError):
                self.step(op, line="2", **args)
        with self.assertRaises(ValueError):
            flow.export(self.s)
        self.step("pick", qty=70)
        self.assertEqual(t["picked"], 70)
        self.step("approve", line="2", back=2)
        self.assertEqual(egg["picked"], 0)
        with self.assertRaises(ValueError):
            self.step("approve", line="2", back=2)
        self.assertEqual(flow.inventory(self.db)["YL-0102"]["free"], 2)
        self.assertEqual(self.s["rows"][1]["source_ids"], [1, 2])
        for kind in ["order", "prep", "flow"]:
            self.assertNotIn("鸡蛋", flow.export(self.s, kind).decode("utf-8-sig"))
        self.assertEqual(flow.queue(self.db, "2026-12-16")[0]["total"], 1)

    def test_cancel_supplier_and_full_order(self):
        self.confirm("大米100袋")
        self.plan()
        self.step("request", eta="2026-12-18T11:00", source="中转仓", owner="调货甲")
        self.add("大米不要了")
        with self.assertRaisesRegex(ValueError, "调货方"):
            self.step("approve", back=0)
        self.step("approve", back=0, adjusted="yes")
        self.assertEqual(flow.inventory(self.db)["YL-0107"]["free"], 70)
        self.assertEqual(flow.queue(self.db, "2026-12-16")[0]["status"], "已取消")
        self.assertEqual(self.s["rows"][0]["original_qty"], 100)

    def test_departure_cannot_be_undone_by_chat(self):
        self.confirm("大米100袋")
        self.plan()
        self.step("pick", qty=70)
        self.step("send", qty=70)
        before = deepcopy(self.s["plan"])
        m = self.add("大米不要了")
        self.assertTrue(m["intent"]["manual"])
        self.assertIn("留言待核", flow.queue(self.db, "2026-12-16")[0]["alert"])
        b = dict(action="acknowledge", mid=m["id"], note="已交售后，另外核对剩余配送")
        server.change(self.db, self.s, b)
        with self.assertRaises(ValueError):
            server.change(self.db, self.s, b)
        self.assertEqual(flow.queue(self.db, "2026-12-16")[0]["alert"], "")
        self.assertTrue(self.add("先送20袋")["intent"]["manual"])
        self.assertEqual(self.add("剩下的什么时候到？")["intent"]["kind"], "progress")
        self.assertEqual(self.s["plan"], before)
        with self.assertRaises(ValueError):
            self.add("大米改成50袋")

    def test_same_sku_only_same_scope_open_lines(self):
        self.confirm("大米100袋")
        for name, demo, text in [
            ("乙", True, "大米50袋"),
            ("丙", False, "鸡蛋2板"),
            ("丁", False, "大米10袋"),
        ]:
            s = server.create(self.db, name, demo=demo, seed_demo=False)
            server.ingest(self.db, s, text)
            server.change(self.db, s, dict(action="confirm"))
        rows = linking.related(self.db, self.s, "1")
        self.assertEqual([r["customer"] for r in rows], ["丁"])
        self.assertEqual(rows[0]["line"], "1")
        self.assertEqual(linking.related(self.db, self.s, "99"), [])
