"""Live shortage board. Orders remain the only source of balances and receipts."""

import json
import secrets
from collections import defaultdict

import fulfillment as flow


def open_lines(db):
    for (state,) in db.execute(
        "SELECT state FROM orders WHERE json_extract(state, '$.plan') IS NOT NULL"
    ):
        s = json.loads(state)
        plan = s["plan"]
        for r, t in zip(flow.order_lines(s), plan["lines"], strict=True):
            if r["line"] != t["line"]:
                raise ValueError("商品行号不一致，请复核原单")
            if t["short"] <= t["arrived"]:
                continue
            yield {
                "id": s["id"],
                "version": s["version"],
                "line": t["line"],
                "customer": s["customer"],
                "demo": s["demo"],
                "due": plan["due"],
                "sku": r["sku"],
                "name": r["name"],
                "spec": r.get("spec", ""),
                "unit": r["unit"],
                "source": t["source"],
                "owner": t["owner"],
                "eta": t["eta"],
                "batch": t.get("batch", ""),
                "frozen": bool(t.get("amend")) or flow.held(s, t["line"]),
                "qty": flow.fmt(flow.dec(t["short"]) - flow.dec(t["arrived"])),
                "arrived": flow.fmt(t["arrived"]),
                "signed": flow.fmt(t["signed"]),
            }


def groups(db):
    grouped = defaultdict(list)
    for row in open_lines(db):
        mode = (
            "receive"
            if row["batch"]
            else "follow"
            if row["source"] or not row["sku"] or row["frozen"]
            else "request"
        )
        scope = (row["id"], row["line"]) if mode == "follow" else row["batch"]
        key = (
            mode,
            scope,
            row["demo"],
            row["sku"],
            row["name"],
            row["spec"],
            row["unit"],
            row["source"],
        )
        grouped[key].append(row)
    result = []
    for (mode, *_), rows in grouped.items():
        rows.sort(key=lambda r: (r["due"], r["id"], r["line"]))
        result.append(
            dict(
                mode=mode,
                rows=rows,
                qty=flow.fmt(sum(flow.dec(r["qty"]) for r in rows)),
            )
        )
    return sorted(result, key=lambda g: g["rows"][0]["due"])


def export(db, demo):
    records = [
        [
            "范围",
            "内部编码",
            "商品",
            "规格",
            "单位",
            "批次",
            "订单",
            "版本",
            "行",
            "客户",
            "待到仓",
            "已到仓",
            "已签收",
            "来源",
            "跟进人",
            "预计到仓",
            "承诺送达",
            "状态",
        ]
    ]
    for group in groups(db):
        for r in group["rows"]:
            if r["demo"] != demo:
                continue
            records.append(
                [
                    "模拟" if demo else "正式",
                    r["sku"],
                    r["name"],
                    r["spec"],
                    r["unit"],
                    r["batch"],
                    f"YR-{r['id']:05}",
                    r["version"],
                    r["line"],
                    r["customer"],
                    r["qty"],
                    r["arrived"],
                    r["signed"],
                    r["source"],
                    r["owner"],
                    r["eta"],
                    r["due"],
                    "冻结" if r["frozen"] else "待到仓" if r["source"] else "待安排",
                ]
            )
    return flow.csv_bytes(records)


def apply(db, b, load, save):
    """Caller holds BEGIN IMMEDIATE through validation, allocation and all snapshots."""
    op = b["op"]
    refs = b["rows"]
    if op not in ("request", "receive") or not isinstance(refs, list) or not refs:
        raise ValueError("请选择待处理的商品行")
    by_line = {(int(r["id"]), str(r["line"])): r for r in refs}
    if len(by_line) != len(refs):
        raise ValueError("同一订单行不能重复选择")
    for group in groups(db):
        if group["mode"] != op:
            continue
        rows = [r for r in group["rows"] if (r["id"], r["line"]) in by_line]
        if len(rows) == len(refs):
            break
    else:
        raise ValueError("缺口已变化或商品、规格、范围不一致，请刷新")
    if any(r["version"] != by_line[r["id"], r["line"]]["version"] for r in rows):
        raise ValueError("订单已更新，请刷新后重新分配")
    if any(r["frozen"] for r in rows):
        raise ValueError("批内有减量申请，须先复核原单")
    if op == "request":
        batch = "TH-" + secrets.token_hex(6).upper()
        remaining = sum(flow.dec(r["qty"]) for r in rows)
    else:
        batch = rows[0]["batch"]
        if len(group["rows"]) != len(rows) or b["batch"] != batch:
            raise ValueError("批次明细已变化，请刷新并核对")
        if not isinstance(b.get("receipt"), str):
            raise ValueError("请填写入库单号")
        receipt = flow.label(b["receipt"])
        # Include fully received lines, even after they disappear from the board.
        db.create_function("receipt_key", 1, flow.key)
        used = db.execute(
            """SELECT 1 FROM orders o, json_each(o.state, '$.plan.lines') t,
                    json_each(t.value, '$.receipts') p
                    WHERE json_extract(t.value, '$.batch')=? AND trim(p.value) IS NOT NULL
                    AND receipt_key(p.value)=? LIMIT 1""",
            (batch, flow.key(receipt)),
        ).fetchone()
        if used:
            raise ValueError("此批次已登记该入库单号，请勿重复到仓")
        remaining = flow.dec(flow.amount(b["qty"]))
    allocations = []
    for r in rows:
        n = min(remaining, flow.dec(r["qty"]))
        if (
            op == "receive"
            and flow.dec(flow.amount(by_line[r["id"], r["line"]]["portion"], True)) != n
        ):
            raise ValueError("预览与实际分配不一致，请重新核对")
        if n:
            allocations.append((r, n))
        remaining -= n
    if remaining:
        raise ValueError("到货量超过本批待到仓数量")
    states = {}
    for r, n in allocations:
        if r["id"] not in states:
            states[r["id"]] = load(db, r["id"])
        s = states[r["id"]]
        event, changes = flow.step(
            db, s, dict(b, line=r["line"], qty=flow.fmt(n)), batch=batch
        )
        save(db, s, event, changes)
    return dict(
        batch=batch,
        written=len(allocations),
        qty=flow.fmt(sum(n for r, n in allocations)),
    )
