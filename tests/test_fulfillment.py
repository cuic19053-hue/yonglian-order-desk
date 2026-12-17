import csv
import io
import json
import tempfile
import unittest
from pathlib import Path

import fulfillment as f
import server


class Logistics(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, server, "DATA", server.DATA)
        server.DATA = Path(tmp.name)
        server.init()
        self.db = self.enterContext(server.database())
        self.row = dict(
            name="粳米",
            code="SC001",
            unit="袋",
            qty=100,
            spec="25kg/袋",
            line="001",
            sku="YL-0107",
        )
        self.doc = dict(
            customer="学校甲", external="001", rows=[self.row], remember=True
        )

    def school(self, **kw):
        return f.school(
            self.db, {**self.doc, **kw}, server.create, server.save, server.now
        )

    def plan(self, s, free=70, **kw):
        b = dict(
            revision=f.revision(self.db),
            free={"001": free},
            owner="王师傅",
            due="2026-12-17T08:00",
        )
        server.save(self.db, s, *f.prepare(self.db, s, {**b, **kw}))

    def act(self, s, op, qty=1, **kw):
        server.save(
            self.db,
            s,
            *f.step(self.db, s, dict(op=op, line="001", note="记录一", qty=qty, **kw)),
        )

    def test_candidates_and_no_speculation(self):
        self.assertEqual(f.preview(self.db, self.doc)[0]["sku"], "YL-0107")
        self.row["spec"] = "10kg/袋"
        self.assertEqual(f.preview(self.db, self.doc)[0]["sku"], "")
        self.row.update(name="面条", spec="", unit="包")
        result = f.preview(self.db, self.doc)[0]
        self.assertFalse(result["sku"])
        self.assertEqual(len(result["candidates"]), 4)

    def test_memory_scoped_to_customer_spec_and_demo(self):
        self.row.update(name="一号粮", sku="YL-0107")
        self.school()
        self.assertEqual(f.preview(self.db, self.doc)[0]["sku"], "YL-0107")
        for change in [
            dict(customer="学校乙"),
            dict(demo=True),
            dict(rows=[dict(self.row, spec="5kg")]),
        ]:
            self.assertFalse(f.preview(self.db, {**self.doc, **change})[0]["sku"])

    def test_unit_mismatch_requires_quantity_every_time(self):
        self.row["unit"] = "公斤"
        with self.assertRaises(ValueError):
            with self.db:
                self.school()
        self.assertEqual(
            self.db.execute("SELECT count(*) FROM orders").fetchone()[0], 1
        )
        self.row["converted"] = 4
        s = self.school()
        self.assertEqual(s["rows"][0]["qty"], 4)
        self.assertEqual(s["rows"][0]["origin"]["qty"], 100)
        del self.row["converted"]
        with self.assertRaises(ValueError):
            self.school(external="002")

    def test_duplicate_order_and_lines(self):
        self.school()
        with self.assertRaisesRegex(ValueError, "已导入"):
            self.school()
        with self.assertRaisesRegex(ValueError, "行号重复"):
            self.school(rows=[self.row, self.row])

    def test_shared_stock_no_double_allocation_and_release(self):
        s = self.school(
            rows=[dict(self.row, qty=60), dict(self.row, line="002", qty=50)]
        )
        self.plan(s)
        self.assertEqual([t["base"] for t in s["plan"]["lines"]], [60, 10])
        other = self.school(external="002")
        with self.assertRaisesRegex(ValueError, "库存已变化"):
            self.plan(other, revision=0)
        self.plan(other)
        self.assertEqual(other["plan"]["lines"][0]["short"], 100)
        self.act(s, "release")
        self.assertEqual(f.inventory(self.db)["YL-0107"]["free"], 70)
        with self.assertRaises(ValueError):
            self.act(s, "release")

    def test_atomic_bad_catalog(self):
        good = dict(sku="abc", name="小袋米", unit="包", free=5)
        with self.assertRaises(ValueError):
            with self.db:
                f.save_goods(self.db, dict(revision=0, rows=[good, good]))
        self.assertNotIn("abc", f.inventory(self.db))
        self.assertEqual(f.revision(self.db), 0)

    def test_overdue_and_two_trips(self):
        s = self.school()
        self.plan(s)
        with self.assertRaises(ValueError):
            self.act(s, "receive")
        self.act(s, "request", source="东仓", owner="跟单", eta="2026-12-17T07:00")
        self.assertEqual(f.queue(self.db, "2026-12-17T07:30")[0]["alert"], "到仓超时")
        self.assertEqual(f.queue(self.db, "2026-12-17T08:01")[0]["alert"], "配送超时")
        for op, qty in [
            ("pick", 71),
            ("send", 1),
            ("receive", 31),
            ("sign", 1),
            ("release", 1),
        ]:
            with self.assertRaises(ValueError):
                self.act(s, op, qty)
        for op in ["pick", "send", "sign"]:
            self.act(s, op, 70)
        self.act(s, "receive", 12)
        self.act(s, "receive", 18)
        for op in ["pick", "send", "sign"]:
            self.act(s, op, 30)
        self.assertEqual(f.queue(self.db, "2026-12-18T09:00")[0]["status"], "已签收")
        with self.assertRaises(ValueError):
            server.change(self.db, s, {"action": "reopen"})
        with self.assertRaises(ValueError):
            self.school(revise=s["id"], version=s["version"])
        with self.assertRaises(ValueError):
            self.act(s, "sign", 1)
        self.assertEqual(
            server.load(self.db, s["id"])["plan"]["lines"][0]["signed"], 100
        )
        self.assertIn(
            "补送出库", [e for (e,) in self.db.execute("SELECT event FROM history")]
        )

    def test_precision_non_finite_and_formula_guard(self):
        for v in [None, "NaN", float("inf"), 0, -1, 0.0000001]:
            with self.assertRaises(ValueError):
                f.amount(v)
        self.row["qty"] = 0.3
        s = self.school(customer="=1+1")
        self.plan(s, 0.1)
        self.assertEqual(s["plan"]["lines"][0]["short"], 0.2)
        self.assertIn("'=1+1", f.export(s).decode())

    def test_chat_remap_preserves_sources_and_reopen(self):
        s = server.create(self.db, "一食堂")
        for msg in ["大米10袋", "改成12袋"]:
            server.ingest(self.db, s, msg)
        server.change(self.db, s, {"action": "confirm"})
        f.remap_chat(self.db, s, dict(rows=[dict(line="1", sku="YL-0107", qty=999)]))
        self.assertEqual(s["rows"][0]["qty"], 12)
        self.assertEqual(s["rows"][0]["source_ids"], [1, 2])
        server.change(self.db, s, {"action": "reopen"})
        self.assertNotIn("origin", s["rows"][0])

    def test_handovers_keep_ids(self):
        s = server.create(self.db, "学校乙")
        server.ingest(self.db, s, "西红柿20斤，鸡蛋2板")
        server.change(self.db, s, dict(action="confirm"))

        def packet():
            return list(csv.DictReader(io.StringIO(f.export(s).decode("utf-8-sig"))))

        self.assertEqual([r["行号"] for r in packet()], ["1", "2"])
        server.change(self.db, s, dict(action="reopen"))
        server.ingest(self.db, s, "西红柿不要了")
        server.ingest(self.db, s, "土豆3斤")
        server.change(self.db, s, dict(action="confirm"))
        self.assertEqual([r["行号"] for r in packet()], ["2", "3"])
        self.assertEqual(packet()[0]["订单号"], "YR-00002")

    def test_demo_inventory_isolated(self):
        s = self.school(demo=True)
        self.plan(s)
        self.assertIsNone(f.inventory(self.db)["YL-0107"]["free"])
        self.assertEqual(f.revision(self.db), 0)

    def test_compatible_legacy_order(self):
        s = server.create(self.db, "旧版本")
        server.ingest(self.db, s, "大米2袋")
        s["rows"][0].pop("line")
        s.pop("line_seq")
        self.db.execute(
            "UPDATE orders SET state=? WHERE id=?", (json.dumps(s), s["id"])
        )
        loaded = server.load(self.db, s["id"])
        server.ingest(self.db, loaded, "牛奶2箱")
        self.assertEqual([r["line"] for r in loaded["rows"]], ["1", "2"])
