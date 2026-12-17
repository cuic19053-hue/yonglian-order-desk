"use strict";

async function startWorklist() {
  const roles = {
    all: "全部待办", review: "接单复核", plan: "计调", pick: "仓库",
    ship: "待发车", sign: "追回单",
  };
  let rows = [], busy = false, selected = params.get("role");
  if (!Object.hasOwn(roles, selected)) selected = "all";
  $("#tools").innerHTML = '<a class="btn" href="?">配送总览</a><a class="btn primary" href="?tab=link">模拟接单</a>';
  root.innerHTML = title("岗位待办", "仅列模拟单。优先复核，再按承诺送达时间排序。点击一行续办。") +
    `<section class="paper workList">
       <div class="toolbar">
         <div class="search">${icon("search")}<input id="workSearch" type="search" aria-label="查找待办" placeholder="搜客户、单号、商品、司机或车次"></div>
         <div class="inline"><span id="workStamp" role="status"></span><button class="btn" id="workRefresh">${icon("refresh", 16)}刷新</button></div>
       </div>
       <div id="workRoles" role="group" aria-label="按岗位筛选"></div>
       <p id="workCount" aria-live="polite"></p>
       <div id="workRows"></div>
     </section>`;
  const search = $("#workSearch"), roleHost = $("#workRoles"), list = $("#workRows");
  search.value = history.state?.workSearch || "";
  roleHost.innerHTML = Object.entries(roles).map(([key, text]) =>
    `<button data-role="${key}">${text}<b></b></button>`).join("");

  function paint() {
    const term = search.value.trim().toLowerCase();
    const matching = rows.filter(r => [
      oid(r.id), r.customer, r.external, r.name, r.sku, r.spec, ...r.actions.map(a => a.text),
    ].join(" ").toLowerCase().includes(term));
    const has = (r, role) => role === "all" || r.actions.some(a => a.role === role);
    for (const button of roleHost.querySelectorAll("button")) {
      const key = button.dataset.role;
      button.setAttribute("aria-pressed", String(key === selected));
      button.querySelector("b").textContent = matching.filter(r => has(r, key)).length;
    }
    const active = matching.filter(r => has(r, selected));
    const drafts = active.filter(r => r.left == null).length;
    $("#workCount").textContent = `${new Set(active.map(r => r.id)).size} 张单 · ${active.length - drafts} 个商品行` +
      (drafts ? ` · ${drafts} 张草稿` : "") + "　同一行可由多个岗位跟进，数量按行核对";
    list.innerHTML = active.map(r => {
      const href = "?tab=link&from=work&id=" + r.id + (r.line ? "&line="+encodeURIComponent(r.line) : "");
      const due = r.due ? showTime(r.due) + " 前送达" : "交期待确认";
      const warning = r.due && Number(r.left) > 0 ? risk(r) : "";
      const actions = r.actions.map(a => `<span data-kind="${a.role}"
          class="${selected !== "all" && a.role !== selected ? "secondaryAction" : ""}"><b>${roles[a.role]}</b>${esc(a.text)}</span>`).join("");
      return `<a class="workRow" href="${href}">
        <div><strong>${esc(r.customer)}</strong><small>${oid(r.id)} · V${r.version}${r.line ? " · 行 " + esc(r.line) : ""}</small>
        <small>${due}</small>${warning ? `<small class="lateDue">${warning === "预计迟到" ? "预计到仓晚于承诺送达" : warning}</small>` : ""}</div>
        <div><strong>${esc(r.name)}</strong><small>${esc([r.sku, r.spec].filter(Boolean).join(" · "))}</small></div>
        <div class="workLeft">${r.left != null ?
          `<b>未签 ${amountText(r.left,r.unit)}</b><small>已签 ${r.signed} / ${amountText(r.total,r.unit)}</small>` :
          "<b>未确认</b><small>未占库存</small>"}</div>
        <div class="workActions">${actions}</div>${icon("arrowR",17)}</a>`;
    }).join("") || '<p class="empty">当前筛选下暂无待办。可清空搜索或切换岗位。</p>';
    history.replaceState({workSearch:search.value}, "", "?tab=work&role=" + selected);
  }
  async function refresh() {
    if (busy) return;
    busy = $("#workRefresh").disabled = true;
    try {
      rows = await api("work");
      paint();
      $("#workStamp").textContent = "已核对 " + new Date().toLocaleTimeString("zh-CN", {hour12:false});
      list.inert = false;
    } catch {
      list.inert = true;
      $("#workStamp").textContent = "无法更新，暂停续办。请刷新";
    } finally {
      busy = $("#workRefresh").disabled = false;
    }
  }
  roleHost.onclick = e => {
    const button = e.target.closest("button");
    if (button) { selected = button.dataset.role; paint(); }
  };
  search.oninput = paint;
  $("#workRefresh").onclick = refresh;
  addEventListener("pageshow", e => { if (e.persisted) refresh(); });
  addEventListener("focus", refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  await refresh();
}
