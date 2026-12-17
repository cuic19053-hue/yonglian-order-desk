"""Launch a separate local demo, never opening the user's normal order database."""

import os
from datetime import datetime, timedelta
from pathlib import Path

import fulfillment as flow
import server


def new_case(db, b, *, customer="永联实验学校食堂", free=70, hours=5):
    token = flow.label(b.get("token"), 80)
    old = db.execute("SELECT oid FROM examples WHERE token=?", (token,)).fetchone()
    if old:
        return server.load(db, old[0])
    external = (
        "YG-"
        + datetime.now().strftime("%y%m%d")
        + "-"
        + str(db.execute("SELECT max(id)+1 FROM orders").fetchone()[0]).zfill(4)
    )
    data = dict(
        demo=True,
        customer=customer,
        external=external,
        rows=[
            dict(
                line="10",
                code="SC-018",
                name="粳米",
                qty=100,
                unit="袋",
                spec="25kg/袋",
                sku="YL-0107",
            )
        ],
    )
    s = flow.school(db, data, server.create, server.save, server.now)
    due = (datetime.now() + timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M")
    server.save(
        db, s, *flow.prepare(db, s, dict(owner="陈师傅", due=due, free={"10": free}))
    )
    db.execute("INSERT INTO examples VALUES(?,?)", (token, s["id"]))
    return server.load(db, s["id"])


def receipt_example(db, b):
    """Create two open trips only on explicit request, once per example token."""
    shift = b.get("shift") is True
    token = ("shift-" if shift else "receipt-") + flow.label(b.get("token"), 64)
    old = db.execute("SELECT oid FROM examples WHERE token=?", (token,)).fetchone()
    if old:
        return server.load(db, old[0])
    s = new_case(db, {"token": token}, customer="河畔食堂 · 跨车模拟", free=100)

    def act(op, qty, note, **kw):
        event = flow.step(db, s, dict(line="10", op=op, qty=qty, note=note, **kw))
        server.save(db, s, *event)

    act("pick", 100, "模拟拣货")
    act("send", 60, "甲车")
    act("send", 40, "乙车")
    first, second = s["plan"]["lines"][0]["trips"]
    act("sign", 20, "模拟收货", trip=first["id"], proof="OLD-A")
    act("sign", 10, "模拟收货", trip=second["id"], proof="OLD-B")
    if shift:
        import shift_review
        shift_review.sample(db, s, server.now())
    return s


def new_pair(db, b):
    token = flow.label(b.get("token"), 64)
    return [
        new_case(
            db,
            {"token": f"pair-{i}-{token}"},
            customer=customer,
            free=free,
            hours=hours,
        )["id"]
        for i, (customer, free, hours) in enumerate(
            [("北苑小学食堂", 88, 3), ("沿江中学食堂", 70, 5)]
        )
    ]


def seed():
    server.init()
    with server.database() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT count(*) FROM orders").fetchone()[0] != 1:
            return
        start = datetime.now()

        delivery = start.replace(hour=10, minute=30, second=0, microsecond=0)
        if delivery < start + timedelta(hours=2):
            delivery += timedelta(days=1)

        def due(minutes=0):
            return (delivery + timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M")

        def example(customer, number, items, counts=None, owner="陈师傅"):
            b = {
                "demo": True,
                "customer": customer,
                "external": "YG-" + start.strftime("%y%m%d") + "-" + number,
                "rows": [
                    dict(
                        line=str(i * 10),
                        code=code,
                        name=name,
                        qty=qty,
                        unit=unit,
                        spec=spec,
                        sku=sku,
                    )
                    for i, (code, name, qty, unit, spec, sku) in enumerate(items, 1)
                ],
            }
            s = flow.school(db, b, server.create, server.save, server.now)
            if counts is not None:
                result = flow.prepare(
                    db,
                    s,
                    dict(
                        owner=owner,
                        due=due(),
                        free={
                            r["line"]: v for r, v in zip(s["rows"], counts, strict=True)
                        },
                    ),
                )
                server.save(db, s, *result)
            return s

        def act(s, op, **data):
            event, details = flow.step(db, s, dict(line="10", op=op, **data))
            server.save(db, s, event, details)

        rice = ("SC-018", "粳米", 100, "袋", "25kg/袋", "YL-0107")
        tomato = ("SC-101", "番茄", 20, "斤", "", "YL-0101")
        egg = ("SC-152", "鸡蛋", 6, "板", "30枚/板", "YL-0102")
        noodles = ("SC-096", "细面", 8, "包", "", "YL-0105")
        example("永联实验学校食堂", "08", [rice, tomato, egg, noodles], [70, 20, 6, 8])
        delayed = example("江湾小学食堂", "09", [tomato, egg], [12, 6], "李师傅")
        act(delayed, "request", eta=due(30), source="东区中转仓", owner="李师傅")
        example("新城幼儿园食堂", "10", [noodles, egg])
        signed = example("滨江学校食堂", "11", [egg], [6], "王师傅")
        for op, note in [
            ("pick", "王师傅"),
            ("send", "早班车 03"),
            ("sign", "食堂收货员"),
        ]:
            act(signed, op, qty=6, note=note)


if __name__ == "__main__":
    server.SANDBOX = True
    server.DATA = Path(os.environ.get("YR_DEMO_DIR", server.ROOT / ".local" / "linked"))
    if server.DATA.resolve() in {
        (server.ROOT / ".local").resolve(),
        (server.ROOT / ".local" / "competition").resolve(),
        (server.ROOT / ".local" / "finals").resolve(),
        (server.ROOT / ".local" / "workstation").resolve(),
    }:
        raise SystemExit("请选择独立的演示目录")
    os.environ.setdefault("PORT", "8635")
    seed()
    server.serve()
