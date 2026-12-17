"use strict";

// The dispatch strip reads the selected line only. It never allocates stock.
const freight = (() => {
  let previous;
  const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Original line art. The truck door opens for loading, closes on departure.
  function drawing(loaded, blocked) {
    return `<svg class="bayArt" viewBox="0 0 262 106" aria-hidden="true" focusable="false">
      <defs>
        <pattern id="dockStripes" patternUnits="userSpaceOnUse" width="10" height="12" patternTransform="skewX(-34)">
          <rect width="5" height="12" fill="#ffc762"/>
        </pattern>
        <g id="tire"><circle r="11" fill="#072d38"/><circle r="6" stroke="#96bbc0" stroke-width="2" fill="#44737d"/><circle r="2.5" fill="#f9fbef"/></g>
        <g id="parcel"><rect width="21" height="16" rx="1.5" fill="#efad50"/><path d="M1 1h19v3H1z" fill="#ffda92"/><path d="M9 0h4v8l-2-1-2 1z" fill="#fff1c5"/><path d="M3 12h5v2H3z" fill="#6b521b"/></g>
      </defs>
      <g opacity=".42" stroke="#6cb5ae" fill="none">
        <path d="M1 91H259M20 88V32l28-13 32 13 34-16 34 16v56M21 36h126M34 42h42v46H34zM34 48h42M34 53h42M34 58h42M34 63h42M158 88V40l37-20 37 20v48m-72-42h72m-62 4h50v38M205 24V11h9v18"/>
        <path d="M13 23h7m-3-5h21m90-8h19m-10 5h20m62 1h28m-12-6h19M122 97h123" opacity=".7"/>
      </g>
      <path d="M10 91h244" stroke="#c5f1de" stroke-width="1.5"/>
      <path d="M10 79h65v11H10z" fill="#0a3139"/><path d="M10 80h65v5H10z" fill="url(#dockStripes)"/>
      <path d="M27 74h43v5H27zM32 69h33v4H32z" fill="#d99a53"/>
      <use href="#parcel" x="31" y="52"/><use href="#parcel" x="53" y="52"/>
      <g class="van">
        <path d="M78 71h139v12H78z" fill="#082e37"/>
        <rect x="79" y="22" width="99" height="52" rx="3" fill="#e7f4ed"/>
        <path d="M82 25h93v5H82z" fill="#fff"/><path d="M82 33h92v36H82z" fill="#1d5254"/>
        ${loaded ? `<g class="cargo">
          <use href="#parcel" x="83" y="52"/><use href="#parcel" x="106" y="52"/><use href="#parcel" x="129" y="52"/><use href="#parcel" x="152" y="52"/>
          <use href="#parcel" x="106" y="35"/><use href="#parcel" x="129" y="35"/><use href="#parcel" x="152" y="35"/>
        </g>` : `<path d="M84 34h89v32H84z" fill="#c2deda"/><path d="M86 39h85M86 44h85M86 49h85M86 54h85M86 59h85" stroke="#b2cecb"/>
          <path d="m129 38 12 7-12 7-12-7zm-12 10 10 6v9l-10-6zm24 0-10 6v9l10-6z" fill="#216a68"/>`}
        <path d="M181 39q0-4 4-4h20q4 0 7 5l12 20v18h-8q-9-15-20 0h-15z" fill="#ffc455"/>
        <path d="M187 40h18q2 0 4 4l7 13h-29z" fill="#123e49"/>
        <path d="m197 41 9 15h6l-9-15z" fill="#487780"/>
        <rect x="188" y="61" width="8" height="3" rx="1" fill="#8d5918"/>
        <path d="M218 68h6v6h-6z" fill="#fff7d1"/><path d="M78 76h7v4h-7z" fill="#ff6d44"/>
        <use href="#tire" x="104" y="80"/><use href="#tire" x="206" y="80"/>
        <path d="M117 78h46v5h-46z" fill="#92b8b9"/>
      </g>
      ${blocked ? `<path d="M245 88V61" stroke="white" stroke-width="2"/><circle cx="245" cy="55" r="10" fill="#c64732" stroke="white" stroke-width="2"/><path d="M239 55h12" stroke="white" stroke-width="3"/>` : ""}
    </svg>`;
  }

  function state({ r, t, a, unknown }, stale) {
    if (!r) return null;
    const held = pendingInstruction(r.line);
    const cap = firstTrip(r, t);
    const v = t && balance(t);
    const back = t?.amend?.back || 0;
    const blocked = stale || !!held || !!t?.amend || cap === 0 || !!r.cancelled;
    // Never call a preview, unpicked stock, or returned goods dispatchable.
    const ready = !t || blocked ? 0 : Math.min(v.send, cap ?? v.send);
    const potential = t ? calc(v.pick + v.send) : a.base;
    const canPrep = unknown ? null : Math.min(potential, cap ?? potential);
    const due = calc(r.qty - (t?.signed || 0));
    const stages = t ? [
      ["receive", "未到仓", v.receive],
      ["pick", "可拣", v.pick],
      ["send", "待发", calc(v.send - back)],
      ...(back ? [["back", "待退拣", back]] : []),
      ["sign", "在途", v.sign],
      ["signed", "已签", t.signed],
    ] : [
      ["base", "现货可配", a.base],
      ["short", "需调货", a.short],
      ["reserved", "已预留", 0],
    ];
    return { r, t, v, cap, held, blocked, stale, ready, canPrep, due, stages,
      runs: tripsFor(t), first: firstMessage(order, r),
      key: JSON.stringify([order.id || "preview", r.line, r.name, r.unit]),
      version: order.version };
  }

  function copy({ r, t, v, cap, held, blocked, stale, ready, canPrep, due }) {
    const u = r.unit;
    if (stale) return ["同步中断", null, "重新连接后核对发车量"];
    if (r.cancelled) return ["本行已取消", null, "不再发货 · 原单保留"];
    if (blocked) return ["暂停发车", null, held ? "接单员核实留言 · 订量未变"
      : t?.amend ? "仓库复核实物后再发车" : "首车规格或单位待复核"];
    if (!t) {
      if (order.pending.length || pendingInstruction()) return ["待核对", null, "先复核原单 · 尚未占库"];
      if (canPrep == null) return ["库存待核", null, "确认商品和库存后再排车"];
      return ["首车预估", canPrep, "未预留 · " + (order.confirmed ? "请分配库存" : "请先确认订单")];
    }
    if (!due) return ["已全部签收", null, "本行已交清 · 无需补送"];
    if (ready) return [t.sent ? "下一车可发" : "首车可发", ready,
      cap && v.send > cap ? "按首车上限 · 其余留待补送" : "已拣就绪 · 配送员登记发车"];
    if (canPrep) return ["现在可发", 0, "仓库" + (t.sent ? "补拣" : "拣货") + "后可发 " + canPrep + u];
    if (v.receive) return ["现在可发", 0, (t.source ? "待到仓 " : "计调需调货 ") + v.receive + u];
    return ["已全部发车", null, "配送员跟进 " + v.sign + u + " 回单"];
  }

  // Display-only emphasis, never a second parser. Require one bound line,
  // one numeric phrase and a matching raw unit or a recorded instruction.
  function phrase(m, r) {
    const raw = m.text || "";
    if (!r || order.rows.some(row => row !== r && row.source_ids?.includes(m.id)) ||
        (!r.source_ids?.includes(m.id) && (m.intent?.line || m.intent?.target) !== r.line))
      return esc(raw);
    const tokens = [...raw.matchAll(/\d+(?:\.\d+)?|[一二两三四五六七八九十百千万零〇半点]+/gu)];
    if (tokens.length !== 1) return esc(raw);
    const { index, 0: number } = tokens[0];
    const after = raw.slice(index + number.length);
    const unit = m.intent?.unit || r.origin?.unit || r.unit;
    const suffix = unit && after.trimStart().startsWith(unit) ? after.length - after.trimStart().length + unit.length : 0;
    if (!suffix && !m.intent?.qty) return esc(raw);
    return esc(raw.slice(0, index)) + "<mark>" + esc(number + after.slice(0, suffix)) +
      "</mark>" + esc(after.slice(suffix));
  }

  function sourceLine(m, label, description, alert = false) {
    const body = m ? `<q>${phrase(m, order.rows[active])}</q>` : "";
    const text = `<span>${esc(label)}</span>${body}<b>${esc(description)}</b>`;
    if (!m) return `<div class="sourceLine">${text}</div>`;
    return `<button class="sourceLine${alert ? " needsCheck" : ""}" data-do="link:${alert ? "ack" : "source"}:${m.id}">
      ${text}${icon("arrowR", 13)}</button>`;
  }

  function quantitySource(r) {
    const source = order.messages.findLast(m => r.source_ids?.includes(m.id));
    const total = source?.intent?.kind === "total" && source.intent.line === r.line &&
      source.intent.unit === r.unit ? source.intent.qty : null;
    // A later adjustment at the dock does not replace the last customer's words.
    const separate = r.original_qty != null && !r.cancelled && total !== r.qty;
    return { source, total, separate };
  }

  function requirement({ r, t, first, held, cap, version }) {
    const unit = r.unit, pre = r.original_qty ?? lastQuantity(r);
    const { source, total, separate } = quantitySource(r);
    const converted = r.origin && r.origin.unit !== unit;
    const base = converted && r.original_qty == null ? r.origin.qty + r.origin.unit + " → "
      : pre != null && pre !== r.qty ? pre + unit + " → " : "";
    const subtitle = !version ? "预览 · 未确认" : !order.confirmed ? "V" + version + " · 草稿"
      : r.cancelled ? "已取消" : "订量已确认";
    const checked = r.first_review?.mid === first?.id && r.first_review;
    const rawCap = checked ? checked.qty : first?.intent.qty;
    const rawUnit = checked ? checked.unit : first?.intent.unit;
    const firstInfo = cap === 0 ? "首车待重核" : cap && rawCap > cap
      ? "按总量限 " + cap + unit : (t?.sent ? "首车要求 " : "首车上限 ") + rawCap + rawUnit;
    const m = t?.amend && order.messages.find(x => x.id === t.amend.mid);
    return `<div class="itemRule"><b>${esc(r.name)}</b><span>行 ${esc(r.line ?? active + 1)}</span>
        <strong id="quantityVersion">${esc(subtitle)}</strong></div>
      <div class="orderAmount"><span>${order.confirmed ? "当前订量" : "需求量"}</span>
        <b data-value="qty">${r.qty}<small>${esc(unit)}</small></b>
        ${pre != null && pre !== r.qty ? `<em>${r.original_qty != null ? "较原订 " : "较上次 "}${r.qty > pre ? "+" : ""}${calc(r.qty-pre)}${esc(unit)}</em>` : ""}</div>
      <div class="sourceNotes">
      ${separate ? sourceLine(source, total == null ? "原单" : "原话", (total ?? r.original_qty) + unit) +
        `<div class="sourceLine" id="dockReview"><span>实物复核</span><b>复核后 ${r.qty}${esc(unit)}</b></div>`
        : sourceLine(source, source ? "原话" : "明细", base + r.qty + unit)}
      ${first && !r.cancelled ? sourceLine(first, "首车", firstInfo) : ""}
      ${held ? sourceLine(held, "待核", "未生效", true) : ""}
      ${t?.amend ? sourceLine(m, "申请", (t.amend.cancel ? "取消" : t.amend.qty + unit) + " · 待复核") : ""}
      </div>`;
  }

  // A message or arrival also advances order.version. Report the confirmed
  // quantity's start separately and never assume it from the newest event.
  async function basis(s) {
    if (!order.demo || !order.confirmed || s.r.cancelled || !s.version) return;
    const el = $("#quantityVersion");
    if (s.stale) {
      el.textContent = "上次同步";
      return;
    }
    try {
      const result = await api(`link/basis?id=${order.id}&v=${s.version}&line=${encodeURIComponent(s.r.line)}`);
      if (!el.isConnected || s !== previous) return;
      el.textContent = result.since ? "订量 V" + result.since + " 起" : "订量版本待核";
      const review = result.review;
      if (!review || review.after !== s.r.qty) return;
      const text = review.before + s.r.unit + " → " + review.after + s.r.unit;
      if (review.mid != null) {
        const label = $(`#mandate [data-do="link:source:${review.mid}"] b`);
        if (label) label.textContent = text;
      } else if ($("#dockReview")) {
        s.review = result;
        $("#dockReview").outerHTML = `<button type="button" id="dockReview" class="sourceLine" data-do="link:dockReview" aria-haspopup="dialog">
          <span>实物复核</span>查看凭证<b>${esc(text)}</b>${icon("arrowR", 13)}</button>`;
      }
    } catch {
      if (el.isConnected && s === previous) el.textContent = "订量版本待核";
    }
  }

  function showReview() {
    if (dialog.open || !previous?.review) return;
    const { r, review: { since, review } } = previous;
    modal("实物复核 · V" + since,
      `<section class="saveCheck"><p>${oid(order.id)} · 行 ${esc(r.line)} · ${esc(r.name)}</p>
        <h3>复核前后</h3><p>${review.before}${esc(r.unit)} → ${review.after}${esc(r.unit)}</p>
        <h3>本次依据</h3><ol><li><b>仓库复核</b><small>${esc(review.at)}</small>
          ${review.changes.map(note => `<div>${esc(note)}</div>`).join("")}</li></ol>
        <p>本次申请没有关联客户消息。客户原话仍按原记录保留。</p></section>`, "", null);
  }

  function shipment(s) {
    const [name, n, detail] = copy(s);
    const u = esc(s.r.unit);
    return `<div class="truckRead"><div>
        <div class="headline"><span>${esc(name)}</span>
        ${n == null ? "" : `<b data-value="ready">${n}<small>${u}</small></b>`}</div>
        <div class="stepHint">${esc(detail)}</div></div>
        ${drawing(s.ready > 0, s.blocked)}
      </div>
      <div class="flowStops${s.t ? "" : " stockRead"}" aria-label="${s.t ? "实物去向" : "预分配"}，单位${u}">
        ${s.stages.map(([k, label, value]) => `<div data-stop="${k}" class="${value ? "occupied" : ""}">
          <span>${label}</span><b>${value ?? "—"}${value == null ? "" : `<small>${u}</small>`}</b>
        </div>`).join("")}
      </div>`;
  }

  function trips({ r, t, runs, due }) {
    const u = esc(r.unit);
    const balances = t
      ? `<div class="openBalance${due ? "" : " settled"}"><span>已签 ${t.signed}${u}</span><b>未签 ${due}${u}</b></div>`
      : `<small>尚未发车</small>`;
    const empty = r.cancelled ? "本行已取消" : !t ? "预分配不占库存" : "等待首车发出";
    const title = runs.length > 2
      ? `<button class="allTrips" data-do="link:trips" aria-haspopup="dialog">${icon("search",16)}查全部 ${runs.length} 车</button>`
      : icon("truck", 18) + "分车回单";
    return `<div class="runsTitle"><h2>${title}</h2>${balances}</div>
      ${runs.length ? `<div id="tripList" class="driverList">
        ${runs.map((car, i) => {
          const left = calc(car.qty - car.signed);
          const proofs = car.proofs || [], last = proofs.at(-1);
          const sign = last ? (last.number || "回单 V" + last.version) + (proofs.length > 1 ? " 等" + proofs.length + "笔" : "") : "";
          return `<button data-do="link:trip:${i}" data-trip="${i}" class="tripRow ${left ? "onRoad" : "completed"}">
            <span class="tripSeq">${car.id === "legacy" ? "旧" : String(i + 1).padStart(2,"0")}</span>
            <span class="driver"><b>${esc(car.driver)}</b><small>${esc(car.id)}${sign && " · " + esc(sign)}</small></span>
            <span class="moved"><b>实发 ${car.qty}${u}</b><small>${!left ? "已签齐" : car.signed ? "待签 " + left + u : "在途 " + left + u}</small></span>
            ${icon("arrowR", 15)}</button>`;
        }).join("")}</div>`
        : `<div class="tripEmpty">${icon("file", 27)}<div><b>${empty}</b><span>${r.cancelled ? "没有发车记录 · 复核凭证见处理记录" : "发车后按车次查看实发量与签收凭证"}</span></div></div>`}
    `;
  }

  // Only compare committed snapshots of this line. Switching lines, refreshing
  // or watching the same version never replays an earlier delivery.
  function changes(old, s) {
    if (!old || old.key !== s.key || !s.version || s.version <= old.version) return;
    const spoken = [];
    const mark = (sel, cls = "valueChange") => {
      if (!reduced()) $(sel)?.classList.add(cls);
    };
    if (old.r.qty !== s.r.qty) {
      mark('[data-value="qty"]');
      spoken.push(`订量由 ${old.r.qty} 改为 ${s.r.qty}${s.r.unit}`);
    }
    if (old.held?.id !== s.held?.id && s.held) {
      mark(".sourceLine.needsCheck");
      spoken.push("新留言待核，订量未变");
    } else if (old.first?.id !== s.first?.id && s.first) {
      mark(`#mandate [data-do="link:source:${s.first.id}"] b`);
      spoken.push(s.cap ? `首车上限 ${s.cap}${s.r.unit}` : copy(s)[2]);
    } else if (old.t?.amend?.qty !== s.t?.amend?.qty && s.t?.amend) {
      mark("#mandate .sourceLine:last-child b");
      spoken.push(copy(s)[2]);
    }
    if (old.ready !== s.ready) mark('[data-value="ready"]');
    if (old.t && s.t) {
      for (const [key, label, n] of s.stages) {
        const before = old.stages.find(([k]) => k === key)?.[2];
        if (n === before) continue;
        mark(`[data-stop="${key}"]`);
        spoken.push(label + n + s.r.unit);
      }
      for (const [key, field] of [["receive","arrived"],["pick","picked"],["send","sent"],["sign","signed"]]) {
        if (s.t[field] <= old.t[field]) continue;
        mark(`[data-stop="${key}"]`, "travel");
        if (field === "sent") mark(".bayArt .van", "departing");
      }
      if (old.due !== s.due) mark("#loads .openBalance b");
      s.runs.forEach((run, i) => {
        const before = old.runs.find(x => x.id === run.id);
        const row = $(`[data-trip="${i}"]`);
        if (!row || before?.signed === run.signed) return;
        mark(`[data-trip="${i}"]`, "unfold");
        const host = row.parentElement;
        if (row.offsetTop < host.scrollTop || row.offsetTop + row.offsetHeight > host.scrollTop + host.clientHeight)
          host.scrollTop = row.offsetTop;
      });
    }
    if (spoken.length) $("#freightNotice").textContent =
      "V" + s.version + "，" + s.r.name + "，" + spoken.join("，");
  }


  function render(data, stale) {
    const host = $("#freight"), s = state(data, stale);
    const old = previous;
    previous = s;
    if (!s) {
      host.innerHTML = `<p class="waitingLine">${icon("file",20)} 暂无可排车商品 · 请先核对原单</p>`;
      return;
    }
    const chosen = host.contains(document.activeElement) && document.activeElement.dataset.do;
    const scroll = $("#tripList")?.scrollTop;
    host.innerHTML = `<div id="mandate">${requirement(s)}</div>
      <div id="capacity" class="${s.blocked ? "suspended" : ""}">${shipment(s)}</div>
      <div id="loads">${trips(s)}</div>`;
    basis(s);
    const list = $("#tripList");
    if (list && old?.key === s.key) list.scrollTop = scroll || 0;
    if (list && old?.key !== s.key) {
      const open = list.querySelector(".onRoad");
      if (open) list.scrollTop = Math.max(0, open.offsetTop + open.offsetHeight - list.clientHeight);
    }
    if (chosen) host.querySelector(`[data-do="${CSS.escape(chosen)}"]`)?.focus({preventScroll:true});
    changes(old, s);
  }

  function findTrip(query = "") {
    if (dialog.open || !previous) return;
    const { runs, r } = previous;
    modal("分车回单 · 全部 " + runs.length + " 车",
      `<label>按车号、配送员或回单号查找<input id="tripQuery" type="search" maxlength="100" autocomplete="off" autofocus></label>
       <div id="matchedTrips"></div>`, "", null);
    const input = $("#tripQuery"), results = $("#matchedTrips");
    input.value = query;
    function filter() {
      const term = input.value.trim().toLowerCase();
      const hit = text => text.toLowerCase().includes(term);
      results.innerHTML = runs.map((run, i) => {
        const proofs = run.proofs || [];
        const j = term ? proofs.findIndex(p => hit(p.number || "")) : -1;
        if (j < 0 && !hit(run.driver) && !hit(run.id)) return "";
        const detail = j >= 0 ? proofs[j].number : proofs.length + " 笔回单";
        return `<button type="button" data-run="${i}" data-entry="${j}">
          <b>第 ${i+1} 车 · ${esc(run.id)} · ${esc(run.driver)}</b>
          <span>${esc(detail)} · 已签 ${run.signed} / ${run.qty}${esc(r.unit)}</span>${icon("arrowR",16)}</button>`;
      }).join("") || "<p role='status'>没有匹配记录，请核对车号或回单号。</p>";
    }
    input.oninput = filter;
    results.onclick = e => {
      const b = e.target.closest("[data-run]");
      if (!b) return;
      dialog.close();
      showTrip(+b.dataset.run, +b.dataset.entry, input.value);
    };
    filter();
  }

  function showTrip(i, entry = -1, query = null) {
    if (dialog.open || !previous) return;
    const { r, runs } = previous, car = runs[i];
    if (!car) return;
    const id = order.id, proofs = car.proofs || [], unit = esc(r.unit);
    const name = car.id === "legacy" ? "未分车记录" : `第 ${i+1} 车 · ${car.id}`;
    const buttons = proofs.map((proof, j) =>
      `<button type="button" data-proof="${j}"><span>${esc(proof.number || "未填回单号")}<small>回单 V${proof.version}</small></span><b>+${proof.qty}${unit}</b></button>`).join("");
    modal("分车回单 · " + name,
      `<div class="consignment">
        ${query == null ? "" : `<button type="button" class="backToTrips">${icon("undo",15)}返回查找</button>`}
        <p>${oid(id)} · 行 ${esc(r.line)} · ${esc(r.name)} · ${esc(order.customer)}</p>
        <h3>${icon("truck", 18)}${esc(car.driver)}</h3>
        <div class="tripNumbers"><span>实发 <b>${car.qty}${unit}</b></span><span>已签 <b>${car.signed}${unit}</b></span><span>本车未签 <b>${calc(car.qty-car.signed)}${unit}</b></span></div>
        ${buttons ? `<h4>签收记录 · 点击核对当时的单据</h4><div class="proofChoices">${buttons}</div><div id="receipt" role="status"></div>`
          : `<div class="proofHint">${car.signed ? "旧单未分笔记录回单，请查处理记录。" : "本车尚无回单。签收时请核对车号与本车未签量。"}</div>`}
      </div>`, "", null);
    if (query != null) $(".backToTrips").onclick = () => {
      dialog.close();
      findTrip(query);
    };
    if (!proofs.length) return;
    const host = $("#receipt");
    let request = 0;
    async function snapshot(j) {
      const proof = proofs[j], ticket = ++request;
      const valid = () => ticket === request && host.isConnected && dialog.open;
      for (const el of dialog.querySelectorAll("[data-proof]"))
        el.setAttribute("aria-pressed", String(Number(el.dataset.proof) === j));
      host.setAttribute("aria-busy", "true");
      host.textContent = "正在核对回单版本…";
      try {
        const saved = await api(`order?id=${id}&v=${proof.version}`);
        if (!valid()) return;
        const row = saved.rows.find(x => x.line === r.line);
        const line = saved.plan?.lines.find(x => x.line === r.line);
        const vehicle = line?.trips?.find(x => x.id === car.id);
        const entry = vehicle?.proofs?.find(x => x.version === proof.version);
        if (saved.id !== id || saved.version !== proof.version || row?.unit !== r.unit ||
            vehicle?.qty !== car.qty || vehicle.driver !== car.driver ||
            !entry || entry.number !== proof.number || entry.qty !== proof.qty || entry.note !== proof.note)
          throw Error("版本与本车回单不符，请关闭后刷新核对。");
        host.innerHTML = `<div class="proofPaper"><div><b>签收时 · V${saved.version}</b><time>${esc(saved.updated)}</time></div>
          <p>${esc(vehicle.id)} · ${esc(entry.number || "未填回单号")} · 本次签收 <b>${entry.qty}${unit}</b></p>
          <p>${esc(entry.note)}</p>
          <div class="receiptSummary">当时本车已签 ${vehicle.signed} / ${vehicle.qty}${unit}<br>
          当时本行订量 ${row.qty}${unit} · 调入已到 ${line.arrived}${unit}<br>
          行累计签收 ${line.signed}${unit} · 仍未签 ${calc(row.qty - line.signed)}${unit}</div></div>`;
      } catch (e) {
        if (!valid()) return;
        host.innerHTML = `<div class="readFault">回单 V${proof.version} 核对失败 · ${esc(e.message)}<button type="button" class="btn">重试</button></div>`;
        $("#receipt button").onclick = () => snapshot(j);
      } finally {
        if (valid()) host.setAttribute("aria-busy", "false");
      }
    }
    for (const el of dialog.querySelectorAll("[data-proof]"))
      el.onclick = () => snapshot(Number(el.dataset.proof));
    const start = entry < 0 ? proofs.length - 1 : entry;
    dialog.querySelector(`[data-proof="${start}"]`)?.scrollIntoView({block:"nearest"});
    snapshot(start);
  }
  return { render, showTrip, findTrip, showReview, phrase, quantitySource };
})();
