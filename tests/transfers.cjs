const { chromium } = require("playwright-core");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "yr-pair-"));
const url = "http://127.0.0.1:18772";
let srv, browser, p;
const errors = [];
const click = (key) =>
  p
    .locator('[data-do^="' + key + '"]')
    .first()
    .click();
const ok = async () => {
  await p.click("#ok");
  await p.waitForSelector("dialog", { state: "hidden" });
};
const order = async (id) => (await fetch(url + "/api/order?id=" + id)).json();
async function shot(n) {
  if (process.env.SHOTS)
    await p.screenshot({
      path: path.join(process.env.SHOTS, n + ".png"),
      fullPage: true,
      style: "#toast{display:none!important}",
    });
}
async function run() {
  srv = spawn("python3", ["demo.py"], {
    env: { ...process.env, PORT: "18772", YR_DEMO_DIR: tmp },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((resolve, reject) => {
    srv.stdout.once("data", resolve);
    srv.once("exit", () => reject(Error("startup")));
  });
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  p.setDefaultTimeout(7500);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(url + "/dispatch.html");
  await p.click('a[href="?tab=short"]');
  await click("pair");
  await ok();
  await p.waitForSelector(".sLine input:checked");
  assert.equal(await p.locator(".sLine input:checked").count(), 2);
  assert.match(await p.innerText("[data-do^=stockRequest]"), /42/);
  const file = p.waitForEvent("download");
  await p.click('a[href*="shortages?csv=demo"]');
  const csv = fs.readFileSync(await (await file).path(), "utf8");
  assert.match(csv, /北苑小学食堂,12/);
  await shot("pair");
  await click("stockRequest");
  await ok();
  await p.waitForSelector("[data-do^=stockReceive]");
  await p.reload();
  await click("stockReceive");
  await p.fill("[name=qty]", "20");
  await p.fill("[name=receipt]", "RK-20");
  assert.match(await p.innerText("#split"), /12 袋[\s\S]*8 袋/);
  await shot("split");
  await ok();
  await p.waitForSelector(".written");
  assert.match(await p.innerText(".written"), /已到仓 20/);
  assert.equal((await order(2)).plan.lines[0].source, "");
  assert.equal((await order(6)).plan.lines[0].arrived, 12);
  assert.equal((await order(7)).plan.lines[0].arrived, 8);
  await p.setViewportSize({ width: 360, height: 800 });
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await p.locator(".written a").last().click();
  await p.waitForSelector("#operations");
  assert.match(await p.innerText(".balanceBar"), /22/);
  await click("step:receive");
  await p.waitForSelector(".pointed");
  await click("stockReceive");
  await p.fill("[name=receipt]", "rk-20");
  await p.click("#ok");
  await p.waitForFunction(() =>
    document.querySelector("#error").textContent.includes("单号"),
  );
  await p.fill("[name=receipt]", "RK-22");
  await ok();
  await p.waitForSelector(".written");
  assert.equal((await order(7)).plan.lines[0].arrived, 30);
  await p.reload();
  await p.waitForSelector(".sHead");
  assert.equal(await p.locator("[data-do^=stockReceive]").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Two schools: checked rows only, 42 requested, 20 → 12 + 8, duplicate rejected, 22 → fulfilled. Export, refresh, 360px and direct row handoff OK",
  );
}
run()
  .catch(async (e) => {
    console.error(e, await p?.innerText("body"));
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    srv?.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  });
