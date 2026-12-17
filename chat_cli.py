"""Analyze fictional multimodal conversations or a wechat-cli text history pipe.
No account access or database writes. Only bundled samples can be opened as files.
"""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import wave

from engine import apply
from server import STATIC, recognize
from wx_match import orderlike

# All people, groups, conversations and attachments below are fictional.
# Time, group role, attachment (empty for text), annotated transcript if available.
CASES = {
    "school": (
        "永联实验学校 · 配送群",
        "陈老师",
        [
            ("07:52", "仓管员", "", "早上好，今天还是从东门收货吗？"),
            ("07:53", "陈老师", "list.png", "食堂采购单\n西红柿20斤\n鸡蛋2板\n青菜8斤"),
            ("07:54", "陈老师", "change.wav", "西红柿改成12斤，另外加5斤土豆"),
            ("07:55", "陈老师", "sim-extra.csv", ""),
            ("07:56", "陈老师", "", "青菜不要了，鸡蛋照旧"),
            ("07:57", "陈老师", "", "面条2包，明早一起送"),
            ("07:58", "仓管员", "", "收到，我再和食堂确认品种。"),
        ],
    ),
    "rice": (
        "江湾小学 · 粮油配送群",
        "周老师",
        [
            ("08:01", "周老师", "", "早上好，今天的需求在表里。"),
            ("08:02", "周老师", "sim-rice.csv", ""),
            ("08:03", "仓管员", "", "昨天的回单已收到。"),
            ("08:05", "周老师", "sim-rice.wav", "再加二十袋大米"),
            ("08:06", "周老师", "", "谢谢"),
        ],
    ),
    "review": (
        "滨江食堂 · 采购群",
        "许师傅",
        [
            ("09:10", "许师傅", "", "西红柿20斤，鸡蛋2板"),
            ("09:11", "许师傅", "sim-reduce.wav", "番茄少送八斤，鸡蛋照旧"),
            ("09:12", "许师傅", "", "西红柿20斤，鸡蛋2板"),
            ("09:13", "许师傅", "", "刚才那个改到八斤"),
            ("09:14", "许师傅", "", "鸡蛋改成两箱"),
            ("09:15", "李老师", "", "西红柿再加五斤"),
        ],
    ),
}


def blank():
    return {"seq": 0, "rows": [], "pending": [], "messages": []}


def analyze_one(state, event):
    m = {
        "id": len(state["messages"]) + 1,
        "text": event["text"],
        "hash": event.get("hash", ""),
    }
    apply(state, m)
    state["messages"].append(m)
    event.update(mid=m["id"], changes=m["changes"])


def analyze(case, recognize_media=False):
    chat, buyer, entries = CASES[case]
    state = blank()
    events = []
    for clock, who, asset, annotation in entries:
        event = dict(
            time=clock, author=who, kind="text", text=annotation, source="群聊文字"
        )
        if asset:
            path = STATIC / asset
            raw = path.read_bytes()
            ext = path.suffix[1:]
            kind = {"png": "image", "wav": "voice", "csv": "file"}[ext]
            event.update(
                kind=kind,
                name=asset,
                hash=hashlib.sha256(raw).hexdigest(),
                url="/" + asset,
            )
            if ext == "wav":
                with wave.open(str(path)) as audio:
                    event["seconds"] = round(
                        audio.getnframes() / audio.getframerate(), 1
                    )
            if kind == "file" or recognize_media:
                event["source"] = {
                    "file": "CSV 原表",
                    "image": "本机 OCR",
                    "voice": "本机 Whisper",
                }[kind]
                try:
                    result = recognize(path, ext, raw)[1].strip()
                except (OSError, ValueError, subprocess.SubprocessError):
                    result = ""
                event["text"] = result
                if not result:
                    event["error"] = "未获得识别结果，请检查本机环境，或切回样例标注"
            else:
                event["source"] = "样例标注"
        events.append(event)
        if who != buyer:
            event["ignored"] = "其他发言人，未并入本单"
        elif event["kind"] == "text" and not orderlike(annotation):
            event["ignored"] = "未发现订货指令"
        elif "error" not in event:
            analyze_one(state, event)
    return dict(
        case=case,
        chat=chat,
        buyer=buyer,
        events=events,
        rows=state["rows"],
        pending=state["pending"],
        analyzed=len(state["messages"]),
        local=recognize_media,
    )


def history_summary(doc):
    """Only emit counts for externally supplied CLI history, never names or raw messages."""
    if not isinstance(doc, dict) or not isinstance(doc.get("messages"), list):
        raise ValueError("需要 wechat-cli history --type text --format json 的输出")
    if doc.get("type") not in ("text", 1, "文本") or doc.get("failures"):
        raise ValueError("请限定为纯文字，检查消息读取是否完整")
    groups = {}
    unknown = 0
    count = 0
    # CLI history is printed chronologically. Keep its original order within one minute.
    for line in doc["messages"]:
        match = (
            re.fullmatch(
                r"\[(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?)\] ([^\n]+?): (.+)",
                line,
                re.S,
            )
            if isinstance(line, str)
            else None
        )
        if not match or "\n  ↳" in line:
            unknown += 1
            continue
        day, clock, speaker, body = match.groups()
        if orderlike(body):
            groups.setdefault((day, speaker), []).append((clock, body))
            count += 1
    pending = rows = 0
    for entries in groups.values():
        state = blank()
        for clock, body in sorted(entries, key=lambda v: v[0]):
            analyze_one(state, {"text": body})
        pending += len(state["pending"])
        rows += len(state["rows"])
    return {
        "范围": "仅本次提供的文字记录，按日期和发言人分组",
        "记录": len(doc["messages"]),
        "疑似订货消息": count,
        "无法拆分或含引用": unknown,
        "分组": len(groups),
        "草稿商品行": rows,
        "待核项": pending,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="永润智配 · 微信接单分析")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--case", choices=CASES, help="读取内置虚构群聊（默认 school）")
    group.add_argument(
        "--stdin",
        action="store_true",
        help="从标准输入分析 wechat-cli 的纯文字 JSON，仅输出统计",
    )
    parser.add_argument(
        "--recognize",
        action="store_true",
        help="实际识别模拟图片和语音，默认使用人工标注",
    )
    args = parser.parse_args()
    if args.stdin:
        if args.recognize:
            parser.error("真实文字管道不读取附件")
        try:
            result = history_summary(json.load(sys.stdin))
        except (ValueError, TypeError, AttributeError):
            parser.error(
                "请传入 wechat-cli history --type text --format json 返回的完整记录"
            )
    else:
        result = analyze(args.case or "school", args.recognize)
    print(json.dumps(result, ensure_ascii=False, indent=2))
