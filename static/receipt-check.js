"use strict";

// The preview endpoint takes paper fields only. Capacity, prior proofs and the
// current version come from the stored order, including on the final download.
const receiptCheck = (() => {
  let invalidateCurrent;
  const fields = [
    ["ref", "纸面行号", 32], ["trip", "车号", 60], ["driver", "配送员 / 班车", 100],
    ["qty", "数量", 24], ["unit", "单位", 24],
  ];
  function example() {
    const token = crypto.randomUUID();
    modal("跨车试算 · 本行尚无发车记录",
      `<p>发车后在本行打开「跨车试算」，可核对一张纸上的多辆车。这里只读模拟订单，不登记签收。</p>
       <p>也可另建一张两车样单。甲车发 60 袋、已签 20 袋，乙车发 40 袋、已签 10 袋。试着修改第二行车号或复制一行。</p>
       <small>新样单会保留在独立模拟库，当前订单不变。</small>`,
      "新建两车样单", async () => {
        const s = await api("receipt-example", { token });
        location.href = "?tab=link&id=" + s.id + "&line=10&receipt=sample";
      });
  }

  function handoff(source, result) {
    const u = result.unit;
    const text = [
      "跨车回单核对单 · 模拟试算 · 未登记签收",
      source, "回单号 " + (result.number || "未填") + "　核对时间 " + new Date().toLocaleString("zh-CN"),
      `同单位有效输入 ${result.total}${u}　按总数抵扣 ${result.baseline}${u}　分车可认 ${result.accepted}${u}　未解释 ${result.unresolved}${u}`,
      `完整匹配 ${result.matches}/${result.rows.length} 行　车号错配 ${result.mismatches} 行　另有 ${result.excluded} 行不计入数量`,
      ...(result.warning ? [result.warning] : []), "", "发车依据与试算余量",
      ...result.cars.map(c => `${c.id} · ${c.driver}　实发 ${c.sent}　已签 ${c.signed}　未签 ${c.available}　可认 ${c.take}　试算后余 ${c.remaining}${u}`),
      "", "纸面原值与逐行处理",
      ...result.rows.map(r =>
        `#${r.index}　行号 ${r.ref || "缺"}　车号 ${r.trip || "缺"}　配送员 ${r.driver || "未填"}　${r.qty || "缺量"}${r.unit || "缺单位"}\n　可认 ${r.take}${u}　未解释 ${r.unresolved == null ? "另核" : r.unresolved + u}　${r.reason}`),
      "", "配送员逐行查纸质原件与车次，计调核对单号、版本和旧签收流水。数量按录入顺序占用本车余量。",
      "仓库保持原进度。版本变化须重新试算。合并回单未获确认前暂缓登记，不改号拆签。"
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff", text.join("\r\n")], {type:"text/plain;charset=utf-8"}));
    a.download = source.split(" · ")[0].replaceAll(" ", "-") + "-跨车核对.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  function open(s, product, plan, sample = false) {
    if (!plan?.sent) return example();
    const runs = tripsFor(plan);
    const source = [oid(s.id) + " V" + s.version, s.customer, "行 " + product.line,
      product.name, product.sku, product.spec || plan.stock_spec, product.unit].filter(Boolean).join(" · ");
    const storage = "yr.receipt." + JSON.stringify([s.id, s.created, product.line, product.sku, product.unit]);
    const blank = () => ({ref:"", trip:"", driver:"", qty:"", unit:product.unit});
    let draft = {number:"", rows:[blank()]}, saved = true;
    if (sample && runs.length === 2) {
      draft = {number:"HD-01", rows:runs.map((run,i) => ({
        ref:String(i+1), trip:run.id, driver:run.driver, qty:i ? "20" : "25", unit:product.unit,
      }))};
    }
    try {
      const previous = JSON.parse(sessionStorage.getItem(storage));
      if (previous?.rows?.length && previous.rows.length <= 50) draft = previous;
    } catch { saved = false; }
    const proofs = runs.flatMap(c => (c.proofs || []).map(p =>
      `${c.id} · ${p.number || "未填回单号"} · ${p.qty}${product.unit} · V${p.version}`));
    modal("跨车回单试算", `<section id="crossCheck">
      <div class="rc-source"><b>${esc(source)}</b><span>只读模拟 · 不登记签收</span></div>
      <div id="rcSummary" role="status"></div>
      <div id="rcCars"></div>
      <details><summary>核对已签依据 · ${proofs.length} 笔</summary>
        ${proofs.map(p => `<div>${esc(p)}</div>`).join("") || "暂无分笔记录"}
      </details>
      <div class="rc-head"><label>回单号<input id="rcNumber" maxlength="60" autocomplete="off" placeholder="整张回单共用" value="${esc(draft.number)}"></label>
        <span>限本商品行，按纸面顺序填。配送员选填，填后须与发车登记一致。</span>
      </div>
      <datalist id="rcTrips">${runs.map(c => `<option value="${esc(c.id)}">${esc(c.driver)}</option>`).join("")}</datalist>
      <div id="rcRows"></div>
      <div class="rc-tools"><button type="button" class="btn" id="rcAdd">＋ 添加一行</button>
        <span id="rcStore"></span></div>
      <details id="rcPaste"><summary>从表格粘贴多行</summary>
        <label>按纸面行号、车号、配送员、数量、单位五列复制，不含表头，列间用制表符。配送员可留空。
          <textarea id="rcBatch" rows="3" maxlength="15000" spellcheck="false"></textarea>
        </label>
        <button type="button" class="btn" id="rcAppend">追加到当前回单</button>
        <span id="rcPasteError" role="alert"></span>
      </details>
      <details><summary>怎样计算可认量和未解释量</summary>
        按总数抵扣取有效输入合计与本行在途量的较小值。逐行只用对应车次余量，溢出不转车。
        完整匹配只统计足额可认行，车号错配指车号不存在或配送员不符。未解释量为同单位有效输入减去可认量。
        重复行只算首次，行号冲突整组暂停，同车同量换行号也需核实。试算无法证明纸质凭证真实有效。
      </details>
      <div class="rc-foot"><span id="rcAdvice"></span>
        <button type="button" class="btn" id="rcRetry" hidden>重读原单</button>
        <button type="button" class="btn" id="rcShift" disabled>带入交班簿</button>
        <button type="button" class="btn primary" id="rcExport" disabled>${icon("download",16)}下载行级交接单</button>
      </div>
    </section>`, "", null, true);
    const host = $("#crossCheck"), rows = $("#rcRows"), summary = $("#rcSummary"),
      cars = $("#rcCars"), advice = $("#rcAdvice"), download = $("#rcExport"), retry = $("#rcRetry");
    let generation = 0, timer;
    const current = () => dialog.open && host.isConnected;
    function appendBatch() {
      const input = $("#rcBatch"), error = $("#rcPasteError");
      const lines = input.value.replace(/\r?\n$/, "").split(/\r?\n/);
      const extra = [];
      for (const [i, line] of lines.entries()) {
        const cells = line.split("\t");
        if (cells.length !== fields.length || !line.trim() ||
            fields.some(([, , max], j) => cells[j].length > max)) {
          error.textContent = `第 ${i+1} 行为空、列数不符或字段过长，整批未添加。`;
          return;
        }
        extra.push(Object.fromEntries(fields.map(([name], j) => [name, cells[j]])));
      }
      const first = draft.rows[0];
      const replaceBlank = draft.rows.length === 1 && !first.ref && !first.trip &&
        !first.driver && !first.qty && first.unit === product.unit;
      const start = replaceBlank ? 0 : draft.rows.length;
      if (start + extra.length > 50) {
        error.textContent = "合计超过 50 行，整批未添加。";
        return;
      }
      draft.rows = draft.rows.slice(0, start).concat(extra);
      input.value = error.textContent = "";
      $("#rcPaste").open = false;
      renderInputs();
      schedule();
      rows.children[start].querySelector("input").focus();
    }
    function renderInputs() {
      rows.innerHTML = draft.rows.map((r,i) => `<div class="rc-line" data-index="${i}">
        <div class="rc-inputs">${fields.map(([k,name,limit]) =>
          `<label>${name}<input data-field="${k}" autocomplete="off" maxlength="${limit}" aria-label="第${i+1}行${name}"
          ${k === "qty" ? 'inputmode="decimal"' : k === "trip" ? 'list="rcTrips"' : ""} value="${esc(r[k])}"></label>`).join("")}
          <div><button type="button" data-duplicate ${draft.rows.length >= 50 ? "disabled" : ""}>复制行</button>
          <button type="button" data-remove>${draft.rows.length > 1 ? "删除" : "清空"}</button></div>
        </div><div class="rc-result"></div></div>`).join("");
      $("#rcAdd").disabled = draft.rows.length >= 50;
    }
    function display(result) {
      host.removeAttribute("aria-busy");
      const u = esc(result.unit), n = result.rows.length, held = n - result.matches;
      summary.innerHTML = `<div class="rc-stats">${[
        ["按总数抵扣", result.baseline], ["逐车可认", result.accepted],
        ["未解释", result.unresolved], ["完整匹配", result.matches + "/" + n], ["车号错配", result.mismatches],
      ].map(([name, value], i) => `<div><span>${name}</span><b>${value}<small>${i > 2 ? "行" : u}</small></b></div>`).join("")}</div>
        <div class="rc-diff">有效输入 ${result.total}${u}　·　在途 ${result.capacity}${u}　·　两法差额 ${result.gap}${u}
        ${result.excluded ? `<strong>另有 ${result.excluded} 行数量或单位待核，未计入合计</strong>` : ""}
        ${result.warning ? `<strong>${esc(result.warning)}</strong>` : ""}</div>`;
      cars.innerHTML = result.cars.map(c => `<div>
        <b>${esc(c.driver)}　${esc(c.id)}</b><span>实发 ${c.sent} − 已签 ${c.signed} = 未签 ${c.available}${u}</span>
        <div class="rc-meter"><i style="width:${100 * Number(c.take) / (Number(c.available) || 1)}%"></i></div>
        <div><b>可认 ${c.take}${u}</b><span>试算后余 ${c.remaining}${u}</span></div></div>`).join("");
      result.rows.forEach((r, i) => {
        const out = rows.children[i].querySelector(".rc-result");
        out.dataset.code = r.code;
        out.innerHTML = `<b>${r.code === "match" ? "匹配" : "待核"} · 可认 ${r.take}${u}　未解释 ${r.unresolved == null ? "另核" : r.unresolved + u}</b><span>${esc(r.reason)}</span>`;
      });
      advice.textContent = held ? `${held} 行待核，交配送员查原件。暂缓整单签收。` :
        result.warning || "逐行相符，交计调复核原件和跨车规则。勿改号拆签。";
      $("#rcShift").disabled = download.disabled = false;
    }
    function clearResults(message) {
      generation++;
      clearTimeout(timer);
      $("#rcShift").disabled = download.disabled = true;
      host.removeAttribute("aria-busy");
      summary.textContent = message;
      cars.replaceChildren();
      rows.querySelectorAll(".rc-result").forEach(el => el.replaceChildren());
      advice.textContent = "";
    }
    function invalidate(reason) {
      if (!current()) return;
      clearResults(reason + "。请重读原单再试算。");
      retry.hidden = false;
      advice.textContent = "已暂停交接，原单未改。";
    }
    async function check(exporting = false) {
      const request = ++generation;
      $("#rcShift").disabled = download.disabled = true;
      try {
        const result = await api("link/receipt", {id:s.id, version:s.version, line:product.line,
          number:draft.number, rows:draft.rows});
        if (!current() || request !== generation) return;
        retry.hidden = true;
        display(result);
        if (exporting) handoff(source, result);
      } catch (e) {
        if (current() && request === generation)
          invalidate(e.missingReceipt ? "本机读取中断" : e.message);
      }
    }
    function schedule(delay = 0) {
      try { sessionStorage.setItem(storage, JSON.stringify(draft)); }
      catch { saved = false; }
      $("#rcStore").textContent = saved ? "本标签页暂存 · 最多 50 行" : "无法暂存，请先下载";
      // Hide, but keep the previous layout while editing. Removing cards here
      // shifts the focused field during every keystroke on a phone.
      ++generation;
      clearTimeout(timer);
      $("#rcShift").disabled = download.disabled = true;
      host.setAttribute("aria-busy", "true");
      advice.textContent = "正在核对本车余量…";
      timer = setTimeout(check, delay);
    }
    host.oninput = e => {
      if (e.target.id === "rcNumber") draft.number = e.target.value;
      else if (e.target.dataset.field)
        draft.rows[+e.target.closest(".rc-line").dataset.index][e.target.dataset.field] = e.target.value;
      else return;
      schedule(160);
    };
    host.onclick = e => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.id === "rcAppend") return appendBatch();
      if (b.id === "rcShift") {
        clearResults("");
        return shiftBook.open(s, product, plan, draft);
      }
      if (b === download) return check(true);
      if (b === retry) {
        if (!saved) return check();
        location.href = "?tab=link&id=" + s.id + "&line=" + encodeURIComponent(product.line) + "&receipt=resume";
        return;
      }
      const i = Number(b.closest(".rc-line")?.dataset.index);
      let focus = i;
      if (b.id === "rcAdd") focus = draft.rows.push(blank()) - 1;
      else if (b.hasAttribute("data-duplicate")) {
        draft.rows.splice(i+1, 0, {...draft.rows[i]});
        focus = i + 1;
      }
      else if (b.hasAttribute("data-remove")) {
        draft.rows.splice(i, 1);
        if (!draft.rows.length) draft.rows.push(blank());
      } else return;
      renderInputs();
      schedule();
      rows.children[Math.min(focus, draft.rows.length-1)].querySelector("input").focus();
    };
    invalidateCurrent = invalidate;
    dialog.addEventListener("close", () => {
      clearTimeout(timer);
      generation++;
      if (invalidateCurrent === invalidate) invalidateCurrent = null;
    }, {once:true});
    renderInputs();
    schedule();
  }
  return {open, invalidate: reason => invalidateCurrent?.(reason)};
})();
