"""Order-linked messages. Inventory changes always require a warehouse confirmation."""

import json
import re

import fulfillment as flow
from engine import MATCH, NUM, PRODUCT, UNCERTAIN, UNIT, mutate, normalized, number


def simulation_intent(s, text, intent):
    """Keep shorthand in the sandbox. No inferred unit, free text or inventory edit."""
    if intent and intent["kind"] in ("progress", "cancel"):
        return intent
    compact = re.sub(r"\s+", "", normalized(text)).rstrip("。!")
    if s["confirmed"] and not intent and not re.search("总量|改成|改为|减到|改到", compact):
        return dict(kind="check", review=True, reason="确认后的新要求，需核对原话或另开补单")
    if not intent and "总量" not in compact and not s["confirmed"]:
        return None
    match = re.fullmatch(
        rf"(?:请|麻烦)?({PRODUCT.pattern})?(先送|总量(?:改成|改为|改到|减到)|改成|改为|改到|减到)"
        rf"({PRODUCT.pattern})?({NUM})({UNIT})?({PRODUCT.pattern})?(?:吧|哈)?",
        compact,
    )
    if match and len(compact) <= 100 and not UNCERTAIN.search(compact):
        first, command, middle, quantity, unit, last = match.groups()
        names = [n for n in (first, middle, last) if n]
        try:
            value = flow.amount(number(quantity))
        except (ValueError, OverflowError):
            value = None
        if len(names) <= 1 and value and not re.search(r"\d\s+\d", normalized(text)):
            product = names[0] if names else ""
            kind = "partial" if command == "先送" else "total"
            options = [
                r for r in flow.order_lines(s) if not r.get("cancelled")
                and (not product or r["name"] in MATCH[product])
                and (not unit or unit == r["unit"])
            ]
            if len(options) == 1 and (not product or len(MATCH[product]) == 1):
                r = options[0]
                target = dict(kind=kind, product=product, qty=value, unit=unit or "")
                if kind == "partial" and unit and value <= r["qty"]:
                    return target
                return dict(**target, review=True, target=r["line"], name=r["name"],
                            reason=("首批" if kind == "partial" else "总量")
                            + f" {flow.fmt(value)}{unit or '（单位未说）'} · 请核对")
    return dict(kind="check", review=True, reason="商品、单位或条件不明确，保留原话待核")


def resolve(s, b, db):
    """Apply a reviewed proposal once. A planned reduction still needs physical approval."""
    m = next((m for m in s["messages"] if m["id"] == b.get("mid")), None)
    it = m.get("intent", {}) if m else {}
    records = s.setdefault("link_reviews", {})
    if not it.get("review") or str(m["id"]) in records:
        raise ValueError("该留言已处理或无需核对")
    mid = m["id"]
    if b.get("decision") == "keep":
        note = "保留原单 · " + flow.label(b.get("note"), 100)
    elif b.get("decision") == "apply" and it.get("target") and it["kind"] in ("partial", "total"):
        r = next((r for r in s["rows"] if r["line"] == it["target"]), None)
        if (not r or r.get("cancelled") or r["name"] != it["name"]
                or b.get("line") != r["line"] or b.get("unit") != r["unit"]
                or it["unit"] and it["unit"] != r["unit"]):
            raise ValueError("商品行或单位不一致，请重新核对")
        if any(p["mid"] != mid and p["mid"] < mid for p in s["pending"]) or any(
            other["id"] < mid and other.get("intent", {}).get("manual")
            and str(other["id"]) not in records for other in s["messages"]
        ):
            raise ValueError("请先按顺序核实更早的留言")
        if any(i > mid for i in r["source_ids"]):
            raise ValueError("本行已有更新的改动，请核对最新要求并留处理结果")
        qty, unit = it["qty"], r["unit"]
        if it["kind"] == "partial":
            if any(x["id"] > mid and x.get("intent", {}).get("line") == r["line"]
                   for x in s["messages"]):
                raise ValueError("已有较新的配送要求，请核实后保留处理结果")
            it["unit"] = unit
            note = bind(s, it)
            if not it.get("line"):
                raise ValueError(note)
        elif it["kind"] == "total":
            if s.get("plan"):
                t = next(t for t in s["plan"]["lines"] if t["line"] == r["line"])
                _, details = flow.amend(db, s, r, t,
                                        dict(op="amend", qty=qty, note=m["text"][:100]),
                                        r["name"])
                t["amend"]["mid"] = mid
                note = "已申请减量，实物待复核 · " + details[1]
            else:
                if s.get("message_rows"):
                    source = next((x for x in s["message_rows"] if x["line"] == r["line"]), None)
                    if (not source or any(r[k] != source[k] for k in ("name", "unit", "qty"))
                            or sum(x["name"] == r["name"] for x in s["rows"]) != 1):
                        raise ValueError("品名或计量口径已变，请回原单重新核对换算")
                    # Only an unchanged, one-to-one mapping survives a quantity edit.
                    mutate({"rows": [source]}, source["name"], qty, unit, mid)
                    r["origin"]["qty"] = qty
                note = mutate(s, r["name"], qty, unit, mid) + " · 需重新确认"
                s["confirmed"] = False
                s.pop("confirmed_at", None)
            it.update(line=r["line"], unit=unit)
        else:
            raise ValueError("请人工核实原话")
    else:
        raise ValueError("无法直接采用，请保留原单并记录核实结果")
    records[str(mid)] = note
    s["pending"] = [p for p in s["pending"] if p["mid"] != mid]
    m["changes"].append(note)
    return "核实客户原话", [f"消息 {mid} · " + m["text"][:120], note]


def instruction(text, confirmed=False):
    text = re.sub(r"\s+", "", normalized(text)).rstrip("。!")
    if re.fullmatch(
        r"(?:请问)?(?:剩下的|余下的|剩余的|剩下的货|补货|剩下那批|这单)(?:大概)?(?:什么时候|几点|多久)(?:能)?(?:到|到货|送到|送达)[呀呢啊?]*",
        text,
    ):
        return {"kind": "progress"}
    # Keep even a poorly formed first-trip quantity out of the order parser.
    uncertain = {"kind": "check"} if "先送" in text else None
    if UNCERTAIN.search(text) or len(text) > 100:
        return uncertain
    if confirmed:
        cancel = re.fullmatch(
            rf"(?:请|麻烦)?(?:取消({PRODUCT.pattern})|({PRODUCT.pattern})(?:不要了|取消|不用了))",
            text,
        )
        if cancel:
            return {"kind": "cancel", "product": cancel[1] or cancel[2]}
    match = re.fullmatch(
        rf"(?:请|麻烦)?({PRODUCT.pattern})?先送({PRODUCT.pattern})?({NUM})({UNIT})({PRODUCT.pattern})?(?:吧|哈)?",
        text,
    )
    if match:
        first, middle, qty, unit, last = match.groups()
        names = [n for n in (first, middle, last) if n]
        if len(names) <= 1:
            try:
                value = flow.amount(number(qty))
            except (ValueError, OverflowError):
                return uncertain
            return {
                "kind": "partial",
                "qty": value,
                "unit": unit,
                "product": names[0] if names else "",
            }
    return uncertain


def bind(s, intent):
    """A note is an instruction for human review, never an order-quantity edit."""
    if intent["kind"] == "progress":
        return "询问配送进度 · 未改订量"
    if intent["kind"] == "check":
        return "先送要求待核 · 请核实商品、单位和首批数量，原订量不变"
    token = intent["product"]
    candidates = MATCH.get(token, [])
    lines = [
        r
        for r in flow.order_lines(s)
        if not r.get("cancelled")
        and (not token or r["name"] in candidates)
        and r["unit"] == intent["unit"]
    ]
    if len(lines) != 1 or (token and len(candidates) != 1):
        return "先送要求待核 · 未明确对应商品或单位"
    r = lines[0]
    if s.get("plan"):
        t = next(t for t in s["plan"]["lines"] if t["line"] == r["line"])
        if t["sent"] or t.get("amend"):
            return "首批已发车或本行暂停，需人工核实后续配送要求"
    if intent["qty"] > r["qty"]:
        return "先送要求待核 · 数量超过订量"
    intent.update(line=r["line"], name=r["name"])
    return f"{r['name']} 先送 {flow.fmt(intent['qty'])}{r['unit']} · 订量不变"


def request_cancel(s, m, intent):
    """Stage one unambiguous cancellation, preserving the original line and quantities."""
    candidates = MATCH.get(intent["product"], [])
    rows = [
        (i, r)
        for i, r in enumerate(s["rows"])
        if r["name"] in candidates and not r.get("cancelled")
    ]
    if len(candidates) != 1 or len(rows) != 1:
        intent["manual"] = True
        return ["取消请求待核 · 未找到唯一有效商品，保留原单"]
    i, r = rows[0]
    intent.update(line=r["line"], name=r["name"])
    if not s.get("plan"):
        # Put the unallocated order back into supervised review. No stock to release.
        if s.get("message_rows"):
            s["rows"] = s.pop("message_rows")
            r = s["rows"][i]
        s["confirmed"] = False
        s["seq"] += 1
        s["pending"].append(
            dict(
                id=s["seq"],
                mid=m["id"],
                reason="客户要求取消，请核实原商品",
                raw=m["text"],
                choices=[r["name"]],
                qty=r["qty"],
                unit=r["unit"],
                mode="remove",
                target=r["name"],
            )
        )
        return ["取消请求待核 · 尚未预留库存"]
    t = s["plan"]["lines"][i]
    if t["line"] != r["line"]:
        raise ValueError("订单行号不一致，请复核")
    if t.get("amend"):
        intent["manual"] = True
        return ["已有待核变更，本行仍暂停，请合并核对原话"]
    if t["sent"] or t["arrived"]:
        intent["manual"] = True
        return ["已有发车或到仓记录，不能直接取消。请人工核对退货或减量"]
    t["amend"] = dict(
        cancel=True,
        qty=0,
        back=t["picked"],
        refund=t["base"],
        reduction=t["short"],
        note=m["text"][:100],
        mid=m["id"],
    )
    return [
        f"{r['name']} 取消待核 · 暂停本行，待退拣 {flow.fmt(t['picked'])}{r['unit']}，待释放 {flow.fmt(t['base'])}{r['unit']}"
    ]


def acknowledge(s, b):
    mid = b["mid"]
    m = next((m for m in s["messages"] if m["id"] == mid), None)
    records = s.setdefault("link_reviews", {})
    if (not m or not m.get("intent", {}).get("manual") or str(mid) in records
            or m["intent"].get("review")):
        raise ValueError("该消息无需再次核对")
    note = flow.label(b.get("note"), 100)
    records[str(mid)] = note
    return "人工核对配送留言", [m["text"][:120], note, "未改变订单或库存"]


def related(db, s, line):
    r = next((r for r in flow.order_lines(s) if r["line"] == line), None)
    if not r or not r["sku"]:
        return []
    result = []
    for (raw,) in db.execute(
        "SELECT state FROM orders WHERE demo=? AND json_extract(state,'$.confirmed')=1 ORDER BY id DESC",
        (int(s["demo"]),),
    ):
        other = json.loads(raw)
        if other["id"] == s["id"]:
            continue
        for i, row in enumerate(flow.order_lines(other)):
            if row["sku"] != r["sku"] or row["unit"] != r["unit"]:
                continue
            if row.get("spec") and r.get("spec") and row["spec"] != r["spec"]:
                continue
            t = other["plan"]["lines"][i] if other.get("plan") else None
            if t and t["signed"] == row["qty"]:
                continue
            result.append(
                dict(
                    id=other["id"],
                    customer=other["customer"],
                    line=row["line"],
                    qty=row["qty"],
                    spec=row.get("spec", ""),
                    signed=t["signed"] if t else 0,
                    missing=flow.fmt(flow.dec(t["short"]) - flow.dec(t["arrived"]))
                    if t
                    else None,
                )
            )
    return result


def _approved_reduction(db, oid, since, row, qty):
    """The proposal immediately preceding this change identifies its source."""
    entry = db.execute(
        """SELECT json_extract(prev.state,'$.plan.lines'), cur.at, cur.changes
           FROM history AS cur JOIN history AS prev
             ON prev.oid=cur.oid AND prev.version=cur.version-1
           WHERE cur.oid=? AND cur.version=?""",
        (oid, since),
    ).fetchone()
    if not entry:
        return None
    lines, at, changes = entry
    proposal = next((t.get("amend") for t in json.loads(lines or "[]")
                     if t.get("line") == row["line"]), None)
    if not proposal or proposal.get("qty") != qty:
        return None
    return dict(before=row["qty"], after=qty, mid=proposal.get("mid"),
                at=at, changes=json.loads(changes))


def quantity_basis(db, oid, version, line):
    """Read the continuous confirmed run for this exact line at a pinned version."""
    cursor = db.execute(
        """SELECT version,json_extract(state,'$.confirmed'),json_extract(state,'$.rows')
           FROM history WHERE oid=? AND version<=? ORDER BY version DESC""",
        (oid, version),
    )
    since = identity = None
    expected = version
    for v, confirmed, rows in cursor:
        if v != expected:
            break  # A gap cannot prove when this quantity became effective.
        row = next((r for r in json.loads(rows or "[]") if r.get("line") == line), None)
        key = row and (row["name"], flow.line_sku(row), row.get("spec"), row["unit"],
                       row["qty"], bool(row.get("cancelled")))
        if not confirmed or not row or (identity and key != identity):
            if since is None:
                raise ValueError("本版没有这条已确认明细")
            result = dict(since=since)
            if confirmed and row and key[:4] == identity[:4] and key[4] > identity[4]:
                review = _approved_reduction(db, oid, since, row, identity[4])
                if review:
                    result["review"] = review
            return result
        identity, since, expected = key, v, v - 1
        if v == 1:
            return dict(since=since)
    return dict(since=None)


def watch(db, s):
    next_id = None
    if s.get("wx_route"):
        latest = db.execute(
            "SELECT oid FROM wx_routes WHERE route=? AND oid>?",
            (s["wx_route"], s["id"]),
        ).fetchone()
        if latest:
            next_id = latest[0]
    return dict(version=s["version"], revision=flow.revision(db), successor=next_id)
