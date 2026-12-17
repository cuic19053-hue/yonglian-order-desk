"""Same synthetic requests against either a preserved baseline or the current demo."""
import argparse
import csv
import io
import json
from pathlib import Path

from demo_session import ROOT, running_demo


def compare(api):
    clarifications = []

    def question(s, text, kind):
        result = api.message(s, text, expect=None)
        intent = result.get("messages", [{}])[-1].get("intent", {})
        # Count only messages for which processing stops pending a human decision.
        if "error" in result or result["pending"] or intent.get("review") or intent.get("manual"):
            clarifications.append(text)
        if intent.get("kind") == kind and intent.get("qty") == 70 and intent.get("review"):
            return api.update(result, "action", action="resolve_link", mid=result["messages"][-1]["id"],
                              line="1", unit="袋", decision="apply"), 0
        return result, 1

    result = {}
    s, first = question(api.rice(), "先送 70", "partial")
    if first:  # Baseline recovery after checking the omitted unit.
        s = api.update(s, "action", action="skip", pid=s["pending"][0]["id"])
        s = api.message(s, "先送70袋")
    assert s["rows"][0]["qty"] == 100
    s = api.plan(s)
    s = api.step(s, "request", source="模拟仓", owner="计调甲", eta="2026-12-20T12:00")
    for op in ("pick", "send", "sign"):
        s = api.step(s, op, 70)
    checkpoints = []
    details_checked = 0
    for n in (0, 12, 18, 30):
        if n == 30:
            for op in ("pick", "send", "sign"):
                s = api.step(s, op, 30)
        elif n:
            s = api.step(s, "receive", n, receipt=f"RK-{n}")
        row = next(csv.DictReader(io.StringIO(api.call(f"export?id={s['id']}&kind=flow"))))
        remaining = int(row["订购"]) - int(row["已签"])
        if "未签" in row:
            assert int(row["未签"]) == remaining
            assert sum(int(row[k]) for k in ("待到仓", "待拣", "待发", "在途")) == remaining
            details_checked += 1
        checkpoints.append([int(row["已到"]), int(row["已签"]), remaining])
    result["到仓_签收_未签"] = checkpoints
    result["可直接核对未签及四项分摊的节点数"] = details_checked
    result["未签差额绝对值之和"] = sum(abs(r[2]-q) for r, q in zip(checkpoints, [30, 30, 30, 0]))
    draft, second = question(api.rice(), "总量改成 70", "total")
    result["草稿总量待核默认值或核后数量"] = draft["pending"][0]["qty"] if second else draft["rows"][0]["qty"]
    if second:
        draft = api.update(draft, "action", action="review", pid=draft["pending"][0]["id"],
                           mode="replace", target="大米", name="大米", qty=70, unit="袋")
    assert draft["rows"][0]["qty"] == 70
    s = api.step(api.plan(api.rice(), 90), "pick", 80)
    after, third = question(s, "总量改成 70", "total")
    result["已拣改单保留原话"] = "error" not in after
    if third:
        after = api.update(s, op="amend", line="1", qty=70, note="总量改成 70")
    assert after["plan"]["lines"][0]["amend"]["back"] == 10
    result["需重录数量或整条指令的行"] = first + second + third
    result["省略单位需人工澄清次数"] = len(clarifications)
    s = api.message(api.rice(), "再加5袋", "same-005")
    replay = api.message(s, "再加5袋", "same-005")
    result["重放增加的疑问数"] = len(replay["pending"]) - len(s["pending"])
    result["重放后总量"] = replay["rows"][0]["qty"]
    s = api.step(api.plan(api.message(api.rice(), "先送70袋"), 90), "pick", 90)
    result["首批误发90被放行"] = "error" not in api.step(s, "send", 90, expect=None)
    result["备货单含版本"] = "版本" in api.call(f"export?id={s['id']}&kind=prep").splitlines()[0]
    s = api.step(api.plan(api.rice(), 100), "pick", 100)
    for qty, name in [(70, "司机甲"), (30, "司机乙")]:
        s = api.update(s, op="send", line="1", qty=qty, note=name)
    second_id = s["plan"]["lines"][0].get("trips", [{}, {"id": "2"}])[1]["id"]
    result["乙车发30却可签31"] = "error" not in api.step(s, "sign", 31, trip=second_id, expect=None)
    s = api.step(api.plan(api.rice(), 100), "pick", 100)
    s = api.message(api.step(s, "send", 70), "大米不要了")
    result["取消未核仍可发余下30"] = "error" not in api.step(s, "send", 30, expect=None)
    s = api.step(api.plan(api.rice()), "request", source="模拟仓", owner="乙", eta="2026-12-20T08:00")
    for op in ("pick", "send", "sign"):
        s = api.step(s, op, 70)
    s = api.step(s, "receive", 12, receipt="R12")
    result["先签70后到12可直接减至70"] = "error" not in api.step(s, "amend", 70, expect=None)
    # Explicitly test a bad choice remembered on an earlier ambiguous order.
    api.call("goods", dict(revision=api.call("goods")["revision"], rows=[
        dict(sku="R10", name="大米", spec="10kg/袋", unit="袋", free=10)
    ]))
    item = dict(line="001", code="YG-R", name="大米", spec="", unit="袋", qty=4)
    doc = dict(customer="模拟甲校", demo=True, external="TEST-01", remember=True)
    api.call("school", dict(doc, rows=[dict(item, sku="YL-0107", spec_review=True)]))
    probes = [item, dict(item, line="002", spec="10kg/袋"),
              dict(item, line="003", spec="25kg/袋"), dict(item, line="004", unit="箱")]
    matched = api.call("match", dict(doc, rows=probes))
    result["平台预选_缺规格_10kg_25kg_箱"] = [r["sku"] for r in matched]
    result["错误预选数_缺规格标准为待核"] = sum(
        r["sku"] != expected for r, expected in zip(matched, ["", "R10", "YL-0107", ""]))
    # Synthetic manual answers. Judge the saved order separately from the preselection.
    expected = [("YL-0107", 4), ("R10", 4), ("YL-0107", 4), ("R10", 12)]
    reviewed = [dict(probe, sku=sku, converted=qty, spec_review=True)
                for probe, (sku, qty) in zip(probes, expected, strict=True)]
    saved = api.call("school", dict(doc, external="TEST-02", rows=reviewed))
    table = list(csv.DictReader(io.StringIO(api.call(f"export?id={saved['id']}&kind=order"))))
    result["人工核实后SKU数量单位错配行数"] = sum(
        (r["商品编码"], int(r["数量"]), r["单位"], r["行号"]) != (sku, qty, "袋", source["line"])
        for r, (sku, qty), source in zip(table, expected, probes, strict=True))
    api.call("goods", dict(revision=api.call("goods")["revision"], rows=[
        dict(sku="R-BOX", name="大米", spec="5袋/箱", unit="箱", free=16)
    ]))
    s = api.update(api.message(api.rice(), "先送70袋"), "action", action="confirm")
    choice = dict(line="1", sku="R-BOX", converted=20, spec_review=True)
    mapped = api.update(s, "remap", rows=[choice], expect=None)
    result["缺首批换算仍可按箱入单"] = "error" not in mapped
    if "error" in mapped:
        mapped = s
    s = api.update(mapped, "remap", rows=[dict(choice, first_converted=14)])
    s = api.update(s, op="plan", owner="模拟", due="2026-12-20T15:00", free={"1": 16})
    s = api.step(s, "pick", 16)
    result["首批核实14箱仍可发16箱"] = "error" not in api.step(s, "send", 16, expect=None)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    with running_demo(args.root) as demo:
        report = compare(demo)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        if args.root.resolve() == ROOT:
            assert report["需重录数量或整条指令的行"] == report["错误预选数_缺规格标准为待核"] == 0
            assert not report["首批误发90被放行"] and report["备货单含版本"]
            assert report["重放增加的疑问数"] == report["未签差额绝对值之和"] == 0
            assert report["人工核实后SKU数量单位错配行数"] == 0
            assert report["可直接核对未签及四项分摊的节点数"] == 4
            assert report["重放后总量"] == 105
            assert report["省略单位需人工澄清次数"] == 3
            assert not report["取消未核仍可发余下30"]
            assert not report["缺首批换算仍可按箱入单"] and not report["首批核实14箱仍可发16箱"]
            assert not report["乙车发30却可签31"] and not report["先签70后到12可直接减至70"]
