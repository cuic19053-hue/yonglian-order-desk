// Two independently loaded browser pages, same order. No WeChat credentials needed.
const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const { createInterface } = require("node:readline");
const fs = require("node:fs"),
  path = require("node:path");
const local = path.resolve(__dirname, "../.local");
fs.mkdirSync(local, { recursive: true });
const tmp = fs.mkdtempSync(path.join(local, "yr-link-test-"));
let base, entry;
let p, browser, srv;
const errors = [];
const shot = async (name) => {
  if (process.env.SHOTS) {
    await p.waitForTimeout(650);
    await p.screenshot({
      path: path.join(process.env.SHOTS, name + ".png"),
      fullPage: true,
      style: "#toast{display:none!important}",
    });
  }
};
const act = (k) =>
  p
    .locator('[data-do="' + k + '"]')
    .first()
    .click();
const ok = async () => {
  await p.click("#ok");
  await p.locator("#dialog").waitFor({ state: "hidden" });
};
const get = async (url) => (await fetch(base + "/api/" + url)).json();
const post = async (url, body) => {
  const r = await fetch(base + "/api/" + url, {
    method: "POST",
    headers: { "X-Order-Desk": "local" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error(await r.text());
  return await r.json();
};
const update = async (message) => {
  const response = p.waitForResponse((r) =>
    r.url().endsWith("/api/link/message"),
  );
  await p.fill("#incomingText", message);
  await p.click("#simulate button");
  const r = await response;
  assert.equal(r.status(), 200, await r.text());
  await p.waitForFunction(
    (text) => document.querySelector("#incoming").textContent.includes(text),
    message,
  );
  return await r.json();
};
const step = async (op, qty) => {
  await act("step:" + op);
  if (qty) await p.fill("#fields [name=qty]", String(qty));
  await ok();
};
const textIs = async (selector, re) =>
  assert.match(await p.innerText(selector), re);
const viewport = async (width, height) => {
  await p.setViewportSize({ width, height });
  await p.waitForTimeout(250);
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "overflow at " + width,
  );
};
async function run() {
  srv = spawn(process.platform === "win32" ? "python" : "python3", ["-X", "utf8", "demo.py"], {
    env: { ...process.env, WECHAT_CLI_PYTHON: "", YR_DEMO_DIR: tmp, PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  base = await new Promise((ok, bad) => {
    createInterface({input:srv.stdout}).once("line", ok);
    srv.once("error", bad);
    srv.once("exit", () => bad(Error("demo failed")));
  });
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await get("info")).sandbox, true);
  entry = base + "/dispatch.html?tab=link";
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = async () => {
    const q = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    q.setDefaultTimeout(8500);
    q.on("pageerror", (e) => errors.push(e.message));
    q.on("request", (r) => {
      if (!r.url().startsWith(base + "/") || r.url().includes("/api/wechat"))
        errors.push(r.url());
    });
    return q;
  };
  p = await page();
  const oldList = await get("list");
  await p.goto(entry);
  await p.waitForSelector(".zone-pin");
  await textIs("#decisionBody", /10 → 30/);
  await shot("link-home");
  await p.click('[data-msg="2"] .msgBody');
  await shot("link-rack");
  await p.locator(".zone-pin[aria-pressed=true]").first().click();
  await p.waitForSelector(".customers");
  await textIs(".customers", /永联实验学校食堂/);
  await shot("link-related");
  await p.click('[data-return="1"]');
  await p.waitForSelector('[data-msg="1"].chosen');
  assert.deepEqual(await get("list"), oldList);
  await act("view:overview");
  await viewport(360, 800);
  await shot("link-phone");
  await act("link:tasks");
  await p.waitForFunction(
    () =>
      document.querySelector("#decisions").getBoundingClientRect().top <
      innerHeight / 2,
  );
  await act("link:feed");
  await viewport(1280, 720);
  let s = await update("再加20袋");
  assert.equal(s.rows[0].qty, 120);
  assert.ok(!s.plan);
  await textIs(".stockRead", /50/);
  await act("view:overview");
  await shot("link-increase");
  s = await update("先送70袋吧");
  assert.equal(s.rows[0].qty, 120);
  assert.deepEqual(s.pending, []);
  await textIs(".splitNote", /70/);
  const other = await page();
  await other.goto(entry + "&id=" + s.id);
  await other.waitForSelector(".zone-pin");
  const desk = await page();
  await desk.goto(base + "/?id=" + s.id);
  await desk.waitForSelector(".openTwin");
  await act("link:confirm");
  await ok();
  assert.equal((await get("order?id=" + s.id)).plan, undefined);
  await act("link:plan");
  await p.fill("[name=stock0]", "85");
  await ok();
  await other.waitForSelector('[data-do="step:request"]');
  await step("request");
  await act("step:pick");
  assert.equal(await p.inputValue("#fields [name=qty]"), "70");
  await ok();
  await step("send");
  await step("sign");
  await update("剩下的什么时候到？");
  await p.waitForSelector("[name=draft]");
  const reply = await p.inputValue("[name=draft]");
  assert.match(reply, /已签收 70袋/);
  assert.match(reply, /35袋.*到仓/);
  assert.doesNotMatch(reply, /陈师傅|东区|YL-0107/);
  await shot("link-reply");
  await p.click("#cancel");
  await other.waitForFunction(() =>
    document.querySelector("#response")?.innerText.includes("已签收 70袋"),
  );
  await other.close();
  await desk.waitForFunction(() =>
    document
      .querySelector(".deskProgress")
      ?.textContent.includes("已签 70 / 120袋"),
  );
  await desk.close();
  await step("receive", 12);
  await step("receive", 23);
  await step("pick");
  await step("send");
  await step("sign");
  await textIs("#response", /全部签收/);
  await shot("link-done");
  await act("slip");
  await textIs(".slip", /已签 120袋/);
  await p.click("#cancel");
  await update("大米不要了");
  await textIs("#attention", /人工核对/);
  await p.click("#attention button");
  await p.fill("#fields [name=note]", "已签收，转售后核对");
  await ok();
  await p.locator("#attention").waitFor({ state: "hidden" });
  s = await get("order?id=" + s.id);
  assert.equal(s.plan.lines[0].signed, 120);
  await p.reload();
  await p.waitForSelector("#response button");
  await textIs("#response", /全部签收/);
  console.log(
    "A: no writes on preview, reverse lookup, 80+20+20, first trip 70, two-tab changes and final receipt 120 OK",
  );
  await p.goto(entry + "&case=school");
  await p.waitForSelector(".zone-pin");
  await p
    .locator('[data-msg="1"] .msgItems button')
    .filter({ hasText: "鸡蛋" })
    .click();
  assert.equal(
    await p.locator("#incoming .chosen").getAttribute("data-msg"),
    "1",
  );
  await textIs("#current", /鸡蛋/);
  await textIs("#phase", /待核/);
  assert.equal(await p.locator('[data-do="link:confirm"]').count(), 0);
  await p.goto(entry);
  await p.waitForSelector(".zone-pin");
  let m = await update("鸡蛋2板");
  await act("link:confirm");
  await ok();
  await act("link:plan");
  await ok();
  await act("link:item:1");
  await step("pick");
  m = await update("鸡蛋不要了");
  assert.equal(m.plan.lines[1].amend.back, 2);
  await textIs("#phase", /取消待核/);
  await shot("link-cancel");
  await act("approve");
  await p.fill("[name=back]", "2");
  await p.fill("[name=note]", "实退凭证 03");
  await ok();
  await textIs("#phase", /已取消/);
  await textIs("#incoming .chosen", /已取消 · 预留已释放/);
  assert.doesNotMatch(await p.innerText("#incoming .chosen"), /取消待核/);
  assert.doesNotMatch(await p.innerText("#loads"), /发车后/);
  assert.equal((await get("order?id=" + m.id)).plan.lines[1].base, 0);
  await p.goto(base + "/dispatch.html?id=" + m.id + "&line=" + m.rows[1].line);
  await p.waitForSelector(".goLink");
  await textIs("#deadline", /已取消/);
  await p.click(".goLink");
  await p.waitForSelector("#phase");
  await textIs("#phase", /已取消/);
  await p.goto(entry + "&case=review");
  await p.waitForSelector(".zone-pin");
  await textIs("#phase", /3 项待核/);
  await p.goto(entry);
  await p.waitForSelector(".zone-pin");
  const fresh = await update("改成110袋");
  await act("link:confirm");
  await post("action", {
    id: fresh.id,
    version: fresh.version,
    action: "message",
    text: "再加5袋",
  });
  await p.click("#ok");
  await p.waitForSelector("#error:not(:empty)");
  await textIs("#error", /刷新/);
  await p.click("#cancel");
  await p.waitForFunction(() =>
    document.querySelector(".itemHeading").innerText.includes("115"),
  );
  await p.route("**/warehouse.js", (r) => r.abort());
  await p.reload();
  await p.waitForSelector(".bays");
  await p.click('[data-do="zone:new"]');
  await p.waitForSelector(".customers");
  await textIs(".customers", /再加5袋/);
  await p.click("#cancel");
  await p.context().setOffline(true);
  await p.waitForSelector("#network:not([hidden])");
  await p.context().setOffline(false);
  await p.waitForSelector("#network[hidden]", { state: "attached" });
  assert.deepEqual(errors, []);
  console.log(
    "B: multiple products, blocked uncertainties, cancellation after picking, stale confirmation, flat mode and connection recovery OK",
  );
}
run()
  .catch(async (err) => {
    console.error(err);
    if (p) {
      console.error((await p.innerText("body")).slice(-800), errors);
      await shot("link-fail");
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    if (srv?.pid && srv.exitCode === null && srv.signalCode === null) {
      const exited = new Promise(resolve => srv.once("exit", resolve));
      srv.kill();
      await exited;
    }
    assert.equal(path.dirname(tmp), local);
    await fs.promises.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
    assert.equal(fs.existsSync(tmp), false);
  });
