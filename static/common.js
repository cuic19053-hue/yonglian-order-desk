const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const tag = (a, b = "") => '<span class="tag ' + b + '">' + a + "</span>";
const ic = (a, t, i = "", c = "") =>
  '<button class="icon ' +
  c +
  '" data-do="' +
  a +
  '" title="' +
  t +
  '" aria-label="' +
  t +
  '">' +
  icon(i || a) +
  "</button>";
const button = (a, t, i = "", c = "") =>
  '<button class="btn ' +
  c +
  '" data-do="' +
  a +
  '">' +
  (i ? icon(i, 17) : "") +
  t +
  "</button>";
let timer;
const oid = (n) => "YR-" + String(n).padStart(5, "0");
const noop = () => {};
function toast(t) {
  $("#toast").textContent = t;
  $("#toast").classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => $("#toast").classList.remove("show"), 3500);
}
async function api(url, body, extraHeaders = {}) {
  let res, obj;
  try {
    res = await fetch(
      "/api/" + url,
      body
        ? {
            method: "POST",
            signal: AbortSignal.timeout(
              url === "trial/analyze"
                ? 310000
                : body instanceof Blob
                  ? 150000
                  : 20000,
            ),
            headers: { "X-Order-Desk": "local", ...extraHeaders },
            body: body instanceof Blob ? body : JSON.stringify(body),
          }
        : { signal: AbortSignal.timeout(15000) },
    );
    obj = await res.json();
  } catch {
    if (url === "trial/analyze") throw Error("模拟会话读取中断，可重新分析。");
    const error = Error(
      body
        ? "未收到保存回执，请恢复连接后刷新核对最新版本，避免重复登记。"
        : "本机连接中断，请检查服务后刷新。",
    );
    error.missingReceipt = !!body;
    throw error;
  }
  if (!res.ok) throw Error(obj.error || "读取失败");
  return obj;
}

function tick() {
  const d = new Date(),
    f = (n) => String(n).padStart(2, "0");
  $("#clock").textContent =
    d.getFullYear() +
    "-" +
    f(d.getMonth() + 1) +
    "-" +
    f(d.getDate()) +
    "　" +
    f(d.getHours()) +
    ":" +
    f(d.getMinutes()) +
    ":" +
    f(d.getSeconds());
}
tick();
setInterval(tick, 1000);
function routeLabel(text) {
  $("#route").textContent = text;
  document.title = "永润智配 · " + text;
}

const environment = api("info")
  .then((info) => {
    if (info.sandbox) {
      $(".sys").innerHTML = "<i></i>独立模拟库";
      document.body.classList.add("sandbox");
      const wx = $("#wxButton");
      if (wx) {
        wx.hidden = true;
        wx.insertAdjacentHTML(
          "afterend",
          '<a class="btn" href="/chat.html" id="trialLink">' +
            icon("chat", 16) +
            "微信演练</a>",
        );
      }
    }
    return info;
  })
  .catch(() => ({ sandbox: false }));

const demoFree = new Map([
  ["大米", 70],
  ["西红柿", 8],
  ["土豆", 3],
]);
function lastQuantity(r) {
  const m = String(r.prev || "").match(/^(\d+(?:\.\d+)?)(.+)$/);
  return m && m[2] === r.unit ? Number(m[1]) : null;
}
