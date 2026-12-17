"""Synthetic shift handoffs through the loopback demo only."""
import copy
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from demo_session import ROOT, running_demo


class ShiftReview(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.a = cls.enterClassContext(running_demo())

    def setUp(self):
        self.s = self.a.call("receipt-example", {"token": self._testMethodName, "shift": True})
        self.read = f"link/shift?id={self.s['id']}&line=10"
        self.book = self.a.call(self.read)
        self.b = self.book["cars"][1]["id"]

    def change(self, book=None, paper=1, qty=None, expect=200, **kw):
        book = book or self.book
        p = book["papers"][paper]
        rows = copy.deepcopy(p["rows"])
        if qty is not None:
            rows[-1]["qty"] = str(qty)
        body = dict(id=book["id"], line="10", version=book["version"], seq=book["seq"],
                    action="save", kind="edit", number=p["number"], rows=rows, note="模拟原件复核")
        return self.a.call("link/shift", dict(body, **kw), expect=expect)

    def test_joint_excess_not_first_come_and_preserve_original(self):
        x = self.book
        self.assertEqual([p["individual"] for p in x["papers"]], ["45","15"])
        self.assertEqual([c["excess"] for c in x["cars"]], ["0","5"])
        self.assertEqual((x["amount"], x["left"], x["held"]), ("60","70",2))
        before = self.snapshot()
        preview = self.change(qty=10, action="preview", signed=99, held=99)
        self.assertEqual((preview["excess"], preview["held"]), ("0",0))
        self.assertEqual(self.a.call(self.read), x)
        y = self.change(qty=10)
        self.assertEqual((y["excess"], y["held"], y["signed"], y["due"]), ("0",0,"30","70"))
        self.assertEqual([e["rows"][-1]["qty"] for e in y["events"]], ["20","15","10"])
        self.assertEqual(before, self.snapshot())

    def snapshot(self):
        oid = str(self.s["id"])
        return [self.a.call(u) for u in ("order?id="+oid,"history?id="+oid,"goods","queue",
                "export?kind=trips&id="+oid,"export?kind=ledger&id="+oid)]

    def test_identity_concurrency_and_no_double_save(self):
        self.change(kind="add",number=" ｈＤ -０２ ",expect=400)
        self.change(qty=10,note="",expect=400)
        self.change(qty=10,version=3,expect=400)
        self.change(expect=400)
        y = self.change(qty=10)
        self.change(qty=10,expect=400)
        self.change(qty=1,expect=400)
        self.assertEqual(self.a.call(self.read), y)
        self.assertEqual(self.a.call("receipt-example", {"token":self._testMethodName,"shift":True}), self.s)
        self.assertEqual(self.a.call(self.read), y)

    def test_withdraw_restore_no_erasure(self):
        out = self.change(kind="retire")
        self.assertEqual((out["amount"],out["excess"],len(out["retired"])), ("45","0",1))
        y = self.change(out,0,kind="restore",number="HD-02",rows=[])
        self.assertEqual((y["amount"],y["excess"],y["seq"]), ("60","5",4))
        self.assertEqual(y["papers"][1]["rows"], self.book["papers"][1]["rows"])

    def test_later_partial_signature_cannot_be_cleared_by_edit(self):
        x = self.change(qty=5)
        self.a.step(self.s,"sign",3,line="10",trip=self.b,proof="LATE")
        self.change(x,qty=6,expect=400)
        y = self.a.call(self.read)
        self.assertEqual((y["held"], y["excess"], y["signed"]), (2,"0","33"))
        self.assertEqual(y["papers"][1]["late"][0]["number"],"LATE")
        z = self.change(y,qty=6)
        self.assertEqual(z["held"],2)
        z = self.change(z,independent=True)
        self.assertEqual(z["held"],1)
        z = self.change(z,0,independent=True)
        self.assertEqual((z["held"], z["due"]), (0,"67"))

    def test_same_number_formal_sign_still_holds_whole_sheet(self):
        self.a.step(self.s,"sign",4,line="10",trip=self.b,proof="ＨＤ-０１")
        x = self.a.call(self.read)
        self.assertEqual([c["code"] for c in x["papers"][0]["checks"]],["used","used"])
        y = self.change(x,0,independent=True)
        self.assertIn("纸面行待核",y["papers"][0]["reasons"])
        self.assertEqual((y["signed"],y["due"]), ("34","66"))

    def test_change_after_acknowledgment_requires_fresh_comparison(self):
        self.a.step(self.s,"sign",1,line="10",trip=self.b,proof="LATE")
        x = self.a.call(self.read)
        self.change(x, qty=6, independent=True, expect=400)
        y = self.change(x, independent=True)
        self.assertFalse(y["papers"][1]["late"])
        self.assertEqual(y["events"][-1]["checked"],x["papers"][1]["late"])
        z = self.change(y, qty=6)
        self.assertEqual(z["papers"][1]["late"][0]["number"],"LATE")

    def test_three_vehicles_same_driver_and_unobservable_repeat(self):
        a = self.a
        s = a.step(a.plan(a.rice(),100),"pick",100)
        for qty, driver in [(33,"早班"),(29,"午班"),(38,"早班")]:
            s = a.update(s,op="send",line="1",qty=qty,note=driver)
        first, _, last = s["plan"]["lines"][0]["trips"]
        s = a.step(s,"sign",11,trip=last["id"],proof="OTHER")
        def row(car,qty,ref=1):
            return dict(ref=ref,trip=car["id"],driver="早班",qty=qty,unit="袋")
        def add(i,rows):
            return self.change(kind="add",id=s["id"],line="1",seq=i,version=s["version"],
                               number=f"THREE-{i}",rows=rows)
        add(0,[row(last,16),row(first,7,2)])
        y = add(1,[row(last,13),row(first,7,2)])
        self.assertEqual([c["excess"] for c in y["cars"]],["0","0","2"])
        self.assertEqual(y["held"],2)
        # Two 7s with distinct paper numbers may be independent deliveries
        # or the same goods copied twice. Capacity alone cannot distinguish.
        z = self.change(y,qty=7,line="1",rows=[row(last,11),row(first,7,2)])
        self.assertEqual((z["held"],z["cars"][0]["amount"],z["due"]),(0,"14","89"))

    def test_wrong_unit_missing_mismatch_do_not_release_paper(self):
        for fields in [dict(unit="箱"),dict(trip=""),dict(driver="甲车"),dict(qty=-1)]:
            row = dict(self.book["papers"][1]["rows"][0], **fields)
            x = self.change(rows=[row],action="preview")
            self.assertEqual((x["held"],x["amount"]), (1,"45"))
        self.change(rows=[],expect=400)
        self.change(number="",kind="add",expect=400)
        self.change(kind="sign",expect=400)
        self.change(line="1",expect=400)
        self.a.call(self.read+"&action=save",expect=400)
        self.assertEqual(self.book,self.a.call(self.read))

    def test_micro_unit_across_papers_and_order_independence(self):
        y = self.change(qty="10.000001")
        self.assertEqual(y["excess"],"0.000001")
        other = self.a.call("receipt-example", {"token":"reverse"})
        for i, p in enumerate(reversed(y["papers"])):
            runs=other["plan"]["lines"][0]["trips"]
            rows=[dict(r,trip=next(c["id"] for c in runs if c["driver"]==r["driver"])) for r in p["rows"]]
            rev=self.change(kind="add",id=other["id"],seq=i,number=p["number"],rows=rows)
        self.assertEqual((rev["held"],rev["excess"]), (2,"0.000001"))
        self.assertEqual(self.a.call(self.read),y)

    def test_receipt_identity_scope_and_legacy_warning(self):
        a=self.a
        order=a.step(a.plan(a.rice()),"pick",50)
        sent=a.step(order,"send",50)
        car=sent["plan"]["lines"][0]["trips"][0]["id"]
        signed=a.step(sent,"sign",2)
        x=self.change(kind="add", number="HD-01", id=signed["id"], version=signed["version"],
                      seq=0,line="1", rows=[dict(ref=1,qty=7,unit="袋",trip=car)])
        self.assertIn("旧签收号不全",x["papers"][0]["reasons"][0])
        self.assertEqual(x["due"],"98")
        self.assertEqual(x["left"],"48")

    def test_restart_and_book_index(self):
        with TemporaryDirectory(dir=ROOT/".local") as tmp:
            with running_demo(folder=Path(tmp)) as a:
                self.assertFalse(a.call("link/shift"))
                s=a.call("receipt-example",{"shift":True,"token":"restart"})
                url=f"link/shift?id={s['id']}&line=10"
                expected=a.call(url)
            with running_demo(folder=Path(tmp)) as b:
                self.assertEqual(b.call(url),expected)
                self.assertEqual(b.call("link/shift")[0]["seq"],2)
                self.assertEqual(b.call(url+"&action=stamp"),{"seq":2,"version":s["version"]})
