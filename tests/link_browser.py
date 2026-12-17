"""Playwright smoke tests against disposable demo.py. Run from this project's root."""
import csv
import io
import os
import tempfile
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from demo_session import ROOT, running_demo


def run(browser, folder):
    errors = []
    with running_demo(folder=folder / "store") as api:
        entry = api.url + "/dispatch.html?tab=link"
        ctx = browser.new_context(viewport={"width": 1366, "height": 830})
        ctx.on("request", lambda r: errors.append(r.url)
               if not r.url.startswith((api.url + "/", "blob:")) or "/api/wechat" in r.url else None)
        ctx.on("page", lambda pg: pg.on("pageerror", lambda e: errors.append(str(e))))
        p = ctx.new_page()
        p.set_default_timeout(8000)
        # The existing tests/link.cjs covers the WebGL path. Exercise the flat fallback here.
        p.route("**/warehouse.js", lambda route: route.abort())

        def act(k):
            p.locator(f'[data-do="{k}"]').first.click()

        def ok():
            p.click("#ok")
            expect(p.locator("#dialog")).not_to_be_visible()

        def visit(url=entry):
            p.goto(url)
            try:
                p.wait_for_selector("#decisionBody .itemHeading", timeout=15000)
            except Exception:
                print(p.url, p.inner_text("body")[:650], errors)
                raise

        def msg(text):
            p.fill("#incomingText", text)
            with p.expect_response(lambda r: r.url.endswith("/api/link/message")) as response:
                p.click("#simulate button")
            assert response.value.status == 200, response.value.text()
            expect(p.locator("#incomingText")).to_have_value("")
            return response.value.json()

        def current():
            oid = int(parse_qs(urlsplit(p.url).query)["id"][0])
            return api.call(f"order?id={oid}")

        def review():
            p.click("#attention button")
            expect(p.locator('#fields [value="apply"]')).not_to_be_checked()
            p.check('#fields [value="apply"]')
            ok()

        def plan(stock):
            act("link:confirm")
            ok()
            act("link:plan")
            p.fill("#fields [name=stock0]", str(stock))
            ok()

        def step(op, qty=None):
            act("step:" + op)
            if qty is not None:
                p.fill("#fields [name=qty]", str(qty))
            ok()

        def layout(width):
            p.set_viewport_size({"width": width, "height": 800})
            p.wait_for_timeout(100)
            assert p.evaluate("""() => document.documentElement.scrollWidth <= innerWidth &&
                [...document.querySelectorAll('#dialog[open],#decisionBody,yl-handoff,.workRow,.workList')]
                .every(el => el.scrollWidth <= el.clientWidth + 1)"""), width

        def download(selector, name):
            with p.expect_download() as item:
                p.locator(selector).first.click()
            dest = folder / name
            item.value.save_as(dest)
            return dest.read_text(encoding="utf-8-sig")

        def shot(name, target=None):
            if os.getenv("YR_SHOTS"):
                path = ROOT / ".local" / "verify-1217" / f"{name}.png"
                path.parent.mkdir(parents=True, exist_ok=True)
                area = p.locator(target) if target else p
                area.screenshot(path=str(path), style="#toast{display:none!important}")

        def handoff(name):
            p.keyboard.press("Alt+j")
            p.wait_for_selector("yl-handoff dialog[open]")
            body = download("yl-handoff #save", name + ".txt")
            p.click("yl-handoff #close")
            return body

        def compare_file(path, answer):
            p.set_input_files("#prepFile", path)
            expect(p.locator("#prepResult")).to_contain_text(answer)

        visit()
        before = api.call("list")
        assert "预览不占库存" in handoff("preview")
        assert before == api.call("list")
        msg("先送 70")
        expect(p.locator("#response")).to_contain_text("首批送 70袋")
        p.click("#attention button")
        expect(p.locator("#fields")).to_contain_text("原话没说单位")
        layout(360)
        shot("check-unit")
        p.click("#ok")
        assert p.locator("#dialog").is_visible()
        p.check("#fields [value=apply]")
        ok()
        expect(p.locator(".splitNote")).to_contain_text("首批 70")
        expect(p.locator("#response")).to_contain_text("首批先送 70袋")
        plan(70)
        step("request")
        step("pick")
        step("send")
        step("sign")
        oid = current()["id"]
        assert "未签 30袋" in handoff("first")
        msg("剩下的什么时候到？")
        text = p.input_value("[name=draft]")
        assert "签收 70袋" in text and "30袋" in text and "到仓" in text
        assert "YL-" not in text and "东区" not in text
        p.click("#cancel")
        step("receive", 12)
        handover = handoff("12")
        assert "待拣 12" in handover and "YL-0107 · 档案 25kg/袋" in handover
        act("link:reply")
        text = p.input_value("[name=draft]")
        assert all(part in text for part in ("已签收 70袋", "尚未签收 30袋", "在仓待拣 12袋", "18袋 未到仓"))
        assert not any(part in text for part in ("YL-", "东区", "陈师傅", "25kg", "内部"))
        shot("reply-12")
        # Another tab changes the order before copying. No write to the clipboard.
        other_version = api.message(current(), "剩下的什么时候到？")
        p.click("#ok")
        expect(p.locator("#error")).to_contain_text("重新生成回复")
        p.click("#cancel")
        expect(p.locator("#sub")).to_contain_text("V" + str(other_version["version"]))
        expect(p.locator("#response")).to_contain_text("在仓待拣 12袋")
        p.goto(api.url + "/dispatch.html")
        p.locator('a[href="?tab=work"]').first.click()
        expect(p.locator("#workStamp")).to_contain_text("已核对")
        expect(p.locator(".workRow").filter(has_text="YR-00003 · V4 · 行 10")).to_contain_text(
            "预计到仓晚于承诺送达")
        layout(1366)
        shot("work-desktop")
        search = f"YR-{oid:05}"
        p.fill("#workSearch", search)
        p.click('#workRoles [data-role=pick]')
        task = p.locator(".workRow")
        expect(task).to_have_count(1)
        expect(task).to_contain_text("可拣 12袋")
        expect(task).to_contain_text("跟进到仓 18袋")
        expect(task).to_contain_text("未签 30 袋")
        expect(task).to_contain_text("YL-0107 · 25kg/袋")
        layout(360)
        shot("work-mobile")
        task.click()
        expect(p.locator("#decisionBody .itemHeading")).to_contain_text("大米")
        assert current()["id"] == oid
        p.click("#backToWork")
        expect(p.locator("#workSearch")).to_have_value(search)
        expect(p.locator('#workRoles [data-role=pick]')).to_have_attribute("aria-pressed", "true")
        task.click()
        act("step:receive")
        p.fill("#fields [name=receipt]", f"RK-{oid}-1-1")
        p.click("#ok")
        expect(p.locator("#error")).to_contain_text("请勿重复到仓")
        p.fill("#fields [name=receipt]", f"RK-{oid}-1-2")
        ok()
        p.click("#backToWork")
        expect(task).to_contain_text("可拣 30袋")
        expect(task).not_to_contain_text("跟进到仓")
        task.click()
        p.wait_for_selector("#backToWork")
        print("PASS worklist: same row for two roles, filtered return, updated balance")
        p.reload()
        p.wait_for_selector('[data-do="step:pick"]')
        assert "未签 30袋" in handoff("18")
        expect(p.locator("#response")).to_contain_text("在仓待拣 30袋")
        expect(p.locator("#response")).not_to_contain_text("未到仓")
        layout(390)
        for op in ("pick", "send", "sign"):
            step(op)
        expect(p.locator("#response")).to_contain_text("全部签收")
        assert "累计签收 100袋" in handoff("complete")
        act("history")
        ledger = list(csv.DictReader(io.StringIO(download('#fields a[href*="kind=ledger"]', "ledger.csv"))))
        assert sum(float(r["签收变动"]) for r in ledger) == 100
        assert [float(r["到仓变动"]) for r in ledger if float(r["到仓变动"])] == [12, 18]
        p.click("#cancel")
        print("PASS mobile: missing unit, first shipment, duplicate receipt corrected, download/reopen")
        layout(1280)
        visit()
        msg("总量改成 70")
        review()
        assert current()["rows"][0]["qty"] == 70
        visit()
        msg("先送70袋")
        plan(90)
        act("history")
        download('.prepTools [href*="kind=prep"]', "unpicked.csv")
        compare_file(folder / "unpicked.csv", "原件一致")
        p.click("#cancel")
        step("pick", 80)
        act("history")
        compare_file(folder / "unpicked.csv", "停用此文件")
        current_csv = download('.prepTools [href*="kind=prep"]', "picked.csv")
        other = api.step(api.plan(api.rice()), "pick", 20)
        other_csv = api.call(f"export?kind=prep&id={other['id']}")
        (folder / "other.csv").write_bytes(other_csv.encode("utf-8-sig"))
        compare_file(folder / "other.csv", "单号不同")
        assert ",80," in current_csv
        (folder / "edited.csv").write_bytes(current_csv.replace(",80,", ",81,").encode("utf-8-sig"))
        compare_file(folder / "edited.csv", "停用此文件")
        compare_file(folder / "picked.csv", "原件一致")
        shot("prep-verified")
        p.click("#cancel")
        act("step:send")
        assert p.input_value("[name=qty]") == "70"
        p.fill("[name=qty]", "80")
        p.click("#ok")
        assert p.locator("#dialog").is_visible()
        p.click("#cancel")
        p.keyboard.press("Alt+j")
        p.wait_for_selector("yl-handoff #save:enabled")
        old = current()
        held = api.message(old, "总量改成 70")
        # Export immediately, before the periodic page refresh gets a chance to run.
        if p.locator("yl-handoff #save").is_enabled():
            p.locator("yl-handoff #save").evaluate("el => el.click()")
        expect(p.locator("yl-handoff #save")).to_be_disabled()
        expect(p.locator("yl-handoff #copy")).to_be_disabled()
        expect(p.locator("yl-handoff #note")).to_contain_text("刷新")
        p.click("yl-handoff #refresh")
        expect(p.locator("yl-handoff #list")).to_contain_text("总量改成 70")
        p.click("yl-handoff #close")
        api.call(f"export?id={old['id']}&v={old['version']}&kind=prep", expect=400)
        expect(p.locator('[data-do="step:send"]')).to_have_count(0)
        assert current()["plan"] == held["plan"]
        review()
        act("approve")
        p.fill("[name=back]", "9")
        p.fill("[name=note]", "模拟退拣")
        p.click("#ok")
        expect(p.locator("#error")).to_contain_text("实退数量")
        p.fill("[name=back]", "10")
        ok()
        assert current()["rows"][0]["qty"] == 70
        assert current()["plan"]["lines"][0]["base"] == 70
        act("history")
        with p.expect_download() as archive:
            p.locator('#fields a[href*="comparison"]').click()
        path = folder / "proof.zip"
        archive.value.save_as(path)
        with zipfile.ZipFile(path) as z:
            assert not z.testzip()
            reopened = {name.split("-")[0]: next(csv.DictReader(io.StringIO(
                z.read(name).decode("utf-8-sig")))) for name in z.namelist()}
        original, prep, after = (reopened[k] for k in ("before", "prep", "after"))
        assert original["版本"] == prep["版本"] != after["版本"]
        assert original["订单号"] == after["订单号"] == prep["订单号"]
        assert (original["数量"], prep["已拣数量"], after["数量"]) == ("100", "80", "70")
        compare_file(folder / "picked.csv", "停用此文件")
        layout(360)
        shot("stale-prep")
        layout(1280)
        p.click("#cancel")
        msg("总量改成65箱？")
        p.click("#attention button")
        expect(p.locator("[name=decision][value=apply]")).to_have_count(0)
        p.fill("[name=note]", "已核实维持原单")
        ok()
        expect(p.locator("#attention")).to_be_hidden()
        print("PASS desktop: distinct intents, first cap, reduction and retry, uncertain text preserved")
        for delivered in (False, True):
            demo = api.rice()
            visit(entry + "&id=" + str(demo["id"]))
            attempts = []

            def intercept(route):
                attempts.append(route.request.post_data_json["event_id"])
                if delivered:
                    assert route.fetch().status == 200
                route.abort()

            p.route("**/api/link/message", intercept, times=1)
            p.fill("#incomingText", "再加5袋")
            p.click("#simulate button")
            expect(p.locator("#messageStatus")).to_be_visible()
            p.reload()
            expect(p.locator("#messageStatus")).to_be_visible()
            if delivered:
                expect(p.locator("#messageStatus")).to_contain_text("无需重发")
                expect(p.locator("#incomingText")).to_have_value("")
            else:
                expect(p.locator("#incomingText")).to_have_value("再加5袋")
                assert current() == demo
                p.click("#simulate button")
                expect(p.locator("#incomingText")).to_have_value("")
            saved = current()
            assert saved["rows"][0]["qty"] == 105 and not saved["pending"]
            assert saved["version"] == demo["version"] + 1
            assert saved["messages"][-1]["event_id"] == attempts[0]
            assert not p.evaluate("history.state?.linkRetry")
        print("PASS disconnected submit: recovered original, same ID retry, lost reply verified without resend")
        visit()
        msg("先送70袋")
        msg("总量改成60袋")
        review()
        expect(p.locator("#response")).to_contain_text("原先要求首批 70袋")
        expect(p.locator("#response")).not_to_contain_text("首批先送 60袋")
        expect(p.locator(".splitNote")).to_contain_text("当前总量 60")
        visit()
        msg("番茄12斤")
        act("link:item:0")
        act("link:confirm")
        ok()
        msg("番茄总量改成 9")
        expect(p.locator(".itemHeading")).to_contain_text("西红柿")
        expect(p.locator("#response")).to_contain_text("总量改为 9斤")
        act("link:item:0")
        expect(p.locator("#response")).to_contain_text("大米")
        expect(p.locator("#response")).not_to_contain_text("9斤")
        act("link:item:1")
        review()
        assert [r["qty"] for r in current()["rows"]] == [100, 9]
        print("PASS ordering and product focus: revised total below first, no cross-line reply")
        visit()
        plan(100)
        step("pick")
        step("send", 70)
        msg("大米不要了")
        expect(p.locator('[data-do="step:send"]')).to_have_count(0)
        expect(p.locator("#response")).to_contain_text("只取消未发部分")
        step("sign")
        p.click("#attention button")
        expect(p.locator("#fields [value=apply]")).to_have_count(0)
        p.fill("#fields [name=note]", "模拟客户确认继续按原单配送")
        ok()
        expect(p.locator('[data-do="step:send"]')).to_contain_text("30")
        print("PASS cancellation after partial dispatch: warehouse hold, allow receipt, reviewed release")
        visit()
        plan(100)
        step("pick")
        for number, name in [(70, "司机甲"), (30, "司机乙")]:
            act("step:send")
            p.fill("[name=qty]", str(number))
            p.fill("[name=note]", name)
            ok()
        trips = current()["plan"]["lines"][0]["trips"]
        expect(p.locator(".driverList")).to_contain_text("司机乙")
        assert "司机" not in p.inner_text("#response")
        shot("two-vehicles")
        layout(360)
        act("step:sign")
        expect(p.locator("[name=trip]")).to_have_value("")
        expect(p.locator("[name=qty]")).to_be_disabled()
        p.select_option("[name=trip]", trips[1]["id"])
        assert p.input_value("[name=qty]") == "30"
        p.fill("[name=qty]", "31")
        p.click("#ok")
        assert p.locator("#dialog").is_visible()
        p.fill("[name=qty]", "12")
        p.fill("[name=proof]", "P-12")
        shot("sign-by-vehicle")
        ok()
        act("step:sign")
        p.select_option("[name=trip]", trips[0]["id"])
        p.fill("[name=proof]", "P-12")
        p.click("#ok")
        expect(p.locator("#error")).to_contain_text("重复签收")
        p.fill("[name=proof]", "P-70")
        ok()
        expect(p.locator(".openBalance")).to_contain_text("未签 18袋")
        assert "本车未签 18袋" in handoff("driver")
        layout(1366)
        act("history")
        table = list(csv.DictReader(io.StringIO(download('#fields a[href*="kind=trips"]', "trips.csv"))))
        assert [row["本车未签"] for row in table] == ["0", "18"]
        p.click("#cancel")
        p.goto(api.url + "/dispatch.html")
        p.select_option("#status", "road")
        p.fill("#filter", "司机乙")
        expect(p.locator(".queueItem")).to_have_count(1)
        expect(p.locator(".queueItem")).to_contain_text("待签 18")
        p.locator(".queueItem").click()
        step("sign")
        assert current()["plan"]["lines"][0]["signed"] == 100
        act("history")
        download('.prepTools [href*="kind=prep"]', "signed.csv")
        compare_file(folder / "signed.csv", "原件一致")
        api.message(current(), "剩下的什么时候到？")
        expect(p.locator("#prepResult")).to_contain_text("停用旧单")
        expect(p.locator("#checkPrep")).to_be_disabled()
        p.click("#cancel")
        print("PASS local prep comparison: stale/other/edited, unchanged CSV, later update")
        print("PASS two vehicles: second first, partial, duplicate corrected, driver lookup, trips CSV")
        def choose(index, sku):
            act(f"select:{index}")
            p.fill("#findSku", sku)
            p.locator("#options button").filter(has_text=sku).first.click()

        p.goto(api.url + "/dispatch.html?tab=goods")
        p.wait_for_selector('[data-do="upload"]')
        p.set_input_files("#upload", ROOT / "docs" / "模拟-内部小袋米.csv")
        p.wait_for_selector("#dialog[open]")
        ok()
        p.goto(api.url + "/dispatch.html?tab=school")
        p.wait_for_selector("#maps .mapLine")
        p.set_input_files("#upload", ROOT / "docs" / "模拟-阳光同名异规.csv")
        p.wait_for_selector("#dialog[open]")
        ok()
        expect(p.locator("#progress")).to_contain_text("2 行待核")
        expect(p.locator("#row1")).to_contain_text("R10")
        expect(p.locator("#row2")).to_contain_text("YL-0107")
        choose(0, "YL-0107")
        expect(p.locator("#progress")).to_contain_text("2 行待核")
        p.check("[data-review='0']")
        choose(3, "R10")
        shot("pack-review")
        expect(p.locator("[data-convert]")).to_have_value("")
        layout(360)
        p.fill("[data-convert]", "6")
        expect(p.locator("#progress")).to_contain_text("已全部匹配")
        act("accept")
        with p.expect_response(lambda r: r.url.endswith("/api/school")) as created:
            p.click("#ok")
        assert created.value.status == 200, created.value.text()
        p.wait_for_selector("#plan")
        rows = current()["rows"]
        assert [(r["sku"], r["qty"]) for r in rows] == [
            ("YL-0107", 4), ("R10", 3), ("YL-0107", 2), ("R10", 6)]
        table = list(csv.DictReader(io.StringIO(download('a[href*="kind=order"]', "mapped.csv"))))
        assert table[0]["规格复核"] and table[0]["行号"] == "001"
        assert table[-1]["单位"] == "袋" and table[-1]["来源单位"] == "箱"
        visit()
        act("link:confirm")
        ok()
        expect(p.locator("#decisions")).to_contain_text("多个包装")
        assert p.locator('[data-do="link:plan"]').count() == 0
        print("PASS synthetic platform CSV: multiple packages, explicit conversion, message order gate")
        mapped_id = current()["id"]
        p.goto(api.url + "/dispatch.html?tab=school&chat=" + str(mapped_id))
        choose(0, "R10")
        p.check("[data-review='0']")
        act("accept")
        p.click("#ok")
        expect(p.locator("#free0")).to_have_value("10")
        visit(entry + "&id=" + str(mapped_id))
        msg("总量改成 70")
        review()
        expect(p.locator(".itemHeading")).to_contain_text("R10")
        act("link:confirm")
        expect(p.locator("#fields")).to_contain_text("10kg/袋")
        ok()
        assert current()["rows"][0]["qty"] == 70
        print("PASS mapped message: SKU stock, revised quantity, preserved SKU and reconfirmation")
        p.goto(api.url + "/dispatch.html?tab=goods")
        p.wait_for_selector('[data-do="upload"]')
        p.set_input_files("#upload", ROOT / "docs" / "模拟-内部箱装米.csv")
        p.wait_for_selector("#dialog[open]")
        ok()
        visit()
        msg("先送70袋")
        act("link:confirm")
        ok()
        boxed_id = current()["id"]
        p.goto(api.url + "/dispatch.html?tab=school&chat=" + str(boxed_id))
        choose(0, "R-BOX")
        p.check("[data-review='0']")
        p.fill("[data-convert]", "20")
        expect(p.locator("[data-first]")).to_have_value("")
        act("accept")
        expect(p.locator("[data-first]")).to_be_focused()
        p.fill("[data-first]", "20")
        expect(p.locator("#progress")).to_contain_text("1 行待核")
        p.fill("[data-first]", "14")
        expect(p.locator("#progress")).to_contain_text("已全部匹配")
        layout(360)
        shot("first-conversion")
        act("accept")
        expect(p.locator("#fields")).to_contain_text("首批 14 箱")
        p.click("#ok")
        expect(p.locator("#free0")).to_have_value("16")
        visit(entry + "&id=" + str(boxed_id))
        expect(p.locator(".splitNote")).to_contain_text("人工核实首批 14")
        expect(p.locator("#response")).to_contain_text("100袋，已核实为 20箱")
        expect(p.locator("#response")).to_contain_text("首批 70袋，已核实为 14箱")
        act("link:plan")
        expect(p.locator("[name=stock0]")).to_have_value("16")
        ok()
        step("pick", 16)
        act("step:send")
        expect(p.locator("[name=qty]")).to_have_value("14")
        p.fill("[name=qty]", "16")
        p.click("#ok")
        assert p.locator("#dialog").is_visible()
        p.fill("[name=qty]", "14")
        ok()
        step("sign")
        assert current()["plan"]["lines"][0]["signed"] == 14
        print("PASS manual box conversion: separate first cap, corrected 20 to 14, SKU free=16, signed=14")
        ctx.close()
        assert not errors, errors
    with running_demo(folder=folder / "store") as restarted:
        persisted = restarted.call(f"order?id={oid}")
        assert persisted["plan"]["lines"][0]["signed"] == 100
        assert len(persisted["plan"]["lines"][0]["receipts"]) == 2
        assert persisted["messages"][2]["text"] == "先送 70"
        converted = restarted.call(f"order?id={boxed_id}")
        assert converted["rows"][0]["first_review"]["qty"] == 14
        assert converted["rows"][0]["origin"]["qty"] == 100
        print("PASS process restart and SQLite reload")


if __name__ == "__main__":
    (ROOT / ".local").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / ".local") as tmp, sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            run(browser, Path(tmp))
        finally:
            browser.close()
