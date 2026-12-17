"use strict";
const bridge = (() => {
  let draftToken,
    selected,
    trial,
    focus = "new",
    camera = "overview",
    sandbox,
    running = false,
    checking = false,
    waiting = false,
    stale = false,
    successor,
    sending,
    localStock = new Map();
  const current = () => order.rows[active];
  const task = () => order.plan?.lines[active];
  const link = (id, line) =>
    "?tab=link&id=" +
    id +
    (line != null ? "&line=" + encodeURIComponent(line) : "");
  function updateOrderUrl() {
    const origin = params.get("from") === "work" ? "&from=work" : "";
    history.replaceState(history.state, "", link(order.id, current()?.line) + origin);
  }
  const stageNames = [
    "消息接单",
    "核对商品",
    "分配库存",
    "拣货",
    "发车",
    "签收",
  ];
  const label = { file: "表格", text: "文字", voice: "语音", image: "图片" };
  const sampleName = {
    rice: "大米加单",
    school: "图文混合",
    review: "改单待核",
  };
  const proofUrl = (m) =>
    /^\/(?:sim-[a-z0-9_.-]+|list\.png|change\.wav|api\/file\?key=[a-f0-9]+)$/i.test(
      m.url,
    )
      ? esc(m.url)
      : "";
  const kind = (m) => m.wechat?.kind || m.kind;
  const idsFor = (m) =>
    order.rows.flatMap((r, i) =>
      r.source_ids?.includes(m.id) ||
      ((m.intent?.line || m.intent?.target) === r.line &&
        (m.intent?.name === r.name || m.intent?.name === r.origin?.name) && r.line != null)
        ? [i]
        : [],
    );
  function chooseIndex() {
    const i = order.rows.findIndex((r) => r.line === params.get("line"));
    if (i >= 0) return i;
    if (order.plan)
      return Math.max(
        0,
        order.rows.findIndex((r, j) => order.plan.lines[j].signed < r.qty),
      );
    return Math.max(
      0,
      order.rows.findIndex((r) => r.prev),
    );
  }
  function markSource() {
    selected = order.messages
      .filter((m) => idsFor(m).includes(active))
      .at(-1)?.id;
  }
  const handoffGuard = {
    async refresh() {
      if (!order || running || loading) throw Error("订单未就绪");
      const { id, version } = order;
      const [fresh, data] = await Promise.all([
        id ? api("order?id=" + id) : null,
        order.plan ? null : api("goods"),
      ]);
      if (order.version !== version || running || loading) throw Error("更新中");
      const reconnecting = stale;
      if (data) {
        goods = data.goods;
        store = new Map(goods.map(g => [g.sku, g]));
        revision = data.revision;
      }
      stale = false;
      $("#network").hidden = true;
      if (fresh && fresh.version !== version) setOrder(fresh, true);
      else if (data || reconnecting) render();
      return {id, version: order.version, revision: order.plan ? null : revision};
    },
    async check(snapshot) {
      if (!snapshot || stale || running || loading || order.id !== snapshot.id) return false;
      const info = await api(snapshot.id ? "link/watch?id=" + snapshot.id : "goods");
      return (!snapshot.id || snapshot.version === info.version) &&
        (snapshot.revision == null || info.revision === snapshot.revision);
    },
  };
  async function start() {
    if (!document.querySelector("yl-handoff")) window.ylHandoff("01 · 计调配送与仓库联动", (add) => {
      if (!order?.rows?.length || stale || running) {
        add('第2行 · 接单','暂缓交接','订单未就绪、正在更新或连接已断开','恢复连接并确认订单版本，再刷新交接单。',1)
        return
      }
      const messages = outstanding().length
      const blocked = messages || order.pending.length
      const orderKey = order.id ? oid(order.id)+' V'+order.version : '预览'
      const held = pendingInstruction()
      if (held) add('第2行 · 原话复核', orderKey + ' · 消息 ' + held.id,
        held.text, '接单员先核实商品、单位与客户要求，再恢复相关行。', 1)
      if (blocked) add('第2行 · 接单','原单待确认',`未核消息 ${messages} 条，待处理明细 ${order.pending.length} 项`,'先核对原话与内部商品，再安排出库。',1)
      const preview = order.plan ? [] : stock()
      order.rows.forEach((r,i)=>{
        const t = order.plan?.lines[i]
        const sku = !t && requiresMapping(r) ? '规格待核' : skuFor(r)
        const id = [orderKey, order.customer, '行 ' + (r.line ?? i+1), r.name, sku, warehouseSpec(r)].filter(Boolean).join(' · ')
        const qty = n => n + r.unit
        const limit = firstTrip(r, t)
        for (const run of inTransit(t)) {
          add('第2行 · 追回单', id + ' · ' + run.id,
              `${run.driver} · 发出 ${qty(run.qty)}，本车已签 ${qty(run.signed)}，本车未签 ${qty(calc(run.qty-run.signed))}`,
              '配送员按本车回单登记，勿跨车核销。')
        }
        if (r.cancelled) {
          add('第2行 · 已取消', id, '原订 ' + qty(r.original_qty), '已复核取消，勿按旧单出库。', 3)
        } else if (t?.amend) {
          add('第2行 · 改单', id, `原订 ${qty(r.qty)} → 申请 ${qty(t.amend.qty)}，待退 ${qty(t.amend.back)}，减调 ${qty(t.amend.reduction)}，释放预留 ${qty(t.amend.refund)}`,
            '仓库复核实退和调减凭证，暂停按原数量发车。', 1)
        } else if (!r.cancelled && !t) {
          const a = preview[i]
          add('第2行 · 预分配',id,`需求 ${qty(r.qty)}，`+(a?.base==null?'库存待盘':`可配 ${qty(a.base)}，缺口 ${qty(a.short)}`),'预览不占库存。核对商品后再分配现货、确定调货来源。',a?.base==null || a.short ? 1 : 2)
        } else if (!r.cancelled) {
          const v = balance(t)
          const due = calc(r.qty-t.signed)
          if (due<=0) {
            add('第2行 · 已签收', id, `订购 ${qty(r.qty)}，累计签收 ${qty(t.signed)}，未签 0${r.unit}`, '已签齐，保留签收流水，勿重复配送。', 3)
            return
          }
          if (limit) add('第2行 · 首批', id, `首车上限 ${qty(limit)}，订量仍为 ${qty(r.qty)}`, '配送员按首批要求发车，余量继续跟进。', 1)
          if (v.receive>0 && !pendingInstruction(r.line)) add('第2行 · 调货',id,`待到仓 ${qty(v.receive)}，预计 ${t.eta || '待定'}，跟进 ${t.owner || '待指定'}`,'确认到仓时间，再单独约定续送时间。',1)
          add('第2行 · 配送',id,`订购 ${qty(r.qty)}，已签 ${qty(t.signed)}，未签 ${qty(due)}，其中待拣 ${v.pick}、待发 ${v.send}、在途 ${v.sign}、未到仓 ${v.receive}（${r.unit}）`,
            (pendingInstruction(r.line) ? '暂停本行，先核对留言。' :
              [v.pick && '仓库拣货',v.send && '配送员核对发车',v.sign && '配送员追回单'].filter(Boolean).join(' · ') || '计调跟进调货')+
              '。计调 '+order.plan.owner+' · 承诺送达 '+order.plan.due.replace('T',' '))
        }
      })
    }, handoffGuard)

    sandbox = (await environment).sandbox;
    document.body.classList.add("twin");
    routeLabel("计调配送 / 消息仓库联动");
    if (params.has("id")) {
      order = await api("order?id=" + Number(params.get("id")));
    } else if (sandbox) {
      const key = params.get("case");
      trial = await api("trial/analyze", {
        case: Object.hasOwn(sampleName, key) ? key : "rice",
        local: false,
      });
      if (!trial.token) throw Error("样例未能完成识别，请返回微信演练复核");
      draftToken = trial.token;
      order = {
        demo: true,
        customer: trial.chat + " · " + trial.buyer,
        confirmed: false,
        messages: trial.events
          .filter((m) => m.mid)
          .map((m) => ({ ...m, id: m.mid })),
        rows: trial.rows,
        pending: trial.pending,
      };
    } else {
      root.innerHTML =
        title("消息仓库联动", "选择一个订单，接单台仍可在另一页同步新消息。") +
        '<section class="paper choices">' +
        (await api("list"))
          .map(
            ([id, customer, d, confirmed, count, pending, updated]) =>
              `<a href="${link(id)}">${esc(customer)} · ${oid(id)}　${d ? "模拟" : ""} ${count} 项 · ${pending ? pending + " 待核" : confirmed ? "已确认" : "草稿"} <small>${esc(updated)}</small></a>`,
          )
          .join("") +
        "</section>";
      return;
    }
    active = chooseIndex();
    markSource();
    mount();
    render(true);
    const receiptMode = params.get("receipt");
    if (sandbox && order.demo && receiptMode === "shift" && task()?.sent) {
      updateOrderUrl();
      shiftBook.open(order, current(), task());
    } else if (sandbox && order.demo && ["sample", "resume"].includes(receiptMode) && task()?.sent) {
      updateOrderUrl();
      receiptCheck.open(order, current(), task(), receiptMode === "sample");
    }
    setInterval(watch, 2200);
    window.addEventListener("focus", () => watch());
  }
  function mount() {
    $("#tools").innerHTML =
      (params.get("from") === "work"
        ? '<a href="?tab=work" id="backToWork" class="btn">返回岗位待办</a>'
        : `<a href="/dispatch.html" class="btn">${icon("list", 16)}配送总览</a>`) +
      (sandbox
        ? '<a href="/chat.html" class="btn">微信演练</a>'
        : '<a class="btn" target="_blank" rel="noopener" href="/">微信接单</a>');
    if ($("#backToWork") && document.referrer.startsWith(location.origin + "/dispatch.html?tab=work"))
      $("#backToWork").onclick = e => { e.preventDefault(); history.back(); };
    root.innerHTML = `<div class="linkHead"><div><h1 id="customerName"></h1><div id="sub"></div></div>
   <div class="linkActions">${sandbox && order.demo ? btn("link:shift", "回单交班", "file", true) + btn("link:receipt", "跨车试算", "file") : ""}${
     sandbox
       ? `<select id="caseMenu" aria-label="新开模拟会话"><option value="">新开模拟会话</option>${Object.entries(
           sampleName,
         )
           .map(([k, v]) => `<option value="${k}">${v}</option>`)
           .join("")}</select>`
       : ""
   }<span id="trackOrder"></span></div></div>
   <div id="network" role="alert" hidden></div><div id="follow" hidden></div>
   <button type="button" data-do="link:shift" id="bookStatus" hidden></button>
   <div id="quickNav" aria-label="跳转到工作区"><button data-do="link:freight">发车判断</button><button data-do="link:tasks">调度作业</button><button data-do="link:feed">客户消息</button><button data-do="link:warehouse">三维仓库</button></div>
   <div id="orderQuestions" hidden></div>
   <section id="freight" aria-label="本行原话、发车量和分车回单" tabindex="-1"></section>
   <div id="freightNotice" role="status" aria-atomic="true"></div>
   <div class="twinGrid">
    <section class="feed" tabindex="-1" aria-label="客户消息">
     <div class="moduleTitle"><h2>${icon("chat", 19)} ${order.external ? "平台原单" : order.demo || order.wx_source ? "微信消息" : "客户消息"}</h2><span id="feedState"></span></div>
     <div id="incoming"></div>
     <div id="composer"></div>
    </section>
    <section class="rightPane twinStage" tabindex="-1" aria-label="仓库货位">
     <div class="views inline"><b id="current"></b><div class="inline">${[
       ["overview", "全景", "box"],
       ["top", "俯视", "grid"],
       ["dock", "待发区", "focus"],
     ]
       .map(
         ([v, l, k]) =>
           `<button data-do="view:${v}" aria-pressed="${v === camera}">${icon(k, 14)}${l}</button>`,
       )
       .join(
         "",
       )}<button class="expand" data-do="expand" aria-label="放大仓库">${icon("fullscreen", 15)}</button></div></div>
     <div id="world" aria-label="仓库作业图"></div>
     <div id="locationBar"></div>
    </section>
    <section id="decisions" tabindex="-1" aria-label="调度作业"><div class="moduleTitle"><h2>${icon("warehouse", 20)} 调度作业</h2><span id="phase" role="status"></span></div><div id="attention" hidden></div><div id="decisionBody"></div>
    <div id="response"></div></section>
   </div>
   <ol id="process"></ol>`;
    const handoff = document.querySelector("yl-handoff");
    if (handoff) {
      handoff.toggleAttribute("data-nav", true);
      $("#quickNav").append(handoff);
    }
    $("#incoming").addEventListener(
      "play",
      (e) => {
        const mid = +e.target.closest("article").dataset.msg;
        const m = order.messages.find((m) => m.id === mid);
        if (m && idsFor(m).length) focusRow(idsFor(m)[0], mid);
      },
      true,
    );
    if ($("#caseMenu"))
      $("#caseMenu").onchange = (e) => {
        if (e.target.value) location.href = "?tab=link&case=" + e.target.value;
      };
    if (sandbox && order.demo && !order.external) {
      $("#composer").innerHTML =
        `<form id="simulate"><label for="incomingText">模拟客户来信</label><div><input id="incomingText" required maxlength="500" placeholder="输入改单或询问进度" autocomplete="off"><button type="submit" aria-label="模拟收到消息">${icon("arrow", 19)}</button></div></form><p id="messageStatus" role="status" hidden></p><div id="quick"></div>`;
      restoreMessage();
      $("#simulate").onsubmit = (e) => {
        e.preventDefault();
        append($("#incomingText").value).catch((e) => toast(e.message));
      };
    } else
      $("#composer").innerHTML =
        "<p>本页跟随订单更新。" +
        (order.wx_source
          ? "微信同步请保持接单台打开。"
          : "可在原单查看与复核。") +
        "</p>";
  }
  function head() {
    $("#customerName").textContent = order.customer;
    $("#sub").innerHTML =
      `${order.demo ? tag("模拟<i>订单</i>", "amber") : tag(order.external ? "阳光平台" : order.wx_source ? "微信接单" : "消息接单", "blue")} <span>${order.id ? oid(order.id) + "　V" + order.version : "会话预览 · 尚未建单"}</span> ${order.plan ? `<span>${esc(order.plan.owner)}<i> 负责</i></span> <span title="${showTime(order.plan.due)} 前送达"><i>${showTime(order.plan.due).slice(0,5)}</i>${showTime(order.plan.due).slice(5)} 前送达</span>` : ""}`;
    $("#feedState").textContent = order.id
      ? "跟随本单 · " + order.messages.length + " 条"
      : "模拟 · " + order.messages.length + " 条有效";
    $("#trackOrder").innerHTML = order.id
      ? `<a class="btn" href="/?id=${order.id}" target="_blank" rel="noopener">${icon("file", 15)}查看原单</a>${btn("history", "处理记录", "history")}`
      : `<a class="btn" href="/chat.html?case=${trial.case}">${icon("refresh", 15)}重新识别</a>`;
  }
  function renderFeed(scroll) {
    const host = $("#incoming"),
      previous = host.scrollTop;
    const questions = order.pending.flatMap(item => {
      const m = order.messages.find(x => x.id === item.mid);
      return m && !m.intent?.review ? [{ m, item }] : [];
    });
    const alerts = $("#orderQuestions");
    alerts.hidden = !questions.length;
    if (questions.length) {
      const q = questions.find(({m}) => m.id === selected) || questions[0];
      alerts.innerHTML = `<button data-do="link:source:${q.m.id}">
        <b>${icon("alert",16)}整单待核 ${questions.length} 项</b>
        <q>${esc(q.item.raw || q.m.text)}</q><span>${esc(q.item.reason)}</span>
        <strong>对照原话 ${icon("arrowR",14)}</strong></button>`;
    } else alerts.replaceChildren();
    const signature = JSON.stringify([
      order.messages.length, order.link_reviews, order.plan?.lines.map(t => t.amend?.mid),
      order.pending.map((p) => p.id),
      order.rows.map((r) => [r.line, r.name, r.qty, r.source_ids]),
    ]);
    if (host.dataset.state !== signature) {
      host.dataset.state = signature;
      host.innerHTML =
        order.messages
          .map((m) => {
            const type = kind(m),
              url = proofUrl(m);
            const media = !url
              ? ""
              : type === "voice"
                ? `<audio controls preload="metadata" aria-label="播放原音" src="${url}"></audio>`
                : type === "image"
                  ? `<a href="${url}" target="_blank"><img src="${url}" alt="查看采购单原图"></a>`
                  : `<a href="${url}" download>${icon("download", 14)} ${esc(m.name)}</a>`;
            const pending = order.pending.filter((p) => p.mid === m.id),
              lines = idsFor(m),
              reviewed = order.link_reviews?.[m.id],
              waiting = !!m.intent?.review && !reviewed,
              manual = m.intent?.kind === "total" && m.intent.line && reviewed,
              cancel = m.intent?.kind === "cancel" && !m.intent.manual && !m.intent.review,
              line = (manual || cancel) && order.rows.find(r => r.line === m.intent.line),
              result = manual && line && order.plan
                ? order.plan.lines.some(t => t.amend?.mid === m.id)
                  ? "已申请改量 · 实物待复核"
                  : line.source_ids?.includes(m.id)
                    ? line.qty !== m.intent.qty && line.unit === m.intent.unit
                      ? `本次 ${m.intent.qty}${line.unit} · ${line.cancelled ? "现已取消" : "现订量 " + line.qty + line.unit}`
                      : "已复核改量 · 查看当前订量"
                    : "申请已撤回 · 保留原单"
                : reviewed;
            const cancelled = cancel && line && order.plan && !reviewed &&
              !order.plan.lines.some(t => t.amend?.mid === m.id);
            const effect = cancelled
              ? line.cancelled && line.source_ids?.includes(m.id) ? "已取消 · 预留已释放" : "取消申请已撤回"
              : result ? "已核 · " + result
              : pending.length ? pending.map(p => p.reason).join(" · ")
              : (m.changes || []).join("　");
            const single = lines.length === 1 && order.rows[lines[0]];
            const note =
              m.sample_info?.source ||
              m.source ||
              m.wechat?.source ||
              (m.manual ? "人工抄录" : "");
            return `<article data-msg="${m.id}" class="${pending.length || waiting ? "held" : ""}"><div class="sender"><span>${esc(m.author)}　${esc(m.time)}</span><span>${icon({ file: "file", voice: "wave", image: "image", text: "chat" }[type] || "file", 14)}${esc(note || label[type])}</span></div>
      <div>${media}<button class="msgBody" data-do="link:message:${m.id}">${freight.phrase(m, single)}<small>${single ? "行 " + esc(single.line) + " · " : ""}${esc(effect)}</small></button>
      ${lines.length > 1 ? `<div class="msgItems">${lines.map((i) => `<button data-line-index="${i}" data-do="link:src${m.id}:${i}">行 ${esc(order.rows[i].line)} · ${esc(order.rows[i].name)}</button>`).join("")}</div>` : ""}</div></article>`;
          })
          .join("") ||
        "<p>暂无消息。在接单台录入客户需求后，本页会同步更新。</p>";
      host.scrollTop = previous;
    }
    for (const it of host.querySelectorAll("[data-msg]")) {
      const mid = +it.dataset.msg;
      it.classList.toggle("chosen", mid === selected);
      it.querySelector(".msgBody").setAttribute("aria-pressed", String(mid === selected));
      for (const chip of it.querySelectorAll("[data-line-index]"))
        chip.setAttribute(
          "aria-pressed",
          String(+chip.dataset.lineIndex === active),
        );
      it.classList.toggle("connected", !!current()?.source_ids?.includes(mid));
    }
    if (scroll && $(".chosen")) {
      const el = $(".chosen");
      if (
        el.offsetTop + el.offsetHeight > host.scrollTop + host.clientHeight ||
        el.offsetTop < host.scrollTop
      )
        host.scrollTop = el.offsetTop - 12;
    }
    const r = current();
    if ($("#quick"))
      $("#quick").innerHTML = (
        !r ? [] : order.confirmed
          ? [
              ...(!task()?.sent && !task()?.amend && !r?.cancelled
                ? r?.name === "鸡蛋"
                  ? ["鸡蛋不要了"]
                  : r?.name === "大米" && r.unit === "袋" && r.qty >= 70
                    ? ["先送70袋吧"]
                    : []
                : []),
              ...(r?.name === "大米" && r.qty > 70 && !task()?.amend ? ["总量改成70"] : []),
              "剩下的什么时候到？",
            ]
          : r?.name === "大米"
            ? ["再加10袋大米", "先送70袋吧", "总量改成70"]
            : ["鸡蛋不要了", "番茄少送两斤"]
      )
        .map((text) => `<button data-quick="${text}">${text}</button>`)
        .join("");
    if ($("#quick"))
      $("#quick").onclick = (e) => {
        if (e.target.dataset.quick) {
          $("#incomingText").value = e.target.dataset.quick;
          $("#incomingText").focus();
        }
      };
  }
  function stock() {
    const left = new Map();
    return order.rows.map((r) => {
      if (requiresMapping(r)) return {};
      const k = stockKey(r);
      if (!left.has(k))
        left.set(k, localStock.has(k) ? localStock.get(k) : rowStock(r));
      const free = left.get(k);
      if (free == null) return {};
      const base = Math.min(free, r.qty);
      left.set(k, calc(free - base));
      return { free, base, short: calc(r.qty - base) };
    });
  }
  function status() {
    const r = current(),
      t = task(),
      preview = !t;
    const a = t || stock()[active] || {},
      u = esc(r?.unit);
    return {
      r,
      t,
      u,
      preview,
      a,
      unknown: a.base == null,
      missing: t ? balance(t).receive : a.short,
      base: t ? stockZones(t).base : a.base,
    };
  }
  function view(v) {
    camera = v;
    for (const b of document.querySelectorAll(".views [aria-pressed]"))
      b.setAttribute("aria-pressed", String(b.dataset.do === "view:" + v));
    scene?.setView(v);
  }
  async function world() {
    const el = $("#world");
    if (!scene && !scenePending && !el.classList.contains("flat")) {
      scenePending = true;
      try {
        const lib = await import("/warehouse.js");
        scene = lib.createRiceScene(el, {
          onSelect: (z) => zoneClick(z).catch((e) => toast(e.message)),
        });
        el.querySelector("canvas")?.addEventListener(
          "webglcontextlost",
          () => {
            scene?.dispose();
            scene = null;
            el.classList.add("flat");
            world();
          },
          { once: true },
        );
      } catch {
        el.classList.add("flat");
      } finally {
        scenePending = false;
      }
    }
    if (scenePending) return;
    const { r, t, preview, a, missing, unknown, base } = status();
    if (!r) {
      el.classList.add("blank");
      return;
    }
    el.classList.remove("blank");
    const { added = 0, dock = 0, held = 0 } = t ? stockZones(t) : {};
    if (!scene) {
      $(".views .inline").hidden = true;
      el.innerHTML = `<div class="floor"><small>平面货位图</small><div class="bays">${[
        ["new", preview ? "现货可配" : "现货待拣", base],
        ["old", preview ? "预计缺口" : "调入待拣", preview ? missing : added],
        ["dock", "待发区", dock],
        ["hold", "复核待退", held],
      ]
        .map(
          ([k, label, n]) =>
            `<button data-do="zone:${k}" aria-pressed="${focus === k}">${label}<b>${n == null ? "待盘点" : n + esc(r.unit)}</b></button>`,
        )
        .join("")}</div></div>`;
      return;
    }
    scene.setState({
      stage: t && (held || balance(t).pick) ? 2 : 4,
      selected: focus,
      conflict: !!t?.amend,
      heldOld: held,
      stagedOld: held,
      oldStock: added,
      newStock: base ?? 0,
      stagedNew: dock,
      needNew: preview ? missing || 0 : t.amend ? 0 : balance(t).pick,
      product: {
        imported: true,
        preview,
        unknown,
        oldName: r.name,
        newName: r.name,
        oldUnit: r.unit,
        newUnit: r.unit,
        status: preview ? "库存预演" : lineStatus(r, t),
        rackLabel: preview ? "现货可配" : "现货待拣",
        dockLabel: dock + " " + r.unit,
      },
    });
  }

  function outstanding(line) {
    return order.messages.filter(
      (m) => m.intent?.manual && !Object.hasOwn(order.link_reviews || {}, m.id) &&
        (!line || !(m.intent.target || m.intent.line) || (m.intent.target || m.intent.line) === line),
    );
  }
  function partial() {
    if (order.pending.length) return null;
    return firstTrip(current(), task());
  }
  function suggest(op) {
    const n = partial(),
      t = task();
    if (!n || !t) return;
    if (op === "pick" && n > t.picked)
      return Math.min(calc(n - t.picked), balance(t).pick);
    if (op === "send") return Math.min(n, balance(t).send);
  }
  function reply() {
    const { r, t, missing } = status();
    const question = pendingInstruction(r?.line);
    if (question?.intent.kind === "cancel") {
      const name = question.intent.name || question.intent.product;
      return `您好，已收到您关于${name}的取消要求。请确认只取消未发部分，还是已发部分也需处理？核实前会暂停相关发货。`;
    }
    if (question?.intent.target && !question.intent.unit) {
      const it = question.intent;
      const row = order.rows.find(x => x.line === it.target);
      if (row) return `您好，请确认“${question.text}”指${row.name}${it.kind === "partial" ? "首批送" : "总量改为"} ${it.qty}${row.unit} 吗？目前订单为 ${row.qty}${row.unit}，核实前暂不变更。`;
    }
    if (!r || order.pending.length || outstanding(r.line).length)
      return "您好，您发来的需求还有细节需要核实，确认后再给您回复。";
    const unit = r.unit,
      name = r.name + (r.spec ? "（" + r.spec + "）" : "");
    if (r.cancelled)
      return "您好，" + name + " 已核对取消，本次不再配送该商品。";
    if (!t && requiresMapping(r))
      return `您好，请确认${r.name} ${r.qty}${unit} 的包装规格和净重，核对后再安排配送。`;
    const cap = firstTrip(r,t);
    const first = firstMessage(order,r);
    const converted = r.first_review && first?.id === r.first_review.mid;
    const firstText = !cap ? "" : converted
      ? `首批 ${first.intent.qty}${first.intent.unit}，已核实为 ${cap}${unit}。`
      : cap < first.intent.qty
        ? `原先要求首批 ${first.intent.qty}${unit}，现按最新总量核对。`
        : `已记下首批先送 ${cap}${unit} 的要求。`;
    if (!order.confirmed)
      return `您好，请核对本次${name}的需求量为 ${r.qty}${unit}。${firstText}配送安排待确认。`;
    const total = r.origin && r.origin.unit !== unit ?
      `${r.origin.qty}${r.origin.unit}，已核实为 ${r.qty}${unit}` : r.qty + unit;
    const source = freight.quantitySource(r);
    const wording = source.separate
      ? (source.total == null ? "" : `留言中核对的数量为 ${source.total}${unit}，`) + `复核后的订量为 ${total}。`
      : `已确认订购 ${total}。`;
    let txt = `您好，${source.separate ? "关于" + name + "，" : name}${wording}` + firstText;
    if (!t) return txt + "正在核对库存和配送安排。";
    if (t.amend)
      return (
        "您好，" +
        name +
        " 的" +
        (t.amend.cancel ? "取消要求" : "数量变更") +
        "正在核对，确认后再回复您。"
      );
    if (t.signed === r.qty)
      return txt + `已全部签收，共 ${t.signed}${unit}。感谢您的确认。`;
    const pending = calc(r.qty - t.sent);
    const v = balance(t);
    if (t.signed) txt += `已签收 ${t.signed}${unit}。`;
    txt += `尚未签收 ${calc(r.qty - t.signed)}${unit}。`;
    if (v.sign) txt += `在途 ${v.sign}${unit}。`;
    if (pending) {
      if (v.send) txt += `已拣待发 ${v.send}${unit}。`;
      if (v.pick) txt += `在仓待拣 ${v.pick}${unit}。`;
    }
    if (missing) {
      txt += `还有 ${missing}${unit} 未到仓，`;
      txt +=
        t.eta && t.eta >= time()
          ? `预计 ${t.eta.replace("T", " ")} 到仓，到仓后再确认送达时间。`
          : "补货与送达时间待核实。";
    }
    if (alertText(t)) txt += "送达时间需要重新核实，我们会跟进。";
    else if (!missing)
      txt += `约定送达时间为 ${order.plan.due.replace("T", " ")}。`;
    return txt;
  }
  function renderDecision() {
    const { r, t, u, preview, a, unknown, missing, base } = status(),
      pending = order.pending.length;
    const p = partial(),
      v = t ? balance(t) : null;
    const alerts = outstanding(),
      first = pendingInstruction() || alerts[0];
    $("#attention").hidden = !first;
    $("#attention").innerHTML = first
      ? `<button data-do="link:ack:${first.id}">${icon("alert", 16)}<span>${esc(first.changes[0])}<b>${first.intent.review ? "核实原话 · " + (order.plan ? "暂停相关行" : "订量未变") : "核实留言 · " + alerts.length + " 条"}</b></span></button>`
      : "";
    $("#phase").innerHTML = tag(
      pending
        ? pending + " 项待核"
        : t
          ? lineStatus(r, t)
          : order.confirmed
            ? "待分配"
            : "未占库存",
      pending || missing || preview ? "amber" : "green",
    );
    const body = $("#decisionBody");
    const problem = pending
      ? `<div class="linkWarn">${icon("alert", 16)}${esc(order.pending[0].reason)}</div>`
      : "";
    const review = order.id
      ? `<a class="btn primary" href="/?id=${order.id}" target="_blank" rel="noopener">去接单台复核 ${icon("arrowR", 15)}</a>`
      : btn("link:review", "带入接单台复核", "edit", true);
    if (r?.cancelled) {
      body.innerHTML =
        product(
          r.name,
          "本行已取消 · 原订 " + r.original_qty + r.unit,
          store.get(skuFor(r)),
        ) +
        '<p class="splitNote">预留已释放，原单和复核凭证保留在流水中。</p>' +
        btn("history", "查看取消流水", "history", true);
      return;
    }
    if (!r) {
      body.innerHTML =
        problem + "<p>当前没有可作业商品，等待补充客户需求。</p>" + review;
      return;
    }
    const pre = r.original_qty ?? lastQuantity(r);
    const delta = pre == null ? null : calc(r.qty - pre);
    const mapped = t || !requiresMapping(r);
    const item = mapped ? store.get(skuFor(r)) : null;
    const prep = `<div class="itemHeading">${product(r.name, mapped ? [skuFor(r) || "人工行", warehouseSpec(r) || item?.spec].filter(Boolean).join(" · ") : "规格待核", item)}<strong>${r.qty}<small>${u}</small></strong></div>`;
    let ops = "";
    if (preview) {
      const explained = unknown
        ? "待盘点，确认分配前请核对库存"
        : order.demo
          ? "模拟库存 · 预演不占用库存"
          : "可用量已扣除其他订单预留";
      ops = `<p class="forecastNote">${explained}</p>`;
      if (!unknown && pre != null && delta)
        ops += `<p class="effect">调货缺口　${calc(Math.max(0, pre - a.free))} → ${missing} ${u}</p>`;
      if (pendingInstruction()) ops += '<p class="forecastNote">先核对上方留言，再确认或分配。</p>';
      else if (pending) ops += problem + review;
      else if (!order.confirmed)
        ops += btn("link:confirm", "核对并确认订单", "check", true);
      else if (order.demo && order.rows.some(x => firstTrip(x) === 0))
        ops += '<p class="splitNote">首批商品或单位已变，请重新核对内部商品与首批数量。</p>';
      else if (order.rows.some(requiresMapping))
        ops += '<p class="splitNote">同名商品有多个包装，请先核对内部商品，再分配库存。</p>';
      else ops += btn("link:plan", "核对库存并分配", "warehouse", true);
      if (order.id && !pending && !pendingInstruction() && !order.external)
        ops += `<a class="editLink" href="${order.confirmed ? "?tab=school&chat=" + order.id : "/?id=" + order.id}" target="_blank" rel="noopener">${order.confirmed ? "核对内部商品" : "编辑草稿"}</a>`;
    } else {
      const late = alertText(t);
      if (late)
        ops += `<div class="linkWarn">${icon("alert", 16)}${esc(late)}</div>`;
      if (t.source)
        ops += `<p class="eta">${esc(t.owner)} 跟进 · ${esc(t.source)}<br>已到 ${t.arrived} / ${t.short} ${u} ${missing ? ` · ${showTime(t.eta).slice(5)} 到仓` : ""}</p>`;
      if (pendingInstruction(r.line)) {
        ops += '<p class="splitNote">留言待核，暂停备货与发车。</p>';
        if (v.sign) ops += btn("step:sign", "登记在途签收 " + v.sign + u, "check");
        if (t.amend) ops += btn("reject", "撤回原申请", "undo");
      } else if (t.amend)
        ops +=
          `<div class="linkWarn">${t.amend.cancel ? "确认后释放 " + t.amend.refund + u : "申请改为 " + t.amend.qty + u} · 待退拣 ${t.amend.back} ${u}</div>` +
          btn(
            "approve",
            t.amend.cancel ? "复核取消" : "复核改量",
            "check",
            true,
          ) +
          btn("reject", "撤回申请", "undo") +
          (v.sign ? btn("step:sign", "登记在途签收 " + v.sign + u, "check") : "");
      else {
        const taskBtn = (name, label, n, ico, primary) =>
          btn("step:" + name, label + " " + n + " " + u, ico, primary);
        const next = nextTask(r, t, v)[0];
        if (missing && !t.source)
          ops += taskBtn("request", "安排调货", missing, "truck", true);
        if (missing && t.source)
          ops += taskBtn(
            "receive",
            t.batch ? "整批到仓" : "登记到仓",
            missing,
            "box",
            next === "receive",
          );
        if (v.pick)
          ops += taskBtn(
            "pick",
            t.sent ? "补拣" : "确认拣货",
            suggest("pick") ?? v.pick,
            "box",
            next === "pick",
          );
        if (p === 0)
          ops += '<p class="splitNote">首批商品或单位已变，请核实后补录首批要求，暂缓发车。</p>';
        if (v.send && p !== 0)
          ops += taskBtn(
            "send",
            t.sent ? "安排补送" : "登记发车",
            suggest("send") ?? v.send,
            "truck",
            next === "send",
          );
        if (v.sign)
          ops += inTransit(t).length > 1
            ? btn("step:sign", "按车次签收 · " + inTransit(t).length + " 车在途", "check", true)
            : taskBtn("sign", "登记签收", v.sign, "check", next === "sign");
        if (t.signed === r.qty) {
          ops += btn("history", "查看签收流水", "history", true);
          if (!order.plan.lines.some((line) => line.amend))
            ops += btn("slip", "客户核对单", "file");
        }
      }
      ops += `<div class="auxOps"><a href="?id=${order.id}&line=${encodeURIComponent(r.line)}">仓库明细</a>${r.unit==="袋" && !t.amend && !r.cancelled && [r.qty,t.picked,t.sent,t.signed].every(Number.isSafeInteger) ? '<button type="button" data-do="link:stageTrial">复核未签数量</button>' : ""}${!pendingInstruction(r.line) && !t.amend && t.sent < r.qty ? '<button data-do="amend">申请减量</button>' : ""}${!pendingInstruction(r.line) && t.source && missing && !t.amend ? '<button data-do="step:request">调整调货</button>' : ""}</div>`;
    }
    body.innerHTML =
      prep +
      (p ? `<p class="splitNote">${r.first_review && r.first_review.mid === firstMessage(order,r)?.id ? "人工核实" : ""}首批 ${p} ${u} 为上限 · 当前总量 ${r.qty} ${u}</p>` : "") +
      `<div class="twinOps">${ops}</div>`;
  }
  function renderScene() {
    const { r, t } = status();
    $("#current").textContent = r
      ? r.name + "  /  " + (t ? "仓内作业" : "库存预演")
      : "暂无商品";
    $("#locationBar").innerHTML =
      `<div class="chooseLine">${order.rows.map((x, i) => `<button data-do="link:item:${i}" aria-pressed="${active === i}">${esc(x.name)} ${x.qty}${esc(x.unit)}</button>`).join("")}</div>${r ? btn("link:related", "关联客户", "user") : ""}`;
    const line = $("#locationBar [aria-pressed=true]");
    if (line) line.parentElement.scrollLeft = Math.max(0, line.offsetLeft - 4);
    $("#process").innerHTML = progress(r, t);
    world().catch((e) => toast(e.message));
  }

  // Split deliveries can be waiting for transfer, picking and proof at once.
  function progress(r, t) {
    if (!r) return "<li>等待补充客户需求</li>";
    if (r.cancelled) return "<li>本行已取消 · 不再出库</li>";
    const v = t && balance(t), held = pendingInstruction(r.line);
    const paused = held || t?.amend;
    const done = [!held, order.confirmed && !t?.amend, t && !v.receive,
      t?.picked === r.qty, t?.sent === r.qty, t?.signed === r.qty];
    const working = [held, !held && (!order.confirmed || t?.amend),
      !paused && order.confirmed && (!t || v.receive),
      !paused && v?.pick, !paused && v?.send && firstTrip(r, t) !== 0, v?.sign];
    const labels = [...stageNames];
    if (held) labels[0] = "核实原话";
    if (t?.amend) labels[1] = "复核改单";
    if (v?.receive) labels[2] = t.source ? "跟进到仓" : "安排调货";
    if (v?.pick && t.sent) labels[3] = "补拣";
    if (v?.send && t.sent) labels[4] = "补送";
    return labels.map((name, j) => {
      const status = done[j] ? "已完成" : working[j] ? "待办理" : "未完成";
      return `<li class="${done[j] ? "passed" : working[j] ? "doing" : ""}" aria-label="${name} · ${status}">${done[j] ? icon("circle", 16) : `<b>0${j+1}</b>`}${name}</li>`;
    }).join("");
  }
  function syncControls() {
    for (const button of root.querySelectorAll(".twinOps button, #attention button, #simulate button, .needsCheck"))
      button.disabled = stale;
    if (stale) $("#phase").innerHTML = tag("断线 · 暂停操作", "amber");
  }
  function render(scroll = false) {
    head();
    renderFeed(scroll);
    freight.render(status(), stale);
    if (sandbox && order.demo) shiftBook.badge(order, current(), task());
    renderDecision();
    renderScene();
    syncControls();
    $("#response").innerHTML =
      `<button data-do="link:reply"><b>${icon("chat", 16)}客户回复草稿 ${icon("arrowR", 14)}</b><span>${esc(reply())}</span></button>`;
  }
  function focusRow(i, mid) {
    active = i;
    if (mid) selected = mid;
    else markSource();
    const t = task();
    focus =
      t && stockZones(t).held
        ? "hold"
        : t && balance(t).send
          ? "dock"
          : t && stockZones(t).added && !stockZones(t).base
            ? "old"
            : "new";
    render(true);
    view(focus === "hold" ? "dock" : focus);
    $("#decisionBody").scrollTop = 0;
    if (order.id && current()) updateOrderUrl();
    if (innerWidth < 801) $("#freight").scrollIntoView({ block: "start" });
  }
  async function zoneClick(z) {
    focus = z;
    await world();
    view(z === "hold" ? "dock" : z);
    return showRelated();
  }
  async function showRelated() {
    const { r, u, t, base, missing, preview } = status();
    if (!r) return;
    const id = order.id,
      ver = order.version,
      k = active;
    const related = skuFor(r)
      ? await api(
          id
            ? "link/related?id=" + id + "&line=" + encodeURIComponent(r.line)
            : "link/preview?name=" +
                encodeURIComponent(r.name) +
                "&unit=" +
                encodeURIComponent(r.unit),
        )
      : [];
    if (order.version !== ver || active !== k || dialog.open) return;
    const where = {
      new: "B2 现货",
      old: preview ? "A1 调货缺口预演" : "A1 调入",
      dock: "03 待发",
      hold: "04 复核",
    }[focus];
    const messages = order.messages.filter((m) => idsFor(m).includes(active));
    const n =
      focus === "new"
        ? base
        : focus === "old"
          ? preview
            ? missing
            : stockZones(t).added
          : focus === "hold"
            ? t?.amend?.back || 0
            : t
              ? stockZones(t).dock
              : 0;
    modal(
      where + " · " + r.name,
      `<div class="customers"><p>${esc(order.customer)} · ${id ? oid(id) : "预览"}<br>本单${preview ? "试算" : ""} ${n == null ? "待盘点" : n + " " + u} · 订购 ${r.qty} ${u}</p>${messages.map((m) => `<button type="button" data-return="${m.id}">${esc(m.time)}　${esc(m.author)}<b>${esc(m.text)}</b></button>`).join("")}
    <h3>同编码未签完的其他订单</h3>${related.map((x) => `<a href="${link(x.id, x.line)}">${esc(x.customer)} <b>${oid(x.id)} · 行 ${esc(x.line)}</b><small>${esc(x.spec || "未列规格")} · 已签 ${x.signed} / ${x.qty} ${u} · ${x.missing == null ? "待分配" : "缺 " + x.missing + u}</small></a>`).join("") || `<p>${!skuFor(r) ? "待确认内部商品编码。" : "暂无其他在办订单。"}</p>`}<small>按单据关联，不代表其他订单占用此货位。模拟库存按单隔离。</small></div>`,
      "",
      null,
    );
    for (const b of document.querySelectorAll("[data-return]"))
      b.onclick = () => {
        dialog.close();
        selected = +b.dataset.return;
        renderFeed(true);
      };
  }

  function setOrder(s, latest = false) {
    document.querySelector("yl-handoff")?.invalidate?.();
    const before = current()?.line;
    order = s;
    draftToken = null;
    const keep = order.rows.findIndex((r) => r.line === before);
    active = keep < 0 ? 0 : keep;
    const last = order.messages.at(-1);
    if (latest && last) {
      const affected = idsFor(last);
      if (affected.length) active = affected[0];
      selected = last.id;
    } else if (!order.messages.some((m) => m.id === selected)) markSource();
    updateOrderUrl();
    if (!running) restoreMessage();
    if (task()) {
      const t = task(),
        q = stockZones(t);
      focus = q.held
        ? "hold"
        : q.dock
          ? "dock"
          : q.base
            ? "new"
            : q.added
              ? "old"
              : "dock";
    } else focus = "new";
    render(true);
    if (latest && last && current() && idsFor(last).length)
      view(focus === "hold" ? "dock" : focus);
  }
  async function materialize() {
    if (!order.id) {
      const fresh = await api("trial/import", { token: draftToken });
      setOrder(fresh);
    }
  }
  // Keep one unacknowledged simulated message on this history entry only.
  // A reload may confirm it or restore the text, but must never send it.
  function rememberMessage() {
    const state = { ...history.state };
    if (sending) state.linkRetry = { ...sending, id: order.id, created: order.created };
    else delete state.linkRetry;
    history.replaceState(state, "");
  }
  function restoreMessage() {
    const retry = history.state?.linkRetry, field = $("#incomingText");
    if (!retry || !field || !order.id || retry.id !== order.id || retry.created !== order.created) return;
    const status = $("#messageStatus");
    const saved = order.messages.find(m => m.event_id === retry.event_id && m.text === retry.text.trim());
    if (saved) {
      if (field.value === retry.text) field.value = "";
      sending = null;
      rememberMessage();
      status.textContent = "已核对消息 " + saved.id + " 入单，无需重发。";
    } else {
      sending = { text: retry.text, event_id: retry.event_id };
      if (!field.value) field.value = retry.text;
      status.textContent = "尚未查到入单记录。已保留原话，核对后可重试。";
    }
    status.hidden = false;
  }
  async function append(text) {
    if (!text.trim() || running || loading || !sandbox || stale) return;
    running = true;
    const field = $("#incomingText");
    field.disabled = true;
    try {
      await materialize();
      if (!sending || sending.text !== text)
        sending = { text, event_id: crypto.randomUUID() };
      rememberMessage();
      $("#messageStatus").hidden = true;
      const s = await api("link/message", {
        ...sending,
        id: order.id,
        version: order.version,
      });
      sending = null;
      rememberMessage();
      field.value = "";
      setOrder(s, true);
      if (innerWidth <= 660) $("#freight").scrollIntoView({ block: "start" });
      const m = s.messages.at(-1);
      toast(
        m.intent?.kind === "progress"
          ? "已按当前进度生成回复草稿"
          : m.changes.join("　"),
      );
      if (m.intent?.kind === "progress") showReply();
    } catch (e) {
      toast(e.message);
      if (sending) {
        $("#messageStatus").hidden = false;
        $("#messageStatus").textContent = "原话已保留，请刷新核对入单情况。";
      }
      if (e.message.includes("刷新")) waiting = true;
    } finally {
      field.disabled = false;
      running = false;
    }
  }
  function showReply() {
    const version = order.version;
    modal(
      "客户回复草稿",
      `<p>${esc(order.customer)} · ${order.id ? oid(order.id) + " / V" + order.version : "会话预览"}${order.rows.length > 1 ? "<br>仅回复当前商品 · " + esc(current()?.name) : ""}</p><textarea name="draft" rows="6" aria-label="编辑回复" maxlength="1500" required>${esc(reply())}</textarea><p class="forecastNote">仅复制文字，不会发送微信。请先核对商品与交期。</p>`,
      "复制回复",
      async ({ draft }) => {
        if (
          order.id &&
          (await api("link/watch?id=" + order.id)).version !== version
        )
          throw Error("进度已更新，请关闭后重新生成回复");
        await navigator.clipboard.writeText(draft);
        toast("已复制，未发送");
      },
    );
  }
  function plan() {
    const seen = new Set();
    const inputs = order.rows
      .map((r, i) => {
        const k = stockKey(r),
          v = rowStock(r),
          locked = !order.demo && v != null;
        if (seen.has(k))
          return `<p>${esc(r.name)} · 需求 ${r.qty} ${esc(r.unit)}，沿用同编码余量</p>`;
        seen.add(k);
        return field(
          "stock" + i,
          esc(r.name) + " · 需求 " + r.qty + esc(r.unit) + " / 当前可用",
          v ?? "",
          'type="number" min="0" max="10000000" step="0.000001" required' +
            (locked ? " readonly" : ""),
        );
      })
      .join("");
    const revisionSeen = revision;
    modal(
      "分配库存 · " + oid(order.id),
      inputs +
        field(
          "owner",
          "计调负责人",
          order.demo ? "陈师傅" : "",
          "required maxlength=32",
        ) +
        field("due", "承诺送达", time(720), 'type="datetime-local" required') +
        '<div id="impact" class="impact"></div>',
      "确认预留并生成任务",
      async (data) => {
        const free = Object.fromEntries(
          order.rows.flatMap((r, i) =>
            Object.hasOwn(data, "stock" + i)
              ? [[r.line, data["stock" + i]]]
              : [],
          ),
        );
        await change({
          op: "plan",
          free,
          revision: revisionSeen,
          owner: data.owner,
          due: data.due,
        });
      },
    );
    function update() {
      localStock.clear();
      for (const [i, r] of order.rows.entries()) {
        const input = $("#fields [name=stock" + i + "]");
        if (input)
          localStock.set(
            stockKey(r),
            input.validity.valid ? input.valueAsNumber : null,
          );
      }
      $("#impact").innerHTML =
        (order.demo ? "本单使用模拟库存" : "将占用对应库存") +
        "<br>" +
        stock()
          .map(
            ({ base, short }, i) =>
              esc(order.rows[i].name) +
              (base == null
                ? " 待盘点"
                : "　预留 " +
                  base +
                  " · 需调 " +
                  short +
                  esc(order.rows[i].unit)),
          )
          .join("<br>");
    }
    $("#fields").addEventListener("input", update);
    dialog.addEventListener(
      "close",
      () => {
        $("#fields").removeEventListener("input", update);
        localStock.clear();
      },
      { once: true },
    );
    update();
  }
  function reviewInstruction(m) {
    const it = m.intent, r = order.rows.find(x => x.line === it.target);
    const trip = it.kind === "partial";
    const t = order.plan?.lines.find(x => x.line === it.target);
    const canApply = (trip || it.kind === "total") && r && !r.cancelled && !t?.amend &&
      (trip ? !t?.sent && it.qty <= r.qty :
        t ? it.qty < r.qty && it.qty >= minimumTotal(t) && (!r.origin || r.origin.unit === r.unit)
          : !order.message_rows || (r.origin?.name === r.name && r.origin.unit === r.unit &&
              r.origin.qty === r.qty && order.rows.filter(x => x.name === r.name).length === 1));
    const meaning = canApply && (trip
      ? `首批送 ${it.qty}${esc(r.unit)}，总量仍是 ${r.qty}${esc(r.unit)}`
      : `总量 ${r.qty} → ${it.qty}${esc(r.unit)}${t ? "，提交减量复核" : "，返回草稿确认"}`);
    const impact = canApply && !trip && t ?
      `<p>待退拣 ${calc(Math.max(t.picked - it.qty, 0))}${esc(r.unit)}，待释放预留 ${calc(Math.max(t.base + t.arrived - it.qty, 0))}${esc(r.unit)}。正式复核前不冲减实物。</p>` : "";
    modal("核实客户原话",
      `<p>${oid(order.id)} · V${order.version} · 消息 ${m.id}</p>
       <blockquote class="rawNote" tabindex="0" aria-label="客户原话">${esc(m.text)}</blockquote>
       ${r ? `<p>第 ${esc(r.line)} 行 · ${esc(r.name)} · ${esc(requiresMapping(r) && !t ? "规格待核" : [skuFor(r),r.spec].filter(Boolean).join(" "))} · 当前 ${r.qty}${esc(r.unit)}</p>` : ""}
       ${canApply ? `<div class="impact">${it.unit ? "请对照客户原话" : "原话没说单位，请查证后选择"}${impact}</div>
          <label class="check noteChoice"><input type="radio" name="decision" value="apply" required>已核实 · ${meaning}</label>`
        : it.kind === "cancel"
          ? "<div class='impact'>暂停相关发货，仍可登记在途签收。请先查清客户要取消的范围。已发货需另核退货，减量需另走实物复核。确认保留现单后方可恢复。</div>"
        : t && !trip && it.qty < minimumTotal(t)
          ? `<div class="impact">实物下限 ${minimumTotal(t)}${esc(r.unit)}。后到仓的货不能抵扣先前发车，请另核退货。</div>`
          : "<p>无法安全套用。请核实商品、单位与在途实物，涉及补单或退货请另行处理。</p>"}
       <label class="check noteChoice"><input type="radio" name="decision" value="keep" required ${canApply ? "" : "checked"}>保留现单，记录核对结果</label>
       ${field("note", "保留现单时填写处理结果", "", "maxlength=100 required")}`,
      "保存核对结果",
      async data => {
        setOrder(await api("action", {
          action: "resolve_link", id: order.id, version: order.version, mid: m.id,
          line: r?.line, unit: r?.unit, ...data,
        }), true);
        toast("核对已留档 · V" + order.version);
      });
    for (const input of document.querySelectorAll("#fields [name=decision]"))
      input.onchange = () => {
        const note = $("#fields [name=note]");
        note.required = input.value === "keep";
        note.disabled = !note.required;
      };
  }
  async function action(op, b) {
    if (op === "refresh") {
      await watch(true);
      return;
    }
    if (op === "stageTrial") {
      const r=current(), t=task();
      if (!t || t.amend || r.cancelled || r.unit!=="袋") return;
      window.ylOpenTrial({rev:order.version,stockRev:order.version,qty:r.qty,picked:t.picked,sent:t.sent,signed:t.signed},
        "带入当前订单行快照。仓库版本暂按订单版本，请按独立仓库单据核实。");
      return;
    }
    if (op === "reply") return showReply();
    if (op === "shift" && sandbox && order.demo)
      return shiftBook.open(order, current(), task());
    if (op === "receipt" && sandbox && order.demo)
      return receiptCheck.open(order, current(), task());
    if (op === "dockReview") return freight.showReview();
    if (op === "trip") return freight.showTrip(+b);
    if (op === "trips") return freight.findTrip();
    if (op === "source") {
      selected = +b;
      renderFeed(true);
      const msg = $("#incoming .chosen .msgBody");
      msg?.focus({ preventScroll: true });
      msg?.scrollIntoView({ block: "nearest" });
      return;
    }
    if (op === "related") return showRelated();
    if (op === "item") return focusRow(+b);
    if (op.startsWith("src")) return focusRow(+b, +op.slice(3));
    const jump = {
      freight: "#freight",
      warehouse: ".twinStage",
      feed: ".feed",
      tasks: "#decisions",
    }[op];
    if (jump) {
      $(jump).focus({ preventScroll: true });
      return $(jump).scrollIntoView({ block: "start" });
    }
    if (op === "message") {
      const m = order.messages.find((m) => m.id === +b),
        ids = idsFor(m);
      if (m.intent?.kind === "progress") return showReply();
      if (!ids.length) {
        selected = m.id;
        renderFeed(true);
        return toast(m.changes.join(" · ") || "该消息没有在办商品行");
      }
      const index = ids.includes(active) ? active : ids[0];
      return focusRow(index, m.id);
    }
    if (stale || running) return toast("请先刷新核对最新进度");
    if (op === "ack") {
      const held = pendingInstruction();
      if (held && held.id === +b) return reviewInstruction(held);
      if (held && order.messages.some(m => m.id === +b && m.intent?.review))
        return toast("请先在调度作业核实较早的留言");
      const msg = outstanding().find((m) => m.id === +b);
      if (!msg) return;
      modal(
        "核对客户留言",
        `<p>${esc(msg.author)} · ${esc(msg.time)}<br>${esc(msg.text)}</p><p>${esc(msg.changes[0])}</p>` +
          field("note", "人工处理结果", "", "required maxlength=100") +
          "<p>仅记录核对结果，涉及实物退回、减量或补单仍需分别处理。</p>",
        "记录处理结果",
        async (data) => {
          setOrder(
            await api("action", {
              action: "acknowledge",
              id: order.id,
              version: order.version,
              mid: msg.id,
              note: data.note,
            }),
          );
          toast("处理结果已留档，库存未变");
        },
      );
      return;
    }
    if (op === "review") {
      await materialize();
      location.href = "/?id=" + order.id;
      return;
    }
    if (op === "confirm") {
      const reviewed = order.version;
      modal(
        "确认客户订单",
        `<p>${esc(order.customer)}</p><div class="checklist">${order.rows.map((r) => `<p>${esc([r.name,r.sku,r.spec].filter(Boolean).join(" · "))} <b>${r.qty} ${esc(r.unit)}</b></p>`).join("")}</div><p>仅确认订购明细。下一步核对可用量和送达时间，再分配库存。${order.id ? "" : "本次将保留一张独立模拟单。"}</p>`,
        "确认订单",
        async () => {
          await materialize();
          if (reviewed != null && order.version !== reviewed)
            throw Error("订单版本已变化，请重新核对");
          setOrder(
            await api("action", {
              action: "confirm",
              id: order.id,
              version: order.version,
            }),
          );
          toast("订单已确认，尚未预留库存");
        },
      );
    }
    if (op === "plan") plan();
  }
  async function saved(payload) {
    if (!order.plan) await refreshStock();
    setOrder(order);
    if (payload.op === "plan") view("overview");
    if (["send", "pick"].includes(payload.op))
      view(payload.op === "pick" ? "dock" : "overview");
    if (payload.op === "receive") view("old");
    if (payload.op === "sign") view("overview");
    const result = {
      plan: "已预留", request: "调货已登记", receive: "到仓", pick: "已拣",
      send: "发车", sign: "签收", amend: "已申请复核",
      approve: current()?.cancelled ? "已取消" : "改量已复核", reject: "已撤回",
    }[payload.op] || "已保存";
    const qty = payload.qty && ["receive", "pick", "send", "sign"].includes(payload.op)
      ? " " + payload.qty + current().unit : "";
    $("#phase").innerHTML = tag(esc(result + qty) + " · V" + order.version, payload.op === "amend" ? "amber" : "green");
    $("#toast").classList.remove("show");
    if (innerWidth <= 760 && $("#freight").getBoundingClientRect().top < 0)
      $("#freight").scrollIntoView({block: "start"});
  }
  function disconnected() {
    if (!stale) {
      stale = true;
      freight.render(status(), true);
      syncControls();
    }
    document.querySelector("yl-handoff")?.invalidate?.("本机连接中断，请恢复连接后刷新。");
    waiting = true;
    $("#network").hidden = false;
    $("#network").innerHTML =
      "本机连接中断，当前显示上次进度。" +
      btn("link:refresh", "重新连接", "refresh");
  }

  // A lost response does not prove that a write failed. Another operator may
  // have advanced the version, so show the recorded events without attribution.
  async function verifyDispatch(request) {
    const { id, version, line } = request;
    let fresh, events;
    try {
      fresh = await api("order?id=" + id);
      if (fresh.id !== id || fresh.created !== order.created || fresh.version < version)
        throw Error("订单不一致");
      if (fresh.version > version) {
        events = (await api("history?id=" + id))
          .filter(([v]) => v > version && v <= fresh.version).reverse();
      }
    } catch {
      disconnected();
      throw Error("暂时无法核对，未重发。连接恢复后点「核对保存结果」，只读取记录。");
    }
    if (id !== order.id) throw Error("当前订单已切换，请关闭后重新核对。");
    const recovering = stale;
    stale = false;
    $("#network").hidden = true;
    if (fresh.version === version) {
      if (recovering) setOrder(fresh);
      return { message: `本单仍为 V${version}，暂未查到新记录。输入已保留，请核实后再确认。` };
    }
    const row = order.rows.find(r => r.line === line);
    const attempted = [$("#modalTitle").textContent, row?.name,
      request.qty ? request.qty + (row?.unit || "") : "", request.trip,
      request.proof || request.receipt, request.note].filter(Boolean).join(" · ");
    setOrder(fresh);
    const changes = events.map(([v, at, title, notes]) =>
      `<li><b>V${v} · ${esc(title)}</b><small>${esc(at)}</small>
        <div>${esc(notes.join(" · "))}</div></li>`).join("");
    return {
      details: `<section class="saveCheck"><p>${oid(id)} · 原 V${version} → 当前 V${fresh.version}</p>
        <h3>刚才填写</h3><p>${esc(attempted)}</p>
        <h3>本单新增记录</h3><ol>${changes || "<li>缺少明细，请查处理记录。</li>"}</ol></section>`,
      message: "未重发。请核对新增记录中是否有其他岗位的操作。",
    };
  }
  async function watch(force = false) {
    if (
      !order?.id ||
      checking ||
      loading ||
      running ||
      (document.hidden && !force)
    )
      return;
    checking = true;
    const id = order.id,
      version = order.version;
    try {
      const info = await api("link/watch?id=" + id);
      if (loading || running || id !== order.id || order.version !== version)
        return;
      successor = info.successor;
      $("#follow").hidden = !successor;
      if (successor)
        $("#follow").innerHTML =
          `同一微信会话另有新订单，当前单保留原进度。 <a href="${link(successor)}">查看 ${oid(successor)}</a>`;
      const updated = info.version !== version;
      if (!updated && sandbox && order.demo && !dialog.open) shiftBook.badge(order, current(), task());
      if (updated && dialog.open) receiptCheck.invalidate("原单已更新至 V" + info.version);
      if (
        updated ||
        (info.revision !== revision && !order.plan) ||
        force ||
        waiting
      ) {
        if (dialog.open) {
          waiting = true;
          return;
        }
        const [fresh, data] = await Promise.all([
          api("order?id=" + id),
          api("goods"),
        ]);
        if (
          loading ||
          running ||
          dialog.open ||
          order.id !== id ||
          order.version !== version
        )
          return;
        goods = data.goods;
        store = new Map(goods.map((g) => [g.sku, g]));
        revision = data.revision;
        const newMessage = fresh.messages.length > order.messages.length;
        stale = false;
        setOrder(fresh, newMessage);
        waiting = false;
        if (updated)
          toast(
            newMessage
              ? "收到新消息，已更新预演"
              : "仓库进度已同步 · V" + fresh.version,
          );
      }
      stale = false;
      $("#network").hidden = true;
    } catch {
      if (dialog.open) receiptCheck.invalidate("连接中断，无法核对版本");
      disconnected();
    } finally {
      checking = false;
    }
  }
  return {
    start,
    action,
    saved,
    verifyDispatch,
    view,
    suggest,
    zone: zoneClick,
    ready: () => !stale && !running,
  };
})();
