// WeChat stays on the loopback backend. Selection and live polling end with this tab.
const wxDesk = (() => {
  let sessions = [],
    selected = new Set(),
    tab = "all",
    query = "",
    mode = "orders",
    period = "today",
    mine = false;
  let rows = [],
    picks = new Set(),
    options = null,
    before = null,
    alertText = "",
    active = null,
    running = false;
  const call = (op, params = {}) => api("wechat", { op, ...params });
  const btn = (k, t, c = "") => button("wx-" + k, t, "", c);
  const visible = () =>
    sessions.filter(
      (c) =>
        (tab === "all" || (tab === "group") === c.group) &&
        c.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
  const atStart = (range) => {
    const d = new Date();
    if (range === "today") {
      d.setHours(0, 0, 0, 0);
      return Math.floor(+d / 1000);
    }
    return Math.floor(Date.now() / 1000) - Number(range) * 3600;
  };
  const dt = (n) => {
    const d = new Date(n * 1000);
    return new Date(+d - d.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  };
  const ready = (r) => !r.imported && r.text?.trim() && r.text.length <= 10000;
  const selectToggle = (node, items, set) => {
    let n = items.filter((i) => set.has(i)).length;
    node.indeterminate = n > 0 && n < items.length;
    node.checked = !!n && n === items.length;
    node.disabled = !items.length;
  };
  function show(html, title = "微信接单") {
    dialog(title, '<div id="wx">' + html + "</div>", true);
    $("#dialog").classList.add("wxDialog");
  }
  function wait(t) {
    show(
      '<div class="wxwait"><span class="spinner"></span>' + esc(t) + "</div>",
    );
  }
  function error(e) {
    const m = $("#wxError");
    if (m) {
      m.textContent = e.message || "微信读取失败，请重试";
      m.hidden = false;
      return;
    }
    if ($("#wx"))
      show(
        '<p id="wxError">' + esc(e.message) + "</p>" + btn("start", "重新连接"),
      );
    else fail(e);
  }
  function chatlist() {
    const chats = visible();
    $("#wxList").innerHTML =
      chats
        .map(
          (c) =>
            '<label class="wxrow"><input type="checkbox" value="' +
            c.id +
            '" ' +
            (selected.has(c.id) ? "checked" : "") +
            '><span class="wxavatar ' +
            (c.group ? "" : "private") +
            '">' +
            icon(c.group ? "chat" : "user", 18) +
            '</span><span class="wxname">' +
            esc(c.name) +
            "</span>" +
            tag(c.group ? "群聊" : "私聊", c.group ? "green" : "gray") +
            "<time>" +
            esc(c.time) +
            "</time></label>",
        )
        .join("") || "<p>没有匹配的会话</p>";
    function summary() {
      selectToggle(
        $("#allChats"),
        chats.map((c) => c.id),
        selected,
      );
      $("#rangeLabel").textContent =
        "全选" +
        (query
          ? "搜索结果"
          : tab === "group"
            ? "群聊"
            : tab === "dm"
              ? "私聊"
              : "全部会话") +
        "（" +
        chats.length +
        "）";
      $("#chosen").textContent = "已选 " + selected.size + " 个会话";
      $('[data-do="wx-scan"]').disabled = !selected.size;
      $('[data-do="wx-watch"]').disabled = !selected.size;
    }
    $("#wxList").onchange = (e) => {
      const t = e.target;
      t.checked ? selected.add(t.value) : selected.delete(t.value);
      summary();
    };
    $("#allChats").onchange = (e) => {
      for (const c of chats)
        e.target.checked ? selected.add(c.id) : selected.delete(c.id);
      chatlist();
    };
    summary();
  }
  function config() {
    show(
      '<div class="wxheader">' +
        ["all", "group", "dm"]
          .map(
            (v, i) =>
              '<button class="' +
              (tab === v ? "current" : "") +
              '" data-do="wx-tab:' +
              v +
              '">' +
              ["全部", "群聊", "私聊"][i] +
              "</button>",
          )
          .join("") +
        '<input id="wxSearch" type="search" placeholder="搜索群名或联系人" aria-label="搜索会话" value="' +
        esc(query) +
        '"></div>' +
        '<div class="wxline"><label><input type="checkbox" id="allChats"><span id="rangeLabel"></span></label><span class="spacer"></span><small id="chosen"></small>' +
        btn("clear", "清空", "bare") +
        "</div>" +
        '<div class="wxlist" id="wxList"></div>' +
        '<div class="wxoptions"><label>读取范围<select id="wxPeriod">' +
        [
          ["today", "今天"],
          ["1", "近 1 小时"],
          ["24", "近 24 小时"],
          ["72", "近 3 天"],
          ["168", "近 7 天"],
          ["720", "近 30 天"],
          ["custom", "自定时间"],
        ]
          .map(
            ([v, t]) =>
              '<option value="' +
              v +
              '" ' +
              (v === period ? "selected" : "") +
              ">" +
              t +
              "</option>",
          )
          .join("") +
        "</select></label>" +
        '<label>消息类型<select id="wxMode"><option value="orders">疑似订单（含图片和语音）</option><option value="all">全部文字、语音和图片</option></select></label><label><input type="checkbox" id="wxMine" ' +
        (mine ? "checked" : "") +
        ">包含我发的</label></div>" +
        '<div class="wxoptions" id="dates" hidden><label>从<input type="datetime-local" id="wxFrom" value="' +
        dt(options?.start || atStart("today")) +
        '"></label><label>到<input type="datetime-local" id="wxTo" value="' +
        dt(options?.end || Date.now() / 1000) +
        '"></label></div>' +
        '<p class="wxhint">自动识别所选会话的图片和语音，再筛选订单。仅在本机处理，不发消息。预览后可勾选导入。</p>' +
        '<p id="wxError" hidden></p><div class="wxfoot">' +
        btn("watch", "同步新订单…", "secondary") +
        btn("scan", "读取并预览", "primary") +
        "</div>",
      "从微信接单",
    );
    $("#wxSearch").oninput = (e) => {
      query = e.target.value;
      chatlist();
    };
    $("#wxMode").value = mode;
    $("#wxMode").onchange = (e) => (mode = e.target.value);
    $("#wxMine").onchange = (e) => (mine = e.target.checked);
    $("#wxPeriod").onchange = (e) => {
      period = e.target.value;
      $("#dates").hidden = period !== "custom";
    };
    $("#dates").hidden = period !== "custom";
    chatlist();
  }
  async function start() {
    if (active) {
      watchStatus();
      return;
    }
    wait("读取微信会话列表…");
    const res = await call("sessions");
    if (!$("#wx")) return;
    sessions = res.chats;
    selected = new Set(
      sessions.filter((c) => selected.has(c.id)).map((c) => c.id),
    );
    config();
  }
  async function scan(more = false) {
    if (!more) {
      const end =
        period === "custom"
          ? Math.floor(Date.parse($("#wxTo").value) / 1000) + 59
          : Math.floor(Date.now() / 1000);
      const start =
        period === "custom"
          ? Math.floor(Date.parse($("#wxFrom").value) / 1000)
          : atStart(period);
      if (!start || !end || end < start) throw Error("请检查读取时间范围");
      options = { chats: [...selected], mode, mine, start, end };
      picks.clear();
      rows = [];
      before = null;
    }
    wait("正在本机筛选 " + options.chats.length + " 个会话…");
    const panel = $("#wx");
    const res = await call("scan", { ...options, before });
    if (!panel.isConnected || !$("#dialog").open) return;
    before = res.before;
    rows.push(...res.rows);
    alertText = [
      res.unavailable
        ? "有 " + res.unavailable + " 个本机消息库暂不可读。"
        : "",
      res.missing ? "有 " + res.missing + " 个会话暂无本机消息表。" : "",
    ].join("");
    preview();
  }
  const isMedia = (m) => m.kind !== "text" && !m.imported;
  const pending = (m) => isMedia(m) && (!m.status || m.status === "checking");
  const retryable = (m) => ["waiting", "error"].includes(m.status);
  const mediaLabel = (m) => (m.kind === "voice" ? "语音转写" : "图片识别");
  function mediaHTML(m, i) {
    if (m.status === "ready")
      return (
        '<small class="wxok">' +
        esc(m.source) +
        " · " +
        (m.candidate ? "疑似订单" : "未匹配到订单") +
        " · 可校正</small>" +
        '<textarea rows="' +
        Math.min(5, Math.max(1, m.text.split("\n").length)) +
        '" aria-label="校正' +
        mediaLabel(m) +
        '结果" data-edit="' +
        i +
        '">' +
        esc(m.text) +
        "</textarea>"
      );
    if (pending(m))
      return m.status
        ? '<small class="wxok"><i class="spinner"></i> ' +
            mediaLabel(m) +
            "中…</small>"
        : "<small>等待" + mediaLabel(m) + "</small>";
    if (retryable(m))
      return '<small class="wxwarn">' + esc(m.note) + " · 自动重试中</small>";
    return "<small>" + esc(m.note) + "</small>";
  }
  async function resolveMedia(m) {
    try {
      Object.assign(m, await call("resolve", { key: m.key }));
    } catch (e) {
      m.status = e.message.includes("过期") ? "expired" : "error";
      m.note = e.message;
    }
  }
  function preview() {
    const sc = $("#wxMessages")?.scrollTop || 0;
    const cards = rows
      .map(
        (m, i) =>
          '<div class="wxmessage"><label><input type="checkbox" data-row="' +
          i +
          '" ' +
          (picks.has(m.key) ? "checked" : "") +
          " " +
          (!ready(m) ? "disabled" : "") +
          "><span><strong>" +
          esc(m.chat) +
          "</strong> " +
          (m.chat !== m.author ? esc(m.author) : "") +
          " <time>" +
          esc(m.at.slice(5)) +
          "</time>" +
          (m.kind === "text"
            ? ""
            : tag(m.kind === "voice" ? "语音" : "图片", "gray")) +
          (m.imported
            ? tag("已导入 YR-" + String(m.imported).padStart(5, "0"), "green")
            : "") +
          "</span></label>" +
          (m.kind === "text"
            ? '<div class="wxtext">' + esc(m.text) + "</div>"
            : m.imported
              ? ""
              : '<div class="wxmedia" data-media="' +
                i +
                '">' +
                mediaHTML(m, i) +
                "</div>") +
          (m.text.length > 10000
            ? "<small>超过一万字，请拆分后导入</small>"
            : "") +
          "</div>",
      )
      .join("");
    show(
      '<div class="wxline"><label><input type="checkbox" id="allRows">全选可导入消息</label><span class="spacer"></span><small>已读取 ' +
        rows.length +
        ' 条</small></div><div id="wxProgress" role="status"></div><div class="wxlist" id="wxMessages">' +
        (cards ||
          '<div class="wxempty">' +
            icon("chat", 30) +
            "<h3>没有找到" +
            (options.mode === "orders" ? "疑似订单" : "消息") +
            "</h3><p>可返回切换时间、选择全部消息或包含自己发送的内容。</p></div>") +
        (before ? btn("more", "继续读取更早的消息") : "") +
        "</div>" +
        '<p class="wxhint">' +
        esc(alertText) +
        (before ? "当前仅显示已加载的部分，可继续读取。" : "") +
        "预览仅在内存保留约 20 分钟。只将勾选的文字和来源保存到本机，已导入的消息自动跳过。</p>" +
        '<p id="wxError" hidden></p><div class="wxfoot">' +
        btn("back", "返回选择") +
        '<span class="spacer"></span><strong id="picked"></strong>' +
        btn("import", "导入草稿", "primary") +
        "</div>",
      "预览微信消息",
    );
    const list = $("#wxMessages");
    list.scrollTop = sc;
    function summary() {
      selectToggle(
        $("#allRows"),
        rows.filter(ready).map((m) => m.key),
        picks,
      );
      $("#picked").textContent = "已选 " + picks.size + " 条";
      const remaining = rows.filter(pending).length;
      const waiting = rows.filter(retryable).length;
      const mediaCount = rows.filter(isMedia).length;
      const done = rows.filter((m) => m.status === "ready").length;
      const progress = $("#wxProgress");
      progress.hidden = !mediaCount;
      progress.textContent =
        "自动识别 " +
        (mediaCount - remaining) +
        "/" +
        mediaCount +
        " · 图片和语音可导入 " +
        done +
        " 条" +
        (waiting ? " · " + waiting + " 条待重试，请核对后续改单" : "") +
        (rows.some((m) => m.status === "expired")
          ? " · 预览过期，请重新读取"
          : "");
      if (remaining) $("#allRows").disabled = true;
      $('[data-do="wx-import"]').disabled = !picks.size || !!remaining;
      if ($('[data-do="wx-more"]'))
        $('[data-do="wx-more"]').disabled = !!remaining;
    }
    $("#allRows").onchange = (e) => {
      picks = new Set(
        e.target.checked ? rows.filter(ready).map((m) => m.key) : [],
      );
      for (const el of list.querySelectorAll("[data-row]"))
        el.checked = picks.has(rows[+el.dataset.row].key);
      summary();
    };
    list.oninput = (e) => {
      const el = e.target,
        d = el.dataset;
      if (d.row !== undefined) {
        const key = rows[d.row].key;
        el.checked ? picks.add(key) : picks.delete(key);
      }
      if (d.edit !== undefined) {
        const row = rows[d.edit];
        row.text = el.value;
        const box = $('[data-row="' + d.edit + '"]');
        box.disabled = !ready(row);
        if (box.disabled) {
          box.checked = false;
          picks.delete(row.key);
        }
      }
      summary();
    };
    // Only update the row being processed. Late photos must not overwrite edits.
    const current = () => list.isConnected && $("#dialog").open;
    async function processMedia() {
      if (!current()) return;
      for (const [i, m] of rows.entries()) {
        if (!current()) return;
        if (!pending(m) && !retryable(m)) continue;
        const box = list.querySelector('[data-row="' + i + '"]');
        const slot = list.querySelector('[data-media="' + i + '"]');
        if (!m.status) {
          m.status = "checking";
          slot.innerHTML = mediaHTML(m, i);
        }
        await resolveMedia(m);
        if (!current()) return;
        slot.innerHTML = mediaHTML(m, i);
        box.disabled = !ready(m);
        summary();
      }
      if (current() && rows.some(retryable))
        setTimeout(() => processMedia().catch(error), 10000);
    }
    summary();
    processMedia().catch(error);
  }
  async function commit() {
    if (!picks.size || running || rows.some(pending)) return;
    running = true;
    const items = rows
      .filter((m) => picks.has(m.key) && ready(m))
      .map((m) => (isMedia(m) ? { key: m.key, text: m.text } : { key: m.key }));
    try {
      const res = await call("commit", { items });
      rows = [];
      picks.clear();
      if (!$("#wx")) return;
      if (res.orders.length === 1) {
        await select(res.orders[0].id);
        toast("已导入 " + res.orders[0].n + " 条微信消息");
        return;
      }
      show(
        "<p>生成或更新 " +
          res.orders.length +
          " 张草稿，跳过 " +
          res.skipped +
          ' 条已导入消息。</p><div class="history">' +
          res.orders
            .map(
              (o) =>
                '<button data-do="open:' +
                o.id +
                '">' +
                esc(o.customer) +
                " · " +
                oid(o.id) +
                " <time>" +
                o.n +
                " 条</time></button>",
            )
            .join("") +
          "</div>",
        "微信导入结果",
      );
    } finally {
      running = false;
    }
  }
  function statusLabel() {
    const b = $("#wxButton");
    b.classList.toggle("connected", !!active);
    b.innerHTML =
      icon("chat", 17) +
      "<span>" +
      (active
        ? "同步中 · " +
          active.n +
          (active.waiting.length ? " 待取 " + active.waiting.length : "")
        : "微信接单") +
      "</span>";
  }
  function watchConfirm() {
    if (!selected.size) throw Error("请先选择会话");
    show(
      "<h3>同步所选的 " +
        selected.size +
        " 个会话</h3><p>开启后约每 10 秒检查新消息。自动读图、转写语音，与文字一起筛选疑似订单并存为待复核草稿。" +
        (mine ? "也会纳入你自己发送的消息。" : "排除你自己发的消息。") +
        '仅处理电脑微信已有的内容，附件未就绪时自动重试。</p><p>筛选可能误收闲聊。按群、发言人和日期分单，不会自动确认或发货。点顶部「同步中」可停止，刷新或关闭本页也会停止。</p><div class="wxfoot">' +
        btn("back", "返回选择") +
        btn("live", "开启同步", "primary") +
        "</div>",
      "同步新订单",
    );
  }
  function watchStatus() {
    if (!active) return;
    show(
      "<h3>正在同步 " +
        active.chats.length +
        " 个会话</h3><p>自动识别文字、图片和语音，已导入 " +
        active.n +
        " 条。" +
        esc(active.note) +
        "</p>" +
        (active.waiting.length
          ? '<div class="wxblocked"><strong>等待 ' +
            active.waiting.length +
            " 条附件，自动重试中</strong><p>" +
            (active.held
              ? "已识别 " +
                active.held +
                " 条后续消息，待附件就绪后按顺序入单。"
              : "同一人当天在该会话的后续消息将暂缓入单。") +
            "确认无关的附件可在本次同步中跳过。</p>" +
            active.waiting
              .map(
                (m, i) =>
                  "<div><span>" +
                  esc(m.chat) +
                  " · " +
                  esc(m.author) +
                  " " +
                  esc(m.at.slice(5)) +
                  "<br>" +
                  esc(m.note) +
                  "</span>" +
                  btn("skip:" + i, "本次跳过", "bare") +
                  "</div>",
              )
              .join("") +
            "</div>"
          : "") +
        '<div class="history">' +
        [...active.touched.values()]
          .map(
            (o) =>
              '<button data-do="open:' +
              o.id +
              '">' +
              esc(o.customer) +
              " · " +
              oid(o.id) +
              "</button>",
          )
          .join("") +
        '</div><div class="wxfoot">' +
        btn("stop", "停止同步", "danger") +
        btn("now", "立即检查", "primary") +
        "</div>",
      "微信同步",
    );
    for (const node of document.querySelectorAll(
      '[data-do^="wx-skip:"],[data-do="wx-now"]',
    ))
      node.disabled = !!active.lock;
  }
  function progress(w, note) {
    w.note = note;
    if ($('[data-do="wx-stop"]')) watchStatus();
  }
  async function tick() {
    const w = active;
    if (!w || w.lock || busy || recording) return;
    w.lock = true;
    try {
      const end = Math.max(w.start, Math.floor(Date.now() / 1000));
      // Keep the earliest missing attachment inside the next scan, even
      // if it arrives after the usual 90-second overlap. Scan oldest first
      // across pages; only pause the affected sender's stream.
      const start = Math.max(
        w.start,
        Math.min(w.since - 90, ...w.waiting.map((m) => m.ts)),
      );
      const batch = [];
      let cursor = null,
        missing = false;
      progress(w, "检查新消息…");
      do {
        const result = await call("scan", {
          chats: w.chats,
          start,
          end,
          mode: "orders",
          mine: w.mine,
          before: cursor,
        });
        if (active !== w) return;
        if (result.unavailable)
          throw Error("微信消息库暂时不可读，稍后自动重试");
        missing ||= !!result.missing;
        batch.push(...result.rows);
        cursor = result.before;
        if (cursor && batch.length >= 7500)
          throw Error("消息积压过多，请缩小会话范围并分批预览");
      } while (cursor);
      const items = [],
        blocked = new Set(),
        waiting = [];
      let held = 0;
      for (const m of batch.reverse()) {
        if (m.imported || w.ignored.has(m.ref)) continue;
        if (isMedia(m)) {
          progress(w, "正在" + mediaLabel(m) + "…");
          await resolveMedia(m);
          if (active !== w) return;
          if (retryable(m) || m.status === "expired") {
            waiting.push(m);
            blocked.add(m.stream);
            continue;
          }
          if (!m.candidate) {
            w.ignored.set(m.ref, m.ts);
            continue;
          }
        }
        if (ready(m)) {
          if (blocked.has(m.stream)) held++;
          else items.push({ key: m.key });
        }
      }
      if (active !== w) return;
      w.waiting = waiting;
      w.held = held;
      for (const [ref, ts] of w.ignored) if (ts < start) w.ignored.delete(ref);
      if (items.length) {
        const out = await call("commit", { items });
        if (active !== w) return;
        for (const o of out.orders) {
          w.n += o.n;
          w.touched.set(o.id, o);
        }
        if (out.orders.length) {
          const same = out.orders.find((o) => o.id === state.id);
          if (
            !busy &&
            !recording &&
            !$("#dialog").open &&
            !$("#input").value &&
            (same || (state.demo && out.orders.length === 1))
          )
            await select((same || out.orders[0]).id);
          toast("微信更新了 " + out.orders.length + " 张草稿");
        }
      }
      w.since = end;
      w.note =
        "最近检查 " +
        new Date().toLocaleTimeString() +
        (missing ? " · 部分会话尚无本机记录" : "");
    } catch (e) {
      if (w === active) {
        w.note = e.message;
        toast("微信同步异常，点同步中查看");
      }
    } finally {
      w.lock = false;
      if (w === active) {
        statusLabel();
        if ($('[data-do="wx-stop"]')) watchStatus();
      }
    }
  }
  async function dispatch(a, id) {
    switch (a) {
      case "wx-start":
        return start();
      case "wx-tab":
        tab = id;
        return config();
      case "wx-clear":
        selected.clear();
        return chatlist();
      case "wx-back":
        return config();
      case "wx-scan":
        return scan();
      case "wx-more":
        return scan(true);
      case "wx-import":
        return commit();
      case "wx-watch":
        return watchConfirm();
      case "wx-live": {
        const now = Math.floor(Date.now() / 1000) + 1;
        active = {
          chats: [...selected],
          start: now,
          since: now,
          n: 0,
          note: "等待新消息",
          mine,
          touched: new Map(),
          waiting: [],
          held: 0,
          ignored: new Map(),
        };
        active.timer = setInterval(tick, 10000);
        statusLabel();
        close();
        toast("微信文字、图片和语音同步已开启，刷新或关闭本页即停止");
        break;
      }
      case "wx-skip": {
        if (!active || active.lock) return;
        const m = active.waiting[Number(id)];
        if (!m) return;
        active.ignored.set(m.ref, m.ts);
        return tick();
      }
      case "wx-now":
        return tick();
      case "wx-stop":
        clearInterval(active.timer);
        active = null;
        statusLabel();
        close();
        toast("已停止微信同步");
        break;
    }
  }
  $("#dialog").addEventListener("close", () => {
    if (!$("#dialog").open) {
      rows = [];
      picks.clear();
      sessions = [];
      selected.clear();
      options = null;
      query = "";
      mine = false;
      mode = "orders";
      tab = "all";
      period = "today";
      $("#modal").replaceChildren();
    }
  });
  statusLabel();
  return { dispatch, error };
})();
