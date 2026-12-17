import readExcel from "read-excel-file";
import Papa from "papaparse";

const headers = {
  customer: ["客户", "客户名称", "学校", "学校名称"],
  external: ["平台单号", "订单号", "订单编号", "订单编码"],
  line: ["行号", "订单行号", "序号"],
  code: ["平台编码", "平台商品编码", "商品编码", "商品编号", "商品代码"],
  name: ["平台品名", "商品名称", "品名", "商品名", "产品名称", "内部品名"],
  spec: ["规格", "规格型号", "商品规格", "包装规格", "平台规格"],
  qty: ["数量", "订购数量", "订货量", "订单数量", "采购数量", "平台数量"],
  unit: ["单位", "计量单位", "订购单位", "平台单位"],
  sku: ["内部编码", "SKU", "物料编码", "内部商品编码", "商品编码"],
  free: ["可用库存", "可用量", "可用数量"],
  aliases: ["别名", "商品别名"],
};
const columns = {
  school: [
    "customer",
    "external",
    "line",
    "code",
    "name",
    "spec",
    "qty",
    "unit",
  ],
  goods: ["sku", "name", "spec", "unit", "free", "aliases"],
};
export function download(type, rows = []) {
  const fields = columns[type];
  const csv = Papa.unparse(
    [
      fields.map((k) => headers[k][0]),
      ...rows.map((r) => fields.map((k) => r[k] ?? "")),
    ],
    { escapeFormulae: true },
  );
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download =
    (type === "school" ? "阳光平台订单" : "内部商品与可用库存") +
    (rows.length ? "" : "模板") +
    ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}
const clean = (x) => String(x ?? "").trim();
export async function parse(file, type) {
  if (!file || !file.size || file.size > 5 * 1024 * 1024)
    throw Error("请选取 5 MB 以内的非空表格");
  let table;
  if (/\.xlsx$/i.test(file.name)) {
    try {
      table = await readExcel(file, { sheet: 1 });
    } catch {
      throw Error("无法读取首张工作表，请另存为 XLSX 或 CSV");
    }
  } else if (/\.csv$/i.test(file.name)) {
    let text;
    const data = await file.arrayBuffer();
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      text = new TextDecoder("gb18030", { fatal: true }).decode(data);
    }
    const csv = Papa.parse(text, { skipEmptyLines: "greedy", delimiter: "," });
    if (csv.errors.length) throw Error("CSV 格式有误，请核对引号及逗号");
    table = csv.data;
  } else throw Error("仅支持 CSV 或 XLSX");
  if (table.length < 2) throw Error("表格至少需要一行表头和一行明细");
  const header = table.shift().map(clean);
  const indices = {};
  for (const k of columns[type]) {
    const matches = header.flatMap((h, i) =>
      headers[k].includes(h) ? [i] : [],
    );
    if (matches.length > 1)
      throw Error("表头重复，请保留一列「" + headers[k][0] + "」");
    if (!matches.length && ["name", "qty", "unit", "sku", "free"].includes(k))
      throw Error("缺少「" + headers[k][0] + "」列，请对照模板");
    indices[k] = matches[0] ?? -1;
  }
  const rows = table
    .filter((r) => r.some(clean))
    .map((r, i) => {
      if (r.slice(header.length).some(clean))
        throw Error("第 " + (i + 2) + " 行超出表头范围");
      return Object.fromEntries(
        columns[type].map((k) => [k, clean(r[indices[k]])]),
      );
    });
  if (!rows.length) throw Error("表中没有有效明细");
  for (const k of ["customer", "external"]) {
    const values = new Set(rows.map((r) => r[k]).filter(Boolean));
    if (values.size > 1)
      throw Error("包含多张订单或多个客户，请按单拆分后导入");
    if (values.size) rows[0][k] = [...values][0];
  }
  return rows;
}
