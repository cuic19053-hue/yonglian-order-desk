"use strict";
// Every decision is submitted against the exact versions that the operator inspected.
let shortages = [];
function risk(r) {
  if (r.frozen) return "减量待核";
  if (r.due < time()) return "送达超时";
  if (r.eta && r.eta < time()) return "到仓超时";
  if (r.eta > r.due) return "预计迟到";
  return "";
}
function shortageCard(g, i) {
  const r = g.rows[0],
    request = g.mode === "request",
    receive = g.mode === "receive";
  const label = request
    ? "待安排"
    : receive
      ? "合并到仓"
      : r.source
        ? "跟进到仓"
        : "单行复核";
  const rows = g.rows
    .map((x, j) => {
      const reason = risk(x);
      return `<div class="sLine"><div>${request ? `<input id="sel${i}-${j}" aria-label="勾选 ${oid(x.id)} 行 ${esc(x.line)}" type="checkbox" value="${j}">` : ""}<a href="?id=${x.id}&line=${encodeURIComponent(x.line)}">${esc(x.customer)}<small>${oid(x.id)} · 行 ${esc(x.line)} · V${x.version}</small></a></div>
 <div>${showTime(x.due).slice(5)} 前送达<small>${reason ? tag(reason, "amber") : x.source ? "已安排" : "等待调货"}</small></div>
 <div>${esc(x.owner)} · ${esc(x.source || "待定来源")}<small>${x.eta ? showTime(x.eta).slice(5) + " 到仓" : "未定到仓时间"}</small></div>
 <div>待到 <b>${x.qty} ${esc(x.unit)}</b><small>已到 ${x.arrived} · 已签 ${x.signed}</small></div>
 <a href="?id=${x.id}&line=${encodeURIComponent(x.line)}" class="btn">进仓 ${icon("arrowR", 14)}</a></div>`;
    })
    .join("");
  const frozen = g.rows.some((x) => x.frozen);
  return `<section class="paper shortage" id="g${i}"><div class="sHead">${product(r.name, [r.sku || "人工行", r.spec || "未列规格", r.batch].filter(Boolean).join(" · "), store.get(r.sku))}
 <span>${tag(label, "blue")} ${g.rows.length} 行</span><span>待到仓 <strong>${g.qty}</strong> ${esc(r.unit)}</span>
 ${request ? btn("stockRequest:" + i, "勾选后安排", "truck", true) : receive && !frozen ? btn("stockReceive:" + i, "登记整批来货", "box", true) : frozen ? "先复核减量" : "逐单处理"}</div>${rows}</section>`;
}
function updateSelection(i) {
  const picks = selectedRows(i),
    b = $(`#g${i} .sHead button`);
  b.disabled = !picks.length;
  b.innerHTML =
    icon("truck", 16) +
    (picks.length
      ? "安排 " +
        calc(picks.reduce((a, r) => a + Number(r.qty), 0)) +
        " " +
        esc(picks[0].unit)
      : "勾选后安排");
}
function selectedRows(i) {
  return Array.from(
    document.querySelectorAll(`#g${i} input:checked`),
    (e) => shortages[i].rows[+e.value],
  );
}
async function board() {
  shortages = await api("shortages");
  const sandbox = document.body.classList.contains("sandbox");
  const sample = params.has("scope") ? params.get("scope") === "demo" : sandbox;
  shortages = shortages.filter((g) => g.rows[0].demo === sample);
  const switcher = `<a class="btn" href="?tab=short&scope=${sample ? "live" : "demo"}">切换至${sample ? (sandbox ? "自录" : "正式") : "模拟"}单</a>`;
  $("#tools").innerHTML =
    '<a class="btn" href="?">配送总览</a>' +
    (sandbox && sample ? btn("pair", "新开两校调货", "plus", true) : "");
  const lines = shortages.flatMap((g) => g.rows);
  const summary = [
    ["缺货订单", new Set(lines.map((r) => r.id)).size],
    ["未安排 / 行", lines.filter((r) => !r.source).length],
    ["已安排待到 / 行", lines.filter((r) => r.source).length],
    ["异常 / 行", lines.filter(risk).length],
  ];
  root.innerHTML =
    title(
      (sample ? "模拟 · " : sandbox ? "自录 · " : "") + "缺货工作台",
      "按最早送达时间排序。仅勾选同一来源能供货的行，合并后按交期分配到货。",
      switcher +
        btn("reloadShort", "刷新", "refresh") +
        `<a class="btn" href="/api/shortages?csv=${sample ? "demo" : "live"}">${icon("download", 15)}导出缺货明细</a>`,
    ) +
    '<div class="sStats">' +
    summary.map(([k, n]) => `<div>${k}<b>${n}</b></div>`).join("") +
    "</div>" +
    (shortages.map(shortageCard).join("") ||
      '<section class="paper empty">当前没有待调入的商品</section>');
  const pair =
    sandbox && sample ? params.get("pair")?.split(",").map(Number) : null;
  shortages.forEach((g, i) => {
    if (g.mode === "request") {
      $("#g" + i).onchange = () => updateSelection(i);
      if (pair && g.rows.filter((x) => pair.includes(x.id)).length === 2) {
        g.rows.forEach((x, j) => {
          if (pair.includes(x.id)) $("#sel" + i + "-" + j).checked = true;
        });
        $("#g" + i).scrollIntoView({ block: "center" });
      }
      updateSelection(i);
    }
    if (params.get("batch") && g.rows[0].batch === params.get("batch")) {
      $("#g" + i).classList.add("pointed");
      $("#g" + i).scrollIntoView({ block: "center" });
    }
  });
}
function transfer(i) {
  const g = shortages[i],
    receive = g.mode === "receive",
    rows = receive ? g.rows : selectedRows(i);
  if (!rows.length) return;
  const r = rows[0],
    u = esc(r.unit),
    total = calc(rows.reduce((a, r) => a + Number(r.qty), 0));
  function split(qty) {
    let left = Number(qty);
    return rows.map((x) => {
      const portion = Math.min(left, Number(x.qty));
      left = calc(left - portion);
      return { id: x.id, version: x.version, line: x.line, portion };
    });
  }
  const fields = receive
    ? field(
        "qty",
        "本车实到（" + u + "）",
        total,
        numAttr + ' max="' + total + '"',
      ) +
      field("receipt", "入库单号（批内唯一）", "", "required maxlength=60") +
      field("note", "收货人", r.demo ? "王师傅" : "", "required maxlength=100")
    : field(
        "source",
        "统一调货来源",
        r.demo ? "东区中转仓" : "",
        "required maxlength=60",
      ) +
      field("owner", "统一跟进人", r.owner, "required maxlength=32") +
      field("eta", "预计到仓", time(120), 'type="datetime-local" required');
  modal(
    receive ? "按交期分配来货" : "合并调货安排",
    `<p>${esc(r.name)} · ${esc(r.sku)} · ${esc(r.spec || "未列规格")} · 共 ${total} ${u}<br>${receive ? esc(r.batch) + " · " + esc(r.source) : "确认后锁定本批来源，后续按整批入库单登记。"}</p>${fields}<div class="impact" id="split" role="status"></div>`,
    receive ? "确认分配到仓" : "确认下达",
    async (data) => {
      const result = await api("transfer", {
        ...data,
        op: g.mode,
        batch: r.batch,
        rows: split(data.qty ?? total),
      });
      dialog.close();
      try {
        await board();
        const portions = split(data.qty ?? total);
        const target = rows.filter((x, j) => portions[j].portion > 0);
        $(".sStats").insertAdjacentHTML(
          "afterend",
          `<div class="written"><b>${icon("circle", 17)} ${result.batch} · ${receive ? "已到仓" : "已安排"} ${result.qty} ${u}</b>${target.map((x) => `<a href="?id=${x.id}&line=${encodeURIComponent(x.line)}">${oid(x.id)} · ${esc(x.customer)} 进仓 →</a>`).join("")}</div>`,
        );
      } catch {
        root.innerHTML = "<p>已保存，请刷新获取最新缺口。</p>";
      }
      toast(
        result.batch +
          " · " +
          result.qty +
          r.unit +
          " · 已写入 " +
          result.written +
          " 行",
      );
    },
  );
  function preview() {
    const q = receive ? Number($("#fields [name=qty]").value) : total;
    if (!q || q < 0 || q > total) {
      $("#split").textContent = "请核对实到数量，不能超过待到仓总量";
      return;
    }
    const portions = split(q);
    $("#split").innerHTML = rows
      .map(
        (x, j) =>
          `<div>${esc(x.customer)} ｜ ${oid(x.id)} / ${esc(x.line)}<br>${showTime(x.due).slice(5)} 前送达 · ${receive ? "本次分到" : "安排调入"} <b>${portions[j].portion} ${u}</b>${receive ? " · 余缺 " + calc(x.qty - portions[j].portion) + u : $("#fields [name=eta]").value > x.due ? " · ⚠ 晚于交期" : ""}</div>`,
      )
      .join("");
  }
  $("#fields [name=" + (receive ? "qty" : "eta") + "]").oninput = preview;
  preview();
}
