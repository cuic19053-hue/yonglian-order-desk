// Typeset a fictional paper order as an OCR test fixture.
const { chromium } = require("playwright");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 360, height: 180 },
    deviceScaleFactor: 3,
  });
  await page.setContent(`<style>
 *{box-sizing:border-box}body{margin:0;background:repeating-linear-gradient(0deg,#91664222 0px,transparent 1px,transparent 3px),linear-gradient(110deg,#bfa080,#e2c59e);display:grid;place-items:center}
 article{transform:rotate(-3deg);width:309px;height:198px;padding:14px 6px 0 25px;background:linear-gradient(90deg,transparent 17px,#e1a19a 17px,#e1a19a 18px,transparent 18px),repeating-linear-gradient(0deg,#fdf9ec 0,#fffdf1 37px,#adbdca 38px);box-shadow:2px 4px 10px #31231266}
 p{font: 26px/38px 'Kaiti SC','STKaiti','PingFang SC';margin:0 0 0 11px;color:#1a365a;letter-spacing:2px}
 b{font:bold 18px/31px 'Kaiti SC',sans-serif;color:#495361;margin-left:59px;letter-spacing:6px}
 span{float:right;width:104px}
 </style><article><b>食堂采购单</b><p>西红柿<span>20 斤</span></p><p>鸡蛋<span>2 板</span></p><p>青菜<span>8 斤</span></p></article>`);
  await page.screenshot({ path: "static/list.png" });
  await browser.close();
})();
