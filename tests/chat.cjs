// Local demonstration only. The browser must never call the live chat route.
const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const assert = require("node:assert/strict");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yr-simulation-"));
const url = "http://127.0.0.1:18767";
let p, browser, srv;
const errors = [];
async function shot(name) {
  if (process.env.SHOTS)
    await p.screenshot({
      path: path.join(process.env.SHOTS, name + ".png"),
      fullPage: true,
      style: "#toast{display:none!important}",
    });
}
const ready = () =>
  p.waitForSelector("#workbench[aria-busy=false]:not([hidden])", {
    timeout: 145000,
  });
const click = (k) =>
  p
    .locator('[data-do="' + k + '"]')
    .first()
    .click();
async function ok() {
  await p.click("#ok");
  await p.waitForSelector("#dialog", { state: "hidden" });
}
async function run() {
  srv = spawn("python3", ["demo.py"], {
    env: { ...process.env, PORT: "18767", YR_DEMO_DIR: tmp },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((ok, bad) => {
    srv.stdout.once("data", ok);
    srv.once("exit", () => bad(Error("failed to start")));
  });
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("request", (req) => {
    if (!req.url().startsWith(url + "/") || req.url().includes("/api/wechat"))
      errors.push(req.url());
  });
  await p.goto(url + "/");
  await p.click("#trialLink");
  await ready();
  assert.equal(await p.locator(".event").count(), 7);
  assert.equal(await p.locator(".resultLine").count(), 5);
  assert.match(await p.innerText("#flag"), /1 项/);
  await shot("wx-school");
  await p.click(".thumb");
  await p.waitForFunction(
    () => document.querySelector("#photo img").naturalWidth > 0,
  );
  await p.click("#dismiss");
  await p.locator("audio").evaluate(async (a) => {
    a.muted = true;
    await a.play();
  });
  await p.waitForFunction(
    () => document.querySelector("audio").currentTime > 0,
  );
  await p.locator("audio").evaluate((a) => a.pause());
  const file = p.waitForEvent("download");
  await p.click(".csv");
  assert.match(fs.readFileSync(await (await file).path(), "utf8"), /黄瓜,6,斤/);
  await p.click(".resultLine");
  assert.equal(await p.locator(".event.marked").count(), 2);
  await p.click("#filter");
  assert.equal(await p.locator(".event:visible").count(), 5);
  await p.click("#filter");
  if (process.env.RECOGNIZE) {
    await p.click("#recognize");
    await ready();
    assert.match(await p.innerText("#thread"), /本机 OCR/);
    assert.match(await p.innerText("#thread"), /本机 Whisper/);
    assert.equal(await p.locator(".resultLine").count(), 5);
    assert.equal(await p.isEnabled("#proceed"), true);
  }
  await p.click("[data-case=review]");
  await ready();
  assert.match(await p.innerText("#receipt"), /单位变化/);
  assert.equal(await p.locator(".warning").count(), 3);
  await shot("wx-review");
  await p.click("#proceed");
  await p.waitForSelector("#draft .tag");
  await p.waitForFunction(() => state?.pending.length === 3);
  assert.equal(await p.locator('[data-do="confirm"]').count(), 0);
  await click("line:0");
  await p.waitForSelector(".source audio");
  assert.match(await p.innerText("#modal"), /少送八斤/);
  await click("close");
  await p.goto(url + "/chat.html?case=rice");
  await ready();
  for (const width of [360, 390, 1280]) {
    await p.setViewportSize({ width, height: width > 800 ? 720 : 844 });
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "overflow " + width,
    );
    if (width === 390) await shot("wx-mobile");
  }
  assert.match(await p.innerText(".forecast"), /10 → 30 袋/);
  assert.match(await p.innerText(".readings"), /\+20/);
  if (process.env.RECOGNIZE) {
    await p.click("#recognize");
    await ready();
    assert.match(await p.innerText("#thread"), /本机 Whisper/);
    assert.match(await p.innerText(".readings"), /100/);
  }
  await shot("wx-rice");
  await p.click("#proceed");
  await p.waitForSelector("#draft .tag");
  await p.waitForFunction(() => state?.rows[0]?.qty === 100);
  const s = await p.evaluate(() => state);
  assert.deepEqual(
    s.messages.map((m) => m.kind),
    ["file", "voice"],
  );
  await click("confirm");
  await p.click("#go");
  await click("dispatch");
  await p.waitForSelector("#plan");
  assert.match(await p.innerText("#lack0"), /30/);
  await p.click("#plan button[type=submit]");
  await ok();
  await p.waitForSelector(".zone-pin");
  assert.match(await p.innerText("#evidence"), /80 → 100 袋/);
  await click("evidence");
  assert.match(await p.innerText("#fields"), /大米 80 袋/);
  assert.match(await p.getAttribute("#fields audio", "src"), /sim-rice.wav/);
  await p.click("#cancel");
  for (const [op, q] of [
    ["request"],
    ["pick"],
    ["send"],
    ["sign"],
    ["receive", 12],
    ["receive", 18],
    ["pick"],
    ["send"],
    ["sign"],
  ]) {
    await click("step:" + op);
    if (q) await p.fill("#fields [name=qty]", String(q));
    await ok();
    if (q === 12) {
      assert.match(await p.innerText(".balanceBar"), /18/);
      await shot("wx-first-arrival");
    }
  }
  const result = await p.evaluate(() => order);
  assert.equal(result.id, s.id);
  assert.equal(result.plan.lines[0].line, s.rows[0].line);
  assert.equal(result.plan.lines[0].signed, 100);
  await shot("wx-signed");
  assert.deepEqual(errors, []);
  console.log(
    "Simulated chat: playback, OCR and voice source labels, CSV, review, phone layouts and same-order 80+20 → 70+12+18 → signed 100 OK",
  );
}
run()
  .catch(async (e) => {
    console.error(e);
    process.exitCode = 1;
    if (p) {
      console.error((await p.innerText("body")).slice(-600));
      await shot("wx-fail");
    }
  })
  .finally(async () => {
    await browser?.close();
    srv?.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
