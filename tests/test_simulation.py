"""Regression through demo.py. No real accounts, no external services."""
import csv
import io
import unittest

from demo_session import running_demo


class SimulatedDelivery(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.api = cls.enterClassContext(running_demo())

    def review(self, s, mid=None, *, unit="袋", expect=200):
        return self.api.update(s, "action", action="resolve_link", line="1", unit=unit,
                               mid=mid or s["messages"][-1]["id"], decision="apply", expect=expect)

    def test_cli_subprocess_always_returns_utf8_json(self):
        import os
        from unittest.mock import patch
        with patch.dict(os.environ, PYTHONIOENCODING="gbk"), running_demo() as a:
            s = a.rice()
            self.assertEqual((s["rows"][0]["name"], s["rows"][0]["qty"]), ("大米", 100))

    def test_quantity_basis_is_read_only_and_ignores_logistics_and_unapproved_text(self):
        a = self.api
        s = a.rice()
        route = f"link/basis?id={s['id']}&line=1&v="
        a.call(route + str(s["version"]), expect=400)
        s = a.plan(s)
        confirmation = s["version"] - 1
        s = a.step(s, "pick", 70)
        held = a.message(s, "总量改成 70")
        request = self.review(held)
        for x in (s, held, request):
            self.assertEqual(a.call(route + str(x["version"])), {"since": confirmation})
        changed = a.step(request, "approve", back=0)
        self.assertEqual(changed["rows"][0]["qty"], 70)
        version = changed["version"]
        signed = a.step(a.step(changed, "send", 70), "sign", 70)
        basis = a.call(route + str(signed["version"]))
        self.assertEqual(basis["since"], version)
        self.assertEqual(basis["review"]["mid"], held["messages"][-1]["id"])
        self.assertEqual(a.call(route + str(held["version"])), {"since": confirmation})
        a.call(route.replace("line=1", "line=9") + str(version), expect=400)
        self.assertIsNone(a.call(route + str(signed["version"] + 1))["since"])
        self.assertEqual(a.call(f"order?id={s['id']}"), signed)

    def test_quantity_proof_distinguishes_message_and_later_warehouse_reduction(self):
        a = self.api
        s = a.step(a.plan(a.rice(), 90), "pick", 80)
        s = a.step(self.review(a.message(s, "总量改成 70")), "approve", back=10)
        route = f"link/basis?id={s['id']}&line=1&v="
        v = s["version"]
        original = a.call(route + str(v))
        request = a.step(s, "amend", 60)
        self.assertEqual(a.call(route + str(request["version"])), original)
        next_order = a.step(request, "approve", back=10)
        later = a.step(next_order, "send", 30)
        basis = a.call(route + str(later["version"]))
        self.assertEqual(basis["since"], next_order["version"])
        proof = basis["review"]
        self.assertIsNone(proof["mid"])
        self.assertEqual((proof["before"], proof["after"]), (70, 60))
        self.assertIn("已退拣 10袋", " ".join(proof["changes"]))
        self.assertEqual(a.call(route + str(v)), original)
        self.assertEqual(original["review"]["before"], 100)
        self.assertEqual(original["review"]["after"], 70)

    def test_shorthand_requires_explicit_unit_and_keeps_raw(self):
        a = self.api
        s = a.message(a.rice(), "先送 70")
        self.assertEqual(s["rows"][0]["qty"], 100)
        self.assertFalse(s["messages"][-1]["intent"]["unit"])
        a.update(s, "action", action="confirm", expect=400)
        self.review(s, unit="箱", expect=400)
        self.review(s, unit="", expect=400)
        s = self.review(s)
        self.assertEqual(s["messages"][-1]["text"], "先送 70")
        self.assertEqual(s["messages"][-1]["intent"]["line"], "1")
        self.review(s, expect=400)
        self.assertNotIn("plan", s)
        s = a.plan(s, 90)
        s = a.step(s, "pick", 90)
        a.step(s, "send", 90, expect=400)
        s = a.step(s, "send", 70)
        self.assertEqual(s["plan"]["lines"][0]["signed"], 0)
        self.assertEqual(s["rows"][0]["qty"], 100)

    def test_message_replay_before_and_after_allocation(self):
        a = self.api
        old = a.rice()
        s = a.message(old, "再加5袋", "event-5")
        self.assertEqual(s, a.message(old, "再加5袋", "event-5"))
        a.message(s, "再加8袋", "event-5", expect=400)
        planned = a.plan(s)
        self.assertEqual(a.message(old, "再加5袋", "event-5"), planned)
        self.assertEqual(planned["plan"]["lines"][0]["base"], 70)
        a.update(s, "action", action="confirm", expect=409)
        s = a.message(a.rice(), "再加5袋", "new-1")
        s = a.message(s, "再加5袋", "new-2")
        self.assertEqual(s["rows"][0]["qty"], 105)
        self.assertEqual(s["pending"][0]["mode"], "duplicate")

    def test_concurrent_replay_and_stock_allocation_write_one_version_each(self):
        from concurrent.futures import ThreadPoolExecutor
        a = self.api
        original = a.rice()
        with ThreadPoolExecutor(max_workers=4) as pool:
            received = list(pool.map(
                lambda _: a.message(original, "再加5袋", "same-four-copies"), range(4)))
            saved = received[0]
            self.assertTrue(all(s == saved for s in received))
            self.assertEqual(saved["version"], original["version"] + 1)
            self.assertEqual((saved["rows"][0]["qty"], saved["pending"]), (105, []))
            confirmed = a.update(saved, "action", action="confirm")
            results = list(pool.map(lambda _: a.update(
                confirmed, op="plan", owner="模拟计调", due="2026-12-20T15:00",
                free={"1": 70}, expect=None), range(4)))
        self.assertEqual(sum("刷新" in r.get("error", "") for r in results), 3)
        planned, = [r for r in results if "plan" in r]
        self.assertEqual(planned["version"], confirmed["version"] + 1)
        t, = planned["plan"]["lines"]
        self.assertEqual((t["base"], t["short"]), (70, 35))
        history = a.call(f"history?id={planned['id']}")
        self.assertEqual(sum("分配库存" in row[2] for row in history), 1)
        self.assertEqual(planned, a.message(original, "再加5袋", "same-four-copies"))

    def test_total_after_pick_and_physical_retry(self):
        a = self.api
        old = a.step(a.plan(a.rice(), 90), "pick", 80)
        s = a.message(old, "总量改成 70")
        self.assertEqual(s["plan"], old["plan"])
        a.step(old, "send", 80, expect=409)
        a.step(s, "send", 80, expect=400)
        a.call(f"export?kind=prep&id={s['id']}", expect=400)
        self.assertTrue(next(r for r in a.call("queue") if r["id"] == s["id"])["alert"])
        s = self.review(s)
        self.assertEqual(s["plan"]["lines"][0]["amend"]["back"], 10)
        self.assertEqual(s["rows"][0]["qty"], 100)
        a.step(s, "approve", back=9, expect=400)
        s = a.step(s, "approve", back=10)
        r, t = s["rows"][0], s["plan"]["lines"][0]
        self.assertEqual((r["qty"], t["picked"], t["base"], t["short"]), (70, 70, 70, 0))
        self.assertEqual(r["source_ids"], [1, 2, 3])
        self.assertEqual(a.call(f"order?id={s['id']}&v={old['version']}"), old)
        a.step(s, "approve", back=10, expect=400)

    def test_arrivals_do_not_sign_or_erase_remaining(self):
        a = self.api
        s = a.plan(a.message(a.rice(), "先送70袋"))
        self.assertNotIn("spec", s["rows"][0])
        for kind in ("order", "prep", "flow"):
            row = next(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind={kind}"))))
            self.assertEqual((row["商品编码"], row["规格"], row["规格依据"]),
                             ("YL-0107", "25kg/袋", "分配时内部档案"))
            self.assertNotIn(None, row)
            self.assertNotIn(None, row.values())
        s = a.step(s, "request", source="模拟仓", owner="模拟员", eta="2026-12-20T08:00")
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 70)
        for i, n in enumerate((12, 18)):
            s = a.step(s, "receive", n, receipt=f"R{i}")
            t = s["plan"]["lines"][0]
            self.assertEqual((t["arrived"], t["signed"]), (12 if i == 0 else 30, 70))
            if i == 0:
                a.step(s, "receive", 12, receipt=" r0 ", expect=400)
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 30)
        t = s["plan"]["lines"][0]
        self.assertEqual(t["signed"], 100)
        rows = list(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind=ledger"))))
        self.assertEqual(sum(float(r["签收变动"]) for r in rows), 100)
        self.assertEqual(sum(float(r["到仓变动"]) for r in rows), 30)

    def test_ambiguous_scope_alternate_line_and_in_transit(self):
        a = self.api
        s = a.plan(a.message(a.rice(), "鸡蛋6板"))
        s = a.step(a.step(s, "pick", 70), "send", 70)
        s = a.message(s, "大米总量改成60袋")
        s = a.step(s, "pick", 6, line="2")
        s = a.step(s, "sign", 70)
        self.review(s, expect=400)
        s = a.update(s, "action", action="resolve_link", mid=4, decision="keep",
                     note="已发 70，客户另行核对退货")
        self.assertEqual(s["rows"][0]["qty"], 100)
        for raw in ("先送 3", "如果总量改成 60 呢？", "总量改成70箱", "大米先送2 0袋", "改成50或者60"):
            s = a.message(s, raw)
            self.assertTrue(s["messages"][-1]["intent"]["review"])
            self.assertNotIn("target", s["messages"][-1]["intent"])
            self.review(s, expect=400)
            s = a.update(s, "action", action="resolve_link", mid=s["messages"][-1]["id"],
                         decision="keep", note="核实后维持原单")
            self.assertEqual(s["messages"][-1]["text"], raw)

    def test_second_case_decimal_and_prior_source(self):
        a = self.api
        s = a.message(a.rice(), "番茄12.5斤")
        s = a.message(s, "番茄总量改为9.5")
        s = a.update(s, "action", action="resolve_link", mid=4, line="2", unit="斤", decision="apply")
        self.assertEqual([r["qty"] for r in s["rows"]], [100, 9.5])
        self.assertEqual(s["rows"][1]["source_ids"], [3, 4])
        s = a.plan(s, 9)
        s = a.message(s, "番茄先送八斤")
        s = a.step(s, "pick", 9, line="2")
        a.step(s, "send", 9, line="2", expect=400)
        s = a.step(s, "send", 8, line="2")
        s = a.step(s, "sign", 7.25, line="2")
        self.assertEqual(s["plan"]["lines"][1]["signed"], 7.25)
        self.assertEqual(s["rows"][1]["qty"] - s["plan"]["lines"][1]["signed"], 2.25)

    def test_out_of_order_proofs_cannot_cross_vehicles(self):
        a = self.api
        s = a.step(a.plan(a.rice(), 100), "pick", 100)
        for n, driver in [(70, "甲车"), (30, "乙车")]:
            s = a.update(s, op="send", line="1", qty=n, note=driver)
        first, second = (trip["id"] for trip in s["plan"]["lines"][0]["trips"])
        a.step(s, "sign", 30, expect=400)
        a.step(s, "sign", 31, trip=second, expect=400)
        a.step(s, "sign", 1, trip="unknown", expect=400)
        s = a.step(s, "sign", 12, trip=second, proof="P-2")
        a.step(s, "sign", 12, trip=second, proof=" p-2 ", expect=400)
        s = a.step(s, "sign", 70, trip=first, proof="P-1")
        progress = next(r for r in a.call("queue") if r["id"] == s["id"])
        self.assertEqual([(r["driver"], r["remaining"]) for r in progress["onRoad"]], [("乙车", "18")])
        rows = list(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind=trips"))))
        self.assertEqual([r["本车未签"] for r in rows], ["0", "18"])
        self.assertIn("P-2", rows[1]["回单明细"])
        row = next(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind=flow"))))
        self.assertEqual((row["待送"], row["未签"], row["在途"]), ("0", "18", "18"))
        a.step(s, "sign", 1, trip=first, expect=400)
        s = a.step(s, "sign", 18)
        self.assertEqual(s["plan"]["lines"][0]["signed"], 100)

    def test_approval_does_not_erase_in_transit_or_allow_phantom_picks(self):
        a = self.api
        s = a.step(a.step(a.plan(a.rice(), 100), "pick", 100), "send", 70)
        s = self.review(a.message(s, "大米总量改为80袋"))
        s = a.step(s, "sign", 65)
        s = a.step(s, "approve", back=20)
        self.assertNotIn("comparison", s)
        self.assertIn("发车", s["comparison_notice"])
        self.assertEqual(s["plan"]["lines"][0]["signed"], 65)
        self.assertEqual(s["plan"]["lines"][0]["picked"], 80)
        a.call(f"comparison?id={s['id']}&v={s['version']}", expect=400)

    def test_school_media_case_with_gap_in_line_numbers_and_decimal_deliveries(self):
        a = self.api
        preview = a.call("trial/analyze", {"case": "school", "local": False})
        s = a.call("trial/import", {"token": preview["token"]})
        self.assertNotIn("大米", [r["name"] for r in s["rows"]])
        self.assertEqual(s["pending"][0]["raw"], "面条2包")
        s = a.update(s, "action", action="review", pid=s["pending"][0]["id"],
                     mode="set", name="细面", unit="包", qty=2)
        s = a.message(s, "番茄总量改为9.5")
        s = self.review(s, unit="斤")
        s = a.plan(a.message(s, "先送番茄7.25斤"), 7.25)
        self.assertEqual([r["line"] for r in s["rows"]], ["1", "2", "4", "5", "6", "7"])
        s = a.step(s, "request", source="模拟分仓", owner="乙", eta="2026-12-20T11:00")
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 7.25)
        for n in (1.25, 1):
            s = a.step(s, "receive", n, receipt=f"配送-{n}")
            row = next(r for r in a.call("work") if r["id"] == s["id"] and r["line"] == "1")
            self.assertEqual((row["name"], row["left"], row["unit"]), ("西红柿", "2.25", "斤"))
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 2.25)
        rows = list(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind=flow"))))
        self.assertEqual((rows[0]["订购"], rows[0]["已签"], rows[0]["未签"]), ("9.5", "9.5", "0"))
        self.assertEqual([(r["行号"], r["已签"]) for r in rows[1:]],
                         [(k, "0") for k in ("2", "4", "5", "6", "7")])

    def test_legacy_totals_have_no_invented_driver(self):
        import fulfillment as flow
        t = dict(sent=70, signed=52)
        self.assertEqual(flow.trips(t), [dict(id="legacy", driver="旧记录未分车",
                                             qty=70, signed=52, proofs=[])])
        self.assertNotIn("trips", t)

    def test_later_receipt_cannot_retroactively_cover_earlier_shipment(self):
        a = self.api
        s = a.step(a.plan(a.rice()), "request", source="模拟仓", owner="乙", eta="2026-12-20T09:00")
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 70)
        s = a.step(s, "receive", 12, receipt="R12")
        err = a.step(s, "amend", 70, expect=400)
        self.assertIn("82袋", err["error"])
        s = a.message(s, "总量改成 70")
        self.review(s, expect=400)
        s = a.update(s, "action", action="resolve_link", mid=3, decision="keep",
                     note="已核实后到 12 照收，另申请减到 82")
        s = a.step(s, "amend", 82)
        a.step(s, "approve", back=0, expect=400)
        s = a.step(s, "approve", back=0, adjusted="yes")
        t = s["plan"]["lines"][0]
        self.assertEqual((t["signed"], t["base"], t["short"], t["arrived"]), (70, 70, 12, 12))
        self.assertEqual(s["rows"][0]["qty"] - t["signed"], 12)
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 12)
        self.assertEqual(s["plan"]["lines"][0]["signed"], 82)

    def test_legacy_chronology_uses_prior_sent_minus_arrived(self):
        import json
        import sqlite3
        import fulfillment as flow
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.execute("create table history(oid,version,state)")
        for version, (sent, arrived) in enumerate([(0, 0), (70, 0), (70, 12), (75, 12)], 1):
            line = dict(line="1", sent=sent, arrived=arrived)
            db.execute("insert into history values(1,?,?)",
                       (version, json.dumps(dict(plan=dict(lines=[line])))))
        self.assertEqual(flow.shipped_base(db, dict(id=1, version=4), line), 70)

    def test_cancellation_after_shipping_freezes_remaining_not_receipt(self):
        a = self.api
        s = a.step(a.plan(a.message(a.rice(), "鸡蛋6板"), 100), "pick", 100)
        s = a.message(a.step(s, "send", 70), "大米不要了")
        rice, egg = [r for r in a.call("work") if r["id"] == s["id"]]
        self.assertEqual({b["role"] for b in rice["actions"]}, {"review", "sign"})
        self.assertEqual(egg["actions"][0]["role"], "pick")
        self.review(s, expect=400)
        a.update(s, "action", action="acknowledge", mid=4, note="不应绕过暂停", expect=400)
        a.step(s, "send", 30, expect=400)
        s = a.step(s, "pick", 6, line="2")
        s = a.step(s, "sign", 70)
        a.step(s, "send", 30, expect=400)
        s = a.update(s, "action", action="resolve_link", mid=4, decision="keep",
                     note="模拟双方已澄清，按原单补送")
        self.assertEqual(s["rows"][0]["qty"], 100)
        s = a.step(s, "send", 30)
        self.assertEqual(s["plan"]["lines"][0]["signed"], 70)

    def test_worklist_preserves_parallel_steps_and_line_scope(self):
        a = self.api
        s = a.message(a.rice(), "鸡蛋6板")

        def work():
            return [r for r in a.call("work") if r["id"] == s["id"]]

        def roles(r):
            return {action["role"]: action["text"] for action in r["actions"]}

        draft, = work()
        self.assertNotIn("left", draft)
        self.assertEqual(set(roles(draft)), {"review"})
        s = a.plan(s)
        s = a.step(s, "request", source="模拟仓", owner="模拟计调", eta="2026-12-20T10:00")
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 70)
        s = a.step(s, "receive", 12, receipt="R12")
        rice, egg = work()
        self.assertEqual((rice["left"], rice["signed"], rice["version"]), ("30", "70", s["version"]))
        self.assertEqual(roles(rice)["pick"], "可拣 12袋")
        self.assertEqual(rice["eta"], "2026-12-20T10:00")
        self.assertIn("跟进到仓 18袋", roles(rice)["plan"])
        self.assertEqual(roles(egg), {"pick": "可拣 6板"})
        s = a.message(s, "大米总量改成90袋")
        rice, egg = work()
        self.assertEqual(set(roles(rice)), {"review"})
        self.assertEqual(set(roles(egg)), {"pick"})
        s = a.update(s, "action", action="resolve_link", mid=4, decision="keep", note="核实维持原单")
        s = a.step(s, "receive", 18, receipt="R18")
        self.assertEqual(roles(work()[0]), {"pick": "可拣 30袋"})
        self.assertEqual(work()[0]["eta"], "")
        s = a.step(s, "pick", 30)
        self.assertEqual(roles(work()[0]), {"ship": "待发 30袋"})
        s = a.update(s, op="send", line="1", qty=30, note="司机甲")
        self.assertIn("司机甲", roles(work()[0])["sign"])
        s = a.step(s, "sign", 30)
        self.assertEqual([r["line"] for r in work()], ["2"])
        for op in ("pick", "send", "sign"):
            s = a.step(s, op, 6, line="2")
        self.assertEqual(work(), [])
        self.assertEqual(s, a.call(f"order?id={s['id']}"))

    def test_same_unit_total_after_mapping_reconfirms_source_and_sku(self):
        a = self.api
        s = a.update(a.rice(), "action", action="confirm")
        s = a.update(s, "remap", rows=[dict(line="1", sku="YL-0107")])
        old = s["version"]
        s = self.review(a.message(s, "总量改成70袋"))
        self.assertFalse(s["confirmed"])
        a.call(f"export?id={s['id']}", expect=400)
        self.assertEqual(s["rows"][0]["sku"], "YL-0107")
        self.assertEqual(s["rows"][0]["source_ids"], [1, 2, 3])
        self.assertEqual(s["rows"][0]["origin"]["qty"], 70)
        self.assertEqual(s["message_rows"][0]["qty"], 70)
        self.assertEqual(a.call(f"order?id={s['id']}&v={old}")["rows"][0]["qty"], 100)
        s = a.update(s, "action", action="confirm")
        row = next(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}"))))
        self.assertEqual((row["商品编码"], row["数量"], row["原消息序号"]), ("YL-0107", "70", "1|2|3"))
        s = a.update(s, "action", action="reopen")
        self.assertEqual(s["rows"][0]["qty"], 70)
        self.assertEqual(s["rows"][0]["source_ids"], [1, 2, 3])

    def test_first_trip_conversion_follows_message_and_selected_unit(self):
        with running_demo() as a:
            a.call("goods", dict(revision=0, rows=[
                dict(name="大米", spec="5袋/箱", unit="箱", sku="R-BOX", free=16)
            ]))
            s = a.update(a.message(a.rice(), "先送70袋"), "action", action="confirm")
            choice = dict(line="1", sku="R-BOX", spec_review=True, converted=20)
            for cap in (None, -1, "0", 20, 21):
                a.update(s, "remap", rows=[dict(choice, first_converted=cap)], expect=400)
            s = a.update(s, "remap", rows=[dict(choice, first_converted=14)])
            self.assertEqual(s["rows"][0]["first_review"], dict(mid=3, qty=14, unit="箱"))
            self.assertEqual(s["messages"][2]["text"], "先送70袋")
            self.assertEqual(s["message_rows"][0]["qty"], 100)
            s = a.message(s, "总量改成15箱")
            a.update(s, "action", action="resolve_link", decision="apply",
                     mid=4, line="1", unit="箱", expect=400)
            s = a.update(s, "action", action="resolve_link", decision="keep",
                         mid=4, note="换算尚未核清，维持原单")
            s = a.update(s, op="plan", free={"1": 16}, owner="模拟计调", due="2026-12-20T11:00")
            s = a.step(s, "pick", 16)
            row = next(csv.DictReader(io.StringIO(a.call(f"export?id={s['id']}&kind=prep"))))
            self.assertEqual((row["首批上限"], row["单位"]), ("14", "箱"))
            a.step(s, "send", 16, expect=400)
            s = a.message(s, "先送12箱")
            a.step(s, "send", 14, expect=400)
            s = a.step(s, "send", 12)
            self.assertEqual(s["plan"]["lines"][0]["sent"], 12)

    def test_package_ambiguity_and_independent_conversion(self):
        # The extra SKU must not leak into the stock/quantity regression cases.
        with running_demo() as a:
            item = dict(line="001", name="大米", code="HG", unit="袋", spec="", qty=20)
            doc = dict(customer="样例学校", external="S1", demo=True, remember=True)
            row = dict(item, sku="YL-0107")
            a.call("school", dict(doc, rows=[row]))
            a.call("goods", dict(revision=0, rows=[
                dict(name="大米", spec="10kg/袋", unit="袋", sku="SMALL", free=11)
            ]))
            preview = a.call("match", dict(doc, rows=[item]))[0]
            self.assertEqual(preview["sku"], "")
            self.assertIn("同名", preview["spec_warning"])
            a.call("school", dict(doc, rows=[row]), expect=400)
            wrong = dict(row, spec="10kg/袋", spec_review=True)
            a.call("school", dict(doc, rows=[wrong]), expect=400)
            a.call("school", dict(doc, rows=[dict(row, spec_review=True)]))
            self.assertEqual(a.call("match", dict(doc, rows=[item]))[0]["sku"], "")
            boxed = dict(item, sku="SMALL", spec="10kg/袋", unit="箱")
            a.call("school", dict(doc, rows=[boxed]), expect=400)
            converted = a.call("school", dict(doc, rows=[dict(boxed, converted=40)]))
            self.assertEqual(converted["rows"][0]["qty"], 40)
            self.assertEqual(converted["rows"][0]["origin"]["qty"], 20)
            a.call("school", dict(doc, rows=[boxed]), expect=400)
            s = a.update(a.rice(), "action", action="confirm")
            plan = dict(op="plan", owner="甲", due="2026-12-20T09:00", free={"1": 20})
            a.update(s, **plan, expect=400)
            a.call(f"export?id={s['id']}", expect=400)
            choice = dict(line="1", sku="SMALL")
            a.update(s, "remap", rows=[choice], expect=400)
            s = a.update(s, "remap", rows=[dict(choice, spec_review=True)])
            s = a.update(s, **plan)
            self.assertEqual(s["rows"][0]["sku"], "SMALL")
            self.assertEqual(s["rows"][0]["source_ids"], [1, 2])
            self.assertEqual(s["plan"]["lines"][0]["base"], 20)
