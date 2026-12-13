const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const child = require("node:child_process");
const os = require("node:os"),
  path = require("node:path");
const port = 18753,
  url = "http://127.0.0.1:" + port;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yr-test-"));
let srv, browser;
async function run() {
  srv = child.spawn("python3", ["server.py"], {
    env: { ...process.env, ORDER_DATA: dir, PORT: port },
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise((ok, bad) => {
    srv.stdout.once("data", ok);
    srv.once("error", bad);
    srv.once("exit", () => bad(Error("server failed")));
  });
  browser = await chromium.launch({
    channel: "chrome",
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--use-file-for-fake-audio-capture=" +
        path.resolve("static/change.wav") +
        "%noloop",
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 780 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  page.setDefaultTimeout(5200);
  const click = (act) =>
    page
      .locator('[data-do="' + act + '"]')
      .first()
      .click();
  const wait = async () => {
    await page.waitForFunction(() => state && !busy);
  };
  const current = async () => {
    await wait();
    return page.evaluate(() => state);
  };
  const send = async (t) => {
    await page.locator("#input").fill(t);
    await click("send");
    await wait();
  };
  const attach = async (file) => {
    const ret = page.waitForResponse((r) => r.url().includes("api/upload"), {
      timeout: 135000,
    });
    await page.locator("#file").setInputFiles(file);
    const r = await ret;
    if (!r.ok()) throw Error(await r.text());
    await wait();
  };
  await page.goto(url);
  await wait();
  assert.equal((await current()).pending.length, 1);
  await click("trace");
  await page.locator(".trace").first().waitFor();
  assert.match(await page.locator("#modal").innerText(), /手擀面/);
  await click("close");
  await click("next");
  await page.locator("#editForm").waitFor();
  await click("close");
  await click("pick:1:0");
  assert.equal((await current()).rows[4].name, "细面");
  await click("edit:4");
  await page.locator('input[name="qty"]').fill("4");
  await page.locator("#editForm [type=submit]").click();
  assert.equal((await current()).rows[4].qty, 4);
  await click("history");
  await click("undo");
  assert.equal((await current()).rows[4].qty, 2);
  await click("confirm");
  await page.locator("#go").click();
  await wait();
  const dw = page.waitForEvent("download");
  await click("export");
  const f = await dw;
  assert.ok(fs.readFileSync(await f.path(), "utf8").includes("细面,2,包"));
  await click("create");
  await page.locator("#create input").fill("测试中心");
  await page.locator("#create button").click();
  await wait();
  assert.equal((await current()).rows.length, 0);
  console.log("Initial review, edit, undo, export and create OK");
  await attach("static/list.png");
  console.log("Vision", (await current()).messages[0].text);
  assert.equal((await current()).rows.length, 3);
  await attach("static/change.wav");
  console.log("Whisper", (await current()).messages[1].text);
  assert.deepEqual(
    (await current()).rows.map((x) => x.qty),
    [12, 2, 8, 5],
  );
  await attach("static/list.png");
  let data = await current();
  assert.equal(data.pending[0].mode, "duplicate");
  await click("skip:" + data.pending[0].id);
  await wait();
  await attach({
    name: "聊天记录.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("王老师：细面 20 斤\n08:32 王老师：细面改成十二斤"),
  });
  assert.equal((await current()).rows.at(-1).qty, 12);
  await send("刚才那个不要了，换成另外一种");
  data = await current();
  assert.equal(data.pending.length, 1);
  await click("review:" + data.pending[0].id);
  await page.locator("input[name=product]").fill("手擀面");
  await page.locator("#editForm [type=submit]").click();
  await wait();
  assert.equal((await current()).rows.at(-1).name, "手擀面");
  await page.reload();
  await wait();
  data = await current();
  assert.equal(data.customer, "测试中心");
  assert.equal(data.rows.at(-1).name, "手擀面");
  await click("line:0");
  await page.locator(".source img").waitFor();
  await click("close");
  await click("products");
  await page.locator("#search").fill("西红柿");
  assert.equal(await page.locator("#products div").count(), 1);
  await click("close");
  await click("orders");
  await click("open:1");
  assert.ok((await current()).confirmed);
  await click("play");
  await page.locator("#go").click();
  await page.waitForFunction(() => !busy && state.id === 3, null, {
    timeout: 12000,
  });
  assert.equal((await current()).rows.length, 4);
  await click("mic");
  await page.locator(".record").waitFor();
  await page.waitForTimeout(3950);
  const recorded = page.waitForResponse((r) => r.url().includes("api/upload"), {
    timeout: 120000,
  });
  await click("mic");
  const result = await recorded;
  if (!result.ok()) throw Error(await result.text());
  const msg = (await result.json()).messages.at(-1);
  console.log("Microphone with injected test WAV:", msg.text);
  assert.equal(msg.kind, "voice");
  assert.match(msg.text, /土豆/);
  assert.deepEqual(errors, []);
  console.log(
    "Real media, duplicate, chat upload, replacement, refresh, sources, order history, playback OK",
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    srv?.kill();
    for (const name of [
      "orders.db",
      "orders.db-shm",
      "orders.db-wal",
      "orders.db-journal",
    ]) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    fs.rmdirSync(dir);
  });
