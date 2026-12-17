// Fresh demo database, generated workbook and browser requests only.
const { chromium } = require("playwright-core");
const { spawn } = require("node:child_process");
const { zipSync, strToU8 } = require("fflate");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yr-final-"));
const base = "http://127.0.0.1:18764",
  shots = process.env.SHOTS;
const errors = [];
let srv, browser, p;
async function boot() {
  srv = spawn("python3", ["demo.py"], {
    env: { ...process.env, PORT: "18764", YR_DEMO_DIR: dir },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((ok, bad) => {
    srv.stdout.once("data", ok);
    srv.once("exit", () => bad(Error("server failed")));
  });
}
async function stop() {
  if (srv && srv.exitCode === null && !srv.signalCode)
    await new Promise((done) => {
      srv.once("exit", done);
      srv.kill("SIGKILL");
    });
}
const get = async (s) => (await fetch(base + "/api/" + s)).json();
const post = (endpoint, b) =>
  fetch(base + "/api/" + endpoint, {
    method: "POST",
    headers: { "X-Order-Desk": "local" },
    body: JSON.stringify(b),
  });
const click = (k) =>
  p
    .locator('[data-do="' + k + '"]')
    .first()
    .click();
const modalFill = (name, value) =>
  p.fill('#fields [name="' + name + '"]', String(value));
async function ok() {
  await p.click("#ok");
  await p.locator("#dialog").waitFor({ state: "hidden" });
}
async function step(op, qty, note) {
  await click("step:" + op);
  if (qty) await modalFill("qty", qty);
  if (note) await modalFill("note", note);
  await ok();
}
async function screen(name) {
  if (!shots) return;
  await p.waitForTimeout(580);
  await p.screenshot({
    path: path.join(shots, name + ".png"),
    fullPage: true,
    style: "#toast{display:none!important}",
  });
}
async function width(w, h) {
  await p.setViewportSize({ width: w, height: h });
  await p.waitForTimeout(220);
  assert.ok(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "overflow at " + w,
  );
  assert.ok(
    await p
      .locator("#directive .btn")
      .evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight),
    "action outside viewport " + w,
  );
}
const order = () => p.evaluate(() => order);
const waitOrder = () => p.waitForSelector("#operations");
async function download(kind) {
  const d = p.waitForEvent("download");
  await p
    .locator('a[href*="kind=' + kind + '"]')
    .first()
    .click();
  const file = await d;
  return fs.readFileSync(await file.path(), "utf8");
}
function workbook(rows) {
  const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const packageNS = "http://schemas.openxmlformats.org/package/2006";
  const relNS =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheet = rows.map((values, index) => {
    const row = index + 1;
    const cells = values.map((value, col) => {
      const ref = String.fromCharCode(65 + col) + row;
      if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
      const text = value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
      return `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
    });
    return `<row r="${row}">${cells.join("")}</row>`;
  });
  const relationship = (kind, target) =>
    `<Relationships xmlns="${packageNS}/relationships"><Relationship Id="rId1" Type="${relNS}/${kind}" Target="${target}"/></Relationships>`;
  const parts = {
    "[Content_Types].xml": `<Types xmlns="${packageNS}/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": relationship("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${sheetNS}" xmlns:r="${relNS}"><sheets><sheet name="明细" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationship(
      "worksheet",
      "worksheets/sheet1.xml",
    ),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${sheetNS}"><sheetData>${sheet.join("")}</sheetData></worksheet>`,
  };
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries(parts).map(([name, xml]) => [name, strToU8(xml)]),
      ),
    ),
  );
}
async function run() {
  await boot();
  assert.equal((await post("wechat", { op: "sessions" })).status, 400);
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  p.on("pageerror", (err) => errors.push(err.message));
  p.setDefaultTimeout(9000);
  await p.goto(base + "/dispatch.html?id=2");
  await p.waitForSelector(".zone-pin");
  await width(1280, 720);
  await screen("projection");
  await click("view:top");
  await p.waitForTimeout(580);
  await click("view:dock");
  await p.waitForTimeout(680);
  const labels = await p
    .locator(".zone-pin:visible")
    .evaluateAll((pins) =>
      pins.map((pin) => pin.getBoundingClientRect().toJSON()),
    );
  for (const pin of labels)
    assert.ok(
      pin.left > 0 && pin.right <= 1280 && pin.top >= 0 && pin.bottom <= 720,
    );
  await click("view:overview");
  await click("fresh");
  await ok();
  await p.waitForURL("**/dispatch.html?id=6");
  await p.waitForSelector(".zone-pin");
  await screen("fresh");
  await width(390, 844);
  await screen("phone");
  await width(360, 800);
  await width(1280, 720);
  await p.goto(base + "/dispatch.html");
  await p.waitForSelector(".queueItem");
  await screen("board");
  await p.goto(base + "/dispatch.html?id=6");
  await p.waitForSelector(".zone-pin");
  await step("request");
  const s = await order();
  assert.equal(s.id, 6);
  const data = {
    id: s.id,
    version: s.version,
    op: "pick",
    qty: 70,
    line: "10",
    note: "甲",
  };
  const codes = await Promise.all([
    post("dispatch", data),
    post("dispatch", data),
  ]);
  assert.deepEqual(codes.map((x) => x.status).sort(), [200, 409]);
  await p.reload();
  await waitOrder();
  assert.equal((await order()).plan.lines[0].picked, 70);
  await step("send");
  // The server commits the receipt but the browser does not receive the reply.
  await p.route(
    "**/api/dispatch",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await click("step:sign");
  await p.click("#ok");
  await p.waitForFunction(() =>
    document.querySelector("#error").textContent.includes("回执"),
  );
  await p.click("#ok");
  await p.waitForFunction(() =>
    document.querySelector("#error").textContent.includes("刷新"),
  );
  await p.reload();
  await waitOrder();
  assert.equal((await order()).plan.lines[0].signed, 70);
  await p.route(
    "**/api/dispatch",
    async (route) => {
      await new Promise((r) => setTimeout(r, 650));
      await route.continue();
    },
    { times: 1 },
  );
  await click("step:receive");
  await modalFill("qty", 12);
  assert.match(await p.innerText("#impact"), /18袋/);
  await p.click("#ok");
  assert.equal(await p.isDisabled("#ok"), true);
  await p.locator("#dialog").waitFor({ state: "hidden" });
  assert.equal((await order()).plan.lines[0].arrived, 12);
  await screen("partial");
  await p.locator("#world canvas").evaluate(canvas => canvas.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext());
  await p.waitForSelector(".bays");
  assert.match(await p.innerText(".bays"), /12 袋/);
  await stop();
  await boot();
  await p.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (type.includes("webgl")) return null;
      return original.call(this, type, ...args);
    };
  });
  await p.reload();
  await p.waitForSelector(".bays");
  assert.equal((await order()).plan.lines[0].arrived, 12);
  await click("zone:old");
  await screen("flat");
  await step("receive", 18);
  await step("pick");
  await step("send");
  await step("sign");
  const signed = await order();
  assert.equal(signed.plan.lines[0].signed, 100);
  assert.equal((await get("order?id=2")).version, 3);
  await click("slip");
  assert.match(await p.innerText(".slip"), /已签 100袋/);
  assert.doesNotMatch(await p.innerText(".slip"), /东区|YL-0107|师傅|入库/);
  await p.click("#cancel");
  await click("history");
  const ledger = await download("ledger");
  assert.match(ledger, /RK-6-10-1/);
  assert.equal(ledger.match(/调货到仓/g).length, 2);
  assert.equal(ledger.match(/客户签收/g).length, 2);
  await p.click("#cancel");
  console.log(
    "A: 100/70/12+18/100, concurrent 409, lost reply, restart, delayed submit, no WebGL, customer slip and ledger OK",
  );
  await p.goto(base + "/dispatch.html?tab=school");
  await p.waitForSelector("#maps");
  async function upload(no) {
    const buffer = workbook([
      [
        "客户",
        "平台单号",
        "行号",
        "平台编码",
        "平台品名",
        "规格",
        "数量",
        "单位",
      ],
      ["模拟学校", no, "007", "T11", "食堂面条", "", "错误", "包"],
    ]);
    await p.setInputFiles("#upload", {
      name: "order.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer,
    });
    await modalFill("qty0", 7);
    await ok();
  }
  const sampleDownload = p.waitForEvent("download");
  await click("sampleCsv");
  assert.match(
    fs.readFileSync(await (await sampleDownload).path(), "utf8"),
    /粳米/,
  );
  await upload("A100");
  await click("correct:0");
  await modalFill("qty0", 8);
  await ok();
  await click("select:0");
  await p.fill("#findSku", "细面");
  await p.locator("#options button").first().click();
  await screen("correct");
  await click("accept");
  await ok();
  await p.waitForSelector("#plan");
  const mapped = await order();
  assert.equal(mapped.rows[0].origin.raw.qty, "错误");
  assert.equal(mapped.rows[0].qty, 8);
  assert.equal(mapped.rows[0].line, "007");
  assert.match(await download("order"), /错误/);
  await p.goto(base + "/dispatch.html?tab=school");
  await p.waitForSelector("#maps");
  await upload("A101");
  assert.match(await p.innerText("#maps"), /该客户已确认/);
  assert.match(await p.innerText("#maps"), /7 包/);
  console.log(
    "B: real XLSX, corrected values and original, 007 key, CSV, remembered SKU with fresh quantity OK",
  );
  await p.goto(base + "/");
  await p.waitForSelector("#draft .tag");
  assert.ok(await p.isHidden("#wxButton"));
  const create = async (customer) => {
    await click("create");
    await p.fill("#create input", customer);
    await p.click("#create button");
    await p.waitForFunction(
      (name) => state.customer === name && !busy,
      customer,
    );
  };
  const message = async (value) => {
    await p.fill("#input", value);
    await click("send");
    await p.waitForFunction(
      () => !busy && document.querySelector("#input").value === "",
    );
  };
  await create("口语改单测试");
  await message("西红柿20斤，鸡蛋2板");
  await message("番茄少送八斤，鸡蛋照旧");
  await message("西红柿20斤，鸡蛋2板");
  await message("刚才那个改到八斤");
  const draft = await p.evaluate(() => state);
  assert.equal(draft.pending.length, 2);
  assert.deepEqual(
    draft.rows.map((r) => r.qty),
    [12, 2],
  );
  assert.equal(await p.locator("[data-do=confirm]").count(), 0);
  await screen("oral");
  for (const pending of draft.pending) {
    await click("skip:" + pending.id);
    await p.waitForFunction(() => !busy);
  }
  await click("line:0");
  assert.match(await p.innerText("#modal"), /少送八斤/);
  await click("close");
  await click("confirm");
  await p.click("#go");
  await click("dispatch");
  await p.waitForSelector("#plan");
  await p.fill("#free0", "12");
  await p.fill("#free1", "2");
  await p.fill("[name=owner]", "甲");
  await p.click("#plan button[type=submit]");
  await ok();
  await waitOrder();
  for (let i = 0; i < 2; i++) {
    if (i) await click("next");
    for (const op of ["pick", "send", "sign"]) await step(op, null, "核验" + i);
  }
  const done = await order();
  assert.equal(done.id, draft.id);
  assert.deepEqual(
    done.plan.lines.map((t) => [t.line, t.signed]),
    [
      ["1", 12],
      ["2", 2],
    ],
  );
  console.log(
    "C: speech-like edits, duplicate, ambiguity blocked, source review, same order and both stable lines signed OK",
  );
  await p.goto(base + "/");
  await p.waitForSelector("#draft .tag");
  await create("人工抄录测试");
  await p.route(
    "**/api/upload?*",
    (route) =>
      route.fulfill({ status: 422, json: { error: "测试模拟缺少识别环境" } }),
    { times: 1 },
  );
  await p.setInputFiles("#file", "static/list.png");
  await p.fill("#transcribe textarea", "番茄20斤");
  await p.click("#transcribe button[type=submit]");
  await p.waitForFunction(() => !busy && state.messages[0]?.manual);
  await click("line:0");
  await p.waitForFunction(
    () => document.querySelector(".source img")?.naturalWidth > 0,
  );
  await click("close");
  await click("confirm");
  await p.click("#go");
  await click("dispatch");
  await p.waitForSelector("#plan");
  await p.fill("[name=owner]", "甲");
  // The first chat consumed the shared tomato balance. Recount before allocating.
  await p.goto(base + "/dispatch.html?tab=goods");
  await p.waitForSelector("#list .item");
  await click("count:0");
  await modalFill("free", 20);
  await ok();
  await p.goBack();
  await p.reload();
  await p.waitForSelector("#plan");
  await p.fill("[name=owner]", "甲");
  await p.click("#plan button[type=submit]");
  await ok();
  await waitOrder();
  await step("pick", 15, "拣货人");
  await click("amend");
  await modalFill("qty", 12);
  assert.match(await p.innerText("#delta"), /退拣 3斤.*预留 8斤/);
  await modalFill("note", "客户要求改为十二斤");
  await ok();
  await p.reload();
  await p.waitForSelector(".bays");
  assert.equal(await p.locator('[data-do="step:send"]').count(), 0);
  await screen("return");
  await click("approve");
  await modalFill("back", 3);
  await modalFill("note", "复核员");
  await ok();
  assert.equal((await order()).plan.lines[0].picked, 12);
  assert.equal((await get("goods")).goods[0].free, 8);
  console.log(
    "D: missing OCR, manual transcript with original, amend after picking, freeze, restartable review and return OK",
  );
  assert.deepEqual(errors, []);
}
run()
  .catch(async (e) => {
    console.error(e);
    process.exitCode = 1;
    if (p) {
      console.error((await p.innerText("body")).slice(-750));
      await screen("fail-final");
    }
  })
  .finally(async () => {
    await browser?.close();
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
