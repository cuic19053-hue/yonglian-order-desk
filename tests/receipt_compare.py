"""Replay synthetic paper receipts. stdout is a self-contained JSON evidence file."""
import json
import sys
from decimal import Decimal

from demo_session import running_demo


def compare(api, s, case, paper, expected, truth, number="HD-01"):
    line = s["plan"]["lines"][0]
    entries = []
    for ref, car, qty, driver in paper:
        trip = line["trips"][car]["id"] if car is not None else ""
        entries.append(dict(ref=str(ref), trip=trip, qty=str(qty), driver=driver, unit="袋"))
    data = dict(id=s["id"], version=s["version"], line=line["line"], number=number, rows=entries)
    result = api.call("link/receipt", data)
    # Baseline has only the sum on paper and the order line in transit.
    naive = min(sum(Decimal(r["qty"]) for r in entries),
                Decimal(str(line["sent"])) - Decimal(str(line["signed"])))
    assert Decimal(result["baseline"]) == naive
    assert [Decimal(r["take"]) for r in result["rows"]] == expected
    assert s == api.call("order?id=" + str(s["id"]))
    print(case, result["baseline"], result["accepted"], result["unresolved"],
          result["matches"], result["mismatches"], file=sys.stderr)
    return dict(case=case, order=s["id"], version=s["version"], line=line["line"],
                synthetic_reference=truth, result=result)


def replay(api):
    sample = api.call("receipt-example", {"token": "comparison"})
    first, second = (1, 0, 25, "甲车"), (2, 1, 20, "乙车")
    cases = [
        compare(api, sample, "正常", [first, second], [25, 20], 45),
        compare(api, sample, "改车号", [first, (2, 0, 20, "乙车")], [25, 0], 25),
        compare(api, sample, "重复行", [first, second, second], [25, 20, 0], 45),
        compare(api, sample, "车号和配送员均缺", [first, (2, None, 20, "")], [25, 0], 25),
        compare(api, sample, "历史重号", [first, second], [0, 0], 0, "old-A"),
        compare(api, sample, "乙车溢出", [first, (2, 1, 37, "乙车")], [25, 30], 55),
    ]
    # Different creation path, three runs, same driver twice, out-of-order lines.
    other = api.step(api.plan(api.rice(), 100), "pick", 100)
    for qty, driver in [(33, "早班"), (29, "午班"), (38, "早班")]:
        other = api.update(other, op="send", line="1", qty=qty, note=driver)
    third = other["plan"]["lines"][0]["trips"][2]["id"]
    other = api.step(other, "sign", 11, trip=third, proof="OTHER")
    cases.append(compare(api, other, "留出变体 · 三车乱序且同名",
                         [(9, 2, 16, "早班"), (4, 0, 20, "早班"),
                          (7, 2, 13, "早班"), (2, 1, 11, "午班")],
                         [16, 20, 11, 11], 58, "THREE"))
    # Simulated witness confirms both 7-bag lots are genuine. This information
    # is deliberately absent from the model inputs to demonstrate a false alarm.
    cases.append(compare(api, sample, "反例 · 两笔独立的七袋",
                         [(3, 0, 7, "甲车"), (4, 0, 7, "甲车"), (5, 1, 5, "乙车")],
                         [7, 0, 5], 19, "EQUAL"))
    return cases


if __name__ == "__main__":
    with running_demo() as demo:
        print(json.dumps(replay(demo), ensure_ascii=False, indent=2))
