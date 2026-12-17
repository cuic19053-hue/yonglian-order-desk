"""Run serially in a disposable sandbox. --capture refreshes only receipt evidence."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

from demo_session import running_demo, ROOT


def exercise(browser, api, output):
    errors, downloads, changes = [], [], []
    context = browser.new_context(locale="zh-CN", viewport={"width": 1440, "height": 980},
                                  has_touch=True)
    page = context.new_page()
    page.set_default_timeout(25000)
    expect.set_options(timeout=10000)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("download", lambda d: downloads.append(d.suggested_filename))

    def network(req):
        if not req.url.startswith((api.url + "/", "blob:")) or "/api/wechat" in req.url:
            errors.append(req.url)
        if req.method == "POST" and not req.url.endswith("/link/receipt"):
            changes.append(req.url.split("/api/")[-1])

    context.on("request", network)
    page.goto(api.url + "/dispatch.html?tab=link")
    page.click('[data-do="link:receipt"]')
    page.click("#ok")
    export = page.locator("#rcExport")
    summary = page.locator("#rcSummary")
    results = page.locator(".rc-result")

    def stats(*values):
        expect(export).to_be_enabled()
        expect(page.locator(".rc-stats b")).to_have_text(list(values))

    def field(i, name):
        return page.locator(f'[data-index="{i}"] [data-field="{name}"]')

    def shot(name):
        page.screenshot(path=output / name, animations="disabled")

    def layout():
        return page.evaluate("""() => {
          const d = document.querySelector('#dialog');
          const field = document.querySelectorAll('[data-field="trip"]')[1];
          return [d.scrollWidth - d.clientWidth, document.documentElement.scrollWidth - innerWidth,
                  field.getBoundingClientRect().top, d.scrollTop];
        }""")

    stats("45袋", "45袋", "0袋", "2/2行", "0行")
    shot("两车正常.png")
    order = api.call("order?id=6")
    a, b = [c["id"] for c in order["plan"]["lines"][0]["trips"]]
    assert order["version"] == 8
    urls = ["order?id=6", "history?id=6", "goods", "queue", "export?kind=trips&id=6",
            "export?kind=ledger&id=6"]
    snapshot = [api.call(u) for u in urls]
    page.locator("#crossCheck summary").first.click()
    expect(page.locator("#crossCheck")).to_contain_text("OLD-A")
    page.locator("#crossCheck summary").first.click()
    field(1, "trip").fill(a)
    stats("45袋", "25袋", "20袋", "1/2行", "1行")
    expect(results.nth(1)).to_contain_text("车号与配送员不符")
    shot("改车错配.png")
    with page.expect_download() as download:
        export.click()
    file = output / "错配交接单.txt"
    download.value.save_as(file)
    text = file.read_text(encoding="utf-8-sig")
    for value in ("YR-00006 V8", a, "未解释 20袋", "行号 2", "乙车", "车号与配送员不符", "未登记签收"):
        assert value in text, value
    page.keyboard.press("Escape")
    page.reload()
    page.click('[data-do="link:receipt"]')
    stats("45袋", "25袋", "20袋", "1/2行", "1行")
    expect(field(1, "trip")).to_have_value(a)
    field(1, "trip").fill(b)
    page.locator("[data-duplicate]").nth(1).click()
    stats("65袋", "45袋", "20袋", "2/3行", "0行")
    expect(results.nth(2)).to_contain_text("行号重复")
    shot("复制一行.png")
    field(2, "qty").fill("19")
    stats("64袋", "25袋", "39袋", "1/3行", "0行")
    page.locator("[data-remove]").nth(2).click()
    field(1, "qty").fill("37")
    stats("62袋", "55袋", "7袋", "1/2行", "0行")
    expect(results.nth(1)).to_contain_text("溢出 7袋")
    field(1, "trip").fill("")
    field(1, "driver").fill("")
    expect(results.nth(1)).to_contain_text("车次歧义")
    field(1, "trip").fill(b)
    field(1, "qty").fill("20")
    field(1, "driver").fill("乙车")
    page.fill("#rcNumber", "old-Ａ")
    stats("45袋", "0袋", "45袋", "0/2行", "0行")
    expect(results.first).to_contain_text("OLD-A")
    page.fill("#rcNumber", "HD-01")
    page.click("#rcPaste summary")
    page.fill("#rcBatch", "缺列\t13")
    page.click("#rcAppend")
    expect(page.locator("#rcPasteError")).to_contain_text("整批未添加")
    expect(results).to_have_count(2)
    page.fill("#rcBatch", f"3\t{b}\t乙车\t8\t袋\n4\t{a}\t\t2\t箱")
    page.click("#rcAppend")
    stats("53袋", "53袋", "0袋", "3/4行", "0行")
    expect(summary).to_contain_text("另有 1 行")
    for _ in range(2):
        page.locator("[data-remove]").last.click()
    stats("45袋", "45袋", "0袋", "2/2行", "0行")
    for width in (320, 390, 768, 1024, 360):
        page.set_viewport_size({"width": width, "height": 800})
        assert layout()[:2] == [0, 0], (width, layout())
    field(1, "trip").scroll_into_view_if_needed()
    before = layout()
    field(1, "trip").fill("F-0-0")
    during = layout()
    stats("45袋", "25袋", "20袋", "1/2行", "1行")
    after = layout()
    print("360px before / editing / after", before, during, after)
    assert max(abs(before[2] - pos[2]) for pos in (during, after)) < 2, (before, during, after)
    shot("手机错号.png")
    field(1, "trip").fill(b)
    stats("45袋", "45袋", "0袋", "2/2行", "0行")
    page.route("**/api/link/receipt", lambda route: route.abort(), times=1)
    export.tap()
    expect(page.locator("#rcRetry")).to_be_visible()
    expect(export).to_be_disabled()
    expect(summary).to_contain_text("中断")
    page.tap("#rcRetry")
    stats("45袋", "45袋", "0袋", "2/2行", "0行")
    assert [api.call(u) for u in urls] == snapshot
    # Another operator signs 19 on the second truck. The old export must not escape.
    fresh = api.step(order, "sign", 19, trip=b, line="10", proof="NEXT")
    if export.is_enabled():
        export.evaluate("el => el.click()")
    expect(summary).to_contain_text("V9")
    expect(export).to_be_disabled()
    assert len(downloads) == 1, downloads
    page.tap("#rcRetry")
    stats("45袋", "36袋", "9袋", "1/2行", "0行")
    expect(results.nth(1)).to_contain_text("溢出 9袋")
    assert api.call("order?id=6") == fresh
    page.keyboard.press("Escape")
    assert not errors, errors
    assert changes == ["trial/analyze", "receipt-example"], changes
    context.close()
    print("OK normal, mismatch, handoff, restore, duplicate, conflict, overflow, ambiguous, "
          "prior proof, paste, viewport, disconnect, version race, no write")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--capture", action="store_true")
    args = parser.parse_args()
    with running_demo() as app, sync_playwright() as pw, TemporaryDirectory(dir=ROOT / ".local") as temp:
        out = ROOT / "docs" / "跨车回单" if args.capture else Path(temp)
        out.mkdir(exist_ok=True)
        chrome = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        try:
            exercise(chrome, app, out)
        finally:
            chrome.close()
