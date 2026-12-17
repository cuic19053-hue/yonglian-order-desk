const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yr-wx-test-"));
let srv, browser;
async function go() {
  srv = spawn("python3", ["tests/wx_fixture.py"], {
    env: { ...process.env, ORDER_DATA: dir },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((ok, bad) => {
    srv.stdout.once("data", ok);
    srv.once("error", bad);
    srv.once("exit", () => bad(Error("server failed")));
  });
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 760 },
  });
  const click = (k) =>
    page
      .locator('[data-do="' + k + '"]')
      .first()
      .click();
  const shot = (n) => page.screenshot({ path: path.join(dir, n + ".png") });
  const errors = [];
  page.on("request", (r) => {
    if (/upload|wechat-photo/.test(r.url())) errors.push("unexpected upload");
  });
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(8500);
  await page.goto("http://127.0.0.1:18754");
  await page.waitForFunction(() => state && !busy);
  await click("wx-start");
  await page.check("#allChats");
  assert.equal(await page.locator("#wxList input:checked").count(), 2);
  await shot("pick");
  await click("wx-clear");
  await click("wx-tab:group");
  await page.check("#allChats");
  assert.equal(await page.locator("#wxList input:checked").count(), 1);
  await click("wx-watch");
  await click("wx-live");
  await click("wx-start");
  await click("wx-now");
  await page.waitForSelector(".wxblocked", { timeout: 140000 });
  assert.match(
    await page.locator(".wxblocked").innerText(),
    /已识别 1 条后续消息/,
  );
  await shot("waiting");
  assert.equal(await page.locator("#wx .history button").count(), 1);
  await page.waitForSelector('[data-do="open:3"]', { timeout: 140000 });
  assert.equal(await page.locator(".wxblocked").count(), 0);
  await click("wx-now");
  await page.waitForSelector('[data-do="wx-now"]:enabled');
  assert.match(await page.locator("#wx").innerText(), /已导入 3 条/);
  await click("wx-stop");
  await click("orders");
  await click("open:3");
  await page.waitForFunction(() => !busy && state.id === 3);
  const stateCheck = async () => {
    assert.deepEqual(
      await page.evaluate(() => state.rows.map((row) => row.qty)),
      [12, 2, 8, 5],
    );
    assert.deepEqual(
      await page.evaluate(() => state.messages.map((x) => x.wechat.kind)),
      ["image", "voice"],
    );
  };
  await stateCheck();
  await shot("order");
  const [linked] = await Promise.all([
    page.waitForEvent("popup"),
    page.click("a.openTwin"),
  ]);
  linked.on("pageerror", (e) => errors.push(e.message));
  await linked.waitForSelector("#incoming .msgBody");
  assert.match(linked.url(), /tab=link&id=3/);
  assert.equal(await linked.locator("#simulate").count(), 0);
  assert.match(await linked.innerText("#incoming"), /土豆/);
  await linked
    .locator("#locationBar button")
    .filter({ hasText: "鸡蛋" })
    .click();
  assert.match(await linked.innerText("#current"), /鸡蛋/);
  await linked.close();
  await click("wx-start");
  await page.check("#allChats");
  await page.selectOption("#wxMode", "all");
  await click("wx-scan");
  await page.waitForSelector("#wxMessages");
  await page.waitForSelector("#allRows:enabled", { timeout: 140000 });
  assert.equal(await page.locator(".wxmessage .green").count(), 3);
  assert.equal(await page.locator("[data-edit]").count(), 2);
  assert.match(await page.inputValue('[data-edit="1"]'), /西红柿/);
  assert.match(await page.inputValue('[data-edit="0"]'), /土豆/);
  assert.equal(await page.locator('#wx input[type="file"]').count(), 0);
  assert.match(await page.locator("#wxMessages").innerText(), /微信图片文件/);
  await shot("preview");
  await page.check("#allRows");
  assert.equal(await page.locator("#wxMessages input:checked").count(), 2);
  await click("wx-import");
  await page.waitForFunction(() => !busy && state.id === 4);
  await stateCheck();
  await page.reload();
  await page.waitForFunction(() => !busy && state.id === 4);
  await stateCheck();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("wx-start");
  await page.waitForSelector("#allChats");
  await shot("mobile");
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= 390));
  assert.deepEqual(errors, []);
  console.log(
    "WeChat selection, sync, multi-session preview, skip imported, late image retry, automatic OCR, automatic SILK transcription and order correction, isolation and mobile UI OK",
  );
}
go()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    srv?.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
