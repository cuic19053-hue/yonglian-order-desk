routeLabel("计调配送 / 消息接单");
const bySku = (n) => catalog.find((x) => x.name === n);
let state,
  catalog = [],
  busy = false,
  recording,
  playing,
  activePid,
  orders = [],
  recordTimer;
function working(msg = "") {
  busy = !!msg;
  $("#activity").hidden = !msg;
  $("#activity").innerHTML = msg ? '<i class="spinner"></i>' + esc(msg) : "";
  document.body.classList.toggle("busy", busy);
  $("#send").disabled = busy || !!state?.confirmed;
}
function dialog(title, html, wide = false) {
  if (!$("#dialog").open) $("#dialog").showModal();
  $("#dialog").className = wide ? "wide" : "";
  $("#modal").innerHTML =
    '<div class="modalHead"><h2>' +
    esc(title) +
    "</h2>" +
    ic("close", "关闭", "x") +
    '</div><div class="modalBody">' +
    html +
    "</div>";
  $("#dialog").scrollTop = 0;
}
function close() {
  if ($("#dialog").open) $("#dialog").close();
}
const who = (m) => m.author || "采购员";
function messageHTML(m) {
  let content = "",
    sub = "";
  const title =
    esc(who(m)) +
    (m.wechat
      ? " · 微信" +
        { voice: "语音转写", image: "图片识别", text: "文字" }[m.wechat.kind] +
        (m.wechat.source === "微信缩略图" ? "（缩略图）" : "") +
        (m.wechat.corrected ? " · 已校正" : "")
      : "") +
    (m.sample_info
      ? " · " + esc(m.sample_info.source)
      : m.sample && m.kind !== "text"
        ? " · 离线样例"
        : m.manual
          ? " · 人工抄录"
          : "") +
    " <time>" +
    esc(m.time) +
    "</time>";
  if (m.kind === "image") {
    content =
      '<button class="photo" data-do="source:' +
      m.id +
      '" title="查看原图和识别结果"><img src="' +
      esc(m.url) +
      '" alt="采购单原图"><span>' +
      icon("pin", 14) +
      "查看原图</span></button>";
    sub =
      '<button class="msgLink" data-do="source:' +
      m.id +
      '">' +
      icon("circle", 14) +
      (m.manual ? "人工抄录 · 查看文字 " : "已识别 · 查看文字 ") +
      icon("arrowR", 13) +
      "</button>";
  } else if (m.kind === "voice") {
    const waveform = Array.from(
      { length: 35 },
      (_, i) =>
        '<i style="height:' +
        (4 +
          Math.round(Math.abs(Math.sin(i * 4.2) * Math.cos(i * 0.21)) * 21)) +
        'px"></i>',
    ).join("");
    content =
      '<div class="speech"><button data-do="audio:' +
      m.id +
      '" aria-label="播放语音"><b id="audio' +
      m.id +
      '">' +
      icon("play", 13) +
      '</b><span class="wave">' +
      waveform +
      "</span><span>" +
      (m.sample_info?.seconds
        ? esc(m.sample_info.seconds) + "″"
        : m.sample
          ? "4″"
          : "语音") +
      "</span></button><div>" +
      esc(m.text) +
      "</div></div>";
  } else
    content =
      '<div class="bubble">' +
      (m.kind === "file"
        ? "<small>" + icon("file", 15) + esc(m.name) + "</small>"
        : "") +
      esc(m.text) +
      "</div>";
  if (m.changes.some((t) => t.includes("重复")))
    sub += '<small class="orange">疑似重复，尚未计入</small>';
  return (
    '<article id="msg' +
    m.id +
    '">' +
    (m.sample ? chef : '<span class="avatar">' + icon("user", 22) + "</span>") +
    '<div class="body"><div class="who">' +
    title +
    "</div>" +
    content +
    sub +
    "</div></article>"
  );
}
function pane() {
  $("#stream").innerHTML =
    state.messages.map(messageHTML).join("") ||
    '<div class="empty">' +
      icon("chat", 36) +
      "<h3>等待第一条采购消息</h3><p>直接输入、拍照或上传语音</p>" +
      button("example", "试一条采购消息", "plus") +
      "</div>";
}
function rowHTML(r, i) {
  const sku = bySku(r.name),
    mismatch = sku && !r.sku && sku.unit !== r.unit,
    diff = r.prev && r.prev !== r.qty + r.unit;
  return (
    '<tr><td><button class="product" data-do="line:' +
    i +
    '" title="查看消息来源">' +
    art(sku?.art || "other") +
    "<span>" +
    esc(r.name) +
    "<small>" +
    esc(mismatch ? "档案按" + sku.unit : r.sku || sku?.sku || "人工录入") +
    '</small></span></button></td><td class="quantity">' +
    (diff ? "<s>" + esc(r.prev) + "</s>" : "") +
    esc(r.qty) +
    "</td><td>" +
    esc(r.unit) +
    "</td><td>" +
    (r.cancelled
      ? tag("已取消", "gray")
      : state.plan?.lines[i]?.amend
        ? tag("暂停待核", "amber")
        : mismatch
          ? tag("单位不同", "amber")
          : tag(
              diff ? "已修改" : sku ? "已匹配" : "已录入",
              diff ? "blue" : "green",
            )) +
    "</td><td>" +
    ic(
      state.confirmed ? "line:" + i : "edit:" + i,
      state.confirmed ? "回看原话" : "编辑" + esc(r.name),
      state.confirmed ? "arrowR" : "edit",
    ) +
    "</td></tr>"
  );
}
function issueHTML(p) {
  const isMulti = p.choices.length > 1 && p.reason.includes("多种匹配");
  const duplicate = p.mode === "duplicate";
  const delivery = p.mode === "delivery";
  const shortcut =
    isMulti &&
    p.qty &&
    p.unit &&
    p.mode === "set" &&
    p.choices.every((n) => bySku(n)?.unit === p.unit);
  const title = isMulti ? "“" + esc(p.raw) + "” 指的是哪一种？" : p.reason;
  return (
    '<div class="issue"><div class="issueTop"><strong>' +
    icon("alert", 18) +
    title +
    '</strong><button class="subtle" data-do="source:' +
    p.mid +
    '">原消息 ' +
    icon("arrowR", 13) +
    "</button></div>" +
    (isMulti ? "" : "<p>" + esc(p.raw) + "</p>") +
    '<div class="choices">' +
    (shortcut
      ? p.choices
          .map((name, i) =>
            button(
              "pick:" + p.id + ":" + i,
              esc(name) + (p.common?.includes(name) ? " · 常购" : ""),
            ),
          )
          .join("")
      : "") +
    (!duplicate && !delivery
      ? button(
          "review:" + p.id,
          shortcut ? "手动核对" : "处理疑问",
          shortcut ? "" : "edit",
          shortcut ? "bare" : "",
        )
      : "") +
    button(
      "skip:" + p.id,
      delivery
        ? "已核实，保留原订量"
        : duplicate
          ? "确认忽略重复消息"
          : "忽略此项",
      "",
      "bare",
    ) +
    (duplicate ? button("add", "手动补录", "plus", "bare") : "") +
    "</div></div>"
  );
}
function sheet() {
  const p = state.pending.length,
    n = state.rows.length,
    done = state.confirmed,
    frozen = state.plan?.lines.some((t) => t.amend);
  $("#draft").innerHTML =
    "<h2>" +
    icon("file", 21) +
    (done ? "订单明细 " : "订单草稿 ") +
    tag(
      done ? "已确认" : p ? "待复核" : "待确认",
      done ? "green" : p ? "amber" : "gray",
    ) +
    '</h2><button class="subtle" data-do="history">' +
    icon("history", 17) +
    ' 处理记录 <span class="version">V' +
    state.version +
    "</span></button>";
  $("#paper").innerHTML =
    '<div class="tablewrap"><table><thead><tr><th>匹配商品</th><th>数量</th><th>单位</th><th>识别状态</th><th></th></tr></thead><tbody>' +
    state.rows.map(rowHTML).join("") +
    "</tbody></table>" +
    (!done
      ? '<button class="subtle add" data-do="add">' +
        icon("plus", 17) +
        "添加商品</button>"
      : "") +
    "</div>" +
    (p
      ? '<div class="issues">' +
        state.pending.map(issueHTML).join("") +
        "</div>"
      : n
        ? '<p class="clear">' +
          icon("circle") +
          (frozen
            ? "相关行已暂停，请在仓库联动核对后出单。"
            : done
              ? state.rows.every((r) => r.cancelled)
                ? "本单商品已全部取消。"
                : "已人工确认，可以导出本版订单。"
              : "没有未处理的疑问，请核对商品及数量。") +
          "</p>"
        : '<div class="empty">' +
          icon("file", 36) +
          "<h3>还没有商品</h3><p>识别结果会出现在这里</p></div>");
  $("#footer").innerHTML =
    '<div class="summary">共 <b>' +
    n +
    "</b> 项商品" +
    (p ? "<span>·</span><strong>" + p + " 项待核对</strong>" : "") +
    '</div><div class="actions">' +
    (done
      ? (state.plan || state.external
          ? ""
          : button("reopen", "继续修改", "edit")) +
        (frozen ? "" : button("export", "导出 CSV", "download")) +
        button(
          "dispatch",
          state.plan ? "查看配送" : "安排配送",
          "truck",
          "primary",
        )
      : p
        ? button("next", "开始复核", "arrow", "secondary")
        : button("confirm", "确认订单", "check", "primary")) +
    "</div>";
}
function render(scroll = true) {
  localStorage.setItem("yrOrder", state.id);
  $("#context").innerHTML =
    '<div class="customer"><div class="building">' +
    icon("school", 22) +
    "</div><h1>" +
    esc(state.customer) +
    "</h1>" +
    (state.demo
      ? tag("演示订单", "gray")
      : state.external
        ? tag("阳光平台", "green")
        : state.wx_source
          ? tag("微信订单", "green")
          : "") +
    '</div><div class="meta"><span>' +
    oid(state.id) +
    '</span><a class="openTwin" href="/dispatch.html?tab=link&id=' +
    state.id +
    '" target="_blank" rel="noopener">' +
    icon("warehouse", 16) +
    "仓库联动</a><i></i><span>" +
    icon("circle", 15) +
    " 已保存 " +
    state.updated.slice(11, 16) +
    "</span>" +
    ic("full", "切换全屏", "fullscreen") +
    "</div>";
  $("#inbox").innerHTML =
    "<h2>" +
    icon("chat", 21) +
    '群消息 <span class="count">' +
    state.messages.length +
    '</span></h2><button class="local" data-do="trace"><i></i>识别过程 ' +
    icon("arrowR", 13) +
    "</button>";
  $("#entry").innerHTML =
    button("mic", "录音", "mic", "bare") +
    button("photo", "图片", "image", "bare") +
    button("upload", "导入", "upload", "bare") +
    '<span class="spacer"></span>' +
    ic("tips", "试一条刁钻的消息", "plus");
  $(".compose").hidden = state.confirmed;
  pane();
  sheet();
  if (state.plan) {
    const body = $("#paper"),
      entry = document.createElement("div");
    entry.className = "deskProgress";
    entry.innerHTML = state.plan.lines
      .map((t, i) => {
        const r = state.rows[i],
          unit = esc(r.unit);
        const status = r.cancelled
          ? "已取消"
          : t.amend
            ? t.amend.cancel
              ? "取消待核"
              : "改量待核"
            : "已签 " +
              t.signed +
              " / " +
              r.qty +
              unit +
              "　待发车 " +
              Number((r.qty - t.sent).toFixed(6)) +
              unit;
        return (
          '<a target="_blank" rel="noopener" href="/dispatch.html?tab=link&id=' +
          state.id +
          "&line=" +
          encodeURIComponent(t.line) +
          '"><b>' +
          esc(r.name) +
          "</b> " +
          status +
          icon("arrowR", 14) +
          "</a>"
        );
      })
      .join("");
    body.append(entry);
  }
  if (scroll) $("#stream").scrollTop = $("#stream").scrollHeight;
}
function halt() {
  if (playing) {
    playing.pause();
    playing.onended();
    playing = null;
  }
}
async function select(id) {
  working("正在打开订单…");
  try {
    const data = await api("order?id=" + (id || 0));
    close();
    halt();
    state = data;
    $("#input").value = "";
    render();
    $("#paper").scrollTop = 0;
  } finally {
    working();
  }
}
function findIssue(id) {
  return state.pending.find((p) => p.id == id);
}
function focusIssue() {
  const card = $(".issue");
  if (card) {
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    card.classList.remove("attention");
    requestAnimationFrame(() => card.classList.add("attention"));
  }
}
async function update(payload, note = "", endpoint = "action") {
  if (busy) return;
  working("正在更新订单…");
  try {
    let prev = state.id;
    const next = await api(endpoint, {
      ...payload,
      id: state.id,
      version: state.version,
    });
    close();
    halt();
    state = next;
    if (prev !== state.id || payload.action === "message")
      $("#input").value = "";
    render();
    if (note) toast(note);
    if (state.pending.length) focusIssue();
    else $("#paper").scrollTop = 0;
  } finally {
    working();
  }
}
async function upload(f, transcript = "") {
  if (!f || busy || state.confirmed) return;
  if (f.size > 15 * 1024 * 1024) throw Error("单个文件不能超过 15 MB");
  const speech = /audio|video/.test(f.type);
  working(
    speech
      ? "本机 Whisper 正在转写语音…"
      : f.type.startsWith("image")
        ? "本机正在识别采购单…"
        : "正在读取消息…",
  );
  try {
    const next = await api(
      "upload?" +
        new URLSearchParams({
          id: state.id,
          version: state.version,
          name: f.name,
        }),
      f,
      transcript ? { "X-Transcript": encodeURIComponent(transcript) } : {},
    );
    state = next;
    halt();
    close();
    render();
    focusIssue();
    toast(state.messages.at(-1).changes.slice(0, 2).join("  ·  "));
  } catch (err) {
    if (
      transcript ||
      !/\.(jpg|jpeg|png|webp|heic|wav|webm|mp3|m4a|aac|caf|flac|aiff|mp4|ogg)$/i.test(
        f.name,
      ) ||
      /回执|请刷新/.test(err.message)
    )
      throw err;
    const url = URL.createObjectURL(f);
    dialog(
      "人工抄录原件",
      "<p>" +
        esc(err.message) +
        '</p><div class="source">' +
        (speech
          ? '<audio controls src="' + url + '"></audio>'
          : '<img src="' + url + '" alt="待抄录原件">') +
        '</div><form id="transcribe"><label>按原件填写，保留本次附件<textarea required name="text" rows="3" maxlength="2000"></textarea></label><div class="modalActions"><button type="button" class="btn" data-do="play">离线样例</button><button class="btn primary" type="submit">按抄录内容识别</button></div></form>',
    );
    $("#dialog").addEventListener("close", () => URL.revokeObjectURL(url), {
      once: true,
    });
    $("#transcribe").onsubmit = (e) => {
      e.preventDefault();
      const value = e.target.elements.text.value.trim();
      if (value) upload(f, value).catch(fail);
    };
  } finally {
    working();
  }
}
async function mic() {
  if (recording) {
    recording.stop();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
    throw Error("浏览器不支持录音，可导入音频文件");
  const stream = await navigator.mediaDevices
    .getUserMedia({ audio: true })
    .catch(() => {
      throw Error("未获得麦克风权限，可在浏览器中允许或上传音频");
    });
  const chunks = [];
  let rec;
  try {
    rec = new MediaRecorder(stream);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
  const start = Date.now();
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  rec.onstop = () => {
    clearInterval(recordTimer);
    stream.getTracks().forEach((t) => t.stop());
    recording = null;
    const mp4 = rec.mimeType.includes("mp4");
    render(false);
    upload(
      new File(chunks, "录音." + (mp4 ? "m4a" : "webm"), {
        type: rec.mimeType,
      }),
    ).catch(fail);
  };
  rec.start();
  recording = rec;
  function tick() {
    let t = Math.floor((Date.now() - start) / 1000);
    $("#entry").innerHTML =
      button("mic", "结束录音并识别 · " + t + "s", "wave", "record") +
      "<small> 最长 90 秒</small>";
    if (t >= 89 && rec.state === "recording") rec.stop();
  }
  tick();
  recordTimer = setInterval(tick, 500);
}
function source(ids, title = "原始消息") {
  const ms = state.messages.filter((m) => ids.includes(m.id));
  dialog(
    title,
    ms
      .map(
        (m) =>
          '<div class="source"><small>' +
          esc(who(m)) +
          " · " +
          esc(m.time) +
          (m.sample_info
            ? " · " + esc(m.sample_info.source)
            : m.sample
              ? " · 示例已预识别"
              : m.manual
                ? " · 人工抄录"
                : "") +
          "</small>" +
          (m.kind === "image"
            ? '<img src="' + esc(m.url) + '" alt="原始订单">'
            : m.kind === "voice"
              ? '<audio controls src="' + esc(m.url) + '"></audio>'
              : m.kind === "file" && m.url
                ? '<a download href="' + esc(m.url) + '">下载原文件</a>'
                : "") +
          "<p>" +
          esc(m.text) +
          '</p><div class="events">' +
          m.changes.map((c) => "<div>" + esc(c) + "</div>").join("") +
          "</div></div>",
      )
      .join("") || "<p>该行由人工添加。</p>",
  );
}
function editor(p, r) {
  activePid = p?.id;
  const selectOp = p?.mode || (r ? "replace" : "set");
  const old = p?.target || r?.name || "";
  const name = r?.name || (p?.choices.length === 1 ? p.choices[0] : "");
  const options = (opts, k) =>
    opts
      .map(
        ([a, b]) =>
          '<option value="' +
          esc(a) +
          '" ' +
          (k === a ? "selected" : "") +
          ">" +
          esc(b) +
          "</option>",
      )
      .join("");
  const op = [
    ["set", "填写最终数量"],
    ["add", "追加到已有数量"],
    ["replace", "修改或替换原商品"],
    ["remove", "取消原商品"],
  ];
  const field = (label, el) => "<label>" + label + el + "</label>";
  const form =
    (p
      ? "<blockquote>" +
        esc(p.raw) +
        "</blockquote>" +
        (p.choices.length > 1
          ? '<div class="choices pickers">' +
            p.choices.map((n) => button("fillname", esc(n))).join("") +
            "</div>"
          : "")
      : "") +
    field(
      "处理方式",
      '<select name="mode">' + options(op, selectOp) + "</select>",
    ) +
    field(
      "原商品",
      '<select name="target">' +
        options(
          [
            ["", "请选择"],
            ...state.rows.map((r) => [r.name, r.name + " · " + r.qty + r.unit]),
          ],
          old,
        ) +
        "</select>",
    ) +
    '<div id="goods">' +
    field(
      "商品名称",
      '<input name="product" maxlength="50" list="skus" placeholder="选择商品或手动补录" value="' +
        esc(name) +
        '"><datalist id="skus">' +
        catalog
          .map(
            (c) => '<option value="' + esc(c.name) + '">' + c.sku + "</option>",
          )
          .join("") +
        "</datalist>",
    ) +
    '<div class="fields">' +
    field(
      "数量",
      '<input type="number" step="any" min="0.000001" max="10000000" name="qty" value="' +
        esc(r?.qty ?? p?.qty ?? "") +
        '">',
    ) +
    field(
      "单位",
      '<input maxlength="12" name="unit" value="' +
        esc(r?.unit || p?.unit || "") +
        '" placeholder="斤 / 包 / 板">',
    ) +
    '</div><p id="preview"></p></div>' +
    '<div class="modalActions">' +
    (r
      ? button(
          "remove:" + state.rows.indexOf(r),
          "移除",
          "trash",
          "bare danger",
        )
      : "") +
    '<span class="spacer"></span>' +
    button("close", "取消") +
    '<button type="submit" class="btn primary">确认修改</button></div>';
  dialog(
    p ? p.reason : r ? "编辑商品" : "添加商品",
    '<form id="editForm">' + form + "</form>",
  );
  const f = $("#editForm"),
    e = f.elements;
  function refresh() {
    e.target.parentElement.hidden = !["replace", "remove"].includes(
      e.mode.value,
    );
    $("#goods").hidden = e.mode.value === "remove";
    const exists = state.rows.find((v) => v.name === e.product.value.trim());
    $("#preview").textContent =
      exists && e.mode.value === "set"
        ? "已有 " + exists.qty + exists.unit + "，保存会覆盖这一行。"
        : bySku(e.product.value)?.sku || "商品库未收录的品名将标为人工录入。";
  }
  f.oninput = (ev) => {
    if (ev.target === e.product && bySku(e.product.value) && !e.unit.value)
      e.unit.value = bySku(e.product.value).unit;
    refresh();
  };
  refresh();
  f.onsubmit = (ev) => {
    ev.preventDefault();
    update(
      {
        action: p ? "review" : "edit",
        pid: activePid,
        name: e.product.value,
        qty: e.qty.value,
        unit: e.unit.value,
        mode: e.mode.value,
        target: e.target.value,
        overwrite: true,
      },
      "已更新草稿",
    ).catch(fail);
  };
}
function fail(e) {
  if ($("#dialog").open) {
    let alert = $("#formError");
    if (!alert) {
      alert = document.createElement("p");
      alert.id = "formError";
      alert.setAttribute("role", "alert");
      $(".modalBody").append(alert);
    }
    alert.textContent = e.message || "处理失败，请重试";
    alert.scrollIntoView({ block: "nearest" });
  } else toast(e.message || "处理失败，请重试");
}
function choice(title, description, call, label = "确认") {
  dialog(
    title,
    "<p>" +
      esc(description) +
      '</p><div class="modalActions">' +
      button("close", "取消") +
      '<button class="btn primary" id="go">' +
      esc(label) +
      "</button></div>",
  );
  $("#go").onclick = () => Promise.resolve(call()).catch(fail);
}
async function action(key, el) {
  let [a, id, j] = key.split(":"),
    i = Number(id),
    r = state.rows[i],
    p = findIssue(i);
  if (busy && a !== "close") return;
  if (recording && a !== "mic") throw Error("请先结束录音");
  if (a.startsWith("wx-")) return wxDesk.dispatch(a, id).catch(wxDesk.error);
  switch (a) {
    case "close":
      return close();
    case "school":
      location.href = "/dispatch.html?tab=school";
      break;
    case "queue":
      location.href = "/dispatch.html";
      break;
    case "desk":
      return close();
    case "full":
      return document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen();
    case "newDemo":
      return update({ demo: true }, "已创建独立演示订单", "create");
    case "create":
      dialog(
        "新建接单",
        '<form id="create"><label>客户或群名称<input name="customer" placeholder="例如 永联中学食堂" required maxlength="50"></label><p>每张订单仅对应一个客户。当前订单保存在历史订单中。</p><div class="modalActions"><button type="submit" class="btn primary">开始接单</button></div></form>',
      );
      $("#create input").focus();
      $("#create").onsubmit = (e) => {
        e.preventDefault();
        update(
          { customer: e.target.elements.customer.value },
          "已新建订单",
          "create",
        ).catch(fail);
      };
      break;
    case "send": {
      const text = $("#input").value.trim();
      if (!text) throw Error("请先输入采购消息");
      return update({ action: "message", text });
    }
    case "photo":
    case "upload":
      $("#file").accept =
        a === "photo"
          ? "image/*"
          : ".txt,.csv,.log,image/*,audio/*,.webm,.mp4,.m4a";
      $("#file").click();
      break;
    case "mic":
      return mic();
    case "source":
      return source([i]);
    case "line":
      return source(r.source_ids, r.name + " · 消息来源");
    case "audio": {
      const audio = state.messages.find((m) => m.id === i);
      const same = playing?.dataset.mid == i;
      halt();
      if (same) return;
      const sound = (playing = new Audio(audio.url));
      sound.dataset.mid = i;
      const b = $("#audio" + i);
      b.innerHTML = icon("pause", 15);
      sound.onended = () => {
        b.innerHTML = icon("play", 13);
        playing = null;
      };
      sound.onerror = () => {
        sound.onended();
        toast("播放失败，请检查原音频格式");
      };
      return sound.play();
    }
    case "fillname": {
      const f = $("#editForm");
      f.elements.product.value = el.textContent;
      f.elements.product.dispatchEvent(new Event("input", { bubbles: true }));
      break;
    }
    case "next": {
      const item = state.pending[0];
      if (item.mode === "delivery")
        return choice(
          "核对首批要求",
          item.raw + "。保留原订量，核实后可单独录入商品和首批数量。",
          () => update({ action: "skip", pid: item.id }),
          "保留原订量",
        );
      if (item.mode === "duplicate")
        return choice(
          "重复消息核对",
          item.raw + "。忽略后不会再次计入草稿。",
          () => update({ action: "skip", pid: item.id }),
          "确认忽略",
        );
      return editor(item);
    }
    case "add":
      editor();
      break;
    case "edit":
      editor(null, r);
      break;
    case "review":
      editor(p);
      break;
    case "pick": {
      let n = p.choices[+j];
      if (state.rows.some((r) => r.name === n))
        return editor({ ...p, choices: [n] });
      return update(
        {
          action: "review",
          pid: i,
          mode: "set",
          name: n,
          qty: p.qty,
          unit: p.unit,
        },
        "已确认 " + n + " " + p.qty + p.unit,
      );
    }
    case "skip":
      return update({ action: "skip", pid: i }, "已忽略，处理记录中可查看");
    case "remove":
      return update(
        { action: "edit", mode: "remove", target: r.name },
        "已移除 " + r.name,
      );
    case "confirm": {
      const warnings = state.rows
        .filter((r) => bySku(r.name) && !r.sku && bySku(r.name).unit !== r.unit)
        .map((r) => r.name + "按" + r.unit + "，档案按" + bySku(r.name).unit);
      if (warnings.length)
        return choice(
          "请核对单位差异",
          warnings.join("、") +
            "。按原单位登记将不占用档案库存。可返回修正，或确认后进入配送核对换算。",
          () =>
            update(
              { action: "confirm", accept_units: true },
              "已保留原单位，请核对内部商品",
            ),
          "确认按原单位登记",
        );
      return choice(
        "确认这张订单？",
        state.customer +
          " · 共 " +
          state.rows.length +
          " 项商品。请核对品名、数量和单位。确认后可下载 CSV，不会向外部系统发单。",
        () => update({ action: "confirm" }, "订单已确认，可下载 CSV"),
        "确认订单",
      );
    }
    case "dispatch":
      location.href = "/dispatch.html?id=" + state.id;
      break;
    case "export":
      if (state.plan?.lines.some((t) => t.amend))
        throw Error("存在改量暂停行，请先进入配送复核。");
      location.href = "/api/export?id=" + state.id + "&v=" + state.version;
      break;
    case "reopen":
      return update({ action: "reopen" });
    case "history": {
      let h = await api("history?id=" + state.id);
      dialog(
        "处理记录",
        (!state.confirmed && state.version > 1
          ? button("undo", "撤销上一次操作", "undo")
          : "") +
          '<div class="history">' +
          h
            .map(
              ([v, t, event, list]) =>
                '<button data-do="version:' +
                v +
                '"><strong>V' +
                v +
                "　" +
                esc(event) +
                "</strong><time>" +
                t.slice(5) +
                "</time><div>" +
                list.map(esc).join("<br>") +
                "</div></button>",
            )
            .join("") +
          "</div>",
      );
      break;
    }
    case "version": {
      const old = await api("order?id=" + state.id + "&v=" + i);
      dialog(
        "V" + i + " · " + old.updated,
        button("history", "返回记录", "history") +
          '<div class="source"><p>' +
          old.rows
            .map((v) => esc(v.name) + "　" + v.qty + esc(v.unit))
            .join("<br>") +
          "</p>" +
          old.pending
            .map(
              (v) =>
                '<p class="orange">' +
                esc(v.raw) +
                " · " +
                esc(v.reason) +
                "</p>",
            )
            .join("") +
          old.messages
            .map(
              (m) =>
                '<div class="source"><small>' +
                esc(m.time) +
                " · " +
                esc(who(m)) +
                "</small><p>" +
                esc(m.text) +
                "</p>" +
                (m.kind === "image"
                  ? '<img alt="原件" src="' + esc(m.url) + '">'
                  : m.kind === "voice"
                    ? '<audio controls src="' + esc(m.url) + '"></audio>'
                    : "") +
                "</div>",
            )
            .join("") +
          "</div>" +
          (old.confirmed && !old.plan?.lines.some((t) => t.amend)
            ? '<a class="btn primary" href="/api/export?id=' +
              state.id +
              "&v=" +
              i +
              '">下载当时的订单</a>'
            : ""),
      );
      break;
    }
    case "undo":
      return update({ action: "undo" }, "已恢复上个版本");
    case "orders": {
      orders = await api("list");
      dialog(
        "历史订单",
        '<div class="history">' +
          orders
            .map(
              ([id, c, d, done, n, p, t, v]) =>
                '<button data-do="open:' +
                id +
                '"><strong>' +
                esc(c) +
                (d ? " · 演示" : "") +
                "</strong><time>" +
                t.slice(5) +
                "</time><div>" +
                oid(id) +
                "　V" +
                v +
                "　" +
                n +
                " 项商品　" +
                (done ? "已确认" : p ? p + " 项待核对" : "草稿") +
                "</div></button>",
            )
            .join("") +
          "</div>",
      );
      break;
    }
    case "open":
      return select(i);
    case "products": {
      dialog(
        "接单词库 · " + catalog.length + " 个示例商品",
        '<p><a href="/dispatch.html?tab=goods">管理内部商品档案与可用库存</a></p><input id="search"  placeholder="搜索名称、别名或商品编码"><div id="products"></div>',
        true,
      );
      function show() {
        let kw = $("#search").value.toLowerCase().trim();
        $("#products").innerHTML =
          catalog
            .filter((s) =>
              [s.name, s.sku, ...s.aliases]
                .join(" ")
                .toLowerCase()
                .includes(kw),
            )
            .map(
              (s) =>
                '<div class="product">' +
                art(s.art) +
                "<span>" +
                s.name +
                " / " +
                s.unit +
                "<small>" +
                s.sku +
                "　" +
                s.aliases.join(" ") +
                "</small></span></div>",
            )
            .join("") || "<p>没有找到匹配商品</p>";
      }
      $("#search").oninput = show;
      show();
      break;
    }
    case "example":
      $("#input").value = "西红柿20斤，鸡蛋2板";
      $("#input").focus();
      break;
    case "tips":
      dialog(
        "试着给接单员出题",
        '<p>点击示例放入输入框，再按识别。</p><div class="history">' +
          [
            "西红柿20斤，鸡蛋2板",
            "番茄少送八斤，鸡蛋照旧",
            "番茄改到八斤",
            "细面 20 斤，鸡蛋 3 板",
            "西红柿改成十五斤",
            "另外加五斤土豆",
            "手擀面 2 包",
            "刚才那个不要了，换成另外一种",
            "面条 2 包，明早一起送",
          ]
            .map((t) => '<button data-do="prompt">' + t + "</button>")
            .join("") +
          "</div>",
      );
      break;
    case "prompt":
      close();
      $("#input").value = el.textContent;
      $("#input").focus();
      break;
    case "play":
      return choice(
        "回放一笔食堂采购单",
        "另开一张演示单，依次回放采购单照片、语音改单和面条歧义。使用本地预识别的样例文本。现有订单保留在历史中。",
        replay,
        "开始回放",
      );
    case "trace": {
      const traces = await api("trace?id=" + state.id + "&v=" + state.version);
      dialog(
        "识别过程 · V" + state.version,
        "<p>图片交给本机 Vision，语音用 Whisper 转写。下面展示订单规则怎样拆分消息、匹配商品、提取数量。点击一条原话查看候选项。</p>" +
          (traces.length
            ? traces
                .map((t) => {
                  const m = state.messages.find((x) => x.id === t.mid);
                  const kind = {
                    voice: "语音转写",
                    image: "图片识别",
                    file: "导入记录",
                    text: "群聊文字",
                  }[m.kind];
                  return (
                    '<div class="trace"><h3>' +
                    icon(
                      m.kind === "voice"
                        ? "mic"
                        : m.kind === "image"
                          ? "image"
                          : "chat",
                    ) +
                    " 消息 " +
                    t.mid +
                    " · " +
                    kind +
                    (m.sample_info
                      ? "<small>" + esc(m.sample_info.source) + "</small>"
                      : m.sample
                        ? "<small>样例转写已缓存</small>"
                        : "") +
                    "</h3>" +
                    t.segments
                      .map(
                        (seg) =>
                          "<details open><summary>" +
                          esc(seg.raw) +
                          "</summary>" +
                          seg.names
                            .map(
                              (n) =>
                                "<p>" +
                                esc(n.term) +
                                " → " +
                                esc(n.choices.join(" / ")) +
                                "</p>",
                            )
                            .join("") +
                          "<small>" +
                          esc(
                            [...seg.amounts, ...seg.markers].join(" · ") ||
                              "无明确数量或指令",
                          ) +
                          "</small></details>",
                      )
                      .join("") +
                    '<div class="events">' +
                    m.changes.map(esc).join("<br>") +
                    "</div></div>"
                  );
                })
                .join("")
            : "<p>收到消息后可以在这里查看匹配过程。</p>"),
        true,
      );
      break;
    }
    case "help":
      return dialog(
        "接单说明",
        '<h3>一张草稿对应一个客户</h3><p>新建接单后粘贴群聊、上传照片或录音。支持 TXT、CSV、常用图片和 90 秒内的音频，单个文件限 15 MB。可拖放一个文件，或直接粘贴截图。</p><h3>逐行核对原消息</h3><p>点击商品查看原话。明确说“改成”会更新数量，“再加”会累加。模糊商品和相似重复订单先交给人判断。无法拆分的多项内容可逐行手动添加，再忽略原疑问。</p><h3>只在这台电脑上处理</h3><p>演示单使用预识别结果，新上传调用本机识别。订单、附件和历史保存在本地 SQLite。决赛版点「微信演练」读取虚构群聊，可切换样例标注或本机识别。日常版点「微信接单」选择会话，预览后勾选导入。只在本机保存，不发消息、不写入 ERP。</p><a href="/list.png" download>下载测试采购单</a>　<a href="/change.wav" download>下载测试语音</a>',
      );
  }
}
async function replay() {
  close();
  halt();
  working("准备案例…");
  try {
    const order = await api("create", { demo: true });
    $("#input").value = "";
    for (let v = 1; v <= 4; v++) {
      state = await api("order?id=" + order.id + "&v=" + v);
      render();
      working(
        [
          "",
          "等待消息…",
          "识别照片，匹配商品…",
          "对照原单，更新数量…",
          "面条有多个品规，等待确认…",
        ][v],
      );
      if (v === 3) actionAudio(state.messages[1].url);
      await new Promise((r) => setTimeout(r, [0, 550, 1650, 3800, 1100][v]));
    }
    focusIssue();
  } finally {
    working();
  }
}
function actionAudio(url) {
  const a = new Audio(url);
  a.play().catch(noop);
}
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-do]");
  if (b) {
    ev.preventDefault();
    action(b.dataset.do, b).catch(fail);
  }
});
$("#input").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    action("send").catch(fail);
  }
};
$("#file").onchange = (e) => {
  upload(e.target.files[0]).catch(fail);
  e.target.value = "";
};
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  if (!$("#dialog").open && !recording)
    upload(e.dataTransfer.files[0]).catch(fail);
});
document.addEventListener("paste", (e) => {
  if (!$("#dialog").open && !recording && e.clipboardData.files.length) {
    e.preventDefault();
    upload(e.clipboardData.files[0]).catch(fail);
  }
});
$("#dialog").onclick = (e) => {
  if (e.target === $("#dialog")) close();
};
$("#nav").innerHTML = [
  ["desk", "接单台", "desk"],
  ["school", "阳光订单", "school"],
  ["queue", "调货配送", "truck"],
  ["orders", "历史订单", "history"],
  ["products", "商品库", "box"],
]
  .map(([a, t, i]) => button(a, t, i, "nav"))
  .join("");
$("#help").innerHTML = icon("help", 21);
$("#play").innerHTML = icon("play", 14) + "离线样例";
$("#new").innerHTML = icon("plus", 18) + "新建接单";
$("#send").innerHTML = icon("send", 16) + "识别";
async function init() {
  await environment;
  catalog = await api("products");
  const openHistory = location.hash === "#history";
  const last =
    new URLSearchParams(location.search).get("id") ||
    localStorage.getItem("yrOrder");
  if (location.search) history.replaceState(null, "", "/");
  try {
    await select(last);
  } catch {
    await select(0);
  }
  if (openHistory) {
    history.replaceState(null, "", "/");
    await action("orders");
  }
}
// A warehouse write may complete in another tab while this order is open.
// Leave every open form, unsent message and media session entirely alone.
let following = false;
async function followWarehouse() {
  const initial = state;
  const quiet = () =>
    initial === state &&
    !busy &&
    !recording &&
    !playing &&
    !document.hidden &&
    !$("#dialog").open &&
    !$("#input").value;
  if (following || !initial?.id || !quiet()) return;
  following = true;
  try {
    const info = await api("link/watch?id=" + initial.id);
    if (!quiet() || info.version === initial.version) return;
    const fresh = await api("order?id=" + initial.id);
    if (!quiet() || fresh.version <= initial.version) return;
    state = fresh;
    render(fresh.messages.length !== initial.messages.length);
    working();
    toast(oid(fresh.id) + " 已同步至 V" + fresh.version);
  } catch {
    // Retain the last visible order. Writes have their own version check.
  } finally {
    following = false;
  }
}
window.addEventListener("focus", followWarehouse);
setInterval(followWarehouse, 3500);
init().catch(fail);
