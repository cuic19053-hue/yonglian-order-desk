// Independent test database and synthetic orders only.
const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yr-ops-"));
const url = "http://127.0.0.1:18761";
const shots = process.env.SHOTS;
let browser, page;
const srv = spawn("python3", ["server.py"], {
  env: { ...process.env, PORT: "18761", ORDER_DATA: dir },
  stdio: ["ignore", "pipe", "inherit"],
});
const shot = async (n) => {
  if (shots)
    await page.screenshot({
      path: path.join(shots, n + ".png"),
      fullPage: true,
    });
};
const click = (k) =>
  page
    .locator('[data-do="' + k + '"]')
    .first()
    .click();
const ok = async () => {
  await page.click("#ok");
  await page.locator("#dialog").waitFor({ state: "hidden" });
};
const errors = [];
async function step(op, qty) {
  await click("step:" + op);
  if (qty) await page.fill("#form [name=qty]", String(qty));
  await ok();
}
async function width(w, h = 780) {
  await page.setViewportSize({ width: w, height: h });
  await page.evaluate(() => document.fonts.ready);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    true,
    "overflow at " + w,
  );
}
async function run() {
  await new Promise((resolve, reject) => {
    srv.stdout.once("data", resolve);
    srv.once("exit", () => reject(Error("server did not start")));
  });
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 780 } });
  page.setDefaultTimeout(18000);
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  await page.goto(url);
  await page.waitForSelector("#draft .tag");
  await shot("desk");
  await width(390, 844);
  await shot("desk-mobile");
  await width(1280);
  await click("school");
  await page.waitForSelector("#maps");
  await shot("mapping");
  await width(390, 844);
  await shot("mobile");
  await width(1280);
  await click("accept");
  await page.locator("#findSku").waitFor();
  await page
    .getByRole("button", { name: /细面 .*YL-0105|细面.*YL-0105/ })
    .first()
    .click();
  await click("accept");
  await ok();
  await page.waitForSelector("#plan");
  await shot("plan");
  assert.match(await page.innerText("#lack0"), /30/);
  await page.click("#plan button[type=submit]");
  await ok();
  await page.locator("#world canvas").waitFor({ timeout: 15000 });
  await page.waitForSelector(".zone-pin");
  await shot("warehouse");
  await click("slip");
  assert.match(await page.innerText(".slip"), /粳米.*100袋/);
  await page.click("#cancel");
  await click("view:top");
  await click("view:overview");
  await step("request");
  await step("pick");
  await step("send");
  await step("sign");
  assert.match(await page.innerText(".measure"), /70/);
  await page.reload();
  await page.waitForSelector("#world canvas");
  await step("receive", 12);
  await step("receive", 18);
  await step("pick");
  await page.waitForTimeout(710);
  await shot("second");
  assert.match(await page.innerText("#operations"), /安排补送/);
  await width(390, 844);
  await page.waitForTimeout(350);
  await shot("delivery-mobile");
  await width(1280);
  await step("send");
  await step("sign");
  assert.match(await page.innerText("#operations"), /本行已全部签收/);
  await click("history");
  await page.waitForSelector(".audit");
  assert.match(await page.innerText("#fields"), /补送出库/);
  await page.click("#cancel");
  for (const kind of ["flow", "prep", "order"]) {
    const dw = page.waitForEvent("download");
    await page.click('a[href*="kind=' + kind + '"]');
    const d = await dw;
    const csv = fs.readFileSync(await d.path(), "utf8");
    assert.ok(csv.includes("大米"));
    if (kind === "flow") assert.ok(csv.includes("100,100,100,0,"));
  }
  await click("next");
  await step("request");
  await step("receive");
  await step("pick");
  await step("send");
  await step("sign");
  for (let i = 0; i < 2; i++) {
    await click("next");
    await step("pick");
    await step("send");
    await step("sign");
  }
  await page.goto(url + "/dispatch.html");
  await page.waitForSelector(".queueItem");
  assert.match(await page.innerText(".queueItem"), /已签收/);
  await shot("queue");
  console.log(
    "School order, partial receipts, two trips, all lines signed, exports and 3D OK",
  );
  await page.goto(url + "/dispatch.html?tab=goods");
  await page.waitForSelector("#list");
  const upload = async (text) =>
    page.setInputFiles("#upload", {
      name: "测试.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(text),
    });
  await upload(
    "内部编码,商品名称,单位,可用库存,规格,别名\nF001,净菜花,盒,20,250g,菜花",
  );
  await ok();
  await page.fill("#filter", "F001");
  await page.waitForSelector("#list .item");
  assert.match(await page.innerText("#list"), /净菜花/);
  await page.goto(url + "/dispatch.html?tab=school");
  await page.waitForSelector("#maps");
  await upload(
    "客户,平台单号,行号,平台编码,平台品名,规格,数量,单位\n试单甲,1001,002,010,菜花,250g,3,千克",
  );
  await ok();
  await click("accept");
  await page.getByRole("button", { name: /净菜花/ }).click();
  await page.fill("[data-convert]", "12");
  await click("accept");
  await ok();
  await page.waitForSelector("#plan");
  assert.match(await page.innerText(".planRow:not(.labels)"), /12 盒/);
  await page.fill("[name=owner]", "计调甲");
  await page.click("#plan button[type=submit]");
  await ok();
  await click("release");
  await ok();
  await page.waitForSelector("#plan");
  assert.equal(await page.inputValue("#free0"), "20");
  console.log(
    "CSV stock master, manual conversion, shared inventory and release OK",
  );
  await page.goto(url + "/?id=1");
  await click("pick:1:0");
  await click("confirm");
  await page.click("#go");
  await click("dispatch");
  await page.waitForSelector("#plan");
  assert.match(await page.innerText("#lack0"), /4/);
  await page.getByText("核对内部商品").click();
  await page.waitForSelector("#maps");
  await click("select:0");
  await page.fill("#findSku", "净菜花");
  await page.getByRole("button", { name: /净菜花/ }).click();
  await page.fill("[data-convert]", "12");
  await click("select:1");
  await page.fill("#findSku", "鸡蛋");
  await page.locator("#options button").first().click();
  await click("accept");
  await ok();
  await page.waitForSelector("#plan");
  assert.match(await page.innerText("#plan"), /净菜花/);
  await page.click("#plan button[type=submit]");
  await ok();
  await page.waitForSelector("#world canvas");
  await step("pick");
  await page.goto(url + "/?id=1");
  await page.waitForSelector("[data-do=dispatch]");
  assert.equal(await page.locator("[data-do=reopen]").count(), 0);
  console.log("Chat order to warehouse OK");
  assert.deepEqual(errors, []);
}
run()
  .catch(async (e) => {
    console.error(e);
    if (page) {
      console.error((await page.innerText("body")).slice(-1300));
      await shot("failure");
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    srv.kill("SIGKILL");
    fs.rmSync(dir, { recursive: true, force: true });
  });
