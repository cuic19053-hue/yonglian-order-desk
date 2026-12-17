"""Two shifts in separate Chromium contexts. No browser or store shared with other projects."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from demo_session import ROOT, running_demo


def run(browser, a, out):
    errors = []
    entry = a.url + "/dispatch.html?tab=link"

    def visit(url, width=1440, height=940):
        narrow = width < 800
        ctx = browser.new_context(locale="zh-CN", viewport=dict(width=width, height=height),
                                  has_touch=True, reduced_motion="reduce" if narrow else "no-preference")
        page = ctx.new_page()
        page.set_default_timeout(14000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        def check(req):
            if not req.url.startswith((a.url+"/", "blob:")) or "/api/wechat" in req.url:
                errors.append(req.url)
        ctx.on("request", check)
        page.goto(url)
        return page

    def shot(name):
        p.screenshot(path=out/(name+".png"),animations="disabled")

    def fit():
        layout = p.evaluate("""() => {
          const d=document.getElementById("dialog");
          return [document.documentElement.scrollWidth-innerWidth, d.scrollWidth-d.clientWidth];
        }""")
        assert layout == [0, 0], layout

    def button(op):
        return p.locator(f'[data-sh="{op}"]')

    def row(field):
        return p.locator('[data-f="'+field+'"]').first

    def save(msg):
        p.fill("#shNote",msg)
        expect(button("save")).to_be_enabled()
        button("save").evaluate("el=>{el.click();el.click()}")
        expect(p.locator("#shMessage")).to_contain_text("已保存交班")

    def edit(i=1):
        button("edit").nth(i).click()
        expect(button("save")).to_be_enabled()
        expect(row("qty")).to_be_in_viewport()

    p = visit(entry)
    start = '.linkActions [data-do="link:shift"]'
    p.focus(start)
    p.keyboard.press("Enter")
    expect(p.locator(".sh-cover")).to_be_visible()
    button("sample").click()
    expect(p.locator(".sh-result strong")).to_have_text("乙车超出 5 袋")
    link = p.url
    oid = parse_qs(urlsplit(link).query)["id"][0]
    url = "link/shift?id="+oid+"&line=10"
    b = a.call(url)
    s = a.call("order?id="+oid)
    # Baseline is the unchanged first-round estimator on the exact same stored order.
    results = [a.call("link/receipt", dict(id=s["id"],version=s["version"],line=b["line"],
               number=x["number"],rows=x["rows"])) for x in b["papers"]]
    stats = [(r["accepted"],r["unresolved"]) for r in results]
    assert stats == [("45","0"),("15","0")], stats
    assert (b["amount"], b["left"], b["held"], b["excess"]) == ("60","70",2,"5")
    print("PASS same input",stats,"joint",b["held"],b["excess"],flush=True)
    assert p.locator(".sh-paper").first.evaluate("el=>getComputedStyle(el).display")=="block"
    fit()
    shot("桌面-两单联查")
    p.keyboard.press("Escape")
    expect(p.locator("#bookStatus")).to_contain_text("分车超量 5袋")
    shot("桌面-本行提醒")
    p.click("#bookStatus")
    edit()
    # Capture the actual animation timeline at three offsets, without changing data.
    p.evaluate("""() => {
      const target = document.querySelector('#shChart');
      const observer = new MutationObserver(() => {
        const anims=target.getAnimations({subtree:true});
        if (!anims.some(a=>a.effect.target.parentElement.matches('.sh-meter'))) return;
        window.framesToCheck=anims;
        anims.forEach(a=>a.pause());
        observer.disconnect();
      });
      observer.observe(target,{childList:true});
    }""")
    row("qty").fill("10")
    expect(p.locator("#shDelta")).to_contain_text("5 → 0")
    p.wait_for_function("window.framesToCheck?.length > 0")
    spans=[]
    for ms in (0,140,420):
        spans.append(p.evaluate("""ms=>{
           window.framesToCheck.forEach(a=>a.currentTime=ms);
           return document.querySelectorAll('.sh-meter')[1].querySelector('span')?.getBoundingClientRect().width || 0;
        }""",ms))
        p.locator("#shChart").screenshot(path=out/f"动效-{ms}ms.png")
    assert spans[0] > spans[1] > spans[2] == 0, spans
    print("PASS measured excess stripe widths",spans,flush=True)
    button("cancel").click()
    p.keyboard.press("Escape")
    p.click('[data-do="step:sign"]')
    p.select_option('[name=trip]',b["cars"][1]["id"])
    expect(p.locator("#shAdvice")).to_contain_text("超出 5袋")
    expect(p.locator("#shAdvice")).to_contain_text("HD-02 行1")
    expect(p.locator("[name=qty]")).to_have_value("")
    p.click("#ok")
    assert a.call("order?id="+oid)==s
    p.fill("[name=qty]","3")
    expect(p.locator("#impact")).to_contain_text("剩余待签 67袋")
    shot("桌面-签收查纸")
    p.keyboard.press("Escape")
    p.context.close()

    # A different shift has no browser storage from the first one.
    p = visit(entry,390,844)
    p.tap(start)
    p.select_option("#shDir","0")
    expect(p.locator(".sh-result")).to_contain_text("乙车超出 5 袋")
    expect(p.locator(".sh-paper")).to_have_count(2)
    fit()
    shot("窄屏-换班")
    assert p.locator("#shift").evaluate("el=>el.getAnimations({subtree:true}).length") == 0
    edit()
    row("unit").fill("箱")
    expect(p.locator("#shDelta")).to_contain_text("单位不符")
    shot("窄屏-异单位")
    row("unit").fill("袋")
    row("qty").fill("11")
    expect(p.locator("#shDelta")).to_contain_text("5 → 1")
    shot("窄屏-超一袋")
    row("qty").fill("10")
    expect(p.locator("#shDelta")).to_contain_text("5 → 0")
    assert p.locator("#shift").evaluate("el=>el.getAnimations({subtree:true}).length") == 0
    shot("窄屏-更正试算")
    expect(p.locator("#shRows [data-f=qty]")).to_be_in_viewport()
    button("save").tap()
    expect(p.locator("#shError")).to_contain_text("请写下")
    assert a.call(url)==b
    save("模拟乙车原件核对为10袋")
    assert a.call(url)["seq"]==3
    expect(p.locator(".sh-ledger")).to_contain_text("未签 70")
    shot("窄屏-更正后")
    button("retire").last.tap()
    save("模拟误收")
    button("restore").tap()
    save("模拟复核恢复")
    edit()
    row("qty").fill("5")
    expect(p.locator("#shDelta")).to_contain_text("待查 0")
    save("另一种核实结果")
    assert a.call("order?id="+oid)==s
    assert a.call(url)["seq"]==6
    print("PASS 390px next shift, wrong unit, no note, double click, withdraw/restore",flush=True)
    p.context.close()

    p = visit(link)
    p.click(start)
    expect(p.locator(".sh-result")).to_contain_text("各车数量未超限")
    edit()
    row("qty").fill("16")
    expect(p.locator("#shDelta")).to_contain_text("0 → 6")
    shot("桌面-变更试算")
    row("qty").fill("6")
    p.fill("#shNote","待核原件")
    expect(button("save")).to_be_enabled()
    # The other operator posts a different proof on the same truck.
    s = a.step(s,"sign",3,line="10",trip=b["cars"][1]["id"],proof="NEXT")
    expect(p.locator("#shAlert")).to_contain_text("已更新")
    expect(button("save")).to_be_disabled()
    shot("桌面-旧版暂停")
    button("reload").click()
    expect(row("qty")).to_have_value("6")
    expect(p.locator("#shDelta")).to_contain_text("新增签收")
    button("cancel").click()
    expect(p.locator(".sh-result")).to_contain_text("2 张待查")
    expect(p.locator(".sh-ledger")).to_contain_text("未签 67")
    shot("桌面-补签待核")
    for i in (1,0):
        edit(i)
        p.check("#shProof")
        save("已核模拟原件，凭证相互独立")
    expect(p.locator(".sh-result")).to_contain_text("各车数量未超限")
    with p.expect_download() as dl:
        button("export").click()
    txt = dl.value.path().read_text(encoding="utf-8-sig")
    for field in ("#8","V9","HD-02","15袋","10袋","5袋","已签 33袋","未签 67袋","V9 NEXT 签 3","撤下","恢复"):
        assert field in txt, (field,txt)
    (out/"交班簿样例.txt").write_bytes(dl.value.path().read_bytes())
    print("PASS stale V8, partial signature V9, saved history and reopened TXT",flush=True)
    edit()
    p.route("**/api/link/shift",lambda r:r.abort(),times=1)
    row("qty").fill("7")
    expect(p.locator("#shAlert")).to_contain_text("中断")
    button("reload").click()
    expect(row("qty")).to_have_value("7")
    expect(button("save")).to_be_enabled()
    # Drop the write response after commit. No automatic resubmission.
    def lost(r):
        r.fetch()
        r.abort()
    p.route("**/api/link/shift",lost,times=1)
    p.fill("#shNote","已比对原件")
    button("save").click()
    expect(p.locator("#shAlert")).to_contain_text("未收到")
    button("reload").click()
    expect(p.locator("#shMessage")).to_contain_text("已有新记录")
    assert a.call(url)["seq"] == 9
    assert a.call("order?id="+oid)==s
    print("PASS preview disconnect, lost write response, one revision only",flush=True)
    for width in (320,360,768,1024,1440):
        p.set_viewport_size(dict(width=width,height=844))
        fit()
    button("sample").click()
    expect(p.locator(".sh-result strong")).to_have_text("乙车超出 5 袋")
    new_id = int(parse_qs(urlsplit(p.url).query)["id"][0])
    assert new_id!=s["id"]
    assert a.call(url)["seq"] == 9
    # Drive the real simulated sign dialog on the fresh order. Only a
    # submitted per-vehicle signature can change the official balance.
    p.keyboard.press("Escape")
    p.click('[data-do="step:sign"]')
    p.select_option('[name=trip]',index=2)
    expect(p.locator("#shAdvice")).to_contain_text("超出 5袋")
    expect(p.locator("[name=qty]")).to_have_value("")
    p.fill("[name=qty]","3")
    p.fill("[name=proof]","UI-PARTIAL")
    p.click("#ok")
    expect(p.locator("#dialog")).not_to_be_visible()
    p.click(start)
    expect(p.locator(".sh-ledger")).to_contain_text("未签 67")
    expect(p.locator(".sh-paper").last).to_contain_text("UI-PARTIAL")
    expect(p.locator(".sh-result strong")).to_have_text("乙车超出 8 袋")
    assert a.call(url)["seq"] == 9
    print("PASS new order isolated, selected truck signed 3, 67 due, 8 excess",flush=True)
    p.context.close()

    # Take an existing single paper into an empty handoff log without retyping.
    p = visit(entry,390,844)
    p.click('[data-do="link:receipt"]')
    p.click("#ok")
    p.click("#rcShift")
    expect(p.locator("#shNum")).to_have_value("HD-01")
    expect(p.locator("[data-f=qty]")).to_have_count(2)
    save("跨车试算带入")
    button("add").tap()
    p.fill("#shNum","ｈＤ-０１")
    expect(p.locator("#shDelta")).to_contain_text("已有同号")
    p.fill("#shNum","新纸"+"长"*56)
    row("ref").fill("7")
    row("trip").fill("无效车号"+"测"*50)
    row("qty").fill("5")
    row("unit").fill("袋")
    expect(p.locator("#shDelta")).to_contain_text("车号不在本行")
    save("异常暂存"+"查"*110)
    p.set_viewport_size(dict(width=320,height=700))
    fit()
    p.locator("#shTools summary").click()
    fit()
    assert not errors, errors
    print("PASS reset, single-sheet bridge, duplicate, long fields and 320px history, loopback only")
    p.context.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--capture",action="store_true")
    args=parser.parse_args()
    expect.set_options(timeout=14000)
    with running_demo() as demo, sync_playwright() as pw, TemporaryDirectory(dir=ROOT/".local") as tmp:
        out=ROOT/"docs"/"第二轮" if args.capture else Path(tmp)
        out.mkdir(exist_ok=True)
        browser=pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            run(browser,demo,out)
        finally:
            browser.close()
