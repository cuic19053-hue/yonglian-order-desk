"use strict";
routeLabel("计调配送 / 微信模拟接单");
$("#sections").innerHTML = [
  ["接单台", "desk", "/"],
  ["阳光订单", "school", "/dispatch.html?tab=school"],
  ["调货配送", "truck", "/dispatch.html"],
  ["历史订单", "history", "/#history"],
  ["商品库存", "box", "/dispatch.html?tab=goods"],
]
  .map(
    ([name, ic, href], i) =>
      `<a class="btn nav" ${i ? "" : 'aria-current="page"'} href="${href}">${icon(ic)}${name}</a>`,
  )
  .join("");
const types = { voice: "语音", image: "图片", file: "表格", text: "文字" };
let report,
  busy = false,
  goods = [];
function renderMessage(m, i) {
  const ignored = !!m.ignored;
  const src = esc(m.url);
  const media =
    m.kind === "image"
      ? `<button class="thumb" data-img="${i}"><img src="${src}" alt="采购单"><span>${icon("pin", 13)} 放大</span></button>`
      : m.kind === "voice"
        ? `<audio controls preload="metadata" aria-label="播放 ${esc(m.time)} 语音" src="${src}"></audio>`
        : m.kind === "file"
          ? `<a href="${src}" download class="csv">${icon("file", 16)}${esc(m.name)} ${icon("download", 14)}</a>`
          : "";
  const notes = m.changes || [];
  const hold = notes.some((t) => t.startsWith("待核"));
  return `<article class="event ${ignored ? "out" : ""}" id="event${i}" ${m.mid ? 'data-mid="' + m.mid + '"' : ""} >
  <span class="stamp">${esc(m.author[0])}</span><div class="bodyCopy"><div class="eventHead"><strong>${esc(m.author)}</strong><time>${esc(m.time)}</time>${m.kind !== "text" ? "<span>" + types[m.kind] + " · " + esc(m.source) + "</span>" : ""}</div>
  <div class="payload ${m.kind}">${media}<div>${esc(m.text)}</div></div>
  <div class="reason ${hold || m.error ? "hold" : ""}">${m.error ? esc(m.error) : ignored ? esc(m.ignored) : notes.map(esc).join("　")}</div></div>
  </article>`;
}
function forecast(r) {
  const previous = lastQuantity(r),
    qty = r.qty,
    unit = esc(r.unit);
  const free = demoFree.get(r.name);
  if (
    previous == null ||
    free == null ||
    !goods.some((g) => g.name === r.name && g.unit === r.unit)
  )
    return "";
  const delta = +(qty - previous).toFixed(6);
  const base = Math.min(qty, free),
    lack = +(qty - base).toFixed(6),
    before = +Math.max(0, previous - free).toFixed(6);
  const src = report.events.find((m) => m.mid === r.mid);
  return `<section class="forecast">
 <div class="readings">
  <div>上次数量<b>${previous}<small>${unit}</small></b></div>
  <div>${esc(types[src?.kind] || "本次")}${delta >= 0 ? "追加" : "减量"}<b>${delta >= 0 ? "+" : ""}${delta}<small>${unit}</small></b></div>
  <div>最新需求<b>${qty}<small>${unit}</small></b></div>
 </div>
 <div class="supply">
 <div><strong>备货试算</strong><span>模拟可用 ${free} ${unit} · 未占库存</span></div>
 <div class="capacity"><i style="width:${(base / qty) * 100}%"></i></div>
 <div><b>现货可配 ${base} ${unit}</b><b>调货缺口 ${before} → ${lack} ${unit}</b></div></div>
 </section>`;
}
function render() {
  const { buyer, events, chat, rows, pending, analyzed, local } = report;
  $("#model").textContent = local ? "本机识别" : "样例标注";
  $("#recognize").innerHTML =
    icon("refresh", 16) + (local ? "切回样例标注" : "本机重识别");
  $("#group").innerHTML = icon("chat", 21) + esc(chat);
  $("#buyer").innerHTML = icon("file", 20) + esc(buyer) + " · 订单分析";
  $("#thread").innerHTML = events.map(renderMessage).join("");
  $("#thread").scrollTop = 0;
  $("#counts").innerHTML =
    `<span>虚构群聊 · 共 ${events.length} 条</span><span>解析 ${analyzed} 条　未计入 ${events.filter((m) => m.ignored).length} 条</span>`;
  $("#flag").innerHTML = !report.token
    ? tag("识别未完成", "amber")
    : pending.length
      ? tag(pending.length + " 项待核", "amber")
      : tag("可复核", "green");
  $("#receipt").innerHTML =
    '<div class="labLabels"><span>商品 / 内部编码</span><span>当前数量</span><span>原消息</span></div>' +
    rows
      .map((r) => {
        const g = goods.find((g) => g.name === r.name);
        const ids = r.source_ids.join(",");
        return `<button class="resultLine" data-mids="${ids}"><span class="item">${art(g?.art || "other")}<span><b>${esc(r.name)}</b><small>${esc(g?.sku || "人工录入")}</small></span></span><span class="q">${r.prev ? "<s>" + esc(r.prev) + "</s>" : ""}<b>${r.qty}</b> ${esc(r.unit)}</span><span class="sourceLink">${r.source_ids.length} 条 ${icon("arrowR", 14)}</span></button>`;
      })
      .join("") +
    pending
      .map(
        (item) =>
          `<button class="warning" data-mids="${item.mid}">${icon("alert", 18)}<span><b>${esc(item.reason)}</b><small>${esc(item.raw)}</small></span>${icon("arrowR", 15)}</button>`,
      )
      .join("") +
    (report.token
      ? ""
      : '<p class="notice">有附件未能识别，整单暂停。可切回样例标注再分析。</p>') +
    (pending.length || !report.token
      ? ""
      : '<p class="labReady">' +
        icon("circle", 17) +
        "可生成草稿，请在接单台确认商品和数量。</p>");
  const result =
    rows.length === 1 && !pending.length && report.token
      ? forecast(rows[0])
      : "";
  document.body.classList.toggle("focusOrder", !!result);
  if (result) $(".resultLine").insertAdjacentHTML("afterend", result);
  $("#receipt").scrollTop = 0;
  $("#summary").textContent =
    rows.length +
    " 行商品" +
    (pending.length ? " · " + pending.length + " 项待核" : " · 待确认");
  $("#proceed").innerHTML =
    (pending.length ? "带入接单台复核" : "生成接单草稿") + icon("arrow", 17);
  $("#workbench").hidden = false;
  filter();
}
function filter() {
  for (const [i, m] of report.events.entries())
    $("#event" + i).hidden =
      $("#filter").getAttribute("aria-pressed") === "true" &&
      m.author !== report.buyer;
}
$("#filter").onclick = () => {
  $("#filter").setAttribute(
    "aria-pressed",
    String($("#filter").getAttribute("aria-pressed") !== "true"),
  );
  filter();
};
$("#thread").onclick = (e) => {
  const el = e.target.closest("[data-img]");
  if (!el) return;
  $("#photo img").src = report.events[+el.dataset.img].url;
  $("#photo").showModal();
};
$("#dismiss").onclick = () => $("#photo").close();
$("#receipt").onclick = (e) => {
  const b = e.target.closest("[data-mids]");
  if (!b) return;
  const ids = b.dataset.mids.split(",");
  for (const el of document.querySelectorAll("[data-mid]"))
    el.classList.toggle("marked", ids.includes(el.dataset.mid));
  $(".event.marked")?.scrollIntoView({ behavior: "smooth", block: "center" });
};
function lock(value) {
  busy = value;
  for (const el of document.querySelectorAll(
    "#choices button,#recognize,#proceed",
  ))
    el.disabled = value;
  $("#linkOrder").disabled = $("#proceed").disabled = value || !report?.token;
  $("#workbench").setAttribute("aria-busy", String(value));
}
function status(text) {
  $("#info").textContent = text;
  $("#info").hidden = !text;
}
async function analyze(key, local = false) {
  if (busy) return;
  lock(true);
  status(local ? "正在本机读取样例附件并识别，请稍候…" : "正在读取模拟会话…");
  try {
    const data = await api("trial/analyze", { case: key, local });
    report = data;
    for (const el of document.querySelectorAll("[data-case]"))
      el.setAttribute("aria-pressed", String(key === el.dataset.case));
    history.replaceState(null, "", "?case=" + key);
    render();
    status("");
  } catch (e) {
    status(e.message);
  } finally {
    lock(false);
  }
}
$("#choices").onclick = (e) => {
  const el = e.target.closest("[data-case]");
  if (el) analyze(el.dataset.case, report?.local);
};
$("#recognize").onclick = () =>
  analyze(report?.case || "school", !report?.local);
async function commit(link) {
  if (busy || !report?.token) return;
  lock(true);
  try {
    const s = await api("trial/import", { token: report.token });
    location.assign((link ? "/dispatch.html?tab=link&id=" : "/?id=") + s.id);
  } catch (e) {
    status(e.message);
    lock(false);
  }
}
$("#linkOrder").onclick = () => commit(true);
$("#proceed").onclick = () => commit(false);
async function boot() {
  if (!(await environment).sandbox) {
    lock(true);
    status("模拟会话仅在独立模拟库开放，请使用启动微信演练.command。");
    return;
  }
  goods = await api("products");
  const key = new URLSearchParams(location.search).get("case");
  await analyze(["rice", "school", "review"].includes(key) ? key : "school");
}
boot().catch((e) => status(e.message));
