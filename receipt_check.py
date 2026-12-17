"""Read-only allocation of one paper receipt against one simulated order line."""
from collections import defaultdict
from decimal import Decimal
import re
from unicodedata import normalize

from fulfillment import dec, fmt, key, label, trips


def _source(s, line):
    if not s.get("demo") or not s.get("plan"):
        raise ValueError("请先选择已发车的模拟订单")
    rows = [r for r in s["rows"] if r["line"] == line]
    plans = [t for t in s["plan"]["lines"] if t["line"] == line]
    if len(rows) != 1 or len(plans) != 1 or rows[0].get("cancelled"):
        raise ValueError("原单商品行不能唯一定位，请查处理记录")
    t = plans[0]
    runs = trips(t)
    if not runs or any(c["id"] == "legacy" for c in runs):
        raise ValueError("缺少分车凭证，请查处理记录，不推算车次")
    if (len({key(c["id"]) for c in runs}) != len(runs)
            or any(not 0 <= dec(c["signed"]) <= dec(c["qty"]) for c in runs)
            or sum(dec(c["qty"]) for c in runs) != dec(t["sent"])
            or sum(dec(c["signed"]) for c in runs) != dec(t["signed"])
            or dec(t["sent"]) > dec(rows[0]["qty"])):
        raise ValueError("分车与原单数量不符或车号重复，请先核对流水")
    return rows[0], runs


def _field(value, limit=60):
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        raise ValueError("回单字段格式有误")
    # Fields are also printed in a plain-text handoff. Keep one field on one line.
    if re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]", str(value)):
        raise ValueError("回单字段中有控制字符，请检查原文")
    return label(value, limit, True)


def _read(item):
    row = {k: _field(item.get(k, ""), n) for k, n in (
        ("ref", 32), ("trip", 60), ("driver", 100), ("qty", 24), ("unit", 24))}
    raw = normalize("NFKC", row["qty"])
    qty = dec(raw) if re.fullmatch(r"[0-9]+(?:\.[0-9]{1,6})?", raw) else None
    return row, qty if qty and qty <= 10000000 else None


def preview(s, b):
    product, runs = _source(s, b["line"])
    if not isinstance(b["rows"], list) or not 1 <= len(b["rows"]) <= 50:
        raise ValueError("请提供 1 至 50 行回单")
    number = _field(b.get("number", ""))
    unit = product["unit"]
    cars = {key(c["id"]): c for c in runs}
    left = {k: dec(c["qty"]) - dec(c["signed"]) for k, c in cars.items()}
    capacity = sum(left.values())
    previous = {}
    missing = []
    for c in runs:
        recorded = Decimal(0)
        for p in c.get("proofs", []):
            if p["number"]:
                previous[key(p["number"])] = f"{c['id']} · {p['number']} · V{p['version']}"
                recorded += dec(p["qty"])
        if recorded != dec(c["signed"]):
            missing.append(c["id"])
    warning = "、".join(missing) + " 旧签收号不全，须查原件，无法排除历史重复" if missing else ""

    # Inspect the entire sheet before consuming capacity. A conflicting line
    # number invalidates BOTH versions even if the first one would have fitted.
    inputs = [_read(x) for x in b["rows"]]
    groups = defaultdict(set)
    for row, qty in inputs:
        groups[key(row["ref"])].add((
            key(row["trip"]), key(row["driver"]), qty or row["qty"], key(row["unit"])))
    seen_refs, seen_amounts = {}, {}
    results = []
    total = accepted = Decimal(0)
    for i, (row, qty) in enumerate(inputs, 1):
        ref, trip, driver = (key(row[k]) for k in ("ref", "trip", "driver"))
        car = cars.get(trip)
        same_unit = key(row["unit"]) == key(unit)
        counted = qty is not None and same_unit
        if counted:
            total += qty
        take = Decimal(0)
        if not qty:
            code, reason = "invalid", "数量需大于 0，最多六位小数，上限一千万"
        elif not same_unit:
            code, reason = "unit", f"单位不符，查原件确认是否为{unit}，不换算"
        elif not number or not ref:
            code, reason = "missing", "补回单号和纸面行号，勿自行编造"
        elif key(number) in previous:
            code, reason = "used", "回单重号 · 已登记于 " + previous[key(number)]
        elif len(groups[ref]) > 1:
            code, reason = "conflict", "同一行号内容冲突，整组停认，核对纸面行"
        elif ref in seen_refs:
            code, reason = "duplicate", f"行号重复 · 同第 {seen_refs[ref]} 行，只计一次"
        elif not trip:
            options = [c["id"] for c in runs if left[key(c["id"])] > 0
                       and (not driver or key(c["driver"]) == driver)]
            code = "ambiguous" if len(options) > 1 else "missing"
            reason = ("车次歧义" if len(options) > 1 else "缺车号") + "，查发车记录"
            if options:
                reason += " · " + " / ".join(options)
        elif not car:
            code, reason = "mismatch", "车号不在本行，查原单与发车记录"
        elif driver and driver != key(car["driver"]):
            code, reason = "mismatch", "车号与配送员不符 · 发车登记为 " + car["driver"]
        elif (trip, qty) in seen_amounts:
            code, reason = "suspect", f"同车同量疑似重复 · 核对第 {seen_amounts[trip, qty]} 行"
        else:
            take = min(qty, left[trip])
            seen_amounts[trip, qty] = i
            left[trip] -= take
            if take < qty:
                code, reason = "overflow", f"溢出 {fmt(qty-take)}{unit}，不挪到别车"
            else:
                code, reason = "match", "车号与余量相符" if driver else "车号与余量相符 · 未填配送员"
        seen_refs.setdefault(ref, i)
        accepted += take
        results.append(dict(**row, index=i, code=code, reason=reason, take=fmt(take),
                            unresolved=fmt(qty-take) if counted else None))
    by_car = []
    for k, c in cars.items():
        available = dec(c["qty"]) - dec(c["signed"])
        by_car.append(dict(id=c["id"], driver=c["driver"], sent=fmt(c["qty"]),
                           signed=fmt(c["signed"]), available=fmt(available),
                           take=fmt(available-left[k]), remaining=fmt(left[k])))
    baseline = min(total, capacity)
    return dict(number=number, rows=results, cars=by_car, warning=warning, unit=unit,
                capacity=fmt(capacity), total=fmt(total), baseline=fmt(baseline),
                accepted=fmt(accepted), unresolved=fmt(total-accepted), gap=fmt(baseline-accepted),
                matches=sum(r["code"] == "match" for r in results),
                mismatches=sum(r["code"] == "mismatch" for r in results),
                excluded=sum(r["unresolved"] is None for r in results))
