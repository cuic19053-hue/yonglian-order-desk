const { chromium } = require("playwright");
(async () => {
  const b = await chromium.launch({ channel: "chrome" });
  const page = await b.newPage();
  page.on("pageerror", (e) => console.log(String(e)));
  for (const [w, h] of [
    [1440, 900],
    [1280, 760],
    [390, 844],
    [1024, 720],
    [1366, 850],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto("http://127.0.0.1:8631", { waitUntil: "networkidle" });
    console.log(
      w,
      await page.evaluate(() => [
        document.body.scrollWidth,
        ...["stream", "paper"].map((id) => {
          let x = document.getElementById(id);
          return [x.scrollHeight, x.clientHeight, x.scrollTop];
        }),
      ]),
    );
    await page.screenshot({ path: "/tmp/yr-" + w + ".png", fullPage: true });
  }
  await b.close();
})();
