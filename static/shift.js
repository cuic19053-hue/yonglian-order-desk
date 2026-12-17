"use strict";

// Simulation only. The server computes *both* previews and saved comparisons.
// The lengths below are for drawing, never a proposed posting quantity.
const shiftBook = (() => {
  const labels = {add:"登记", edit:"复核", retire:"撤下", restore:"恢复"};
  const fields = [["ref","纸面行",32],["trip","车号",60],["driver","配送员 / 班车",100],["qty","数量",24],["unit","单位",24]];
  const query = b => "link/shift?" + new URLSearchParams({id:b.id,line:b.line});
  const same = (b,k) => b.seq === k.seq && b.version === k.version;
  const btn = (op,text,cls="",attrs="") =>
    `<button type="button" class="${cls}" data-sh="${op}" ${attrs}>${text}</button>`;
  const raw = r => `行 ${r.ref || "未填"} · ${r.trip || "缺车号"} · ${r.driver || "未填班车"} · ${r.qty || "缺量"}${r.unit || "缺单位"}`;
  const proof = entries => (entries || []).map(t => `${t.trip} · V${t.version} ${t.number || "缺号"} 签 ${t.qty}`).join("，");
  const reviewNote = e => (e.independent ? "已另核新增签收 " + proof(e.checked) + " · " : "") + e.note;
  const summary = p => p.reasons.join(" · ") || "未发现数量冲突，仍须核原件";
  const colors = ["#116c83","#8665bb","#ad6516","#35795c"];
  const dot = i => `<i class="sh-dot" style="background:${colors[i%4]}"></i>`;
  const mark = `<svg viewBox="0 0 98 74" width="90" aria-hidden="true" fill="none" stroke-width="2.3" stroke-linejoin="round">
    <g transform="rotate(-13 36 40)" stroke="#81dacf"><path fill="#185461" d="M15 6h43v57l-6-4-5 4-5-4-5 4-5-4-5 4-6-4-6 4Z"/><path d="M22 16h22M22 24h27M22 32h13M22 40h19"/></g>
    <g transform="rotate(9 62 38)" stroke="#f8fffa"><path fill="#fffdf7" d="M37 10h44v54l-6-4-5 4-5-4-5 4-5-4-5 4-6-4-7 4Z"/><path d="M43 19h23M43 27h31M43 35h16M43 43h22" stroke="#177582"/></g>
    <circle cx="74" cy="45" r="14" fill="#fec477" stroke="#123548"/><path d="M84 55l10 10M68 45h12M74 39v12" stroke="#123548" stroke-width="4"/></svg>`;

  let badgeReq = 0, cached;
  async function badge(order,product,task) {
    const i = ++badgeReq, el = $("#bookStatus");
    if (!el) return;
    if (!task?.sent || !order.id) {el.hidden = true; return;}
    const url = query({id:order.id,line:product.line});
    if (url !== cached?.url) el.hidden = true;
    try {
      const stamp = await api(url + "&action=stamp");
      if (i !== badgeReq) return;
      if (!stamp.seq) {el.hidden = true; return;}
      if (url !== cached?.url || !same(cached,stamp)) {
        const b = await api(url);
        if (i !== badgeReq) return;
        cached = {...b,url};
      }
      const b = cached;
      el.hidden = false;
      el.classList.toggle("attention",!!b.held);
      el.textContent = `行 ${b.line} · 交班簿 #${b.seq}　${b.papers.length} 张在核，${b.held} 张待查${+b.excess ? " · 分车超量 "+b.excess+b.unit : ""}　查看依据 ›`;
    } catch {
      if (i === badgeReq && !el.hidden) el.textContent = "交班簿暂不可核对，请重读 ›";
    }
  }

  // Never use the paper total as a suggested signature. Keep the original
  // full-vehicle default for lines with no papers. Do not overwrite user input.
  function advice(source,product,select,amount,impact) {
    const info = document.createElement("div");
    info.id = "shAdvice";
    info.setAttribute("role","status");
    select.closest("label").after(info);
    const url = query({id:source.id,line:product.line});
    let book, entered = false, failed = false;
    amount.addEventListener("input",()=>{ entered = true; });
    function show() {
      const manual = !book || book.papers.length;
      if (!entered) amount.value = manual || !select.value ? "" : amount.max;
      info.hidden = !manual;
      if (!book) {
        info.textContent = failed ? "交班簿未能核实，请查原件并手填实签量。" : "正在核对本行交班记录…";
      } else if (manual) {
        const c = book.cars.find(c=>c.id===select.value);
        const refs = c?.claims.map(x=>`${x.number} 行${x.ref}`) || [];
        info.textContent = `交班 #${book.seq} · 本行 ${book.papers.length} 张在核，${book.held} 张待查。` +
          (c ? `${c.driver}归集 ${c.amount}${book.unit}${+c.excess?"，超出 "+c.excess+book.unit:""}。` : "") +
          (refs.length ? refs.slice(0,4).join("、")+(refs.length>4?" 等":"")+"。" : "") +
          "请查交班簿与独立原件，手填本次实签量，勿按在途量签齐。";
      }
    }
    api(url).then(b=>{
      if (b.version!==source.version) throw Error("stale");
      book = b;
    }).catch(()=>{failed = true;}).finally(()=>{
      if (!info.isConnected || !dialog.open) return;
      show();
      impact();
    });
    return ()=>{ entered = false; show(); };
  }

  function download(b) {
    const u = b.unit;
    const lines = ["回单交班簿 · 模拟核对 · 未登记签收",
      `${oid(b.id)} V${b.version} · ${b.customer} · 行 ${b.line} ${b.product} ${b.sku} · 交班 #${b.seq}`,
      `原单已签 ${b.signed}${u}，未签 ${b.due}${u}。分车超量 ${b.excess}${u}，待查 ${b.held} 张。`,
      "有效车次按纸面全量汇总，不匀到别车。未入图的行仍须逐项核对。原单或交班簿有变动须重读。",
      ...b.cars.flatMap(c => ["", `${c.driver} ${c.id} · 实发 ${c.sent} − 已签 ${c.signed} = 在途 ${c.left}${u} · 纸面 ${c.amount} · 超量 ${c.excess}`,
        ...c.claims.map(r=>`  ${r.number} 行 ${r.ref}　${r.qty}${u}`)]),
      "", "本行在核原件", ...b.papers.flatMap(p => [
        `${p.number} #${p.seq} · ${summary(p)}　${proof(p.late)}`,
        ...p.rows.map((r,i)=>"  "+raw(r)+" · 单张核对 "+p.checks[i].reason)]),
      "", "交班历史（含旧值与已撤下）", ...b.events.flatMap(e => [
        `#${e.seq} ${e.at} V${e.version} ${labels[e.kind]} ${e.number} ${reviewNote(e)}`,
        ...e.rows.map(r=>"  "+raw(r))]),
      "", "配送员逐行查原件，计调核旧签收与车次。仓库沿用原进度。请勿改号拆签。"];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff",lines.join("\r\n")], {type:"text/plain;charset=utf-8"}));
    a.download = `${oid(b.id)}-V${b.version}-交班${b.seq}.txt`;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }

  function chart(b, before) {
    const u = esc(b.unit), over = b.cars.filter(c=>+c.excess);
    const title = over.length ? `${over.length===1 ? esc(over[0].driver || over[0].id) : over.length+" 车合计"}超出 ${b.excess} ${u}` :
      b.held ? "仍有纸面待核" : b.papers.length ? "各车数量未超限" : "等待第一张回单";
    const action = over.length ? "查同车原件，其他车的余量不能抵扣。" :
      b.held ? "请逐张核对标记行和新增签收。" : "核原件与流水后，由计调另行登记签收。";
    return `<div class="sh-result ${b.held?"warn":""}" role="status">
      <div>${before ? "试算中 · 尚未保存" : "纸面联查"}　/　${b.papers.length} 张中 ${b.held} 张待查</div>
      <strong>${title}</strong>${action}
      ${before?`<p>分车超量　${before.excess} → ${b.excess} ${u}　·　待查　${before.held} → ${b.held} 张</p>`:""}
      </div>
      <div class="sh-caption">按车归集 ${b.amount} ${u}　/　全部在途 ${b.left} ${u}</div>
      ${b.cars.map(c=>{
        const cap = Math.max(1e-6,+c.left,+c.amount), ratio = 100/cap;
        return `<section class="sh-car ${+c.excess?"over":""}">
          <div class="sh-row"><b>${esc(c.driver)} · ${esc(c.id)}</b><strong>纸面 ${c.amount} / ${c.left} ${u}</strong></div>
          实发 ${c.sent} − 已签 ${c.signed} = 在途 ${c.left} ${u}
          <div class="sh-meter" aria-hidden="true">
            ${c.claims.map(r=>`<i style="width:${ratio*r.qty}%;background:${colors[b.papers.findIndex(p=>p.number===r.number)%4]}"></i>`).join("")}
            ${+c.excess?`<span style="width:${ratio*c.excess}%"></span>`:""}
          </div>
          <div class="sh-refs">${c.claims.map(r=>`<span>${dot(b.papers.findIndex(p=>p.number===r.number))}${esc(r.number)} 行${esc(r.ref)} · <b>${r.qty}</b></span>`).join("") || "无可归集的回单行"}
          ${+c.excess ? `<strong>超出 ${c.excess} ${u}</strong>`:""}</div>
        </section>`;
      }).join("")}
      <small>色段对应纸面来源，斜纹为同车超量。仅归集能匹配的行，含溢出全量。每车独立刻度，不按先后分配。</small>`;
  }

  // Carry only the geometry of the previous picture forward. Labels and all
  // totals switch immediately. Segment widths are normalized per vehicle.
  function redraw(markup) {
    const chart = $("#shChart");
    const old = Array.from(chart.querySelectorAll(".sh-meter"), bar => ({
      widths:Array.from(bar.querySelectorAll("i"),part=>part.style.width),
      excess:bar.querySelector("span")?.style.width || "0%"
    }));
    chart.innerHTML = markup;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    chart.querySelectorAll(".sh-meter").forEach((bar,i)=>{
      const prev = old[i];
      if (!prev) return;
      const tween = (part,from)=>{
        if (part.style.width !== from) part.animate([{width:from},{width:part.style.width}],
          {duration:420,easing:"ease-out"});
      };
      // When paper identities change, do not imply that one source became another.
      const parts = bar.querySelectorAll("i");
      if (prev.widths.length===parts.length) parts.forEach((part,j)=>tween(part,prev.widths[j]));
      let stripe = bar.querySelector("span");
      if (stripe) tween(stripe,prev.excess);
      else if (prev.excess!=="0%") {
        stripe = document.createElement("span");
        stripe.style.width = "0%";
        bar.append(stripe);
        const a = stripe.animate([{width:prev.excess},{width:"0%"}],{duration:420,easing:"ease-out"});
        a.onfinish = ()=>stripe.remove();
      }
    });
  }

  function list(b) {
    return `<div class="sh-row"><b>逐张查原件</b>${btn("add","＋ 新增回单")}</div>
    ${b.papers.map((p,i)=>`<article class="sh-paper">
      <div class="sh-row"><b>${dot(i)}${esc(p.number)}</b>
        <small>单张试算 ${p.individual} ${esc(b.unit)}</small></div>
      ${p.rows.map((r,j)=>`<div>${esc(raw(r))}</div>${p.checks[j].code==="match"?"":`<strong>${esc(p.checks[j].reason)}</strong>`}`).join("")}
      <div class="sh-reason ${p.reasons.length?"warn":""}">${esc(summary(p))} ${esc(proof(p.late))}</div>
      <div class="sh-row"><small>#${p.seq} · V${p.version}　${esc(p.note)}</small><div>
        ${btn("retire","撤下","",`data-i="${i}"`)}
        ${btn("edit","复核","sh-main",`data-i="${i}" aria-label="复核 ${esc(p.number)}"`)}</div></div>
    </article>`).join("") || "<p>填写原件号码、纸面行号、车号、数量和单位。也可在「跨车试算」粘贴多行后带入。</p>"}
    ${b.retired.map((p,i)=>`<div class="sh-row sh-paper"><span>已撤下 ${esc(p.number)} · ${esc(p.note)}</span>${btn("restore","恢复","",`data-i="${i}"`)}</div>`).join("")}`;
  }

  function journal(b) {
    return `<details><summary>交班历史 · ${b.seq} 次记录（含原值）</summary>
      ${b.events.slice().reverse().map(e=>`<section><b>#${e.seq}　${labels[e.kind]} ${esc(e.number)}</b>　V${e.version} · ${esc(e.at)}
      ${e.rows.map(r=>`<div>${esc(raw(r))}</div>`).join("")}
      <small>${esc(reviewNote(e))}</small></section>`).join("")}
    </details>`;
  }
  function open(order, product, task, incoming) {
    const target = task?.sent ? {id:order.id, line:product.line} : null;
    const token = crypto.randomUUID();
    modal("回单交班 · 模拟库",`<section id="shift">
      <div id="shAlert" role="alert" hidden></div>
      <div id="shBody">正在读取本机交班簿…</div></section>`,"",null,true);
    const host = $("#shift"), body = $("#shBody"), alert = $("#shAlert");
    const live = () => dialog.open && host.isConnected;
    let book, directory = [], editor, pending, key = target, poll, delay;
    let revision = 0, busy = false, stale = false, checking = false;
    const go = b => `?tab=link&id=${b.id}&line=${encodeURIComponent(b.line)}`;
    const notice = (msg,stop=false) => {
      if (!live()) return;
      stale ||= stop;
      alert.hidden = !msg;
      alert.innerHTML = esc(msg) + (stale ? btn("reload","重读最新记录") : "");
      if (msg) alert.scrollIntoView({block:"nearest"});
      if (stale) {
        revision++;
        clearTimeout(delay);
        for (const e of host.querySelectorAll('[data-sh="save"],[data-sh="export"]')) e.disabled = true;
        if ($("#shDelta")) $("#shDelta").textContent = "数据待重读，已暂停保存。";
      }
    };
    const lock = on => {busy = on; body.inert = on;};
    async function verify() {
      const source = book;
      if (!source || busy || stale || checking || !live() || document.hidden) return;
      checking = true;
      try {
        const stamp = await api(query(source)+"&action=stamp");
        if (!busy && book===source && !same(source,stamp))
          notice("原单或交班簿已更新，当前内容为旧值。请重读，再核对原件。",true);
      } catch {
        if (!busy && book===source) notice("暂时无法核对最新版。请检查本机服务。",true);
      } finally { checking = false; }
    }
    poll = setInterval(verify,1800);
    dialog.addEventListener("close",()=>{
      clearInterval(poll);
      clearTimeout(delay);
      if (host.isConnected) badge(order,product,task);
    },{once:true});

    function render(message="") {
      revision++;
      clearTimeout(delay);
      stale = false;
      notice("");
      editor = null;
      pending = null;
      const b = book;
      const nav = `<div class="sh-nav">${directory.length ? `<select aria-label="本机交班记录" id="shDir">
        <option value="">打开已有交班簿（${directory.length}）</option>
        ${directory.map((d,i)=>`<option value="${i}">${oid(d.id)} · 行 ${esc(d.line)} · ${esc(d.customer)} · #${d.seq}</option>`).join("")}</select>`:""}
        ${b ? btn("export",icon("download",16)+" 导出交班簿") : ""}
        ${btn("sample",b?"另建两单演练":"新建两单演练",b?"":"sh-main")}</div>`;
      if (!b) {
        body.innerHTML = `<div class="sh-cover">${mark}<div><h3>两张纸，同一车余量</h3>
          <p>单张能对上，合起来还够吗？</p></div></div>
          <p>当前行还没有发车记录。可打开本机已有交班簿，或新建一张独立模拟订单，核对两张纸。原单保留。</p>${nav}`;
        return;
      }
      const u = esc(b.unit);
      body.innerHTML = `<div class="sh-row sh-head">
        <div><b>${oid(b.id)} · V${b.version}　/　交班簿 #${b.seq}</b>
          <div>${esc(b.customer)} · 行 ${esc(b.line)}　${esc(b.product)} ${esc(b.sku)}
          <a href="${go(b)}">查看原单 ↗</a></div></div>
        <div class="sh-ledger">原单已签 <b>${b.signed}</b>　未签 <b>${b.due}</b> ${u}<small>交班不写签收，不动库存</small></div>
        </div>
        <div id="shMessage" role="status">${esc(message)}</div>
        <div class="sh-split"><div id="shChart">${chart(b)}</div><div id="shList">${list(b)}</div></div>
        <div id="shTools">${journal(b)}${nav}<small>另建演练会生成独立模拟订单，保留已有交班记录。</small></div>`;
      dialog.scrollTop = 0;
      $("#shMessage").setAttribute("tabindex","-1");
      $("#shMessage").focus({preventScroll:true});
    }

    async function load(source, resume=false) {
      const old = book, draft = editor;
      lock(true);
      key = source;
      revision++;
      try {
        directory = await api("link/shift");
        const b = source ? await api(query(source)) : null;
        if (!live()) return;
        book = b;
        render();
        if (incoming) {
          start("add",incoming);
          incoming = null;
        } else if (resume && draft) {
          const changed = b.events.slice(old.seq).some(e=>e.number===draft.number);
          if (!changed) {
            const current = b.papers.find(p=>p.number===draft.number);
            start(draft.kind,{...draft,late:current?.late || []},draft.note);
            $("#shMessage").textContent = "已按最新原单重算，保留输入。请重新核对。";
          } else {
            $("#shMessage").textContent = "这张纸已有新记录，已显示最新值。请对照下方未提交的输入与交班历史。";
            const copy = document.createElement("div");
            copy.textContent = [draft.number,...draft.rows.map(raw),draft.note].join("　");
            $("#shMessage").append(copy);
          }
        }
      } catch (e) {notice(e.message,true);}
      finally {lock(false);}
    }

    function blank() {return {ref:"",trip:"",driver:"",qty:"",unit:""};}
    function start(kind,p,note="") {
      const writable = kind==="edit" || kind==="add";
      editor = {kind,number:p?.number || "",rows:p ? p.rows.map(r=>({...r})) : [blank()],note,independent:false};
      $("#shTools").hidden = true;
      $("#shList").innerHTML = `<section class="sh-editor">
        <div class="sh-row"><b>${labels[kind]}回单　${kind==="add"?"":esc(editor.number)}</b>${btn("cancel","取消")}</div>
        ${kind==="add" ? `<label>纸面回单号<input id="shNum" value="${esc(editor.number)}" maxlength="60"></label>` : ""}
        <datalist id="shTrips">${book.cars.map(c=>`<option value="${esc(c.id)}">${esc(c.driver)}</option>`).join("")}</datalist>
        <div id="shRows"></div>
        ${writable ? btn("row","＋ 纸面行") : `<p>${kind==="retire"?"从本次联查撤下，保留原值与历史。":"用撤下前的原值重新核对。"}原单签收不变。</p>`}
        ${p?.late?.length && kind==="edit" ? `<label class="sh-check"><input type="checkbox" id="shProof">已查原件，与以下新增签收互不重复<br>${esc(proof(p.late))}</label>` : ""}
        <label>核实依据或处理原因${kind==="add"?"（选填）":"（必填）"}
          <input id="shNote" value="${esc(note)}" maxlength="120" placeholder="例如　原件第二联核对，更正抄录"></label>
        <div id="shDelta" role="status"></div><div id="shError" role="alert"></div>
        ${btn("save","保存交班记录","sh-main","disabled")}<small> 仅存本机模拟库，关闭会放弃未保存输入。</small>
        </section>`;
      rows(writable);
      schedule();
      if (!busy) ($("#shNum") || $("#shRows [data-f=qty]") || $("#shNote")).focus({preventScroll:true});
      $(".sh-editor").scrollIntoView({block:"start"});
    }
    function rows(writable) {
      $("#shRows").innerHTML = editor.rows.map((r,i)=>writable ? `<div class="sh-fields" data-index="${i}">
        ${fields.map(([f,name,max])=>`<label>${name}<input value="${esc(r[f])}" aria-label="第${i+1}行${name}" data-f="${f}" maxlength="${max}" autocomplete="off"
          ${f==="qty"?'inputmode="decimal"':f==="trip"?'list="shTrips"':""}></label>`).join("")}
        ${editor.rows.length>1 ? btn("remove","移除","",`data-i="${i}"`) : ""}
        </div>` : `<p>${esc(raw(r))}</p>`).join("");
      if (writable) $('[data-sh="row"]').disabled = editor.rows.length>=50;
    }
    function schedule() {
      if (stale) return;
      const n = ++revision;
      clearTimeout(delay);
      pending = null;
      notice("");
      $('[data-sh="save"]').disabled = true;
      $("#shDelta").textContent = "正在核对…";
      $("#shChart").setAttribute("aria-busy","true");
      const data = {id:book.id,line:book.line,seq:book.seq,version:book.version,...editor};
      delay = setTimeout(async ()=>{
        try {
          const result = await api("link/shift",{action:"preview",...data});
          if (!live() || n!==revision) return;
          pending = data;
          const p = result.papers.find(p=>p.seq===result.seq);
          const issues = p ? [...p.reasons, ...p.checks.filter(r=>r.code!=="match").map(r=>`第${r.index}行 ${r.reason}`)] : [];
          redraw(chart(result,book));
          $("#shDelta").classList.toggle("warn",!!result.held);
          $("#shDelta").textContent = `试算 · 超量 ${book.excess} → ${result.excess} ${book.unit}，待查 ${result.held} 张。` +
            issues.join("，") + (result.held?" 仍需查原件，保存仅留待查记录。":"");
          $('[data-sh="save"]').disabled = false;
        } catch (e) {
          if (!live() || n!==revision) return;
          $("#shChart").innerHTML = chart(book);
          $("#shDelta").textContent = e.missingReceipt ? "试算中断，重读后可重试。" : e.message;
          if (e.missingReceipt || e.message.includes("已有更新")) notice($("#shDelta").textContent,true);
        } finally {
          if (live() && n===revision) $("#shChart").removeAttribute("aria-busy");
        }
      },170);
    }
    host.onchange = e => {
      if (e.target.id==="shDir" && e.target.value!=="" && !busy) load(directory[+e.target.value]);
    };
    host.oninput = e => {
      const el = e.target;
      if ($("#shError")) $("#shError").textContent = "";
      if (el.id==="shNote") {
        editor.note = el.value;
        return;
      }
      else if (el.id==="shProof") editor.independent = el.checked;
      else if (el.id==="shNum") editor.number = el.value;
      else if (el.dataset.f) editor.rows[+el.closest("[data-index]").dataset.index][el.dataset.f] = el.value;
      else return;
      schedule();
    };
    host.onclick = async e => {
      const button = e.target.closest("[data-sh]");
      if (!button || busy || button.disabled) return;
      const op = button.dataset.sh, i = +button.dataset.i;
      if (op==="reload") return load(key,true);
      if (op==="sample") {
        lock(true);
        try {
          const s = await api("receipt-example",{shift:true,token});
          if (live()) location.href = go({id:s.id,line:s.rows[0].line})+"&receipt=shift";
        } catch (err) {lock(false);notice(err.message+" 可用同一按钮重试。");}
        return;
      }
      if (stale) return;
      if (op==="cancel") return render();
      if (op==="row" || op==="remove") {
        if (op==="row") editor.rows.push(blank());
        else editor.rows.splice(i,1);
        rows(true);
        schedule();
        $("#shRows").children[Math.min(op==="row"?50:i,editor.rows.length-1)].querySelector("input").focus();
        return;
      }
      if (Object.hasOwn(labels,op)) return start(op,(op==="restore"?book.retired:book.papers)[i]);
      lock(true);
      try {
        if (op==="save" && pending) {
          const b = await api("link/shift",{action:"save",...pending,note:editor.note});
          if (!live()) return;
          book = b;
          directory = [b,...directory.filter(d=>d.id!==b.id || d.line!==b.line)];
          render("已保存交班 #"+b.seq+" · 原单仍为 V"+b.version+"，未登记签收。");
          cached = null;
        } else if (op==="export") {
          const b = await api(query(book));
          if (!live()) return;
          if (!same(b,book)) notice("记录有变，未导出旧值。",true);
          else download(b);
        }
      } catch (err) {
        if (!live()) return;
        if (op==="save" && !err.missingReceipt && !err.message.includes("已有更新")) {
          $("#shError").textContent = err.message;
          if (!editor.note.trim()) $("#shNote").focus();
        } else notice(err.message,true);
      } finally {lock(false);}
    };
    load(target);
  }
  return {open, badge, advice};
})();
