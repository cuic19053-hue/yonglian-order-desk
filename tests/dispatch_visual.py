"""Browser acceptance for the simulated order, first dispatch and subsequent receipts."""
import argparse
import csv
import io
import json
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from demo_session import ROOT, running_demo


OUTPUT = ROOT / "docs" / "画面与动效"
WINDOWS = {"桌面": (1440, 900), "手机": (390, 844)}


class Journey:
    def __init__(self, browser, api, out, window, *, baseline=False, reduced=False, movie=None):
        self.api, self.out, self.window = api, out, window
        self.baseline, self.reduced = baseline, reduced
        self.entry = api.url + "/dispatch.html?tab=link"
        self.errors = []
        w, h = WINDOWS[window]
        self.movie = movie
        size = {"width": w, "height": h}
        video = dict(record_video_dir=str(ROOT / ".local" / "front-1217" / "video"),
                     record_video_size=size) if movie else {}
        self.ctx = browser.new_context(viewport=size, **video,
                                       has_touch=window == "手机", locale="zh-CN",
                                       reduced_motion="reduce" if reduced else "no-preference")
        self.page = p = self.ctx.new_page()
        p.add_init_script("""window.moves = [];
          document.addEventListener('animationstart', e => {
            const t = e.target;
            if (t.closest('#freight,#receipt')) {
              window.moves.push([e.animationName,t.dataset.stop || t.dataset.value || t.dataset.trip || '']);
            }
          });""")
        p.set_default_timeout(15000)
        p.on("pageerror", lambda e: self.errors.append(str(e)))
        self.ctx.on("request", lambda r: self.errors.append(r.url)
                    if not r.url.startswith((api.url + "/", "blob:")) or "/api/wechat" in r.url else None)
        self.measures = {}

    def click(self, selector):
        item = self.page.locator(selector).first
        if self.window == "手机":
            item.tap()
        else:
            item.click()

    def act(self, action):
        self.click(f'[data-do="{action}"]')

    def ok(self):
        if self.movie:
            self.page.wait_for_timeout(480)
        self.click("#ok")
        expect(self.page.locator("#dialog")).not_to_be_visible()
        if self.movie:
            self.page.wait_for_timeout(1120)

    def close(self):
        self.ctx.close()
        if self.movie:
            self.movie.parent.mkdir(parents=True, exist_ok=True)
            self.page.video.save_as(self.movie)
            self.page.video.delete()

    def motion(self, expected=(), absent=()):
        if self.baseline:
            return
        self.page.wait_for_timeout(100)
        actual = self.page.evaluate("window.moves.splice(0)")
        if self.reduced:
            assert not actual, actual
            return
        for event in expected:
            assert list(event) in actual, (event, actual)
        for event in absent:
            assert list(event) not in actual, (event, actual)

    def msg(self, text):
        p = self.page
        p.fill("#incomingText", text)
        with p.expect_response(lambda r: r.url.endswith("/api/link/message")) as event:
            self.click("#simulate button")
        assert event.value.status == 200
        expect(p.locator("#incomingText")).to_have_value("")
        return event.value.json()

    def step(self, op, n=None, **fields):
        self.act("step:" + op)
        if n is not None:
            fields["qty"] = n
        for k, value in fields.items():
            self.page.fill(f"#fields [name={k}]", str(value))
        self.ok()

    def current(self):
        ident = parse_qs(urlsplit(self.page.url).query)["id"][0]
        return self.api.call("order?id=" + ident)

    def capture(self, label):
        p = self.page
        p.evaluate("() => {document.activeElement.blur(); window.scrollTo(0,0)}")
        p.mouse.move(1, 1)
        p.wait_for_timeout(1300 if self.out else 100)
        self.measures[label] = p.evaluate("""() => {
          const out = { width: innerWidth, height: innerHeight, scroll: document.documentElement.scrollWidth };
          for (const sel of ['.msgBody', '#attention button', '.openBalance', '#decisionBody .btn.primary',
                            '.driverList', '#freight', '#loads', '#tripList', '#response', '.zone-pin']) {
            const box = document.querySelector(sel)?.getBoundingClientRect();
            if (box?.height) out[sel] = [Math.round(box.top),Math.round(box.bottom)];
          }
          return out;
        }""")
        info = self.measures[label]
        assert info["scroll"] <= info["width"], info
        if not self.baseline and label in ("两车", "到仓12", "预览", "首车签后"):
            for selector in ("#freight", "#decisionBody .btn.primary"):
                assert info[selector][1] <= info["height"], info
        if self.out:
            stage = "改前" if self.baseline else "改后"
            self.out.mkdir(parents=True, exist_ok=True)
            p.screenshot(path=str(self.out / f"{stage}-{self.window}-{label}.png"),
                         style="#toast,body #toast.show{display:none!important}")

    def visit(self, s=None, line=1):
        self.page.goto(self.entry + (f"&id={s['id']}&line={line}" if s else ""))
        self.page.wait_for_selector("#freight")

    def reduction(self):
        """The first-trip instruction, unreviewed total and approved total differ."""
        p = self.page
        self.visit()
        self.msg("先送61袋")
        self.act("link:confirm")
        self.ok()
        start = self.current()["version"]
        self.act("link:plan")
        p.fill("[name=stock0]", "90")
        self.ok()
        self.step("pick", 80)
        self.motion()
        expect(p.locator(".headline")).to_contain_text("61袋")
        self.act("step:send")
        expect(p.locator("#fields [name=qty]")).to_have_value("61")
        p.fill("#fields [name=qty]", "62")
        self.click("#ok")
        expect(p.locator("#dialog")).to_be_visible()
        self.click("#cancel")
        v = self.current()
        held = self.msg("总量改成 70")
        self.motion(absent=[("fieldChange", "qty")])
        assert held["plan"] == v["plan"]
        expect(p.locator("#quantityVersion")).to_have_text(f"订量 V{start} 起")
        expect(p.locator(".needsCheck")).to_contain_text("总量改成 70")
        expect(p.locator(".sourceNotes")).to_contain_text("首车上限 61袋")
        expect(p.locator("#capacity")).to_contain_text("暂停发车")
        expect(p.locator('[data-do="step:send"]')).to_have_count(0)
        self.capture("总量未核")
        self.click(".needsCheck")
        p.check('#fields [value="apply"]')
        self.ok()
        expect(p.locator("#quantityVersion")).to_have_text(f"订量 V{start} 起")
        expect(p.locator(".orderAmount")).to_contain_text("100袋")
        expect(p.locator('[data-stop="back"]')).to_contain_text("10袋")
        self.capture("实物复核")
        pending = self.current()
        self.act("approve")
        p.fill("[name=back]", "9")
        p.fill("[name=note]", "模拟退拣复核")
        self.click("#ok")
        expect(p.locator("#error")).to_contain_text("实退数量")
        assert self.current() == pending
        self.motion(absent=[("fieldChange", "qty")])
        p.fill("[name=back]", "10")
        self.ok()
        self.motion([("fieldChange", "qty")], [("cargoMove", "sign")])
        done = self.current()
        assert done["rows"][0]["qty"] == 70
        assert done["plan"]["lines"][0]["picked"] == 70
        expect(p.locator("#quantityVersion")).to_have_text(f"订量 V{done['version']} 起")
        expect(p.locator(".orderAmount")).to_contain_text("70袋")
        expect(p.locator(".headline")).to_contain_text("61袋")
        self.capture("减量生效")
        self.click("#mandate .sourceLine")
        expect(p.locator(".chosen .msgBody")).to_contain_text("总量改成 70")
        assert not self.errors, self.errors
        print("PASS", self.window, "quantity 100 -> 70, limit 61, wrong return rejected and corrected")

    def independent(self):
        p, a = self.page, self.api
        s = a.message(a.rice(), "番茄11斤")
        s = a.message(s, "先送西红柿6斤")
        self.visit(a.plan(s, 8), line=2)
        self.step("pick", 8)
        expect(p.locator(".headline")).to_contain_text("6斤")
        self.step("send", note="模拟班车甲")
        expect(p.locator(".headline")).to_contain_text("2斤")
        self.step("sign", 2, proof="H-2", note="模拟收货甲")
        self.step("sign", 4, proof="H-4", note="模拟收货乙")
        car = self.current()["plan"]["lines"][1]["trips"][0]
        self.step("send", note="模拟超长车次" + "B"*80)
        self.act("step:sign")
        p.fill("[name=proof]", "H-2")
        before = self.current()
        self.click("#ok")
        expect(p.locator("#error")).to_contain_text("重复签收")
        assert self.current() == before
        self.capture("回单重复")
        p.fill("[name=proof]", "H-2B")
        self.ok()
        self.step("request")
        self.step("receive", 3, receipt="HQ3")
        expect(p.locator(".openBalance")).to_contain_text("未签 3斤")
        self.step("pick")
        self.step("send", note="模拟班车丙")
        expect(p.locator(".tripRow")).to_have_count(3)
        self.capture("独立样例")
        # A timeout must not silently replace the historic snapshot with today's order.
        latest = self.current()
        assert latest["plan"]["lines"][1]["trips"][0] == car
        proof_path = f"**/api/order?id={latest['id']}&v={car['proofs'][1]['version']}"
        p.route(proof_path, lambda route: route.abort(), times=1)
        self.click(".allTrips")
        p.fill("#tripQuery", "不存在的车号")
        expect(p.locator("#matchedTrips")).to_contain_text("没有匹配记录")
        p.fill("#tripQuery", "h-4")
        expect(p.locator("#matchedTrips button")).to_have_count(1)
        self.click('#matchedTrips [data-run="0"]')
        expect(p.locator(".readFault")).to_contain_text("核对失败")
        expect(p.locator(".proofPaper")).to_have_count(0)
        self.capture("回单重试")
        self.click(".readFault button")
        expect(p.locator(".proofPaper")).to_contain_text("H-4")
        self.click(".backToTrips")
        expect(p.locator("#tripQuery")).to_have_value("h-4")
        p.fill("#tripQuery", "h-2")
        expect(p.locator("#matchedTrips button")).to_have_count(2)
        self.capture("回单查找")
        p.locator('#matchedTrips [data-run="0"]').press("Enter")
        expect(p.locator(".proofPaper")).to_contain_text("当时本车已签 2 / 6斤")
        expect(p.locator(".proofPaper")).to_contain_text("仍未签 9斤")
        # Serve the older request last. A late reply cannot take over the open proof.
        deferred = []
        p.route(proof_path, lambda route: deferred.append(route), times=1)
        with p.expect_request(proof_path):
            self.click('[data-proof="1"]')
        self.click('[data-proof="0"]')
        expect(p.locator(".proofPaper")).to_contain_text("H-2")
        deferred[0].continue_()
        p.wait_for_timeout(200)
        expect(p.locator(".proofPaper")).to_contain_text("H-2")
        self.capture("分笔回单")
        p.keyboard.press("Escape")
        assert self.current() == latest
        self.act("link:item:0")
        expect(p.locator("#mandate")).to_contain_text("大米")
        expect(p.locator(".tripRow")).to_have_count(0)
        self.act("link:item:1")
        expect(p.locator("#mandate")).to_contain_text("西红柿")
        self.step("sign", proof="H-3")
        assert self.current()["plan"]["lines"][1]["signed"] == 11
        expect(p.locator("#capacity")).to_contain_text("已全部签收")
        assert not self.errors, self.errors
        print("PASS", self.window, "11斤, first 6, three vehicles, partial receipts, offline retry and duplicate")

    def revisions(self):
        """Keep the last bound message separate from a later manual reduction."""
        p, a = self.page, self.api
        s = a.step(a.plan(a.rice(), 90), "pick", 80)
        s = a.message(s, "总量改成 70")
        s = a.update(s, "action", action="resolve_link", mid=s["messages"][-1]["id"],
                     decision="apply", line="1", unit="袋")
        original = a.step(s, "approve", back=10)
        self.visit(original)
        expect(p.locator("#mandate .sourceLine b")).to_have_text("100袋 → 70袋")
        self.act("amend")
        p.fill("[name=qty]", "60")
        p.fill("[name=note]", "模拟登记单 J-6")
        self.ok()
        expect(p.locator("#mandate .orderAmount")).to_contain_text("70袋")
        expect(p.locator("#mandate .sourceLine").last).to_contain_text("60袋 · 待复核")
        self.act("approve")
        p.fill("[name=back]", "10")
        p.fill("[name=note]", "模拟仓库复核 W-6")
        self.ok()
        version = self.current()["version"]
        expect(p.locator("#mandate .sourceLine").first).to_contain_text("总量改成 70")
        expect(p.locator("#mandate .sourceLine b").first).to_have_text("70袋")
        expect(p.locator("button#dockReview b")).to_have_text("70袋 → 60袋")
        expect(p.locator(".headline")).to_contain_text("60袋")
        expect(p.locator(".chosen .msgBody")).to_contain_text("本次 70袋 · 现订量 60袋")
        expect(p.locator("#response")).to_contain_text("留言中核对的数量为 70袋，复核后的订量为 60袋")
        self.capture("二次减量")
        self.click("button#dockReview")
        expect(p.locator("#modalTitle")).to_have_text("实物复核 · V" + str(version))
        expect(p.locator(".saveCheck")).to_contain_text("模拟登记单 J-6")
        expect(p.locator(".saveCheck")).to_contain_text("模拟仓库复核 W-6")
        self.capture("复核凭证")
        self.click("#cancel")
        self.act("link:reply")
        text = p.locator("[name=draft]").input_value()
        assert "70袋" in text and "60袋" in text and "W-6" not in text and "J-6" not in text
        self.click("#cancel")
        self.step("send", 30)
        p.reload()
        expect(p.locator("#quantityVersion")).to_have_text(f"订量 V{version} 起")
        expect(p.locator("button#dockReview b")).to_have_text("70袋 → 60袋")
        self.click("#mandate .sourceLine")
        expect(p.locator(".chosen .msgBody")).to_contain_text("总量改成 70")
        assert a.call(f"order?id={s['id']}&v={original['version']}") == original
        self.motion()
        assert not self.errors, self.errors
        print("PASS", self.window, "100 to 70 from message, separate warehouse review to 60, version retained")

    def saving(self):
        """A missing HTTP response cannot be used to infer whether stock moved."""
        p, a = self.page, self.api
        s = a.plan(a.rice())
        self.visit(s)
        writes = []
        p.on("request", lambda r: writes.append(r.post_data_json)
             if r.url.endswith("/api/dispatch") else None)
        self.act("step:pick")
        p.fill("[name=qty]", "45")

        def lose_receipt(route):
            assert route.fetch().ok
            route.abort()

        # Commit succeeded. The operator can inspect the actual version without resubmitting.
        p.route("**/api/dispatch", lose_receipt, times=1)
        self.click("#ok")
        expect(p.locator(".saveCheck li")).to_contain_text("45袋")
        expect(p.locator(".saveCheck")).to_contain_text("拣货完成")
        expect(p.locator("#ok")).to_be_hidden()
        self.capture("回执丢失")
        p.evaluate('document.getElementById("form").requestSubmit()')
        self.click("#cancel")
        expect(p.locator(".headline")).to_contain_text("45袋")
        after_pick = self.current()
        assert len(writes) == 1 and after_pick["version"] == s["version"] + 1

        # Network lost before save AND first read. Retry only checks the version.
        self.act("step:send")
        p.fill("[name=qty]", "31")
        p.fill("[name=note]", "合成班车甲")
        p.route("**/api/dispatch", lambda route: route.abort(), times=1)
        p.route(f"**/api/order?id={s['id']}", lambda route: route.abort(), times=1)
        self.click("#ok")
        expect(p.locator("#error")).to_contain_text("暂时无法核对")
        expect(p.locator("#ok")).to_have_text("核对保存结果")
        expect(p.locator("#fields")).to_have_js_property("inert", True)
        self.capture("断线核单")
        self.click("#ok")
        expect(p.locator("#error")).to_contain_text("暂未查到新记录")
        expect(p.locator("[name=qty]")).to_have_value("31")
        expect(p.locator("[name=note]")).to_have_value("合成班车甲")
        assert len(writes) == 2 and self.current() == after_pick
        self.ok()
        after_send = self.current()
        t = after_send["plan"]["lines"][0]
        assert len(writes) == 3 and len(t["trips"]) == 1 and t["sent"] == 31
        assert writes[1] == writes[2]

        # A different operator picked 4. A version increase alone cannot mean we signed.
        self.act("step:sign")
        p.fill("[name=qty]", "11")
        p.fill("[name=proof]", "QD-X")
        def another_operator(route):
            a.step(after_send, "pick", 4)
            route.abort()
        p.route("**/api/dispatch", another_operator, times=1)
        self.click("#ok")
        expect(p.locator(".saveCheck")).to_contain_text("QD-X")
        expect(p.locator(".saveCheck li")).to_contain_text("拣货完成")
        expect(p.locator(".saveCheck li")).not_to_contain_text("客户签收")
        self.capture("他岗更新")
        self.click("#cancel")
        assert self.current()["plan"]["lines"][0]["signed"] == 0
        expect(p.locator(".openBalance")).to_contain_text("未签 100袋")

        # A real signature with a lost response must appear once under its original car.
        self.act("step:sign")
        p.fill("[name=qty]", "11")
        p.fill("[name=proof]", "QD-X")
        p.route("**/api/dispatch", lose_receipt, times=1)
        self.click("#ok")
        expect(p.locator(".saveCheck li")).to_contain_text("QD-X")
        self.click("#cancel")
        self.click('[data-trip="0"]')
        expect(p.locator(".proofPaper")).to_contain_text("仍未签 89袋")
        vehicle = self.current()["plan"]["lines"][0]["trips"][0]
        assert len(writes) == 5 and len(vehicle["proofs"]) == 1 and vehicle["signed"] == 11
        self.motion()
        assert not self.errors, self.errors
        print("PASS", self.window, "missing save receipt, offline retry, different operator and proof")

    def edge(self):
        p, a = self.page, self.api
        original = a.call("list")
        p.goto(self.entry + "&case=school")
        expect(p.locator("#orderQuestions")).to_contain_text("面条2包")
        expect(p.locator("#mandate")).not_to_contain_text("面条")
        expect(p.locator(".headline")).to_contain_text("待核对")
        self.click("#orderQuestions button")
        expect(p.locator(".chosen .msgBody")).to_contain_text("面条2包")
        self.capture("整单歧义")
        assert a.call("list") == original
        self.visit()
        self.msg("大米不要了")
        expect(p.locator(".waitingLine")).to_contain_text("暂无可排车商品")
        expect(p.locator(".tripRow")).to_have_count(0)
        expect(p.locator(".zone-pin:visible")).to_have_count(0)
        expect(p.locator("#quick button")).to_have_count(0)
        self.capture("空单")
        self.msg("大米10袋")
        expect(p.locator(".zone-pin:visible").first).to_be_visible()
        expect(p.locator(".orderAmount")).to_contain_text("10袋")
        self.visit(a.rice())
        sends = []
        p.on("request", lambda req: sends.append(req) if req.url.endswith("/api/link/message") else None)
        p.fill("#incomingText", "再加5袋")
        with p.expect_response("**/api/link/message") as response:
            p.evaluate("""() => {
              const f = document.getElementById("simulate");
              f.requestSubmit(); f.requestSubmit(); f.requestSubmit();
            }""")
        obj = response.value.json()
        expect(p.locator(".orderAmount")).to_contain_text("105袋")
        assert len(sends) == 1 and self.current()["rows"][0]["qty"] == 105
        self.motion([("fieldChange","qty")])
        again = a.message(obj, "再加5袋", sends[0].post_data_json["event_id"])
        assert again == obj
        self.act("link:confirm")
        self.ok()
        self.act("link:plan")
        self.ok()
        self.step("pick", 45)
        expect(p.locator(".headline")).to_contain_text("45袋")
        p.context.set_offline(True)
        expect(p.locator("#network")).to_be_visible(timeout=9000)
        expect(p.locator("#capacity")).to_contain_text("同步中断")
        expect(p.locator('[data-value="ready"]')).to_have_count(0)
        expect(p.locator('[data-do="step:send"]')).to_be_disabled()
        self.capture("同步中断")
        p.context.set_offline(False)
        self.click('[data-do="link:refresh"]')
        expect(p.locator(".headline")).to_contain_text("45袋")
        expect(p.locator('[data-do="step:send"]')).to_be_enabled()
        text = "总量改成<模拟>" + "A"*420 + "请查明单位"
        self.msg(text)
        expect(p.locator(".needsCheck q")).to_have_text(text)
        self.click(".needsCheck")
        expect(p.locator(".rawNote")).to_have_text(text)
        expect(p.locator("[value=apply]")).to_have_count(0)
        self.capture("长留言")
        p.fill("#fields [name=note]", "模拟核对后保留订量")
        self.ok()
        expect(p.locator(".headline")).to_contain_text("45袋")
        self.act("step:send")
        p.fill("#fields [name=note]", "模拟班次")
        with p.expect_response("**/api/dispatch"):
            p.evaluate("""() => {
              const form = document.getElementById("form");
              form.requestSubmit(); form.requestSubmit();
            }""")
        expect(p.locator(".tripRow")).to_have_count(1)
        assert self.current()["plan"]["lines"][0]["sent"] == 45
        self.click("yl-handoff #open")
        p.wait_for_selector("yl-handoff #save:enabled")
        expect(p.locator("yl-handoff #list")).to_contain_text("在途 45")
        self.click("yl-handoff #side")
        self.click("yl-handoff #close")
        self.click("yl-handoff #open")
        p.wait_for_selector("yl-handoff #save:enabled")
        self.click("yl-handoff #close")
        self.motion()
        assert not self.errors, self.errors
        print("PASS", self.window, "empty, repeated actions, replay, stale/reconnect, long text and handoff")

    def run(self):
        p, api = self.page, self.api
        saved = api.call("list")
        p.goto(self.entry)
        p.wait_for_selector(".zone-pin")
        expect(p.locator(".itemHeading")).to_contain_text("100")
        expect(p.locator(".stockRead")).to_contain_text("70")
        if not self.baseline:
            expect(p.locator("#mandate mark")).to_have_text("二十袋")
            expect(p.locator('[data-msg="1"] mark')).to_have_text("80 袋")
        self.capture("预览")
        assert api.call("list") == saved
        s = self.msg("先送 70")
        assert s["rows"][0]["qty"] == 100 and s["pending"]
        if not self.baseline:
            expect(p.locator("#mandate .needsCheck")).to_contain_text("未生效")
            expect(p.locator("#mandate .needsCheck mark")).to_have_text("70")
            expect(p.locator("#capacity")).to_contain_text("暂停发车")
            expect(p.locator("#mandate .orderAmount")).to_contain_text("100袋")
        self.capture("待核")
        self.click("#attention button" if self.baseline else ".needsCheck")
        p.check('#fields [value="apply"]')
        self.ok()
        if not self.baseline:
            expect(p.locator(".chosen .msgBody")).not_to_contain_text("请核对")
            expect(p.locator("#mandate")).to_contain_text("首车上限 70袋")
        self.act("link:confirm")
        self.ok()
        self.act("link:plan")
        expect(p.locator("#fields [name=stock0]")).to_have_value("70")
        self.ok()
        self.step("request", owner="陈师傅", source="东区中转仓")
        self.motion()
        self.step("pick")
        self.motion([("cargoMove", "pick"), ("fieldChange", "ready")])
        if not self.baseline:
            expect(p.locator(".headline")).to_contain_text("70袋")
            self.capture("首车待发")
        self.step("send", note="司机甲 · 早班车")
        self.motion([("cargoMove", "send"), ("depart", ""), ("showTrip", "0")])
        self.step("receive", 12, receipt="RK-12")
        self.motion([("cargoMove", "receive"), ("fieldChange", "pick")],
                    [("fieldChange", "signed"), ("fieldChange", "sign"), ("showTrip", "0")])
        initial = self.current()["plan"]["lines"][0]
        assert (initial["arrived"], initial["sent"], initial["signed"]) == (12, 70, 0)
        if not self.baseline:
            expect(p.locator("#capacity .stepHint")).to_contain_text("补拣后可发 12袋")
            expect(p.locator("#phase")).to_contain_text("到仓 12袋")
            expect(p.locator("#process .doing")).to_have_text(["03跟进到仓", "04补拣", "06签收"])
            expect(p.locator(".headline")).to_contain_text("0袋")
            expect(p.locator(".openBalance")).to_contain_text("未签 100袋")
        self.capture("到仓12")
        self.step("sign", proof="QD-01", note="模拟收货员甲")
        self.motion([("cargoMove", "sign"), ("fieldChange", "signed"), ("showTrip", "0")])
        car = self.current()["plan"]["lines"][0]["trips"][0]
        assert (car["qty"], car["signed"], car["proofs"][0]["number"]) == (70,70,"QD-01")
        self.step("receive", 18, receipt="RK-18")
        self.motion([("cargoMove", "receive")], [("fieldChange", "signed"), ("showTrip", "0")])
        arrived = self.current()["plan"]["lines"][0]
        assert arrived["trips"][0] == car
        assert (arrived["arrived"], arrived["signed"]) == (30,70)
        if not self.baseline:
            expect(p.locator(".openBalance")).to_contain_text("未签 30袋")
            expect(p.locator("#capacity .stepHint")).to_contain_text("补拣后可发 30袋")
            expect(p.locator('#tripList [data-trip="0"]')).to_contain_text("QD-01")
        self.capture("首车签后")
        self.step("pick")
        self.motion()
        self.step("send", note="司机乙 · 补送车")
        self.motion([("showTrip", "1")], [("showTrip", "0")])
        later = self.current()
        t = later["plan"]["lines"][0]
        assert t["trips"][0] == car and t["trips"][1]["qty"] == 30 and t["signed"] == 70
        self.capture("两车")
        print(self.window, json.dumps(self.measures, ensure_ascii=False), flush=True)
        if self.baseline:
            self.act("history")
            expect(p.locator("#fields")).to_contain_text("QD-01")
            self.capture("查回单")
            self.click("#cancel")
        else:
            expect(p.locator(".tripRow")).to_have_count(2)
            if self.window == "桌面":
                p.locator('[data-trip="0"]').press("Enter")
            else:
                self.click('[data-trip="0"]')
            expect(p.locator(".proofPaper")).to_contain_text("QD-01")
            expect(p.locator(".proofPaper")).to_contain_text("调入已到 12袋")
            expect(p.locator(".proofPaper")).to_contain_text("仍未签 30袋")
            self.capture("查回单")
            self.click("#cancel")
        self.step("sign", proof="QD-02", note="模拟收货员乙")
        t = self.current()["plan"]["lines"][0]
        assert t["signed"] == 100 and t["trips"][0] == car
        if not self.baseline:
            expect(p.locator("#capacity")).to_contain_text("已全部签收")
            expect(p.locator(".openBalance")).to_contain_text("未签 0袋")
            self.capture("签齐")
            p.reload()
            expect(p.locator(".tripRow")).to_have_count(2)
            self.click('[data-trip="0"]')
            expect(p.locator(".proofPaper")).to_contain_text("调入已到 12袋")
            self.click("#cancel")
        rows = list(csv.DictReader(io.StringIO(api.call(f"export?id={later['id']}&kind=trips"))))
        assert [(r["本车发出"],r["本车已签"]) for r in rows] == [("70","70"),("30","30")]
        assert not self.errors, self.errors
        print("PASS", self.window, "100 / 70 / +12 / first signed / +18 / second 30 / signed 100")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("--capture", action="store_true")
    parser.add_argument("--film", action="store_true")
    parser.add_argument("--reduced", action="store_true")
    parser.add_argument("--case", choices=["rice", "reduction", "independent", "edge", "saving", "revisions", "all"], default="rice")
    parser.add_argument("--window", choices=list(WINDOWS))
    args = parser.parse_args()
    root = ROOT / ".local" / "front-1217" / "original" if args.baseline else ROOT
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        try:
            routines = {"rice": ("首车到签齐", Journey.run), "reduction": ("改量复核", Journey.reduction),
                        "independent": ("分车回单", Journey.independent), "edge": ("异常恢复", Journey.edge),
                        "saving": ("核对保存", Journey.saving), "revisions": ("二次减量", Journey.revisions)}
            windows = [args.window] if args.window else WINDOWS
            cases = routines if args.case == "all" else [args.case]
            for window, case in ((w, c) for w in windows for c in cases):
                label, routine = routines[case]
                with running_demo(root) as api:
                    walk = Journey(browser, api, OUTPUT if args.capture else None, window,
                                   baseline=args.baseline, reduced=args.reduced,
                                   movie=OUTPUT / f"{window}-{label}.webm" if args.film else None)
                    try:
                        routine(walk)
                    except Exception:
                        print(walk.page.inner_text("body")[-650:], walk.errors)
                        raise
                    finally:
                        walk.close()
        finally:
            browser.close()
