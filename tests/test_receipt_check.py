"""Paper receipt allocation invariants and sandbox HTTP boundary."""
import copy
import unittest
from decimal import Decimal

from demo_session import running_demo
from receipt_check import preview


class ReceiptCheck(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = cls.enterClassContext(running_demo())
        cls.s = cls.api.call("receipt-example", {"token": "trial"})
        cls.a, cls.b = [run["id"] for run in cls.s["plan"]["lines"][0]["trips"]]

    def row(self, ref, trip, qty, driver="", unit="袋"):
        return dict(ref=ref, trip=trip, qty=qty, driver=driver, unit=unit)

    def request(self, *rows, number="HD-01"):
        return dict(id=self.s["id"], version=self.s["version"], line="10",
                    number=number, rows=list(rows))

    def check(self, *rows, number="HD-01"):
        data = self.request(*rows, number=number)
        before = copy.deepcopy((data, self.s))
        r = preview(self.s, data)
        self.assertEqual((data, self.s), before)
        d = Decimal
        self.assertEqual(d(r["total"]), d(r["accepted"]) + d(r["unresolved"]))
        self.assertEqual(d(r["accepted"]), sum(d(c["take"]) for c in r["cars"]))
        self.assertEqual(d(r["accepted"]), sum(d(x["take"]) for x in r["rows"]))
        self.assertEqual(d(r["baseline"]), min(d(r["total"]), d(r["capacity"])))
        for c in r["cars"]:
            self.assertGreaterEqual(d(c["remaining"]), 0)
            self.assertEqual(d(c["sent"]), d(c["signed"]) + d(c["take"]) + d(c["remaining"]))
        return r

    def test_read_only_endpoint_replay_and_version_guard(self):
        a = self.api
        s = self.s
        oid = str(s["id"])
        urls = ["order?id=" + oid, "history?id=" + oid, "goods", "queue",
                "export?kind=trips&id=" + oid, "export?kind=ledger&id=" + oid]
        before = [a.call(u) for u in urls]
        self.assertEqual(a.call("receipt-example", {"token": "trial"}), s)
        b = self.request(self.row(1, self.a, 25), self.row(2, self.b, 20))
        b.update(accepted=9999, cars=[], op="sign", signed=100)
        for _ in range(2):
            r = a.call("link/receipt", b)
            self.assertEqual((r["accepted"], r["matches"], r["unresolved"]), ("45", 2, "0"))
            self.assertEqual([c["remaining"] for c in r["cars"]], ["15", "10"])
        a.call("link/receipt", dict(b, version=s["version"]-1), expect=409)
        a.call("link/receipt", dict(b, line="11"), expect=400)
        self.assertEqual(before, [a.call(u) for u in urls])

    def test_wrong_car_and_wrong_driver(self):
        for trip in ("F-0-0", self.a):
            r = self.check(self.row(1, self.a, 25), self.row(2, trip, 20, "乙车"))
            self.assertEqual((r["baseline"], r["accepted"], r["unresolved"]), ("45", "25", "20"))
            self.assertEqual((r["matches"], r["mismatches"]), (1, 1))

    def test_missing_id_never_guesses_even_with_one_candidate(self):
        r = self.check(self.row(1, "", 20), self.row(2, "", 10, "甲车"))
        self.assertEqual([x["code"] for x in r["rows"]], ["ambiguous", "missing"])
        self.assertIn(self.a, r["rows"][0]["reason"])
        self.assertIn(self.b, r["rows"][0]["reason"])
        self.assertEqual(r["accepted"], "0")

    def test_identical_repeat_and_changed_ref(self):
        r = self.check(self.row(1, self.a, 25), self.row(2, self.b, 20),
                       self.row("２", self.b.lower(), "20.0"), self.row(3, self.b, 20))
        self.assertEqual([x["code"] for x in r["rows"]], ["match", "match", "duplicate", "suspect"])
        self.assertEqual((r["baseline"], r["accepted"], r["unresolved"]), ("70", "45", "40"))

    def test_same_ref_conflicts_quarantine_both_in_either_order(self):
        rows = [self.row("L1", self.a, 25), self.row("l １", self.b, 20)]
        for seq in (rows, rows[::-1]):
            r = self.check(*seq)
            self.assertEqual([x["code"] for x in r["rows"]], ["conflict"] * 2)
            self.assertEqual(r["accepted"], "0")

    def test_existing_receipt_blocks_entire_paper_across_cars(self):
        r = self.check(self.row(1, self.a, 25), self.row(2, self.b, 20), number=" ｏＬ Ｄ-Ｂ ")
        self.assertEqual(r["accepted"], "0")
        self.assertTrue(all("OLD-B" in x["reason"] for x in r["rows"]))
        self.assertEqual(self.check(self.row(1, self.a, 5), number="")["accepted"], "0")

    def test_no_spill_across_cars_and_six_decimals(self):
        r = self.check(self.row(1, self.b, "10.111111"), self.row(2, self.b, 21))
        self.assertEqual((r["accepted"], r["unresolved"]), ("30", "1.111111"))
        self.assertEqual(r["rows"][1]["take"], "19.888889")
        self.assertEqual(r["cars"][0]["remaining"], "40")
        self.assertEqual(r["matches"], 1)

    def test_exclusions_and_input_limits(self):
        bad = ["", "-1", "0", "1e3", "NaN", "2袋", "0.1234567", "10000001"]
        rows = [self.row(i, self.a, q) for i, q in enumerate(bad)]
        r = self.check(*rows, self.row(9, self.b, 2, unit="箱"), self.row(10, self.b, 1))
        self.assertEqual((r["total"], r["accepted"], r["excluded"]), ("1", "1", 9))
        for seq in ([], rows * 7, [self.row("X\nY", self.a, 1)], [self.row(1, self.a, True)]):
            with self.assertRaises(ValueError):
                preview(self.s, self.request(*seq))

    def test_incomplete_proof_and_missing_or_inconsistent_source(self):
        b = self.request(self.row(1, self.a, 20))
        s = copy.deepcopy(self.s)
        t = s["plan"]["lines"][0]
        t["trips"][0]["proofs"][0]["number"] = ""
        self.assertIn(self.a, preview(s, b)["warning"])
        t["signed"] = 0
        with self.assertRaises(ValueError):
            preview(s, b)
        del t["trips"]
        with self.assertRaises(ValueError):
            preview(s, b)
        with self.assertRaises(ValueError):
            preview(dict(self.s, demo=False), b)
