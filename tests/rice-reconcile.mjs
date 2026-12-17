// Files are already decoded by the caller. All source locations are 1-based.
const columns = {
  orderId: ["订单号", "订单编号", "订单号码", "orderId", "orderNo"],
  id: ["行号", "订单行号", "行编号", "lineId", "lineNo"],
  sku: ["商品编码", "商品编号", "物料编码", "SKU", "商品代码", "productCode"],
  name: ["品名", "商品名称", "物料名称", "产品名称", "name", "productName"],
  spec: ["规格", "规格型号", "包装规格", "spec", "specification"],
  unit: ["单位", "计量单位", "unit"],
  quantity: ["数量", "订单数量", "订购数量", "quantity", "qty"],
  due: ["交期", "交货期", "交货日期", "交付日期", "送达日期", "due", "dueDate"],
  version: ["版本", "版本号", "订单版本", "version"],
  ticket: ["备货单号", "备货单编号", "拣货单号", "ticket", "ticketNo"],
  picked: [
    "已拣数量",
    "已拣货数量",
    "实拣数量",
    "picked",
    "pickedQty",
    "staged",
  ],
};
const headerKey = (value) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
const headerFields = new Map(
  Object.entries(columns).flatMap(([field, names]) =>
    names.map((name) => [headerKey(name), field]),
  ),
);
const blank = (value) =>
  value == null || (typeof value === "string" && !value.trim());

function cellText(value) {
  if (typeof value === "string") return value.trim();
  if (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value))
  )
    return String(value);
  return "";
}

// Normalize decimal notation before converting to the public Number representation.
// Integer arithmetic at a common decimal scale avoids drift in totals and differences.
function parts(value) {
  const [mantissa, exponent = "0"] = String(value).toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^\+?0*/, "");
  const significant = digits.replace(/0+$/, "");
  return {
    coefficient: BigInt(significant || 0),
    power: significant
      ? Number(exponent) - fraction.length + digits.length - significant.length
      : 0,
  };
}

function quantityOf(value, allowZero) {
  const token = cellText(value);
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(token)) return null;
  const n = Number(token);
  if (
    !Number.isFinite(n) ||
    (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
    (!allowZero && n === 0)
  )
    return null;
  const raw = parts(token);
  const normalized = parts(n);
  return raw.coefficient === normalized.coefficient &&
    raw.power === normalized.power
    ? n
    : null;
}

function decimalTotal(values, subtract = false) {
  const terms = values.map(parts);
  const power = terms.reduce((min, term) => Math.min(min, term.power), 0);
  const total = terms.reduce((sum, term, i) => {
    const scaled = term.coefficient * 10n ** BigInt(term.power - power);
    return subtract && i === 1 ? sum - scaled : sum + scaled;
  }, 0n);
  return quantityOf(total + "e" + power, true);
}

function formatDate(date) {
  if (!Number.isFinite(date.valueOf())) return null;
  return date
    .toISOString()
    .replace(/T00:00:00\.000Z$/, "")
    .replace(/\.000Z$/, "Z");
}

function dueOf(value) {
  if (blank(value)) return "";
  if (value instanceof Date) return formatDate(value);
  if (typeof value === "number") {
    // Excel 1900 date system includes the fictitious 1900-02-29 at serial 60.
    if (!(value >= 1 && value < 2958466) || Math.floor(value) === 60)
      return null;
    const days = value - (value < 60 ? 25568 : 25569);
    return formatDate(new Date(Math.round(days * 86400000)));
  }
  const token = cellText(value);
  const match =
    /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.exec(
      token,
    );
  if (!match) return null;
  const [
    ,
    year,
    month,
    day,
    hour = "00",
    minute = "00",
    second = "00",
    fraction = "",
    zone = "Z",
  ] = match;
  const ymd = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
  const midnight = new Date(ymd + "T00:00:00Z");
  if (
    formatDate(midnight) !== ymd ||
    +hour > 23 ||
    +minute > 59 ||
    +second > 59
  )
    return null;
  return formatDate(
    new Date(ymd + "T" + hour + ":" + minute + ":" + second + fraction + zone),
  );
}

function readSheet(file, label, isPrep = false) {
  const groups = new Map();
  const orders = new Set();
  const versions = new Set();
  const issues = [];
  const indexes = new Map();
  const sheet = { groups, orders, versions, issues, indexes };
  if (
    !file ||
    !cellText(file.name) ||
    !Array.isArray(file.rows) ||
    !Array.isArray(file.rows[0])
  ) {
    issues.push(label + "缺少文件、文件名或表头");
    return sheet;
  }

  const title = label + "（" + file.name + "）";
  const header = file.rows[0];
  header.forEach((value, index) => {
    const field = headerFields.get(headerKey(value));
    if (!field) return;
    if (indexes.has(field))
      issues.push(title + "表头重复：" + columns[field][0]);
    indexes.set(field, index);
  });
  const required = [
    "orderId",
    "id",
    "name",
    "unit",
    ...(isPrep ? ["ticket", "picked"] : ["quantity"]),
  ];
  for (const field of required) {
    if (!indexes.has(field))
      issues.push(title + "缺少列：" + columns[field][0]);
  }
  if (issues.length) return sheet;

  const optional = isPrep ? ["sku", "spec"] : ["sku", "spec", "due"];
  const populated = new Set();
  const noVersion = [];
  for (let i = 1; i < file.rows.length; i++) {
    const row = file.rows[i];
    const source = file.name + " 第" + (i + 1) + "行";
    if (!Array.isArray(row)) {
      issues.push(source + "：无法读取数据行");
      continue;
    }
    if (row.every(blank)) continue;
    const cell = (field) => row[indexes.get(field)];
    const orderId = cellText(cell("orderId"));
    const id = cellText(cell("id"));
    if (orderId) orders.add(orderId);
    else issues.push(source + "：缺少有效订单号");
    const version = cellText(cell("version"));
    if (version) versions.add(version);
    else if (!blank(cell("version"))) issues.push(source + "：版本无效");
    else noVersion.push(source);
    if (!id) {
      issues.push(source + "：缺少有效行号");
      continue;
    }
    const record = { source, issues: [] };
    const problem = (message) => record.issues.push(source + "：" + message);
    if (row.slice(header.length).some((v) => !blank(v)))
      problem("数据超出表头列数");
    for (const field of [
      "name",
      "unit",
      ...optional,
      ...(isPrep ? ["ticket"] : []),
    ]) {
      const raw = cell(field);
      record[field] = (field === "due" ? dueOf(raw) : cellText(raw)) ?? "";
      if (!blank(raw)) populated.add(field);
      if (!record[field] && (!blank(raw) || required.includes(field)))
        problem(columns[field][0] + "无效或缺失");
    }
    const amount = isPrep ? "picked" : "quantity";
    record.quantity = quantityOf(cell(amount), isPrep);
    if (record.quantity === null)
      problem(
        columns[amount][0] + (isPrep ? "须为有效非负数" : "须为有效正数"),
      );
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(record);
  }

  for (const records of groups.values()) {
    for (const record of records) {
      for (const field of optional) {
        if (populated.has(field) && record[field] === "") {
          record.issues.push(
            record.source + "：" + columns[field][0] + "缺失，未核实",
          );
        }
      }
    }
  }
  if (!isPrep && !groups.size) issues.push(title + "没有可确认的订单行");
  if (orders.size > 1) issues.push(title + "包含多个订单号");
  if (versions.size > 1) issues.push(title + "包含多个版本");
  if (versions.size && noVersion.length)
    issues.push(title + "版本不完整：" + noVersion.join("、"));
  return sheet;
}

function itemFor(records, issues) {
  if (!records) return null;
  if (records.length > 1) {
    issues.push("订单行号重复：" + records.map((r) => r.source).join("、"));
    return null;
  }
  const { issues: errors, ...item } = records[0];
  issues.push(...errors);
  return item.quantity === null ? null : item;
}

function compare(before, after, issues) {
  if (!before) return ["新增"];
  if (!after) return ["删除"];
  for (const field of ["sku", "spec", "due"]) {
    if (Boolean(before[field]) !== Boolean(after[field])) {
      issues.push(
        before.source +
          " / " +
          after.source +
          "：" +
          columns[field][0] +
          "信息不全，未核实",
      );
    }
  }
  if (issues.length) return [];
  const changes = [];
  if (["name", "sku", "spec", "unit"].some((key) => before[key] !== after[key]))
    changes.push("换品");
  if (before.quantity !== after.quantity) changes.push("数量变更");
  if (before.due !== after.due) changes.push("交期变更");
  return changes;
}

function readPicks(records, before, indexes, issues) {
  const tickets = new Map();
  const picks = [];
  for (const r of records) {
    issues.push(...r.issues);
    if (r.ticket) {
      if (tickets.has(r.ticket))
        issues.push(
          tickets.get(r.ticket) +
            " / " +
            r.source +
            "：备货单号重复 " +
            r.ticket,
        );
      else tickets.set(r.ticket, r.source);
    }
    if (r.ticket && r.quantity !== null)
      picks.push({ ticket: r.ticket, quantity: r.quantity, source: r.source });
    if (before) {
      for (const field of ["name", "unit", "sku", "spec"]) {
        if (indexes.has(field) && r[field] !== before[field]) {
          issues.push(
            r.source +
              "：" +
              columns[field][0] +
              "与原订单不匹配（" +
              before.source +
              "）",
          );
        }
      }
    }
  }
  return picks;
}

// blocked at the top level means the import itself is unverified. For a valid
// import, inspect line.blocked for isolated errors. NaN staged means unknown.
// keep/toReturn/toPick are always zero when the line cannot be executed.
export function reconcileFiles({ before, after, prep } = {}) {
  const original = readSheet(before, "原订单");
  const amended = readSheet(after, "新订单");
  const inventory = readSheet(prep, "备货记录", true);
  const orderIds = new Set([...original.orders, ...amended.orders]);
  const orderId = orderIds.size === 1 ? [...orderIds][0] : "";
  const orderIssues = [...original.issues, ...amended.issues];
  if (orderIds.size > 1) orderIssues.push("原订单与新订单无法确认同一订单号");
  const [priorVersion] = original.versions;
  if (
    original.indexes.has("version") &&
    amended.indexes.has("version") &&
    Boolean(original.versions.size) !== Boolean(amended.versions.size)
  ) {
    orderIssues.push("两份订单均有版本列，仅一份填写了版本，未核实");
  }
  const [nextVersion] = amended.versions;
  const sequence = (version) => /^(?:v)?(\d+)$/i.exec(version || "")?.[1];
  const oldSeq = sequence(priorVersion),
    newSeq = sequence(nextVersion);
  if (
    priorVersion &&
    (amended.versions.has(priorVersion) ||
      (oldSeq && newSeq && BigInt(oldSeq) === BigInt(newSeq)))
  ) {
    orderIssues.push("原订单与新订单版本相同");
  } else if (oldSeq && newSeq && BigInt(oldSeq) > BigInt(newSeq)) {
    orderIssues.push("新版版本号早于原版，请核对两份文件的位置");
  } else if (
    !priorVersion &&
    !nextVersion &&
    before?.name &&
    before.name === after?.name &&
    JSON.stringify(before.rows) === JSON.stringify(after.rows)
  ) {
    orderIssues.push("两栏为同名、同内容文件，缺少可区分的版本");
  }

  const issues = [...orderIssues, ...inventory.issues];
  if ([...inventory.orders].some((id) => id !== orderId))
    issues.push("备货记录与订单号不匹配");
  if (
    priorVersion &&
    inventory.versions.size &&
    !inventory.versions.has(priorVersion)
  )
    issues.push("备货版本与原订单不匹配");
  for (const [id, records] of inventory.groups) {
    if (!original.groups.has(id))
      issues.push(records[0].source + "：备货行号 " + id + " 无法对应原订单");
  }

  const blocked = issues.length > 0;
  const lines = [];
  for (const id of new Set([
    ...original.groups.keys(),
    ...amended.groups.keys(),
    ...inventory.groups.keys(),
  ])) {
    const local = [];
    const oldItem = itemFor(original.groups.get(id), local);
    const newItem = itemFor(amended.groups.get(id), local);
    const changes =
      local.length || orderIssues.length
        ? []
        : compare(oldItem, newItem, local);
    const picks = readPicks(
      inventory.groups.get(id) ?? [],
      oldItem,
      inventory.indexes,
      local,
    );
    const line = {
      id,
      sources: {
        before: (original.groups.get(id) ?? []).map(r => r.source),
        after: (amended.groups.get(id) ?? []).map(r => r.source),
        prep: (inventory.groups.get(id) ?? []).map(r => r.source),
      },
      before: oldItem,
      after: newItem,
      picks,
      changes,
      staged: NaN,
      keep: 0,
      toReturn: 0,
      toPick: 0,
      blocked: true,
      issues: local,
    };
    if (!blocked && !local.length) {
      const staged = decimalTotal(picks.map((p) => p.quantity));
      if (staged === null) local.push("已拣合计超出可精确表示的范围");
      else if (oldItem && staged > oldItem.quantity)
        local.push("已拣合计超过原订单数量");
      else {
        line.staged = staged;
        const needed = newItem?.quantity ?? 0;
        const keep = changes.includes("换品") ? 0 : Math.min(staged, needed);
        const toReturn = decimalTotal([staged, keep], true);
        const toPick = decimalTotal([needed, keep], true);
        if (toReturn === null || toPick === null)
          local.push("差额超出可精确表示的范围");
        else Object.assign(line, { keep, toReturn, toPick, blocked: false });
      }
    }
    if (line.blocked) {
      // Keep each disputed entry independent. These quantities are evidence only.
      line.evidence = {};
      for (const [side, sheet] of [["before", original], ["after", amended], ["prep", inventory]]) {
        line.evidence[side] = (sheet.groups.get(id) ?? []).map(({ source, ticket, sku, name, spec, quantity, unit }) =>
          ({ source, ticket, sku, name, spec, quantity, unit }));
      }
    }
    lines.push(line);
  }
  return {
    orderId, lines, issues, blocked,
    files: { before: before?.name || "", after: after?.name || "", prep: prep?.name || "" },
    versions: { before: [...original.versions], after: [...amended.versions], prep: [...inventory.versions] },
  };
}
