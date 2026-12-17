import tempfile
import unittest
from pathlib import Path

import fulfillment as flow
import server
import transfers


class Transfers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(setattr, server, "DATA", server.DATA)
        server.DATA = Path(tmp.name)
        server.init()
        self.db = self.enterContext(server.database())
        self.later = self.create("客户乙", "10", 70)
        self.first = self.create("客户甲", "08", 88)
        self.db.commit()

    def create(self, customer, hour, free, *, demo=True, same_order=False):
        row = dict(
            line="10",
            name="粳米",
            unit="袋",
            spec="25kg/袋",
            code="A",
            sku="YL-0107",
            qty=100,
        )
        rows = [row, dict(row, line="20")] if same_order else [row]
        s = flow.school(
            self.db,
            dict(demo=demo, customer=customer, external=customer, rows=rows),
            server.create,
            server.save,
            server.now,
        )
        b = dict(
            owner="陈",
            due=f"2026-12-17T{hour}:00",
            free={"10": free},
            revision=flow.revision(self.db),
        )
        server.save(self.db, s, *flow.prepare(self.db, s, b))
        return s

    def rows(self):
        return transfers.groups(self.db)[0]["rows"]

    def apply(self, b):
        with self.db:
            return transfers.apply(self.db, b, server.load, server.save)

    def request(self, rows=None):
        return self.apply(
            dict(
                op="request",
                rows=rows or self.rows(),
                eta="2026-12-17T07:00",
                owner="吴",
                source="东仓",
            )
        )["batch"]

    def receive(self, batch, qty, portions, receipt="RK-01"):
        rows = [dict(r, portion=n) for r, n in zip(self.rows(), portions, strict=True)]
        return self.apply(
            dict(
                batch=batch,
                op="receive",
                rows=rows,
                qty=qty,
                receipt=receipt,
                note="王",
            )
        )

    def current(self, s):
        return server.load(self.db, s["id"])

    def test_priority_and_exact_ledger(self):
        self.assertEqual([r["customer"] for r in self.rows()], ["客户甲", "客户乙"])
        batch = self.request()
        self.receive(batch, 17.123456, [12, 5.123456])
        self.assertEqual(self.rows()[0]["qty"], "24.876544")
        self.receive(batch, 24.876544, [24.876544], "RK-02")
        self.assertEqual(transfers.groups(self.db), [])
        for original, n in ((self.first, 12), (self.later, 30)):
            s = self.current(original)
            self.assertEqual(s["plan"]["lines"][0]["arrived"], n)
            ledger = flow.ledger(self.db, s).decode("utf-8-sig")
            self.assertIn(batch, ledger)
            self.assertIn("RK-01", ledger)

    def test_finished_row_still_blocks_duplicate_receipt(self):
        batch = self.request()
        self.receive(batch, 12, [12, 0])
        with self.assertRaisesRegex(ValueError, "单号"):
            self.receive(batch, 3, [3], "ｒｋ- 01")
        self.assertEqual(self.rows()[0]["qty"], "30")

    def test_all_or_nothing(self):
        batch = self.request()
        for q, portions in [(46, [12, 30]), (12, [6, 6]), (0, [0, 0]), (13, [12, 0])]:
            with self.assertRaises(ValueError):
                self.receive(batch, q, portions)
        self.assertEqual([r["arrived"] for r in self.rows()], ["0", "0"])
        self.db.execute(
            f"""CREATE TRIGGER stop_second BEFORE UPDATE ON orders WHEN new.id={self.later["id"]} BEGIN SELECT RAISE(ABORT,'second write'); END"""
        )
        import sqlite3

        with self.assertRaisesRegex(sqlite3.IntegrityError, "second write"):
            self.receive(batch, 20, [12, 8])
        self.assertEqual([r["arrived"] for r in self.rows()], ["0", "0"])

    def test_mixed_scope_sku_or_duplicate_and_stale(self):
        old = self.rows()
        live = self.create("自录", "11", 50, demo=False)
        scopes = transfers.groups(self.db)
        self.assertEqual(len(scopes), 2)
        with self.assertRaises(ValueError):
            self.request(old + scopes[-1]["rows"])
        with self.assertRaises(ValueError):
            self.request(old * 2)
        server.save(self.db, self.first, "并发", [])
        self.db.commit()
        with self.assertRaisesRegex(ValueError, "刷新"):
            self.request(old)
        self.assertFalse(self.current(self.later)["plan"]["lines"][0]["source"])
        self.assertNotIn(live["customer"], transfers.export(self.db, True).decode())
        self.assertNotIn("客户乙", transfers.export(self.db, False).decode())

    def test_direct_bypass_and_freeze(self):
        batch = self.request()
        s = self.current(self.later)
        for b in (
            dict(op="receive", qty=5, note="收货人"),
            dict(op="request", source="新仓"),
        ):
            with self.assertRaisesRegex(ValueError, "合并调货"):
                flow.step(self.db, s, dict(line="10", **b))
        server.save(
            self.db,
            s,
            *flow.step(
                self.db, s, dict(op="amend", line="10", qty=90, note="客户要求")
            ),
        )
        self.db.commit()
        with self.assertRaisesRegex(ValueError, "减量"):
            self.receive(batch, 20, [12, 8])

    def test_two_lines_in_one_order(self):
        s = self.create("甲多行", "07", 0, same_order=True)
        batch = self.request()
        self.receive(batch, 115, [100, 15, 0, 0])
        result = self.current(s)
        self.assertEqual(result["version"], s["version"] + 4)
        self.assertEqual([x["arrived"] for x in result["plan"]["lines"]], [100, 15])

    def test_unequal_specs_cannot_mix(self):
        self.first["rows"][0]["spec"] = "5kg /袋"
        server.save(self.db, self.first, "规格测试", [])
        groups = transfers.groups(self.db)
        self.assertEqual(len(groups), 2)
        with self.assertRaisesRegex(ValueError, "规格"):
            self.request([g["rows"][0] for g in groups])

    def test_reserved_stock_is_not_spent_twice(self):
        a = self.create("样表甲", "05", 70, demo=False)
        b = self.create("样表乙", "06", 90, demo=False)
        self.assertEqual([r["qty"] for r in self.rows()], ["30", "100"])
        version = flow.revision(self.db)
        batch = self.request()
        self.receive(batch, 70, [30, 40])
        self.receive(batch, 60, [60], receipt="RK-02")
        for original in (a, b):
            s = self.current(original)
            server.save(
                self.db,
                s,
                *flow.step(self.db, s, dict(op="pick", qty=100, line="10", note="王")),
            )
        self.assertEqual(flow.inventory(self.db)["YL-0107"]["free"], 0)
        self.assertEqual(flow.revision(self.db), version)
        self.assertEqual([r["qty"] for r in self.rows()], ["12", "30"])

    def test_missing_batch_line_and_stale_receiving(self):
        batch = self.request()
        refs = [dict(r, portion=n) for r, n in zip(self.rows(), [12, 8], strict=True)]
        payload = dict(
            op="receive", qty=20, batch=batch, receipt="RK-01", rows=refs, note="验收"
        )
        with self.assertRaisesRegex(ValueError, "批次明细"):
            self.apply(dict(payload, rows=refs[:1]))
        with self.assertRaisesRegex(ValueError, "入库单号"):
            self.apply(dict(payload, receipt=0))
        s = self.current(self.later)
        server.save(
            self.db,
            s,
            *flow.step(self.db, s, dict(op="pick", line="10", qty=5, note="拣货")),
        )
        self.db.commit()
        with self.assertRaisesRegex(ValueError, "刷新"):
            self.apply(payload)
        self.assertEqual([r["arrived"] for r in self.rows()], ["0", "0"])
        self.assertEqual(self.current(s)["plan"]["lines"][0]["picked"], 5)
