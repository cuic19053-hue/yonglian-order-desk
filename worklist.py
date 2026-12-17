"""Read-only handover of open simulated tasks. Never add quantities across order lines."""

import json

import fulfillment as flow


def open_work(db):
    goods = flow.inventory(db)
    result = []
    for (raw,) in db.execute("SELECT state FROM orders WHERE demo=1 ORDER BY id DESC"):
        s = json.loads(raw)
        plan = s.get("plan")
        context = dict(id=s["id"], version=s["version"], customer=s["customer"],
                       due=plan["due"] if plan else "", external=s.get("external", ""))
        rows = list(flow.order_lines(s))
        notes = [m for m in s["messages"] if m.get("intent", {}).get("manual")
                 and str(m["id"]) not in s.get("link_reviews", {})]
        if not s["confirmed"]:
            if not rows and not s["pending"]:
                continue
            issue = s["pending"][0] if s["pending"] else None
            focus = next((m.get("intent", {}).get("target") for m in s["messages"]
                          if issue and m["id"] == issue["mid"]), None)
            result.append(dict(**context, line=focus or "", name="订单草稿", sku="", unit="",
                               spec="、".join(r["name"] for r in rows),
                               actions=[dict(role="review", text=(
                                   f"{len(s['pending'])} 项待核 · {issue['reason']}" if issue
                                   else f"核对 {len(rows)} 行并确认订量"))]))
            continue

        unresolved = {r["line"] for r in flow.unmapped(s, goods)}
        for index, r in enumerate(rows):
            line = r["line"]
            if r.get("cancelled"):
                continue
            t = plan["lines"][index] if plan else None
            unit = r["unit"]
            actions = []

            def add(role, text):
                actions.append(dict(role=role, text=text))

            def qty(n):
                return flow.fmt(n) + unit

            note = next((m for m in notes if (
                m["intent"].get("target") or m["intent"].get("line") or line) == line), None)
            paused = flow.held(s, line)
            if note:
                add("review", f"核对留言 #{note['id']}" + (" · 暂停备货" if paused else ""))
            if (not t or not t["sent"]) and flow.first_trip(s, r) == 0:
                add("review", "重新核对首批单位与数量")
                paused = True
            if not t:
                if line in unresolved:
                    add("review", "核实商品规格")
                elif not paused and not unresolved and not flow.held(s):
                    add("plan", "核对库存并分配")
            else:
                base, short, arrived, picked, sent, signed = (
                    flow.dec(t[k]) for k in ("base", "short", "arrived", "picked", "sent", "signed")
                )
                pending = t.get("amend")
                if pending and not paused:
                    add("review", "复核取消" if pending.get("cancel") else "复核改量")
                    if pending["back"]:
                        add("pick", "核实退拣 " + qty(pending["back"]))
                    if pending["reduction"] and t["source"]:
                        add("plan", t["owner"] + " 核实减调 " + qty(pending["reduction"]))
                elif not paused:
                    if short > arrived:
                        if t["source"]:
                            source = t.get("batch") or t["source"]
                            add("plan", f"{t['owner']} 跟进到仓 {qty(short-arrived)} · {source} · {t['eta'].replace('T',' ')}")
                        else:
                            add("plan", t["owner"] + " 调货 " + qty(short-arrived))
                    if base + arrived > picked:
                        add("pick", "可拣 " + qty(base+arrived-picked))
                    if picked > sent:
                        cap = flow.first_trip(s, r) if not sent else None
                        add("ship", "待发 " + qty(picked-sent) + (
                            " · 首车最多 " + qty(min(picked-sent, flow.dec(cap))) if cap else ""))
                if sent > signed:
                    for trip in flow.trips(t):
                        left = flow.dec(trip["qty"]) - flow.dec(trip["signed"])
                        if left:
                            add("sign", f"{trip['driver']} · {trip['id']} 待签 {qty(left)}")
            if actions:
                signed = t["signed"] if t else 0
                sku = "" if line in unresolved else r["sku"]
                spec = r.get("spec") or r.get("stock_spec") or goods.get(sku, {}).get("spec", "")
                result.append(dict(**context, line=line, name=r["name"], unit=unit,
                                   sku=sku, spec=spec, total=flow.fmt(r["qty"]),
                                   eta=t["eta"] if t and short > arrived else "",
                                   signed=flow.fmt(signed),
                                   left=flow.fmt(flow.dec(r["qty"]) - flow.dec(signed)),
                                   actions=actions))
    return sorted(result, key=lambda r: (
        not any(a["role"] == "review" for a in r["actions"]), r["due"] or "9999",
    ))
