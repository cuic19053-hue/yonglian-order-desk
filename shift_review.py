"""Second look at papers across shifts. This sandbox log never posts a delivery."""
from collections import defaultdict
from decimal import Decimal
import json

import receipt_check
from fulfillment import dec, fmt, key


def setup(db):
    db.execute("""CREATE TABLE IF NOT EXISTS shift_papers(
        oid INTEGER NOT NULL, line TEXT NOT NULL, seq INTEGER NOT NULL,
        at TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY(oid,line,seq))""")


def directory(db):
    return [dict(id=oid, line=line, customer=customer, seq=seq, at=at)
            for oid, line, customer, seq, at in db.execute("""
                SELECT p.oid,p.line,o.customer,max(p.seq),max(p.at)
                FROM shift_papers p JOIN orders o ON o.id=p.oid
                WHERE o.demo=1 GROUP BY p.oid,p.line ORDER BY max(p.at) DESC,p.oid DESC""")]


def stamp(db, s, line):
    seq = db.execute("SELECT coalesce(max(seq),0) FROM shift_papers WHERE oid=? AND line=?",
                     (s["id"], line)).fetchone()[0]
    return dict(version=s["version"], seq=seq)


def _log(db, s, line):
    return [dict(json.loads(event), seq=seq, at=at) for seq, at, event in db.execute(
        "SELECT seq,at,event FROM shift_papers WHERE oid=? AND line=? ORDER BY seq",
        (s["id"], line))]


def _papers(events):
    # The last entry for a normalized paper supersedes only that paper.
    return {key(e["number"]): e for e in events}


def _propose(s, line, events, data, at, saving):
    papers = _papers(events)
    kind = data["kind"]
    number = receipt_check._field(data.get("number", ""))
    if not key(number):
        raise ValueError("请填写纸面回单号，同一张纸只使用一个号码")
    old = papers.get(key(number))
    if kind == "add":
        if old:
            raise ValueError("本行已有同号交班记录，请查原记录并更正或恢复")
        if len(papers) >= 50:
            raise ValueError("演练每行最多 50 张纸，请另建样单")
    elif kind not in ("edit", "retire", "restore") or not old:
        raise ValueError("未找到可处理的原回单")
    elif (kind == "restore") != (old["kind"] == "retire"):
        raise ValueError("回单状态已变，请重读交班簿")
    note = receipt_check._field(data.get("note", ""), 120)
    if saving and kind != "add" and not note:
        raise ValueError("请写下核实依据或处理原因，再交给下一班")
    if kind in ("retire", "restore"):
        rows = old["rows"]
    else:
        raw = data["rows"]
        if not isinstance(raw, list) or not 1 <= len(raw) <= 50 or not all(isinstance(r, dict) for r in raw):
            raise ValueError("每张纸需有 1 至 50 行")
        rows = [receipt_check._read(row)[0] for row in raw]
    basis = old["basis"] if old else s["version"]
    # A previous confirmation is evidence for those paper fields only.
    if old and rows != old["rows"]:
        basis = next(e["version"] for e in events if key(e["number"]) == key(number))
    confirmed = data.get("independent") is True
    checked = []
    if confirmed:
        checked = _late(s, line, old) if kind == "edit" else []
        if not checked:
            raise ValueError("当前没有可单独复核的新增签收")
        if rows != old["rows"]:
            raise ValueError("纸面行已有改动，请先取消勾选、保存更正，再对照新增签收复核")
        basis = s["version"]
    if saving and kind == "edit" and rows == old["rows"] and not confirmed:
        raise ValueError("内容未变化，无需重复保存")
    return dict(number=old["number"] if old else number, kind=kind, rows=rows,
                note=note, version=s["version"], basis=basis, independent=confirmed,
                checked=checked, seq=len(events)+1, at=at)


def _late(s, line, paper):
    _, runs = receipt_check._source(s, line)
    targets = {key(r["trip"]) for r in paper["rows"]}
    return [dict(trip=c["id"], qty=fmt(p["qty"]), number=p["number"], version=p["version"])
            for c in runs if key(c["id"]) in targets for p in c.get("proofs", [])
            if p["version"] > paper["basis"]]


def compare(s, line, events):
    product, runs = receipt_check._source(s, line)
    current = list(_papers(events).values())
    claims = defaultdict(list)
    papers = []
    for event in current:
        if event["kind"] == "retire":
            continue
        result = receipt_check.preview(s, dict(line=line, **event))
        reasons = []
        late = _late(s, line, event)
        if result["matches"] < len(event["rows"]):
            reasons.append("纸面行待核")
        if result["warning"]:
            reasons.append(result["warning"])
        if late:
            reasons.append("新增签收待核")
        for r in result["rows"]:
            # Include the full face amount of an overflow. Never silently
            # shrink paper claims to today's balance or count excluded rows.
            if r["code"] in ("match", "overflow"):
                claims[key(r["trip"])].append(dict(number=event["number"], ref=r["ref"],
                                                    qty=fmt(dec(r["take"]) + dec(r["unresolved"]))))
        papers.append(dict(**event, reasons=reasons, checks=result["rows"],
                           late=late, individual=result["accepted"]))
    cars = []
    by_number = {p["number"]: p for p in papers}
    for run in runs:
        entries = claims[key(run["id"])]
        demand = sum((dec(x["qty"]) for x in entries), Decimal(0))
        left = dec(run["qty"]) - dec(run["signed"])
        excess = max(Decimal(0), demand-left)
        if excess:
            for number in {r["number"] for r in entries}:
                by_number[number]["reasons"].append(run["id"] + " 超出 " + fmt(excess) + product["unit"])
        cars.append(dict(id=run["id"], driver=run["driver"], sent=fmt(run["qty"]),
                         signed=fmt(run["signed"]), left=fmt(left), claims=entries,
                         amount=fmt(demand), excess=fmt(excess)))
    def total(field):
        return sum((dec(c[field]) for c in cars), Decimal(0))
    return dict(id=s["id"], line=line, customer=s["customer"], product=product["name"],
                sku=product.get("sku", ""), unit=product["unit"], version=s["version"],
                seq=len(events), papers=papers, cars=cars, signed=fmt(total("signed")),
                due=fmt(dec(product["qty"]) - total("signed")), left=fmt(total("left")),
                amount=fmt(total("amount")), excess=fmt(total("excess")),
                held=sum(bool(p["reasons"]) for p in papers),
                retired=[p for p in current if p["kind"] == "retire"], events=events)


def handle(db, s, data, at):
    line, action = data["line"], data.get("action", "read")
    receipt_check._source(s, line)
    if action == "stamp":
        return stamp(db, s, line)
    events = _log(db, s, line)
    if action == "read":
        return compare(s, line, events)
    if action not in ("preview", "save"):
        raise ValueError("不支持的交班操作")
    if (data.get("version"), data.get("seq")) != (s["version"], len(events)):
        raise ValueError("原单或交班簿已有更新，先重读核对，未覆盖旧记录")
    e = _propose(s, line, events, data, at, action == "save")
    result = compare(s, line, events + [e])
    if action == "save":
        db.execute("INSERT INTO shift_papers VALUES (?,?,?,?,?)",
                   (s["id"], line, e["seq"], at, json.dumps(e, ensure_ascii=False)))
    return result


def sample(db, s, at):
    """Use the real example's trip identifiers and enter two separate paper claims."""
    first, second = s["plan"]["lines"][0]["trips"]

    def row(ref, car, qty):
        return dict(ref=ref, trip=car["id"], driver=car["driver"], qty=qty, unit=s["rows"][0]["unit"])

    for seq, rows in enumerate(([row(1, first, 25), row(2, second, 20)], [row(1, second, 15)])):
        handle(db, s, dict(line=s["rows"][0]["line"], action="save", kind="add", rows=rows,
                          version=s["version"], seq=seq, number=f"HD-0{seq+1}",
                          note="合成纸面 · 交班演练"), at)
