"""Conservative single-customer purchase order interpreter. All mutations are visible to review."""

import re
import unicodedata

# Demo SKU master. Name, UOM, SKU synonyms, illustration.
PRODUCTS = [
    ("西红柿", "斤", "番茄 蕃茄 西紅柿", "tomato"),
    ("鸡蛋", "板", "鸡子 雞蛋 鸡旦", "eggs"),
    ("青菜", "斤", "小青菜 上海青 小白菜", "greens"),
    ("土豆", "斤", "马铃薯 洋芋 馬鈴薯", "potato"),
    ("细面", "包", "细面条 細麵 细挂面 细麵 細面", "noodles"),
    ("手擀面", "包", "手工擀面 手赶面 手擀麵 手杆面 手幹麵", "noodles"),
    ("大米", "袋", "粳米 白米", "rice"),
    ("胡萝卜", "斤", "红萝卜 胡蘿蔔", "carrot"),
    ("黄瓜", "斤", "青瓜 黃瓜", "cucumber"),
    ("生姜", "斤", "老姜 姜 生薑", "potato"),
    ("大白菜", "斤", "白菜", "greens"),
    ("牛奶", "箱", "纯牛奶 鮮奶 鲜奶", "milk"),
    ("猪肉", "斤", "豬肉", "meat"),
    ("牛肉", "斤", "", "meat"),
    ("鸡胸肉", "斤", "鸡脯肉", "meat"),
    ("大葱", "斤", "大蔥", "greens"),
    ("大蒜", "斤", "蒜头", "eggs"),
    ("白萝卜", "斤", "白蘿蔔", "carrot"),
    ("包菜", "斤", "圆白菜 卷心菜", "greens"),
    ("豆腐", "块", "白豆腐", "rice"),
    ("茄子", "斤", "", "eggplant"),
    ("苹果", "斤", "蘋果", "tomato"),
    ("香菜", "斤", "芫荽", "greens"),
    ("小葱", "斤", "香葱", "greens"),
    ("菠菜", "斤", "", "greens"),
    ("生菜", "斤", "", "greens"),
    ("西兰花", "斤", "西蓝花", "greens"),
    ("辣椒", "斤", "青椒", "greens"),
    ("食用油", "桶", "色拉油", "milk"),
    ("盐", "袋", "食盐", "rice"),
    ("黑米", "袋", "", "rice"),
    ("面粉", "袋", "麵粉", "rice"),
    ("挂面", "包", "掛麵", "noodles"),
    ("鸡翅", "斤", "", "meat"),
    ("香菇", "斤", "", "potato"),
    ("韭菜", "斤", "", "greens"),
    ("鲜面", "包", "鲜面条", "noodles"),
    ("鸭蛋", "板", "鴨蛋", "eggs"),
    ("芹菜", "斤", "", "greens"),
    ("南瓜", "斤", "", "potato"),
    ("玉米", "根", "玉米棒", "carrot"),
    ("香蕉", "斤", "", "carrot"),
    ("红薯", "斤", "地瓜", "potato"),
    ("虾仁", "斤", "蝦仁", "meat"),
    ("猪里脊", "斤", "里脊肉", "meat"),
]
CATALOG = [
    dict(name=n, unit=u, aliases=a.split(), art=icon, sku=f"YL-{i:04d}")
    for i, (n, u, a, icon) in enumerate(PRODUCTS, 101)
]
ITEMS = {p["name"]: p for p in CATALOG}
MATCH = {a: [p["name"]] for p in CATALOG for a in [p["name"], *p["aliases"]]}
MATCH.update(
    {
        "面条": ["细面", "手擀面", "挂面", "鲜面"],
        "麵條": ["细面", "手擀面", "挂面", "鲜面"],
        "面": ["细面", "手擀面", "面粉"],
        "肉": ["猪肉", "牛肉", "鸡胸肉"],
        "葱": ["小葱", "大葱"],
        "蛋": ["鸡蛋", "鸭蛋"],
        "萝卜": ["胡萝卜", "白萝卜"],
        "米": ["大米", "黑米"],
    }
)
PRODUCT = re.compile("|".join(sorted(MATCH, key=len, reverse=True)))
DIGITS = "零一二三四五六七八九"
NUM = r"(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千万零〇半]+(?:点[零一二三四五六七八九]+)?)"
UNIT = r"公斤|千克|毫升|kg|克|斤|袋|包|箱|板|件|瓶|桶|筐|盒|块|根|捆|个|颗|只|条|份|把|升|磅|盘|g|两"
QTY = re.compile(f"({NUM})\\s*({UNIT})", re.I)
CHANGE = re.compile(
    r"减少到|改成|改为|改到|改回|换成|换为|变成|改|换|调整为|减到|加到|只要|就要"
)
DECREASE = re.compile(r"少送|少要|少来|少给|减去|减掉|扣掉|减少(?!到)|减(?!到|少到)")
KEEP = re.compile(r"照旧|不变|按原来|维持原量")
UNCERTAIN = re.compile(
    r"[?？~～±]|大概|左右|差不多|也许|如果|要不|是不是|可能|或者|还是|能否|行吗|可不可以|不要取消|别取消|不取消|不改|别改|不要改|撤回|撤销|(?<!\d)\.\d|[一二两三四五六七八九]{2}(?!点)|[百千万][一二两三四五六七八九](?![十百千万])"
)
ADD = re.compile(r"再加|追加|另加|还要加|多加|加上|再来|补上|再要|加(?!到)")
CANCEL = re.compile(
    r"不要了?|不用了?|取消|去掉|删掉|删除|撤掉|撤销|退掉|不送了|别送|先别要"
)
REF = re.compile(r"上一个|刚才|前面|刚刚|上一[条种单]|那[个种袋]|另一种|其他的|别的")
HEADER = re.compile(
    r"^(?:\[?\d{2,4}[-年/.]\d{1,2}[-月/.]\d{1,2}日?\s*)?\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*"
)


def number(v):
    if v == "半":
        return 0.5
    if v[0].isdigit():
        return float(v)
    if len(v) > 16:
        return 0
    v = v.replace("两", "二").replace("〇", "零")
    a, _, b = v.partition("点")
    total = current = 0
    for c in a:
        if c in DIGITS:
            current = current * 10 + DIGITS.index(c)
        elif c == "万":
            total = (total + current or 1) * 10000
            current = 0
        elif c in "十百千":
            total += (current or 1) * 10 ** ("十百千".index(c) + 1)
            current = 0
    return (
        total
        + current
        + (float("0." + "".join(str(DIGITS.index(c)) for c in b)) if b else 0)
    )


def normalized(v):
    return (
        unicodedata.normalize("NFKC", v)
        .translate(
            str.maketrans(
                "換剛個種這還嗎兩點萬幾顆塊條麵補單購雞刪",
                "换刚个种这还吗两点万几颗块条面补单购鸡删",
            )
        )
        .replace("改為", "改为")
        .replace("換為", "换为")
        .replace("面條", "面条")
        .replace("細面", "细面")
    )


def fingerprint(v):
    return re.sub(r"[\s,。!?、;:~]+|(?<!\d)\.|\.(?!\d)", "", normalized(v)).lower()


def split_chat(txt):
    for raw in normalized(txt).replace("\r", "\n").splitlines():
        line = HEADER.sub("", raw.strip())
        line = re.sub(r"^[^:]{0,14}\s+\d\d?:\d\d\s*", "", line)
        line = re.sub(
            r"^(?:[\w\-· ]{1,15}):\s*(?=\D|\d+\s*(?:斤|袋|包|箱))",
            lambda m: m[0] if PRODUCT.search(m[0]) else "",
            line,
        )
        line = re.sub(r"^\d+[.、)](?!\d)", "", line.strip())
        if not line:
            continue
        # Keep the object on the left of a replacement, even if dictated with pauses.
        line = re.sub(
            r"(?<![斤包袋箱板桶个件])[,、 ]+(?=(?:换成|改为|改成|换为|改到|改一下|不要了))",
            "",
            line,
        )
        line = re.sub(r"(?<=改成)[, ]+|(?<=换成)[, ]+", "", line)
        # Dictation can omit the pause between a quantity change and an addition.
        line = re.sub(
            r"(" + NUM + r"\s*(?:" + UNIT + r"))\s*(?=另外加|另加|再加|追加|再来)",
            r"\1,",
            line,
            flags=re.I,
        )
        # Dictation sometimes loses the pause before “鸡蛋照旧”.
        line = re.sub(
            f"({NUM}\\s*(?:{UNIT}))\\s*(?=(?:{PRODUCT.pattern})(?:{KEEP.pattern}))",
            r"\1,",
            line,
            flags=re.IGNORECASE,
        )
        for seg in re.split(r"[,;。!、\t]+", line):
            part = seg.strip()
            if not part or re.fullmatch(
                r"(?:食堂)?(?:采购单|清单|采购清单|订单|订货单)|谢谢(?:啦|了|你)?|好的?|收到|你好|麻烦了|辛苦了|明早一起送|明天送|明早送到|一起送|另[外加]?|再来|嗯+|\d{1,2}:\d{2}",
                part,
            ):
                continue
            yield part


def get_row(s, name):
    return next((r for r in s["rows"] if r["name"] == name), None)


def show(q, u):
    return "" if q is None else f"{q:g}{u}"


def mutate(s, name, qty, unit, mid, mode="set", target=""):
    if (
        not name
        or len(name) > 50
        or not unit
        or len(unit) > 12
        or qty is None
        or not (0 < qty <= 1e7)
    ):
        raise ValueError("请填写商品、有效的正数数量和单位")
    if mode not in ("set", "add", "remove", "replace"):
        raise ValueError("无效操作")
    if qty is not None and round(qty, 6) != qty:
        raise ValueError("数量最多保留六位小数")
    old = get_row(s, target or name)
    if mode in ("replace", "remove") and not old:
        raise ValueError("原商品已经变化，请重新核对")
    if old and old["name"] != name and get_row(s, name):
        raise ValueError("目标商品已有订单行，请先分开核对")
    if mode == "remove":
        s["rows"].remove(old)
        return f"已取消 {old['name']} {show(old['qty'], old['unit'])}"
    if mode == "add" and old:
        if old["unit"] != unit:
            raise ValueError("单位不同，请先核对再改为最终数量")
        qty = round(qty + old["qty"], 6)
        if qty > 1e7:
            raise ValueError("数量过大")
    oldtext = show(old["qty"], old["unit"]) if old else ""
    if old and old["name"] != name:
        oldtext = old["name"] + " " + oldtext
    row = dict(
        name=name,
        qty=qty,
        unit=unit,
        mid=mid,
        prev=oldtext,
        source_ids=list(dict.fromkeys([*(old["source_ids"] if old else []), mid])),
    )
    if old:
        old.update(row)
    else:
        s["line_seq"] = s.get("line_seq", len(s["rows"])) + 1
        row["line"] = str(s["line_seq"])
        s["rows"].append(row)
    s["last"] = name
    return f"{name} " + (oldtext + " → " if old else "") + show(qty, unit)


def apply(s, msg):
    """Only certain edits enter the draft. Uncertain inputs are tasks, never silently shipped."""
    mid = msg["id"]
    changes = msg["changes"] = []
    where = lambda name: get_row(s, name)

    def hold(reason, raw, names=None, q=None, u="", mode="set", target=""):
        s["seq"] += 1
        s["pending"].append(
            dict(
                id=s["seq"],
                mid=mid,
                reason=reason,
                raw=raw,
                choices=names or [],
                qty=q,
                unit=u,
                mode=mode,
                target=target,
            )
        )
        changes.append("待核 · " + reason)

    fp = fingerprint(msg["text"])
    if any(
        (fp and fingerprint(m["text"]) == fp)
        or (msg.get("hash") and m.get("hash") == msg["hash"])
        for m in s["messages"]
    ):
        hold("整条消息疑似重复", msg["text"][:350], mode="duplicate")
        return
    segments = list(split_chat(msg["text"]))
    if not segments:
        hold("未提取到订货明细", msg["text"][:100])
        return
    seen = set()
    for part in segments:
        part_key = fingerprint(part)
        if part_key in seen:
            hold("本条记录中出现重复内容", part, mode="duplicate")
            continue
        seen.add(part_key)
        ps = list(PRODUCT.finditer(part))
        amounts = list(QTY.finditer(part))
        edit = CHANGE.search(part)
        cancel = CANCEL.search(part)
        add = ADD.search(part)

        def qty(m):
            if not m:
                return None, ""
            u = m[2].lower()
            value = number(m[1])
            return (value if value <= 1e7 else None), {"kg": "公斤", "g": "克"}.get(
                u, u
            )

        # A question, condition or uncertain numeral must never become a command.
        if UNCERTAIN.search(part) or re.search(r"[-−]|(?:或|至)\s*" + NUM, part):
            hold("疑问、撤回或数量不明确，请核实最终要求", part)
            continue
        if (edit and add) or len(CHANGE.findall(part)) > 1:
            hold("多种改单指令，请确认最终数量", part)
            continue
        if DECREASE.search(part) or KEEP.search(part):
            names = MATCH[ps[0][0]] if len(ps) == 1 else []
            row = where(names[0]) if len(names) == 1 else None
            tight = re.sub(r"\s+", "", part)
            if not row:
                hold("减量或照旧需要唯一原商品", part, names)
                continue
            term = re.escape(ps[0][0])
            if re.fullmatch(term + "(?:" + KEEP.pattern + ")", tight):
                if mid not in row["source_ids"]:
                    row["source_ids"].append(mid)
                changes.append(f"{row['name']} 照旧 · {show(row['qty'], row['unit'])}")
                continue
            q, u = qty(amounts[0] if len(amounts) == 1 else None)
            if not q or not re.fullmatch(
                term + "(?:" + DECREASE.pattern + ")" + NUM + "(?:" + UNIT + ")",
                tight,
                re.I,
            ):
                hold("减量表达不完整，请填写最终数量", part, names)
            elif u != row["unit"]:
                hold("单位变化，不能直接相减", part, names)
            elif q >= row["qty"] or round(q, 6) != q:
                hold("减量超出范围，请确认余量或取消", part, names)
            else:
                result = round(row["qty"] - q, 6)
                changes.append(
                    mutate(s, row["name"], result, u, mid) + " · 减去 " + show(q, u)
                )
            continue

        def propose(n, q, u, flag="", options=None):
            opts = options or [n]
            row = where(n)
            if flag and not cancel:
                hold(flag, part, opts, q, u)
                return
            if len(opts) > 1:
                hold(
                    "商品有多种匹配",
                    part,
                    opts,
                    q,
                    u,
                    "remove" if cancel and not edit else "set",
                )
                return
            if cancel and not edit:
                if (
                    row
                    and not q
                    and not re.search(
                        "不取消|别取消|不要取消|不用取消|先不|还是|如果|吗|不删", part
                    )
                    and re.fullmatch(
                        r"(?:请|把|将|请把)?(?:取消|删掉|撤掉|去掉|别送)?(?:商品)?"
                        + re.escape(ps[0][0])
                        + r"(?:不要了|取消|删掉|撤掉|去掉|不用了|别送|不送了)?",
                        re.sub(r"\s+", "", part),
                    )
                ):
                    changes.append(mutate(s, n, row["qty"], row["unit"], mid, "remove"))
                else:
                    hold(
                        "确认要取消的商品", part, opts, q, u, "remove", n if row else ""
                    )
                return
            if flag:
                hold(flag, part, opts, q, u)
                return
            if not q or not u or q > 1e7 or round(q, 6) != q:
                hold("数量或单位需要确认", part, opts, q, u)
                return
            if (
                not row
                and u not in ("斤", "两", "公斤", "千克", "克", "磅")
                and ITEMS[n]["unit"] != u
            ):
                hold("与商品档案单位冲突，请核实", part, opts, q, u)
                return
            if row and u != row["unit"]:
                hold("单位变化，请核实", part, opts, q, u)
                return
            if edit and not row:
                hold("没找到要修改的原单行", part, opts, q, u)
                return
            if row and add and q + row["qty"] > 1e7:
                hold("追加后超出数量上限", part, opts)
                return
            if row and not edit and not add:
                hold(
                    "疑似重复下单" if q == row["qty"] else "追加还是改量？",
                    part,
                    opts,
                    q,
                    u,
                    "add",
                )
                return
            changes.append(
                mutate(s, n, q, u, mid, "add" if add and not edit else "set")
            )

        # Apply an implicit correction only when there is a single possible target.
        if (
            not ps
            and not s["pending"]
            and len(s["rows"]) == 1
            and len(amounts) == 1
            and re.fullmatch(
                r"(?:改成|改为|改到|改回|调整为|再加|多加|追加)\s*"
                + NUM
                + r"\s*(?:"
                + UNIT
                + r")",
                part,
                re.I,
            )
        ):
            propose(s["rows"][0]["name"], *qty(amounts[0]))
            continue
        if (
            (REF.search(part) and not ps)
            or (edit and not ps)
            or (edit and re.search("另一|其他|别的|别种", part))
        ):
            ref = where(s.get("last")) or (s["rows"][-1] if s["rows"] else {})
            q, u = qty(amounts[-1] if amounts else None)
            hold(
                "请确认原商品和修改内容",
                part,
                [],
                q or ref.get("qty"),
                u or ref.get("unit", ""),
                "replace" if ref else "set",
                ref.get("name", "") if len(s["rows"]) == 1 else "",
            )
            continue
        if not ps:
            if re.fullmatch(
                "(?:明天|明早|明日|今天|后天|早上|上午|下[午单]|请|帮我|给我|需要|送到|送|要|来|另外|麻烦|[ :])+",
                part,
            ):
                continue
            q, u = qty(amounts[0] if len(amounts) == 1 else None)
            hold("未匹配商品，请核对原话", part, [], q, u)
            continue
        if edit and len(ps) == 2 and (edit.start() > ps[0].start() or cancel):
            old = MATCH[ps[0][0]][0]
            new = MATCH[ps[1][0]]
            r = where(old) or {}
            q, u = qty(amounts[-1] if amounts else None)
            hold(
                "替换商品，确认品规",
                part,
                new,
                q or r.get("qty"),
                u or r.get("unit", ""),
                "replace" if r else "set",
                old if r else "",
            )
            continue
        if len(ps) > 1 and len(amounts) != len(ps):
            hold(
                "多项商品和数量未能逐一对应",
                part,
                list(dict.fromkeys(n for p in ps for n in MATCH[p[0]])),
            )
            continue
        if len(ps) == 1 and len(amounts) > 1:
            hold("有多个数量或规格", part, MATCH[ps[0][0]])
            continue
        if len(ps) > 1:
            tokens = "".join(
                k
                for _, k in sorted(
                    [(p.start(), "p") for p in ps] + [(a.start(), "q") for a in amounts]
                )
            )
            if tokens not in ("pq" * len(ps), "qp" * len(ps)) or cancel or edit:
                hold("多项变更请拆行复核", part, [MATCH[p[0]][0] for p in ps])
                continue
        rest = part
        for t in sorted([*ps, *amounts], key=lambda x: x.start(), reverse=True):
            rest = rest[: t.start()] + rest[t.end() :]
        rest = re.sub(
            r"我想要|我想订|帮忙|明天|明早|明日|今天|后天|早上|上午|下午|中午|晚上|点前|一起送到|一起送|送到|送来|下单|麻烦|师傅|你好|帮我|请|谢谢|另外|还要|给我|我要|我们|需要|换成|改成|改为|改到|改回|换为|调整为|变成|减少到|减到|加到|加上|追加|再来|再加|只要|就要|再要|补上|多加|原来|刚才|那个|改一下|一共|[的要和来送加换改再另了共拿订下给我点哈啊吧嗯也还先]|[\s:×x*+~]",
            "",
            rest,
        )
        for i, p in enumerate(ps):
            opts = MATCH[p[0]]
            q, u = qty(amounts[i] if i < len(amounts) else None)
            if q is None and (m := re.search(NUM, part)):
                value = number(m[0])
                q = value if value <= 1e7 else None
            flag = "原话含额外品规或条件" if rest and amounts else ""
            propose(opts[0], q, u, flag, opts)
    if not changes:
        hold("未提取到订货明细", msg["text"][:100])


def explain(text):
    # Reproduce tokenization. The historical decisions come from the saved event.
    result = []
    for raw in split_chat(text):
        names = [
            {"term": m[0], "choices": [ITEMS[n]["sku"] + " " + n for n in MATCH[m[0]]]}
            for m in PRODUCT.finditer(raw)
        ]
        amounts = [f"{number(m[1]):g} {m[2]}" for m in QTY.finditer(raw)]
        markers = [
            m[0]
            for pat in (CHANGE, CANCEL, ADD, DECREASE, KEEP, REF)
            if (m := pat.search(raw))
        ]
        result.append(dict(raw=raw, names=names, amounts=amounts, markers=markers))
    return result
