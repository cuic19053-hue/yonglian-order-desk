"use strict";
const params = new URLSearchParams(location.search);
const tab = params.get("tab") || "queue";
const root = $("#content");
const dialog = $("#dialog");
const btn = (id, text, ico = "", primary = false) =>
  button(id, text, ico, primary ? "primary" : "");
const title = (name, sub, tools = "") =>
  `<div class="pageTitle"><div><h1>${name}</h1><p>${sub}</p></div><div class="inline">${tools}</div></div>`;
const field = (name, text, value = "", attr = "") =>
  `<label>${text}<input name="${name}" value="${esc(value)}" ${attr}></label>`;
const numAttr = 'type="number" min="0.000001" step="0.000001" required';
const calc = (n) => +n.toFixed(6);
const time = (offset = 0) => {
  const d = new Date(Date.now() + offset * 60000);
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const showTime = (s) => esc((s || "").replace("T", " "));
const amountText = (q, u) => esc(q) + " " + esc(u);
const product = (name, small, prop) =>
  `<div class="item">${art(prop?.art || "other")}<div><b>${esc(name)}</b><small>${esc(small)}</small></div></div>`;
const sheet = () => import("/sheets.js");
let defaultSku,
  goods,
  store,
  revision,
  order,
  tasks = [],
  loading = false,
  active = 0,
  scene,
  scenePending = false;
const nav = [
  ["desk", "接单台", "desk", "/"],
  ["school", "阳光订单", "school", "?tab=school"],
  ["queue", "调货配送", "truck", "?"],
  ["history", "历史订单", "history", "/#history"],
  ["goods", "商品库存", "box", "?tab=goods"],
];
routeLabel(
  "计调配送 / " +
    (tab === "school"
      ? "商品映射"
      : tab === "goods"
        ? "商品档案"
        : params.get("id")
          ? "仓储调度"
          : tab === "work" ? "岗位待办" : tab === "short"
            ? "缺货工作台"
            : "配送总览"),
);
$("#sections").innerHTML = nav
  .map(
    ([k, t, i, url]) =>
      `<a class="btn nav" ${(["short", "link", "work"].includes(tab) ? "queue" : tab) === k ? 'aria-current="page"' : ""} href="${url}">${icon(i)}${t}</a>`,
  )
  .join("");
$("#closeDialog").innerHTML = icon("x");
$("#cancel").onclick = $("#closeDialog").onclick = () => dialog.close();
function modal(name, html, submit, run, wide = false) {
  let verify = null;
  $("#fields").inert = false;
  $("#modalTitle").textContent = name;
  $("#fields").innerHTML = html;
  $("#error").textContent = "";
  $("#ok").textContent = submit;
  $("#ok").formNoValidate = false;
  $("#ok").hidden = !run;
  $("#cancel").textContent = run ? "取消" : "关闭";
  dialog.classList.toggle("wide", wide);
  $("#form").onsubmit = async function submitForm(e) {
    e.preventDefault();
    if (!run || loading || $("#ok").hidden) return;
    const current = () => dialog.open && $("#form").onsubmit === submitForm;
    const data = Object.fromEntries(new FormData(e.target));
    loading = true;
    $("#ok").disabled = true;
    try {
      if (!verify) {
        try {
          await run(data);
          if (current()) dialog.close();
          return;
        } catch (err) {
          if (!current() || !err.verify) throw err;
          verify = err.verify;
          $("#fields").inert = true;
          $("#ok").formNoValidate = true;
          $("#ok").textContent = "核对保存结果";
        }
      }
      // Until we know which version is saved, this button can only read.
      $("#error").textContent = "未收到回执，正在核对本单版本…";
      const result = await verify();
      if (!current()) return;
      $("#fields").inert = false;
      if (result.details) {
        $("#modalTitle").textContent = "核对保存结果";
        $("#fields").innerHTML = result.details;
        $("#ok").hidden = true;
        $("#cancel").textContent = "返回作业";
        $("#cancel").focus();
      } else {
        verify = null;
        $("#ok").formNoValidate = false;
        $("#ok").textContent = submit;
      }
      $("#error").textContent = result.message;
      $("#error").scrollIntoView({ block: "nearest" });
    } catch (err) {
      if (!current()) return;
      $("#error").textContent = err.message;
      $("#error").scrollIntoView({ block: "nearest" });
    } finally {
      loading = false;
      $("#ok").disabled = false;
    }
  };
  dialog.showModal();
}
async function refreshStock() {
  const data = await api("goods");
  if (!defaultSku)
    defaultSku = new Map((await api("products")).map((p) => [p.name, p.sku]));
  goods = data.goods;
  revision = data.revision;
  store = new Map(goods.map((g) => [g.sku, g]));
}
function showGoods() {
  $("#tools").innerHTML =
    btn("template", "下载模板", "download") +
    btn("upload", "导入库存", "upload", true);
  root.innerHTML =
    title(
      "商品档案与可用库存",
      "录入扣除其他订单预留后的可用量。导入只更新表中商品，未盘点不等于零库存。",
      btn("download", "导出商品档案", "download"),
    ) +
    `<section class="paper"><div class="toolbar"><div class="search">${icon("search")}<input id="filter" type="search" aria-label="搜索商品" placeholder="按品名、编码或别名查找"></div><b id="count"></b></div><div class="scroll"><table class="grid"><thead><tr><th>内部商品</th><th>规格</th><th>别名</th><th>可用库存</th><th>维护</th></tr></thead><tbody id="list"></tbody></table></div></section>`;
  const filter = () => {
    const q = $("#filter").value.trim().toLowerCase();
    const found = goods.filter((g) =>
      [g.name, g.sku, g.spec, ...g.aliases].join(" ").toLowerCase().includes(q),
    );
    $("#count").textContent = found.length + " 项商品";
    $("#list").innerHTML =
      found
        .map(
          (g) =>
            `<tr><td>${product(g.name, g.sku, g)}</td><td>${esc(g.spec || "—")}</td><td>${esc(g.aliases.join("、") || "—")}</td><td>${g.free == null ? "未盘点" : g.free} ${esc(g.unit)}</td><td>${btn("count:" + goods.indexOf(g), "盘点", "edit")}</td></tr>`,
        )
        .join("") ||
      '<tr><td colspan="5">未找到商品，可通过导入库存新增</td></tr>';
  };
  $("#filter").oninput = filter;
  filter();
}
async function upsert(rows) {
  const result = await api("goods", { rows, revision });
  await refreshStock();
  showGoods();
  toast("已更新 " + result.count + " 项商品");
}
function goodsPreview(rows) {
  modal(
    "核对可用库存",
    `<p>以下 ${rows.length} 行将按商品编码新增或覆盖可用量。已分配给订单的库存请勿重复计入。</p><div class="scroll"><table class="grid"><thead><tr><th>内部商品</th><th>编码</th><th>规格</th><th>原可用量</th><th>新可用量</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.sku)}</td><td>${esc(r.spec)}</td><td>${store.get(r.sku)?.free ?? "—"}</td><td>${esc(r.free)} ${esc(r.unit)}</td></tr>`).join("")}</tbody></table></div>`,
    "更新档案与库存",
    () => upsert(rows),
    true,
  );
}

const sample = () => ({
  demo: true,
  customer: "永联实验学校食堂",
  external: "YG-" + time().slice(2, 10).replaceAll("-", "") + "-08",
  rows: [
    ["SC-018", "粳米", "25kg/袋", 100, "袋"],
    ["SC-101", "番茄", "", 20, "斤"],
    ["SC-152", "鸡蛋", "30枚/板", 6, "板"],
    ["SC-096", "面条", "", 8, "包"],
  ].map(([code, name, spec, qty, unit], i) => ({
    line: String((i + 1) * 10),
    code,
    name,
    spec,
    qty,
    unit,
  })),
});
let school;
async function matching(doc) {
  const rows = await api("match", doc);
  school = {
    ...doc,
    rows: rows.map((r, i) => {
      const previous = doc.revise || doc.mapped ? doc.rows[i] : null;
      return {
        ...r,
        sku: previous?.sku || r.sku,
        converted: previous?.converted || "",
        first: doc.rows[i].first,
        first_converted: "",
        reason: previous ? "原单选择" : r.reason,
      };
    }),
  };
  $("#tools").innerHTML =
    btn("template", "下载模板", "download") +
    btn("sampleCsv", "脱敏样表", "download") +
    btn("upload", "导入订单", "upload", true);
  if (doc.chat)
    $("#tools").innerHTML =
      '<a class="btn" href="?id=' + doc.chat + '">返回分配</a>';
  root.innerHTML =
    title(
      doc.chat ? "消息订单商品核对" : "阳光平台订单",
      "对照客户原单与内部商品档案，确认规格和单位后再分配库存。",
      doc.chat
        ? ""
        : '<a href="?tab=goods" class="subtle">' +
            icon("box") +
            " 商品库存</a>" +
            btn("sample", "载入示例", "play"),
    ) +
    `<section class="paper mapPaper">
 <div class="ticket"><div class="building">${icon("school", 23)}</div><div><h2>${esc(doc.customer)} ${doc.demo ? tag("模拟订单", "amber") : ""}</h2><small>${doc.chat ? "消息单号" : "平台单号"}　${esc(doc.external)}　 /　${rows.length} 行</small></div>
 <div class="matchCount" id="progress" aria-live="polite"></div></div>
 <div class="mapLine labels"><div>客户商品 / 编码</div><div>订购量</div><div></div><div>内部商品 / 编码</div><div>匹配依据</div><div>入单数量</div></div>
 <div id="maps"></div>
 <div class="foot"><label class="check"><input id="remember" type="checkbox" checked>仅记住无规格疑问的商品对应关系，不保存换算比例</label><div class="inline">${btn("nextIssue", "下一项待核", "arrowR")}${btn("accept", "确认映射并建单", "check", true)}</div></div></section>
 <p class="hint">支持 CSV 和 XLSX 首张表，每次一张订单。示例订单独立演示，不占用实际库存。确认后仅保存在本机。</p>`;
  if (doc.revise || doc.chat)
    $('[data-do="accept"]').lastChild.textContent = "确认新版映射";
  paintRows();
}
function sourceInputs(row, i, locked = false) {
  return (
    '<div class="sourceFields" data-index="' +
    i +
    '">' +
    [
      ["line", "行号", 60],
      ["code", "平台编码", 60],
      ["name", "平台品名", 60],
      ["spec", "规格", 60],
      ["qty", "数量", 24],
      ["unit", "单位", 12],
    ]
      .map(([k, title, n]) =>
        field(
          k + i,
          title,
          row[k] || (k === "line" ? String(i + 1) : ""),
          'data-key="' +
            k +
            '" maxlength="' +
            n +
            '" ' +
            (k === "qty"
              ? numAttr
              : k === "code" || k === "spec"
                ? ""
                : "required ") +
            (locked && k === "line" ? " readonly" : ""),
        ),
      )
      .join("") +
    "</div>"
  );
}
function corrected(from, inputs) {
  const raw = {},
    row = {};
  for (const el of inputs.querySelectorAll("[data-key]")) {
    const k = el.dataset.key;
    row[k] = el.value.trim();
    raw[k] = String(from[k] ?? "");
  }
  if (!raw.line) raw.line = row.line;
  if (from.raw || Object.keys(raw).some((k) => raw[k] !== row[k]))
    row.raw = from.raw || raw;
  return row;
}
function correctRow(i) {
  const r = school.rows[i];
  modal(
    "纠正平台明细",
    "<p>保留原表，重新匹配这一行。请再次核对数量和单位。</p>" +
      sourceInputs(r, i, true) +
      (r.raw
        ? "<p>导入原值　" + esc(Object.values(r.raw).join(" · ")) + "</p>"
        : ""),
    "重新匹配",
    async () => {
      const row = corrected(r, $(".sourceFields"));
      const [fresh] = await api("match", {
        customer: school.customer,
        demo: school.demo,
        rows: [row],
      });
      school.rows[i] = { ...fresh, converted: "" };
      paintRows();
    },
    true,
  );
}
function unitDiff(r, p) {
  return (
    p &&
    p.unit.normalize("NFKC").toLowerCase() !==
      r.unit.normalize("NFKC").toLowerCase()
  );
}
const normal = value => (value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
const requiresMapping = r => !r.sku && new Set(goods
  .filter(g => normal(g.name) === normal(r.name) || g.aliases.some(a => normal(a) === normal(r.name)))
  .map(g => normal(g.spec))).size > 1;
function reviewReason(r, p) {
  return r.spec_warning || (r.spec && p && normal(r.spec) !== normal(p.spec) ? "规格不符，核对原表" : "");
}
function separateFirst(r, p) {
  return r.first && p && r.first.unit !== p.unit;
}
function badFirst(r, p) {
  if (!separateFirst(r, p)) return false;
  const cap = Number(r.first_converted), total = Number(unitDiff(r,p) ? r.converted : r.qty);
  return !(cap > 0 && cap <= total) ||
    (r.first.unit === r.unit && r.first.qty < r.qty && cap === total);
}
function invalid(r) {
  const p = store.get(r.sku);
  return !p || (!!reviewReason(r, p) && !r.spec_review) ||
    (unitDiff(r, p) && !(Number(r.converted) > 0)) || badFirst(r, p);
}
function progress() {
  const count = school.rows.filter(invalid).length;
  $("#progress").innerHTML =
    `<b>${school.rows.length - count}</b> 行已匹配　${tag(count ? count + " 行待核" : "已全部匹配", count ? "amber" : "green")}`;
  $('[data-do="nextIssue"]').hidden = !count;
}
function paintRows() {
  $("#maps").innerHTML = school.rows
    .map((r, i) => {
      const p = store.get(r.sku),
        bad = invalid(r);
      return `<div class="mapLine ${bad ? "pending" : ""}" id="row${i}">
 <div class="ori"><b>${esc(r.name)}</b>${school.chat ? "" : ` <button class="fixRow" data-do="correct:${i}">${icon("edit", 12)}${r.raw ? "已纠正" : "纠错"}</button>`}<small>${esc([r.code, r.spec].filter(Boolean).join("　") || (school.chat ? "原话未列规格" : "未填写编码"))}</small></div><div class="amt">${amountText(r.qty, r.unit)}</div>
 <div class="arrow">${icon("arrow", 20)}</div>
 <button class="selectSku" data-do="select:${i}">${p ? product(p.name, [p.sku, p.spec].filter(Boolean).join("　"), p) : "<strong>选择内部商品</strong>"}${icon("down", 16)}</button>
 <div class="why">${tag(esc(reviewReason(r, p) || r.reason), bad ? "amber" : "green")}</div>
 <div class="converted">${unitDiff(r, p) ? `<input ${numAttr} aria-label="整单换算后的${esc(p.unit)}数" data-convert="${i}" placeholder="整单" value="${esc(r.converted)}"> ${esc(p.unit)}` : p ? amountText(r.qty, p.unit) : "待核对"}</div>
 ${separateFirst(r,p) ? `<label class="firstConvert">客户原话「${esc(r.first.text)}」 · 首批 ${amountText(r.first.qty, r.first.unit)}，请单独核实首批换算量
   <span><input ${numAttr} data-first="${i}" aria-label="首批换算量" placeholder="首批" value="${esc(r.first_converted)}"> ${esc(p.unit)}</span></label>` : ""}
 ${p && reviewReason(r,p) ? `<label class="check packCheck"><input type="checkbox" data-review="${i}" ${r.spec_review ? "checked" : ""}>已核实第 ${esc(r.line)} 行按 ${esc(p.sku)} · ${esc(p.spec || "未列规格")} / ${esc(p.unit)} 供货，仅本单有效</label>` : ""}</div>`;
    })
    .join("");
  progress();
}
function choose(i) {
  const r = school.rows[i];
  modal(
    "选择内部商品",
    `<p>客户原单　${esc(r.name)}　${esc(r.spec)}　${amountText(r.qty, r.unit)}<br>请核对包装与计量单位，单位不同时需填写换算后的数量。</p><input type="search" id="findSku" aria-label="筛选商品" placeholder="搜索商品编码、品名或别名"><div id="options"></div>`,
    "",
    null,
  );
  const filter = () => {
    const q = $("#findSku").value.trim().toLowerCase();
    const skus = [...new Set([...r.candidates, ...goods.map((g) => g.sku)])];
    const options = skus
      .map((k) => store.get(k))
      .filter(
        (g) =>
          g &&
          [g.name, g.sku, g.spec, ...g.aliases]
            .join(" ")
            .toLowerCase()
            .includes(q),
      )
      .slice(0, 80);
    $("#options").innerHTML =
      options
        .map(
          (g) =>
            `<button type="button" class="option" data-do="assign:${i}:${goods.indexOf(g)}">${product(g.name, [g.sku, g.spec].join("　"), g)}<div>${r.candidates.includes(g.sku) ? tag("候选", "green") : ""}　${esc(g.unit)}</div></button>`,
        )
        .join("") || "未找到商品，请先在商品库存中导入档案";
  };
  $("#findSku").oninput = filter;
  filter();
  $("#findSku").focus();
}
function nextIssue() {
  const i = school.rows.findIndex(invalid);
  if (i < 0) return false;
  const row = $("#row" + i);
  row.scrollIntoView({ block: "center" });
  if (!store.has(school.rows[i].sku)) choose(i);
  else (row.querySelector("[data-review]:not(:checked)") ||
        row.querySelector("[data-convert]:invalid") || row.querySelector("[data-first]") ||
        row.querySelector("input")).focus();
  return true;
}
function accept() {
  if (nextIssue()) return;
  modal(
    "确认订单",
    `<p>${esc(school.customer)} · ${esc(school.external)}</p><div class="confirmList">${school.rows
      .map((r) => {
        const p = store.get(r.sku);
        const first = separateFirst(r,p) ? `<div><span>首批 ${amountText(r.first.qty,r.first.unit)}</span>${icon("arrow",14)}<b>首批 ${amountText(r.first_converted,p.unit)}</b></div>` : "";
        return `<div><span>${esc(r.name)} ${amountText(r.qty, r.unit)}</span>${icon("arrow", 14)}<b>${esc(p.name)} ${esc(p.spec)}　${amountText(unitDiff(r, p) ? r.converted : r.qty, p.unit)}</b></div>` + first;
      })
      .join("")}</div><p>请核对以上商品与数量。确认后可分配库存。</p>`,
    "确认并安排配送",
    async () => {
      const s = await api(school.chat ? "remap" : "school", {
        ...school,
        id: school.chat,
        remember: $("#remember").checked,
      });
      location.href = "?id=" + s.id;
    },
  );
}

const allocation = r => order?.plan?.lines.find(t => t.line === r.line);
const warehouseSpec = r => r.spec || (allocation(r)?.stock_spec ? "档案 " + allocation(r).stock_spec : "");
const skuFor = (r) =>
  r.sku || allocation(r)?.stock_sku ||
  (store.get(defaultSku.get(r.name))?.unit === r.unit
    ? defaultSku.get(r.name)
    : "");
const stockKey = (r) => JSON.stringify([skuFor(r) || r.name, r.unit]);
const rowStock = (r) => {
  const g = store.get(skuFor(r));
  if (order.demo && g?.sku === defaultSku.get(r.name) && g?.unit === r.unit)
    return demoFree.get(r.name) ?? r.qty;
  return g?.unit === r.unit ? g.free : null;
};
const flowLink = (kind, text) =>
  `<a class="btn" href="/api/export?id=${order.id}&v=${order.version}&kind=${kind}">${icon("download", 15)}${text}</a>`;
function queueList() {
  const filter = $("#filter").value.trim().toLowerCase(),
    type = $("#status").value;
  const list = tasks.filter(
    (t) =>
      [
        t.customer,
        t.external,
        oid(t.id),
        t.owner,
        ...t.waitOwners,
        ...t.onRoad.flatMap(x => [x.trip, x.driver, x.name]),
        ...t.missing.map((x) => x.name),
      ]
        .join(" ")
        .toLowerCase()
        .includes(filter) &&
      (!type ||
        (type === "road" ? t.onRoad.length :
        type === "alert"
          ? t.alert
          : type === "pending"
            ? !["已签收", "已取消"].includes(t.status)
            : t.status === type)),
  );
  $("#count").textContent = list.length + " 张";
  $("#list").innerHTML =
    list
      .map((t) => {
        const missing = t.missing[0];
        const road = t.onRoad.find(x => [x.trip, x.name, x.driver].join(" ").toLowerCase().includes(filter)) || t.onRoad[0];
        const href = road && (type === "road" || filter) ?
          `?tab=link&id=${t.id}&line=${encodeURIComponent(road.line)}` : "?id="+t.id;
        return `<a class="queueItem" href="${href}"><div><h3>${esc(t.customer)} ${t.demo ? tag("模拟", "gray") : ""}</h3><small>${oid(t.id)}　${t.external ? esc(t.external) : "消息接单"}</small></div>
 <div>${tag(t.status, t.status === "已签收" ? "green" : t.status === "待调货" ? "amber" : "blue")} ${t.alert ? tag(t.alert, "amber") : ""}</div>
 <div><b>${missing ? esc(missing.name) + " " + amountText(missing.qty, missing.unit) : t.status === "待分配" ? "待核库存" : "无缺货"}</b>
 <small>${missing ? (missing.eta ? showTime(missing.eta) + " 到仓" : "未安排到仓") + (t.missing.length > 1 ? " 等 " + t.missing.length + " 行" : "") : ""}</small></div>
 <div>${esc(t.owner || "未分配")}<small>${t.due ? showTime(t.due) + " 前送达" : "等待确认交期"}</small></div>
 <div><b>${t.total ? t.total - t.todo + " / " + t.total + " 行已签收" : "整单已取消"}</b>${road ? `<small>${esc(road.driver)} · ${esc(road.name)}待签 ${amountText(road.remaining,road.unit)}${t.onRoad.length>1 ? " · 共 "+t.onRoad.length+" 笔在途" : ""}</small>` : ""}<div class="track"><i style="width:${(100 * (t.total - t.todo)) / (t.total || 1)}%"></i></div></div>${icon("arrowR")}</a>`;
      })
      .join("") ||
    '<div class="empty"><h3>没有符合条件的订单</h3><p>请调整筛选，或先在接单台确认订单。</p><a href="?tab=school">试用阳光订单示例</a></div>';
}
async function dashboard() {
  tasks = await api("queue");
  tasks.sort(
    (a, b) =>
      Number(!!b.alert) - Number(!!a.alert) ||
      Number(a.status === "已签收") - Number(b.status === "已签收"),
  );
  $("#tools").innerHTML =
    '<a class="btn primary" href="?tab=school">' +
    icon("upload", 16) +
    "导入阳光订单</a>" +
    caseButton();
  const alerts = tasks.filter((t) => t.alert).length;
  if ($("#status")) {
    $("#status option[value=alert]").textContent = "异常提醒（" + alerts + "）";
    queueList();
    return;
  }
  root.innerHTML =
    title(
      "调货配送",
      "已确认的订单会出现在这里。先处理可能延迟的订单，再核对到仓和签收记录。",
      btn("refresh", "刷新", "refresh") +
        ((await environment).sandbox ? '<a class="btn" href="?tab=work">岗位待办</a>' : "") +
        shortLink() +
        '<a class="btn" href="?tab=link">' +
        icon("wave", 16) +
        "消息联动</a>",
    ) +
    `<section class="paper"><div class="toolbar"><div class="search">${icon("search")}<input type="search" id="filter" placeholder="搜索客户、单号、车次、配送员或商品" aria-label="搜索配送单"></div><select id="status" aria-label="配送进度"><option value="">全部进度</option><option value="alert">异常提醒（${alerts}）</option><option value="pending">未完成</option><option value="road">在途待回单</option>${["改单待核", "待分配", "待调货", "待到仓", "待配送", "待签收", "已签收", "已取消"].map((t) => "<option>" + t + "</option>").join("")}</select><b id="count"></b></div><div class="boardHead"><span>客户与单号</span><span>处理进度</span><span>待调入商品</span><span>计调与送达时间</span><span>签收进度</span></div><div id="list"></div></section>`;
  $("#filter").oninput = $("#status").onchange = queueList;
  queueList();
}
function caseButton() {
  return document.body.classList.contains("sandbox")
    ? '<a class="btn trialShortcut" href="/chat.html">' +
        icon("chat", 16) +
        "微信演练</a>" +
        btn("fresh", "新开 100 袋", "plus", true)
    : "";
}
function summary() {
  $("#tools").innerHTML =
    '<a class="btn" href="/?id=' +
    order.id +
    '">' +
    icon("file", 16) +
    "查看原单</a>" +
    btn("history", "处理记录", "history") +
    (!order.plan
      ? `<a class="btn goLink" href="?tab=link&id=${order.id}">${icon("wave", 16)}消息联动</a>`
      : "") +
    caseButton();
  return title(
    esc(order.customer) + (order.demo ? " " + tag("模拟订单", "amber") : ""),
    oid(order.id) +
      "　" +
      (order.external ? "阳光平台 " + esc(order.external) : "消息接单") +
      "　V" +
      order.version,
    !order.plan && order.rows.some(requiresMapping)
      ? tag("多种规格 · 暂停分配", "amber")
      : pendingInstruction()
      ? tag("留言待核 · 暂停出单", "amber")
      : order.plan?.lines.some((t) => t.amend)
      ? tag(
          order.plan.lines.some((t) => t.amend?.cancel)
            ? "取消待核 · 暂停出单"
            : "改量待核 · 暂停出单",
          "amber",
        ) + flowLink("ledger", "逐笔流水")
      : btn("slip", "客户核对单", "file") +
          flowLink("order", "订单 CSV") +
          (order.plan
            ? flowLink("prep", "备货单") + flowLink("flow", "配送表")
            : order.external
              ? `<a class="btn" href="?tab=school&revise=${order.id}">重新映射</a>`
              : `<a class="btn" href="?tab=school&chat=${order.id}">核对内部商品</a>`),
  );
}
function planning() {
  if (order.demo && order.rows.some(r => firstTrip(r) === 0)) {
    root.innerHTML = summary() + `<div class="paper impact">首批商品或单位已变，请重新核实。<a class="btn primary" href="?tab=school&chat=${order.id}">核对首批</a></div>`;
    return;
  }
  if (order.rows.some(requiresMapping)) {
    root.innerHTML = summary() + `<div class="paper impact">同名商品有多个包装。<a class="btn primary" href="?tab=school&chat=${order.id}">核对内部商品</a></div>`;
    return;
  }
  if (pendingInstruction()) {
    root.innerHTML = summary() + '<div class="paper impact">客户留言待核，请在消息联动页核实后再分配。</div>';
    return;
  }
  const seen = new Set();
  root.innerHTML =
    summary() +
    `<section class="paper"><div class="ticket"><div class="building">${icon("box", 22)}</div><div><h2>核对可用库存</h2><small>${order.demo ? "此单使用模拟库存，可直接修改演示数量。" : "有档案的同单位商品共享库存，未盘点请填当前可用量。无对应编码或单位不同时仅登记本单。"}</small></div><a class="right" href="?tab=goods">管理库存</a></div>
 <form id="plan"><div class="planRow labels"><span>商品明细</span><span>订单需求</span><span>当前可用</span><span>本单预留</span><span>需要调货</span></div>${order.rows
   .map((r, i) => {
     const g = store.get(skuFor(r)),
       v = rowStock(r),
       locked = !order.demo && v != null;
     const shared = seen.has(stockKey(r));
     seen.add(stockKey(r));
     return `<div class="planRow">${product(r.name, [skuFor(r) || "人工录入", r.spec].filter(Boolean).join("　"), g)}<b>${amountText(r.qty, r.unit)}</b><div>${shared ? "沿用上行余量" : `<input aria-label="${esc(r.name)}可用库存" id="free${i}" type="number" min="0" max="10000000" step="0.000001" required value="${v ?? ""}" ${locked ? "readonly" : ""} placeholder="待盘点">`} ${esc(r.unit)}</div><div id="base${i}"></div><div id="lack${i}"></div></div>`;
   })
   .join("")}
 <div class="foot"><div class="inline">${field("owner", "计调负责人", order.demo ? "陈师傅" : "", "required maxlength=32")}${field("due", "承诺送达", time(720), 'type="datetime-local" required')}</div><div class="inline"><b id="shortage"></b><button class="btn primary" type="submit">分配库存并生成任务</button></div></div></form></section><p class="hint">本次仅登记内部任务，不会向供应商发单。调货或拣货开始后，原单将锁定。</p>`;
  const update = () => {
    let missing = 0,
      unknown = 0;
    const left = new Map();
    order.rows.forEach((r, i) => {
      const key = stockKey(r);
      if (!left.has(key)) left.set(key, $("#free" + i).valueAsNumber);
      const base = Math.min(left.get(key), r.qty),
        lack = calc(r.qty - base);
      left.set(key, calc(left.get(key) - base));
      if (!Number.isFinite(base) || base < 0) {
        unknown++;
        $("#base" + i).textContent = "—";
        $("#lack" + i).textContent = "待盘点";
        return;
      }
      if (lack) missing++;
      $("#base" + i).innerHTML = amountText(base, r.unit);
      $("#lack" + i).innerHTML = lack
        ? tag(amountText(lack, r.unit), "amber")
        : tag("充足", "green");
    });
    $("#shortage").textContent = unknown
      ? unknown + " 行待盘点"
      : missing
        ? missing + " 行需调货"
        : "库存充足";
  };
  $("#plan").oninput = update;
  update();
  $("#plan").onsubmit = (e) => {
    e.preventDefault();
    const free = Object.fromEntries(
      order.rows.flatMap((r, i) =>
        $("#free" + i) ? [[r.line, $("#free" + i).value]] : [],
      ),
    );
    const data = Object.fromEntries(new FormData(e.target));
    modal(
      "确认分配库存",
      `<p>${esc(data.owner)} 负责，承诺 ${showTime(data.due)} 前送达。共 ${order.rows.length} 行，${$("#shortage").textContent}。</p><p>${order.demo ? "本单只使用模拟库存。" : "本次将预留相应可用库存，请确保数量无误。"}</p>`,
      "确认分配",
      () => change({ op: "plan", free, revision, ...data }),
    );
  };
}
function balance(t) {
  return {
    receive: calc(t.short - t.arrived),
    pick: calc(t.base + t.arrived - t.picked),
    send: calc(t.picked - t.sent),
    sign: calc(t.sent - t.signed),
  };
}
function pendingInstruction(line) {
  return order.messages.find(({ id, intent }) =>
    intent?.review && !Object.hasOwn(order.link_reviews || {}, id) &&
    (!line || !intent.target || line === intent.target),
  );
}
function firstMessage(s, r) {
  return s.messages.findLast(({ intent }) => intent?.kind === "partial" && intent.line === r.line);
}
function firstTrip(r, t) {
  if (!r || r.cancelled || t?.sent || t?.amend || pendingInstruction(r.line)) return null;
  const m = firstMessage(order,r);
  if (!m) return null;
  const it = m.intent, checked = r.first_review;
  if (it.unit === r.unit && [r.name,r.origin?.name].includes(it.name)) return Math.min(it.qty,r.qty);
  if (checked?.mid === m.id && checked.unit === r.unit) return Math.min(checked.qty,r.qty);
  return order.demo ? 0 : null;
}
function lineStatus(r, t) {
  const v = balance(t);
  if (r.cancelled) return "已取消";
  if (pendingInstruction(r.line)) return "留言待核";
  if (t.amend) return t.amend.cancel ? "取消待核" : "改单待核";
  if (t.signed === r.qty) return "已签收";
  if (v.receive > 0) return t.source ? "待到仓" : "待调货";
  if (v.pick > 0) return t.sent ? "待补拣" : "待拣货";
  if (v.send > 0) return t.sent ? "待补送" : "待发车";
  return "待签收";
}
const lineData = () => [order.rows[active], order.plan.lines[active]];
function alertText(t) {
  if (t.signed < order.rows[active].qty && order.plan.due < time())
    return "已过承诺送达时间";
  if (t.eta && t.short > t.arrived) {
    if (t.eta < time()) return "已过预计到仓时间";
    if (t.eta > order.plan.due) return "预计到仓晚于承诺送达";
  }
  return "";
}
function minimumTotal(t) {
  return Math.max(t.sent, calc(t.arrived + (t.min_base_sent || 0)));
}
function adjustment(op) {
  const [r, t] = lineData(),
    a = t.amend,
    u = esc(r.unit);
  const title = {
    amend: "申请减量",
    approve: a?.cancel ? "复核取消与退拣" : "复核退拣与预留",
    reject: "撤回减量申请",
  }[op];
  let info =
    "<p>" +
    esc(r.name) +
    "　订购 " +
    r.qty +
    u +
    " · 已拣 " +
    t.picked +
    u +
    " · 已发 " +
    t.sent +
    u +
    "</p>";
  if (op === "amend") {
    info +=
      field(
        "qty",
        "改后订购量（" + u + "）",
        "",
        numAttr.replace('min="0.000001"', "") +
          ' min="' +
          Math.max(0.000001, minimumTotal(t)) +
          '" max="' +
          calc(r.qty - 0.000001) +
          '"',
      ) +
      `<div class="impact" id="delta">实物下限 ${minimumTotal(t)}${u}。后到仓的货不能抵扣先前发车。</div>`;
  } else {
    info +=
      '<div class="impact">改为 ' +
      a.qty +
      u +
      " · 待退拣 " +
      a.back +
      u +
      "<br>释放预留 " +
      a.refund +
      u +
      " · 减调 " +
      a.reduction +
      u +
      "<br>" +
      esc(a.note) +
      "</div>";
    if (op === "approve") {
      info += field(
        "back",
        "实退入库量（" + u + "）",
        a.back ? "" : "0",
        'required type="number" min="0" step="0.000001"',
      );
      if (a.reduction && t.source)
        info +=
          '<label class="check"><input name="adjusted" type="checkbox" required value="yes">已与调货方确认减少 ' +
          a.reduction +
          u +
          "</label>";
    } else info += "<p>仅限未执行退拣和调减时撤回，原订购量和预留不变。</p>";
  }
  info += field(
    "note",
    op === "amend"
      ? "改单原话或凭证"
      : op === "approve"
        ? "复核人及凭证"
        : "撤回原因",
    "",
    "required maxlength=100",
  );
  modal(title, info, op === "approve" ? "确认实退并更新订单" : title, (data) =>
    change({ line: r.line, op, ...data }),
  );
  const qty = $("#fields [name=qty]");
  if (qty)
    qty.oninput = () => {
      const q = qty.valueAsNumber,
        refund = calc(Math.max(0, t.base + t.arrived - q));
      $("#delta").textContent = qty.validity.valid
        ? "暂停本行，待退拣 " +
          Math.max(0, calc(t.picked - q)) +
          r.unit +
          " · 释放预留 " +
          refund +
          r.unit +
          " · 减调 " +
          calc(r.qty - q - refund) +
          r.unit
        : "请输入小于原订购量且不低于实物下限 " + minimumTotal(t) + r.unit + " 的正数";
    };
}
function nextTask(r, t, v) {
  if (r.cancelled) return ["", "查看流水", "本行已取消 · 已释放预留"];
  if (t.amend)
    return [
      "approve",
      t.amend.cancel ? "复核取消" : "复核改量",
      "暂停作业 · 待退拣 " + t.amend.back + r.unit,
    ];
  if (v.receive && !t.source)
    return [
      "request",
      "安排调货",
      "缺 " +
        v.receive +
        r.unit +
        (v.pick ? " · 可先拣 " + v.pick + r.unit : ""),
    ];
  if (v.send)
    return [
      "send",
      t.sent ? "安排补送" : "登记发车",
      "待发 " + v.send + r.unit,
    ];
  if (v.sign) return ["sign", "登记签收", "在途 " + v.sign + r.unit];
  if (v.receive && t.sent)
    return [
      "receive",
      "登记到仓",
      "还差 " +
        v.receive +
        r.unit +
        (v.pick ? " · 可拣 " + v.pick + r.unit : ""),
    ];
  if (v.pick)
    return [
      "pick",
      t.sent ? "补拣" : "确认拣货",
      "可拣 " +
        v.pick +
        r.unit +
        (v.receive ? " · 待到 " + v.receive + r.unit : ""),
    ];
  if (v.receive) return ["receive", "登记到仓", "待到仓 " + v.receive + r.unit];
  return ["", "查看流水", "已签收 " + t.signed + " / " + r.qty + r.unit];
}
function stockZones(t) {
  const base = calc(Math.max(0, t.base - t.picked)),
    v = balance(t),
    held = t.amend?.back || 0;
  return { base, added: calc(v.pick - base), dock: calc(v.send - held), held };
}
function flatMap() {
  const [r, t] = lineData(),
    { base, added, dock, held } = stockZones(t);
  const w = $("#world");
  w.classList.add("flat");
  $(".views .inline").hidden = true;
  w.innerHTML =
    '<div class="floor"><small>平面作业图　/　三维不可用</small><div class="bays">' +
    [
      ["old", "A1　调入待拣", added],
      ["new", "B2　现货待拣", base],
      ["dock", "03　待发区", dock],
      ["hold", "04　复核待退", held],
    ]
      .map(
        ([key, name, n]) =>
          '<button data-do="zone:' +
          key +
          '" aria-pressed="' +
          (key === zone) +
          '">' +
          name +
          "<b>" +
          n +
          " " +
          esc(r.unit) +
          "</b></button>",
      )
      .join("") +
    "</div></div>";
}
function selectZone(z) {
  zone = z;
  showWorld();
  toast(
    {
      old: "调入待拣为到仓后尚未拣出的数量",
      new: "先拣本单现货，再拣调入货品",
      dock: "待发量为已拣扣除已发及复核待退",
      hold: "已移至复核区，实退后再确认减量",
    }[z],
  );
}

let zone = "new";
async function showWorld() {
  if (!$("#world") || scenePending) return;
  if ($("#world").classList.contains("flat")) return flatMap();
  if (!scene) {
    scenePending = true;
    try {
      const lib = await import("/warehouse.js");
      if (!$("#world")) return;
      scene = lib.createRiceScene($("#world"), {
        onSelect: selectZone,
      });
      const canvas = $("#world canvas");
      canvas?.addEventListener(
        "webglcontextlost",
        () => {
          if (!order?.plan || canvas !== $("#world canvas")) return;
          scene?.dispose();
          scene = null;
          if ($("#world")) flatMap();
        },
        { once: true },
      );
    } catch {
      if ($("#world") && order?.plan) flatMap();
      return;
    } finally {
      scenePending = false;
    }
  }
  const [r, t] = lineData(),
    v = balance(t);
  const { base, added, dock, held } = stockZones(t);
  scene.setState({
    stage: held || v.pick ? 2 : 4,
    conflict: !!t.amend,
    heldOld: held,
    stagedOld: held,
    selected: zone,
    oldStock: added,
    newStock: base,
    needNew: t.amend ? 0 : v.pick,
    stagedNew: dock,
    product: {
      imported: true,
      oldName: r.name,
      newName: r.name,
      oldUnit: r.unit,
      newUnit: r.unit,
      status: lineStatus(r, t),
      rackLabel: "现货待拣",
      dockLabel: dock + " " + r.unit,
    },
  });
}
function shortLink() {
  return `<a class="btn" href="?tab=short${order ? (order.demo ? "&scope=demo" : "&scope=live") : ""}">${icon("list", 16)}缺货工作台</a>`;
}
function dispatchClock() {
  const [r, t] = lineData();
  const target = $("#deadline");
  if (!target) return;
  const left = Math.ceil((new Date(order.plan.due) - Date.now()) / 60000);
  const n = Math.abs(left);
  target.classList.toggle("late", left < 0 && t.signed < r.qty);
  target.textContent =
    t.signed === r.qty
      ? r.cancelled
        ? "本行已取消"
        : "本行已签收"
      : (left < 0 ? "已超时 " : "距交期 ") +
        (n >= 60 ? Math.floor(n / 60) + "时" : "") +
        (n % 60) +
        "分";
}
function lineTrace(r, t) {
  const unit = esc(r.unit),
    pre = r.original_qty ?? lastQuantity(r);
  const original = r.origin;
  const sources = (order.messages || []).filter((m) =>
    r.source_ids?.includes(m.id),
  );
  const source = r.cancelled
    ? "已核实取消"
    : r.original_qty != null
      ? "仓内减量"
      : original
        ? order.external
          ? "平台映射"
          : "商品映射"
        : pre != null
          ? "客户改单"
          : "接单依据";
  const change =
    pre != null
      ? `${pre} → ${r.qty} ${unit}`
      : original
        ? esc(original.name) +
          " " +
          esc(original.qty) +
          esc(original.unit) +
          " → " +
          esc(r.name)
        : esc(r.name) + " " + r.qty + unit;
  const delta = pre != null ? calc(r.qty - pre) : 0;
  const text = delta
    ? (delta > 0 ? "+" : "") + delta + unit
    : sources.length + " 条";
  $("#evidence").innerHTML =
    `<button data-do="evidence"><span>${icon(sources.some((m) => m.kind === "voice") ? "wave" : "file", 16)}${source}<em>${text}</em></span><b>${change} ${icon("arrowR", 14)}</b></button>`;
  $("#deadline").title = "承诺送达 " + order.plan.due.replace("T", " ");
  dispatchClock();
}
function showEvidence() {
  const [r, t] = lineData();
  const sourceRows = (order.messages || []).filter((m) =>
    r.source_ids?.includes(m.id),
  );
  modal(
    "原始凭证 · " + r.name,
    `<p>${oid(order.id)} / ${esc(r.line)}　当前订购 ${r.qty} ${esc(r.unit)} · 预留 ${t.base} · 需调 ${t.short}</p><div class="audit proof">` +
      sourceRows
        .map((m) => {
          const url =
            /^\/(?:sim-[a-z0-9_.-]+|list\.png|change\.wav|api\/file\?key=[a-f0-9]+)$/i.test(
              m.url,
            )
              ? esc(m.url)
              : "";
          const media = !url
            ? ""
            : m.kind === "voice"
              ? `<audio controls preload="metadata" src="${url}"></audio>`
              : m.kind === "image"
                ? `<a href="${url}" target="_blank"><img alt="订单原图" src="${url}"></a>`
                : `<a href="${url}" download>下载原表 ${esc(m.name)}</a>`;
          return `<section><small>${esc(m.time)} · ${esc(m.author)}　${esc(m.sample_info?.source || m.name || "")}</small>${media}<b>${esc(m.text)}</b><p>${(m.changes || []).map(esc).join("<br>")}</p></section>`;
        })
        .join("") +
      '</div><a class="btn" href="/?id=' +
      order.id +
      '">查看完整原单</a>',
    "",
    null,
  );
  dialog.addEventListener(
    "close",
    () => document.querySelectorAll("#fields audio").forEach((a) => a.pause()),
    {
      once: true,
    },
  );
}
function detail() {
  const plan = order.plan;
  if (!$("#work")) {
    root.innerHTML =
      summary() +
      `<section class="paper" id="work">
  <div class="toolbar"><div class="inline"><h2>${icon("warehouse", 22)} 仓库作业</h2><span id="finished"></span>${shortLink()}<a class="btn goLink" href="?tab=link&id=${order.id}">${icon("wave", 16)}消息联动</a></div><div class="inline"><strong id="deadline"></strong><span>${esc(plan.owner)} 负责　${showTime(plan.due)} 前送达</span><span id="release"></span></div></div>
  <div class="workGrid"><div class="manifest"><div class="manifestHead">${icon("list")} 订单明细 <span>${order.rows.length} 项</span></div><div id="lines"></div><div id="evidence"></div><div id="stages"></div></div><div class="rightPane">
  <div class="inline views"><b id="current"></b><div class="inline"><button title="全景" data-do="view:overview" aria-pressed="true">${icon("box", 15)}全景</button><button data-do="view:top" aria-pressed="false">${icon("grid", 15)}俯视</button><button data-do="view:dock" aria-pressed="false">${icon("focus", 15)}待发区</button><button class="expand" data-do="expand" aria-label="放大三维仓库" title="放大三维仓库">${icon("fullscreen", 16)}</button></div></div>
  <div id="world" aria-label="仓库作业图"></div><div id="directive" aria-live="polite"></div>
  <div class="measure"></div></div>
  <div id="operations"></div></div></section>
  <p class="hint">先拣现货，再拣调入商品。货位与包装为示意，数量以标注为准。</p>`;
  } else $(".pageTitle").outerHTML = summary();
  $("#finished").textContent = order.rows.every((r) => r.cancelled)
    ? "整单已取消"
    : plan.lines.filter(
        (t, i) => !order.rows[i].cancelled && t.signed === order.rows[i].qty,
      ).length +
      " / " +
      order.rows.filter((r) => !r.cancelled).length +
      " 行已签收" +
      (order.rows.some((r) => r.cancelled)
        ? " · " + order.rows.filter((r) => r.cancelled).length + " 行已取消"
        : "");
  $("#release").innerHTML = pendingInstruction() || plan.lines.some(
    (t, i) =>
      t.source || t.picked || t.amend || order.rows[i].original_qty != null,
  )
    ? ""
    : btn("release", "解除分配", "undo");
  $("#lines").innerHTML = plan.lines
    .map((t, i) => {
      const r = order.rows[i];
      return `<button data-do="line:${i}" class="skuLine" aria-pressed="${i === active}"><div class="item">${art(store.get(skuFor(r))?.art || "other")}<div><b>${esc(r.name)}</b><small>${esc(skuFor(r) || "人工录入")}</small></div></div><div class="lineQty"><b>${r.qty} ${esc(r.unit)}</b><small class="${balance(t).receive ? "awaiting" : ""}">${lineStatus(r, t)}</small></div></button>`;
    })
    .join("");
  const [r, t] = lineData(),
    v = balance(t),
    unit = esc(r.unit);
  $(".goLink").href =
    "?tab=link&id=" + order.id + "&line=" + encodeURIComponent(r.line);
  lineTrace(r, t);
  $("#current").textContent = r.name + "　" + r.qty + " " + r.unit;
  $(".measure").innerHTML = [
    ["待拣", v.pick],
    [t.amend?.back ? "待发含待退" : "待发", v.send],
    ["在途", v.sign],
    ["已签", t.signed],
  ]
    .map(
      ([label, n]) => `<div>${label}<b>${n} <small>${unit}</small></b></div>`,
    )
    .join("");
  const [op, text, why] = nextTask(r, t, v);
  zone =
    t.amend?.back || v.send
      ? "dock"
      : stockZones(t).base
        ? "new"
        : v.pick
          ? "old"
          : "dock";
  $("#directive").innerHTML =
    "<span>" +
    icon("arrow", 16) +
    esc(why) +
    "</span>" +
    btn(
      !op ? "history" : op === "approve" ? "approve" : "step:" + op,
      op === "receive" && t.batch ? "整批到仓" : text,
      "arrowR",
      true,
    );
  $("#stages").innerHTML = r.cancelled
    ? "<h3>本行已取消</h3><p>原订 " +
      r.original_qty +
      " " +
      unit +
      "，预留已释放</p>"
    : "<h3>本行进度 <span>" +
      esc(r.line) +
      "</span></h3>" +
      [
        ["已备数量", calc(t.base + t.arrived)],
        ["已拣货", t.picked],
        ["已发出", t.sent],
        ["已签收", t.signed],
      ]
        .map(
          ([name, n]) =>
            '<div class="stage"><span>' +
            name +
            "</span><b>" +
            n +
            " / " +
            r.qty +
            " " +
            unit +
            '</b><div class="track"><i style="width:' +
            (n * 100) / (r.qty || 1) +
            '%"></i></div></div>',
        )
        .join("");
  const late = alertText(t);
  const task = (op, label, qty, ico) =>
    `<button class="task" data-do="step:${op}">${icon(ico)}<b>${label}</b><span>${qty} ${unit}</span>${icon("arrowR", 15)}</button>`;
  $("#operations").innerHTML =
    `<div class="inline"><h2>作业指令</h2>${tag(lineStatus(r, t), v.receive ? "amber" : "green")}</div><p>${esc(["行号 " + r.line, skuFor(r), warehouseSpec(r)].filter(Boolean).join(" · "))}</p>
 ${late ? `<div class="alert">${icon("alert", 16)}${late}</div>` : ""}
 <div class="balanceBar"><div><span>${v.receive ? (t.source ? "待到仓" : "调货缺口") : "到货进度"}</span><strong>${r.cancelled ? "已取消" : v.receive || "已备齐"}<small>${v.receive ? " " + unit : ""}</small></strong></div><div class="meter" aria-label="备齐比例"><i style="width:${(100 * (r.qty - v.receive)) / (r.qty || 1)}%"></i></div></div><div class="allocation"><div><span>库存预留</span><b>${t.base} ${unit}</b></div>
 <div><span>已到仓 / 需调货</span><b>${t.arrived} / ${t.short} ${unit}</b></div></div>
 ${t.source && !r.cancelled ? `<p>${esc(t.source)} · ${esc(t.owner)}<br>预计到仓　${showTime(t.eta)} ${v.receive && !t.amend ? '<button class="link" data-do="step:request">调整</button>' : ""}</p>` : ""}
 <div class="taskList">
 ${
   t.amend
     ? `<div class="impact">${t.amend.cancel ? "申请取消" : "申请改为 " + t.amend.qty + unit} · 待退拣 ${t.amend.back}${unit}<br>${esc(t.amend.note)}</div>${btn("approve", t.amend.cancel ? "复核取消" : "复核退拣与预留", "check", true)}${btn("reject", "撤回申请", "undo")}${v.sign ? task("sign", "登记在途签收", v.sign, "check") : ""}`
     : `${v.receive && !t.source ? task("request", "安排调货", v.receive, "truck") : ""}
 ${v.receive && t.source ? task("receive", t.batch ? "去整批到仓" : "登记到仓", v.receive, "box") : ""}
 ${v.pick ? task("pick", t.sent ? "补拣" : "确认拣货", v.pick, "box") : ""}
 ${v.send ? task("send", t.sent ? "安排补送" : "登记发车", v.send, "truck") : ""}
 ${v.sign ? task("sign", "登记签收", v.sign, "check") : ""}`
 }
 </div>
 ${!r.cancelled && t.signed === r.qty ? '<div class="clear">' + icon("circle") + "本行已全部签收</div>" : ""}
 <div class="lineFoot">${!t.amend && t.sent < r.qty ? btn("amend", "申请减量", "edit") : ""}${btn("next", "下一待办行", "arrow")}</div>`;
  if (pendingInstruction(r.line)) {
    $("#directive").innerHTML = '<span>暂停备货与发车</span><a class="btn primary" href="' + $(".goLink").href + '">核对客户原话</a>';
    $("#operations .taskList").innerHTML =
      '<p>消息待核，保留原订量和已发记录。</p>' +
      (v.sign ? task("sign", "登记在途签收", v.sign, "check") : "") +
      (t.amend ? btn("reject", "撤回原申请", "undo") : "");
    $("#operations [data-do=amend]")?.remove();
    $('#operations [data-do="step:request"]')?.remove();
  } else if (firstTrip(r, t) === 0) {
    $("#directive").innerHTML = '<span>首批单位或商品已变，需核实后补录首批要求</span><a class="btn primary" href="' + $(".goLink").href + '">核对原话</a>';
    $('#operations [data-do="step:send"]')?.remove();
  } else if (firstTrip(r, t) && v.send) {
    $('#operations [data-do="step:send"] span').textContent =
      "首批 " + Math.min(v.send, firstTrip(r, t)) + r.unit;
  }
  $('[data-do="next"]').hidden = !plan.lines.some(
    (t, i) => i !== active && t.signed < order.rows[i].qty,
  );
  showWorld();
}
async function change(payload) {
  const request = { id: order.id, version: order.version, ...payload };
  try {
    order = await api("dispatch", request);
  } catch (err) {
    if (tab === "link" && order.demo && err.missingReceipt)
      err.verify = () => bridge.verifyDispatch(request);
    throw err;
  }
  if (tab === "link") return bridge.saved(payload);
  if (order.plan) {
    if (payload.op === "plan")
      active = Math.max(
        0,
        order.plan.lines.findIndex((t) => t.short > 0),
      );
    detail();
    toast(
      oid(order.id) +
        " · " +
        {
          request: "调货已登记",
          receive: "到仓已登记",
          pick: "拣货已登记",
          send: "已发车",
          sign: "签收已登记",
          approve: "退拣及改量已复核",
          reject: "已撤回申请",
          amend: "已暂停本行",
          plan: "已分配库存",
        }[payload.op] +
        (payload.qty ? " " + payload.qty + order.rows[active].unit : ""),
    );
  } else {
    scene?.dispose();
    scene = null;
    await refreshStock();
    planning();
  }
  $("#route").textContent = "计调配送 / 仓储调度　已保存 V" + order.version;
  $("#route").setAttribute("role", "status");
}
function tripsFor(t) {
  return t?.trips || (t?.sent ? [{ id: "legacy", driver: "旧记录未分车", qty: t.sent, signed: t.signed, proofs: [] }] : []);
}
function inTransit(t) {
  return tripsFor(t).filter(run => run.signed < run.qty);
}
function step(op, suggested) {
  const [r, t] = lineData(),
    v = balance(t);
  const title = {
    request: "安排调货",
    receive: "登记到仓",
    pick: "确认拣货",
    send: t.sent ? "安排补送" : "登记发车",
    sign: "登记签收",
  }[op];
  const note = {
    receive: "收货人",
    pick: "拣货人（选填）",
    send: "配送员及车次",
    sign: order.demo ? "签收人或凭证说明" : "签收人或回单号",
  }[op];
  const limit = op === "send" && order.demo && firstTrip(r, t);
  const qty = limit ? Math.min(limit, v.send) : op === "request" ? v.receive : v[op];
  if (limit) suggested = qty;
  const signing = op === "sign" && order.demo;
  const open = signing ? inTransit(t) : [];
  const vehicle = signing ?
    `<label>核对签收车次<select name="trip" required>${open.length > 1 ? '<option value="">请选择回单对应车次</option>' : ""}
      ${open.map(x => `<option value="${esc(x.id)}">${esc(x.id)} · ${esc(x.driver)} · 未签 ${calc(x.qty-x.signed)}${esc(r.unit)}</option>`).join("")}
     </select></label>` : "";
  const detail =
    op === "request"
      ? field(
          "source",
          "调货来源",
          t.source || (order.demo ? "东区中转仓" : ""),
          "required maxlength=60" + (t.arrived || t.batch ? " readonly" : ""),
        ) +
        field("owner", "跟进人", t.owner, "required maxlength=32") +
        field(
          "eta",
          "预计到仓",
          t.eta || time(120),
          'type="datetime-local" required',
        )
      : vehicle + field(
          "qty",
          "本次数量（" + esc(r.unit) + "）",
          suggested ?? qty,
          numAttr + ' max="' + qty + '"',
        ) +
        field(
          "note",
          note,
          order.demo
            ? {
                receive: "王师傅",
                pick: t.owner,
                send: t.sent ? "李师傅 · 补送车" : "李师傅 · 早班车",
                sign: "学校食堂 · 张老师",
              }[op]
            : "",
          (op === "pick" ? "" : "required ") + "maxlength=100",
        ) +
        (signing ? field("proof", "独立回单号（选填，同一行防重）", "", "maxlength=60") : "") +
        (op === "receive"
          ? field(
              "receipt",
              "入库单号（每批唯一）",
              order.demo
                ? "RK-" +
                    order.id +
                    "-" +
                    r.line +
                    "-" +
                    (1 + (t.receipts?.length || 0))
                : "",
              "required maxlength=60",
            )
          : "");
  modal(
    title,
    `<p>${esc(r.name)} · ${suggested != null ? "客户首批要求，本次建议 " + suggested + " " + esc(r.unit) + "，" : ""}${open.length > 1 ? "本行在途" : "本次上限"} ${qty} ${esc(r.unit)}<br>承诺送达　${showTime(order.plan.due)}</p>${detail}<div id="impact" class="impact" role="status"></div>`,
    title,
    (data) => change({ op, line: t.line, ...data }),
  );
  const impact = () => {
    if (op === "request") {
      $("#impact").textContent =
        ($("#fields [name=eta]").value > order.plan.due
          ? "注意，到仓晚于承诺时间。"
          : "") +
        "登记 " +
        v.receive +
        r.unit +
        " 调货，未到仓前不增加可拣量。";
      return;
    }
    const el = $("#fields [name=qty]"),
      q = el.valueAsNumber,
      u = r.unit;
    if (signing && !$("#fields [name=trip]").value) {
      $("#impact").textContent = "有多车在途，请先对照回单选车，再登记该车签收量。";
      return;
    }
    $("#impact").textContent = el.validity.valid
      ? {
          receive:
            "到仓后可拣 " +
            calc(v.pick + q) +
            u +
            "，仍需调入 " +
            calc(v.receive - q) +
            u,
          pick:
            "拣后待发 " +
            calc(v.send + q) +
            u +
            "，剩余可拣 " +
            calc(v.pick - q) +
            u,
          send:
            "发车后在途 " +
            calc(v.sign + q) +
            u +
            "，剩余待送 " +
            calc(r.qty - t.sent - q) +
            u,
          sign:
            (signing ? "本车仍欠 " + calc(Number(el.max) - q) + u + "，" : "") +
            "本行累计已签 " +
            calc(t.signed + q) +
            u +
            "，剩余待签 " +
            calc(r.qty - t.signed - q) +
            u,
        }[op]
      : "请填写不超过 " + el.max + u + " 的正数";
  };
  if (signing) {
    const select = $("#fields [name=trip]"), amount = $("#fields [name=qty]");
    const review = document.body.classList.contains("sandbox") && open.every(x=>x.id!=="legacy")
      ? shiftBook.advice(order, r, select, amount, impact) : null;
    select.onchange = () => {
      const run = open.find(x => x.id === select.value);
      amount.disabled = !run;
      amount.value = amount.max = run ? String(calc(run.qty - run.signed)) : "";
      review?.();
      impact();
    };
    select.onchange();
  }
  $("#fields [name=qty],#fields [name=eta]").oninput = impact;
  impact();
}

function prepTools() {
  if (!order.demo || !order.plan) return "";
  if (pendingInstruction() || order.plan.lines.some(t => t.amend))
    return '<div class="impact">订单暂停中。手中的备货单先停用，原话及实物复核后再取新版。</div>';
  if (order.rows.every(r => r.cancelled)) return '<div class="impact">已整单取消，请停用原备货单。</div>';
  return `<section class="prepTools">
     <b>${oid(order.id)} · V${order.version}　仓库核版</b>
     <p>选择本机下载的原始备货 CSV，在浏览器中逐字节比对，不上传文件。</p>
     <div class="inline">${flowLink("prep", "下载当前备货单")}
       <button type="button" class="btn" id="checkPrep">核对手中 CSV</button>
       <input type="file" id="prepFile" accept=".csv" hidden>
     </div>
     <output id="prepResult" role="status"></output>
   </section>`;
}

function bindPrepCheck() {
  const input = $("#prepFile");
  if (!input) return;
  const result = $("#prepResult"), button = $("#checkPrep");
  const { id, version } = order;
  const stamp = oid(id) + " · V" + version;
  const original = $('.prepTools a');
  let checking = false, invalid = false;
  function tell(message, status = "bad") {
    result.textContent = message;
    result.dataset.status = status;
  }
  async function stillCurrent() {
    try {
      const current = await api("link/watch?id=" + id);
      if (current.version === version && !invalid) return true;
      tell("当前已到 V" + current.version + "，请关闭记录并刷新订单，停用旧单。");
    } catch {
      tell("本机连接中断，无法核对版本。请恢复连接后刷新。");
    }
    invalid = true;
    original.removeAttribute("href");
    original.setAttribute("aria-disabled", "true");
    button.disabled = true;
    return false;
  }
  const timer = setInterval(() => {
    if (!invalid && !checking && !document.hidden) stillCurrent();
  }, 2500);
  dialog.addEventListener("close", () => clearInterval(timer), {once: true});
  button.onclick = () => input.click();
  input.onchange = async () => {
    const file = input.files[0];
    input.value = "";
    if (!file || checking || invalid) return;
    if (!file.size || file.size > 5 * 1024 * 1024 || !/\.csv$/i.test(file.name))
      return tell("请选择 5 MB 内的非空备货 CSV 原件。");
    checking = button.disabled = true;
    tell("正在核对当前备货单…", "busy");
    try {
      const [bytes, res] = await Promise.all([
        file.arrayBuffer(), fetch(original.href, {cache:"no-store", signal:AbortSignal.timeout(10000)}),
      ]);
      if (!res.ok) throw Error();
      const expected = new Uint8Array(await res.arrayBuffer()), local = new Uint8Array(bytes);
      if (!await stillCurrent()) return;
      const equal = local.length === expected.length && expected.every((v, i) => local[i] === v);
      if (equal) {
        tell(stamp + " · 与当前备货单原件一致。实物数量仍须清点。", "ok");
      } else {
        const header = new TextDecoder().decode(local.slice(0, 1024));
        const other = /^订单号,行号,备货单号,[^\n]*\n(YR-\d+),/.exec(header)?.[1];
        tell((other && other !== oid(id) ? "单号不同，手中为 " + other : "可能是旧版、内容不同或已另存") +
          "。请停用此文件，重新下载 " + stamp + " 复核。");
      }
    } catch {
      if (await stillCurrent()) tell("无法比对，请重新下载原件后再核。");
    } finally {
      checking = false;
      button.disabled = invalid;
    }
  };
}

async function historyLog() {
  const events = await api("history?id=" + order.id);
  const tripLink = order.demo && order.plan?.lines.some(t => t.sent)
    ? flowLink("trips", "下载车次回单") : "";
  const pair = order.comparison;
  const archived = pair
    ? `<div class="impact">第 ${esc(pair.line)} 行 · 改单前 V${pair.before} → 复核后 V${pair.after}
       <br>原订单和原备货同版。历史凭证仅供模拟复算，请勿重复退拣或发车。
       <p><a class="btn" href="/api/comparison?id=${order.id}&v=${order.version}">${icon("download", 15)}下载三份改单凭证 ZIP</a></p></div>`
    : order.comparison_notice ? `<p>${esc(order.comparison_notice)}</p>` : "";
  modal(
    "处理记录",
    `${prepTools()}${order.plan ? flowLink("ledger", "下载逐笔流水") : ""}${tripLink}${archived}<div class="audit">${events
      .filter(([v]) => v <= order.version)
      .map(
        ([v, at, title, changes]) =>
          `<section><small>V${v}　${esc(at)}</small><b>${esc(title)}</b><p>${changes.map(esc).join("<br>")}</p></section>`,
      )
      .join("")}</div>`,
    "",
    null,
  );
  bindPrepCheck();
}
async function action(key) {
  const [op, a, b] = key.split(":");
  if (
    tab === "link" &&
    ["step", "approve", "reject", "amend"].includes(op) &&
    !bridge.ready()
  )
    return toast("请先刷新核对进度");
  if (op === "link") return bridge.action(a, b);
  switch (op) {
    case "pair": {
      const token = crypto.randomUUID();
      return modal(
        "新开两校调货模拟单",
        "<p>北苑小学缺 12 袋，沿江中学缺 30 袋。新建后仅勾选这两行。试着合并安排 42 袋，首车先到 20 袋，核对交期较早的北苑分到 12 袋、沿江分到 8 袋。</p>",
        "新建并勾选",
        async () => {
          const ids = await api("pair", { token });
          location.href = "?tab=short&scope=demo&pair=" + ids.join(",");
        },
      );
    }
    case "stockRequest":
    case "stockReceive":
      return transfer(+a);
    case "reloadShort":
      return board();
    case "evidence":
      return showEvidence();
    case "fresh": {
      const token = crypto.randomUUID();
      return modal(
        "新开一张独立模拟单",
        "<p>大米 100 袋，模拟预留 70 袋，待调 30 袋。原单保留在配送总览。</p>",
        "新建并开始",
        async () => {
          const s = await api("example", { token });
          location.href = "?id=" + s.id;
        },
      );
    }
    case "slip": {
      const slipVersion = order.version;
      const slip = [
        order.customer + " · 订货核对单",
        oid(order.id) +
          (order.external ? "　" + order.external : "") +
          (order.demo ? "（演示）" : ""),
        ...order.rows.map((r, i) => {
          if (r.cancelled) return i + 1 + ". " + r.name + "　已取消";
          const src = r.origin
            ? {
                ...r.origin,
                qty: r.original_qty != null ? r.qty : r.origin.qty,
              }
            : r;
          const name = [src.name, src.spec].filter(Boolean).join(" ");
          const desc = [r.name, r.spec].filter(Boolean).join(" ");
          return (
            i +
            1 +
            ". " +
            name +
            "　" +
            src.qty +
            src.unit +
            (desc !== name || r.unit !== src.unit
              ? "（供货 " + desc + " " + r.qty + r.unit + "）"
              : "") +
            (order.plan
              ? "　已签 " +
                order.plan.lines[i].signed +
                r.unit +
                " / 待签 " +
                calc(r.qty - order.plan.lines[i].signed) +
                r.unit
              : "") +
            (order.plan && order.plan.lines[i].signed < r.qty
              ? "　在途 " +
                calc(order.plan.lines[i].sent - order.plan.lines[i].signed) +
                r.unit +
                " / 未发 " +
                calc(r.qty - order.plan.lines[i].sent) +
                r.unit
              : "")
          );
        }),
        ...(order.plan && order.rows.some((r) => !r.cancelled)
          ? ["约定送达　" + order.plan.due.replace("T", " ")]
          : []),
        "请核对以上商品、规格和数量。",
      ].join("\n");
      modal(
        "客户核对单",
        `<p class="slip">${esc(slip)}</p><button type="button" class="btn" data-do="print">打印核对单</button>`,
        "复制文字",
        async () => {
          if ((await api("link/watch?id=" + order.id)).version !== slipVersion)
            throw Error("进度已变化，请刷新后重新核对");
          await navigator.clipboard.writeText(slip);
          toast("已复制，未发送给客户");
        },
        true,
      );
      break;
    }
    case "print":
      return window.print();
    case "sample":
      return matching(sample());
    case "upload":
      $("#upload").click();
      break;
    case "sampleCsv": {
      const doc = sample(),
        external = "DEMO-" + Date.now();
      return (await sheet()).download(
        "school",
        doc.rows.map((r) => ({ ...r, customer: doc.customer, external })),
      );
    }
    case "template":
      return (await sheet()).download(tab);
    case "download":
      return (await sheet()).download(
        "goods",
        goods.map((g) => ({ ...g, aliases: g.aliases.join(" ") })),
      );
    case "count": {
      const g = goods[+a];
      return modal(
        "登记可用库存",
        `<p>${esc(g.sku)} · ${esc(g.name)}　${esc(g.spec)}<br>请填写不含已预留数量的当前可用量。</p>` +
          field(
            "free",
            "可用数量（" + esc(g.unit) + "）",
            g.free ?? "",
            'type="number" step="0.000001" min="0" required',
          ),
        "保存盘点",
        ({ free }) => upsert([{ ...g, free, aliases: g.aliases.join(" ") }]),
      );
    }
    case "correct":
      return correctRow(+a);
    case "select":
      return choose(+a);
    case "assign": {
      const g = goods[+b],
        r = school.rows[+a];
      r.sku = g.sku;
      r.spec_review = false;
      r.converted = "";
      r.first_converted = "";
      r.reason = unitDiff(r, g) ? "请核对单位" : "人工指定";
      dialog.close();
      paintRows();
      $("#row" + a + " input")?.focus();
      break;
    }
    case "accept":
      return accept();
    case "nextIssue":
      return nextIssue();
    case "line":
      active = +a;
      if (params.has("line")) {
        params.set("line", order.plan.lines[active].line);
        history.replaceState(null, "", "?" + params);
      }
      zone = "new";
      detail();
      break;
    case "expand": {
      const target = $(".rightPane");
      if (document.fullscreenElement) return document.exitFullscreen();
      if (target.requestFullscreen) return target.requestFullscreen();
      target.classList.toggle("large");
      break;
    }
    case "view":
      for (const el of document.querySelectorAll(".views [aria-pressed]"))
        el.setAttribute("aria-pressed", String(el.dataset.do === key));
      if (tab === "link") return bridge.view(a);
      return scene?.setView(a);
    case "amend":
    case "approve":
    case "reject":
      return adjustment(op);
    case "zone":
      if (tab === "link") return bridge.zone(a);
      return selectZone(a);
    case "step":
      if (a === "receive" && lineData()[1].batch) {
        location.href =
          "?tab=short&batch=" +
          encodeURIComponent(lineData()[1].batch) +
          (order.demo ? "&scope=demo" : "&scope=live");
        return;
      }
      return step(a, tab === "link" ? bridge.suggest(a) : undefined);
    case "next": {
      const lines = order.plan.lines;
      for (let n = 1; n < lines.length; n++) {
        const i = (active + n) % lines.length;
        if (lines[i].signed < order.rows[i].qty) {
          await action("line:" + i);
          $(".skuLine[aria-pressed=true]").scrollIntoView({ block: "nearest" });
          break;
        }
      }
      break;
    }
    case "refresh":
      return dashboard();
    case "history":
      return historyLog();
    case "release":
      modal(
        "解除库存分配",
        "<p>将释放本次预留量，回到待分配。原订单和操作记录保留。</p>",
        "解除分配",
        () => change({ op: "release" }),
      );
      break;
  }
}
document.addEventListener("click", (e) => {
  const target = e.target.closest("[data-do]");
  if (!target || loading) return;
  action(target.dataset.do).catch((e) => toast(e.message));
});
root.addEventListener("input", (e) => {
  if (e.target.dataset.review != null) {
    const r = school.rows[+e.target.dataset.review];
    r.spec_review = e.target.checked;
    e.target.closest(".mapLine").classList.toggle("pending", invalid(r));
    e.target.closest(".mapLine").querySelector(".why").innerHTML =
      tag(esc(reviewReason(r, store.get(r.sku))), invalid(r) ? "amber" : "green");
    progress();
    return;
  }
  const i = e.target.dataset.convert ?? e.target.dataset.first;
  if (i == null) return;
  const r = school.rows[+i];
  if (e.target.dataset.first != null) r.first_converted = e.target.value;
  else r.converted = e.target.value;
  const bad = invalid(r),
    el = $("#row" + i);
  el.classList.toggle("pending", bad);
  el.querySelector(".why").innerHTML = tag(
    bad ? (!r.spec_review && reviewReason(r, store.get(r.sku)) ||
      (badFirst(r,store.get(r.sku)) ? "核对首批与总量" : "请填写换算量")) : "手动换算",
    bad ? "amber" : "green",
  );
  progress();
});
$("#upload").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = "";
  try {
    const rows = await (await sheet()).parse(file, tab);
    if (tab === "goods") {
      goodsPreview(rows);
      return;
    }
    modal(
      "导入学校订单",
      `<p>${esc(file.name)} · ${rows.length} 行<br>请核对客户和平台单号，每张订单单独导入。</p>` +
        field(
          "customer",
          "客户名称",
          rows[0].customer,
          "maxlength=50 required",
        ) +
        field(
          "external",
          "平台单号",
          rows[0].external,
          "maxlength=60 required",
        ) +
        `<p>导入预览 · 可直接更正，原表内容随订单保存</p><div class="rawRows">${rows.map((r, i) => sourceInputs(r, i)).join("")}</div>`,
      "开始匹配",
      ({ customer, external }) =>
        matching({
          customer,
          external,
          rows: rows.map((r, i) =>
            corrected(r, $('.sourceFields[data-index="' + i + '"]')),
          ),
        }),
      true,
    );
  } catch (e) {
    modal("导入未完成", "<p>" + esc(e.message) + "</p>", "", null);
  }
};
async function start() {
  await Promise.all([refreshStock(), environment]);
  if (tab === "link") await bridge.start();
  else if (tab === "work" && (await environment).sandbox) await startWorklist();
  else if (tab === "short") await board();
  else if (tab === "goods") showGoods();
  else if (tab === "school") {
    const id = Number(params.get("revise"));
    const chat = Number(params.get("chat"));
    if (chat) {
      const s = await api("order?id=" + chat);
      if (!s.confirmed || s.external || s.plan)
        throw Error("请先核实订单的确认与分配状态");
      const original = s.message_rows || s.rows;
      await matching({
        customer: s.customer,
        external: oid(chat),
        chat,
        demo: s.demo,
        version: s.version,
        mapped: !!s.message_rows,
        rows: original.map((r, i) => {
          const m = s.demo && firstMessage(s, r);
          return { ...r, sku: s.rows[i].sku, converted: s.rows[i].qty,
            first: m ? { text: m.text, unit: m.intent.unit, qty: m.intent.qty } : null };
        }),
      });
    } else if (id) {
      const s = await api("order?id=" + id);
      if (!s.external || s.plan) throw Error("该订单暂不支持重新映射");
      await matching({
        customer: s.customer,
        external: s.external,
        demo: s.demo,
        revise: id,
        version: s.version,
        rows: s.rows.map((r) => ({
          ...r.origin,
          sku: r.sku,
          converted: r.qty,
        })),
      });
    } else await matching(sample());
  } else if (params.get("id")) {
    order = await api("order?id=" + Number(params.get("id")));
    if (!order.confirmed) throw Error("这张订单还未确认，请返回接单台复核。");
    if (order.plan) {
      const priority = order.plan.lines.findIndex(
        (t) =>
          t.short > t.arrived &&
          t.eta &&
          (t.eta < time() || t.eta > order.plan.due),
      );
      active =
        priority >= 0
          ? priority
          : Math.max(
              0,
              order.plan.lines.findIndex(
                (t, i) => t.signed < order.rows[i].qty,
              ),
            );
      const frozen = order.plan.lines.findIndex((t) => t.amend);
      if (frozen >= 0) active = frozen;
      const specified = order.plan.lines.findIndex(
        (t) => t.line === params.get("line"),
      );
      if (specified >= 0) active = specified;
      detail();
    } else planning();
  } else {
    await dashboard();
    setInterval(() => {
      if (!document.hidden) dashboard().catch((e) => toast(e.message));
    }, 30000);
  }
  if (order && tab !== "link")
    setInterval(() => {
      if (!order.plan || dialog.open) return;
      dispatchClock();
      const late = alertText(lineData()[1]);
      if (late && !$("#operations .alert")?.textContent.includes(late))
        detail();
    }, 30000);
  root.setAttribute("aria-busy", "false");
}
start().catch((e) => {
  root.innerHTML =
    '<p class="hint">' + esc(e.message) + '　<a href="/">返回接单台</a></p>';
});
