"""Read-only adapter for the installed wechat-cli. No raw contact IDs, XML or attachment paths leave this worker."""

import base64
import hashlib
import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from datetime import datetime
from pathlib import Path

from wechat_cli.core.contacts import get_contact_names, get_self_username
from wechat_cli.core.context import AppContext
from wechat_cli.core.messages import decompress_content

from wx_images import file_info, image
from wx_match import orderlike


def uid(*parts):
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode()).hexdigest()[
        :32
    ]


def connect(file):
    return closing(
        sqlite3.connect(Path(file).resolve().as_uri() + "?mode=ro", uri=True, timeout=4)
    )


def voice(app, chat, lid, ts, sid):
    # Only a voice matching both the precise message and conversation is eligible.
    for key in sorted(
        k for k in app.all_keys if re.fullmatch(r"message/media_[0-9]+[.]db", k)
    ):
        path = app.cache.get(key)
        if path:
            result = voice_in_db(path, chat, lid, ts, sid)
            if result:
                return result
    return None


def voice_in_db(path, chat, lid, ts, sid):
    with connect(path) as con:
        row = con.execute(
            """SELECT voice_data FROM VoiceInfo
         WHERE chat_name_id=(SELECT rowid FROM Name2Id WHERE user_name=?)
         AND create_time=? AND local_id=? AND (?=0 OR svr_id=? OR svr_id=0) AND length(voice_data)<3000000""",
            (chat, ts, lid, sid, sid),
        ).fetchone()
        if row and row[0] and b"#!SILK" in row[0][:11]:
            return base64.b64encode(row[0]).decode()


def reader(b):
    app = AppContext()
    names = get_contact_names(app.cache, app.decrypted_dir)
    own = get_self_username(app.db_dir, app.cache, app.decrypted_dir)
    account = uid(Path(app.db_dir).parent.name)
    chats = {}
    with connect(app.cache.get("session/session.db")) as db:
        for name, ts in db.execute(
            "SELECT username,last_timestamp FROM SessionTable WHERE last_timestamp>0 ORDER BY last_timestamp DESC"
        ):
            if (
                not name
                or name.startswith(
                    ("gh_", "@", "weixinteam", "newsapp", "weixinreminder")
                )
                or name
                in (
                    "weixin",
                    "fmessage",
                    "brandsessionholder",
                    "notification_messages",
                    "notification_messages_fold",
                    "medianote",
                    "floatbottle",
                    "masssendapp",
                    "appbrandcustomerservicemsg",
                    "weixinfile",
                    "qqmail",
                    "notifymessage",
                    "feedsapp",
                    "blogapp",
                )
            ):
                continue
            if "@" in name and not name.endswith(("@chatroom", "@openim")):
                continue
            cid = uid(account, name)
            chats[cid] = (
                name,
                dict(
                    id=cid,
                    name=names.get(name, name),
                    group=name.endswith("@chatroom"),
                    time=datetime.fromtimestamp(ts).strftime("%m-%d %H:%M"),
                ),
            )
    if b["op"] == "sessions":
        return dict(chats=[v[1] for v in chats.values()], now=int(time.time()))
    sel = set(b["chats"])
    if not sel or not sel.issubset(chats):
        return dict(error="会话列表已变化，请重新选择")
    start = int(b["start"])
    end = int(b["end"])
    tables = {"Msg_" + hashlib.md5(chats[k][0].encode()).hexdigest(): k for k in sel}
    before = tuple(b.get("before") or [end + 1, 0, ""])
    take = int(b.get("limit", 401))
    records = {}
    unavailable = 0
    found = set()
    for shard in app.msg_db_keys:
        path = app.cache.get(shard)
        if not path:
            unavailable += 1
            continue
        with connect(path) as con:
            present = {
                row[0]
                for row in con.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'"
                )
            }
            senders = dict(con.execute("SELECT rowid,user_name FROM Name2Id"))
            for table in present.intersection(tables):
                cid = tables[table]
                chat, meta = chats[cid]
                found.add(cid)
                query = f"""SELECT local_id, server_id, local_type, create_time, real_sender_id, message_content, WCDB_CT_message_content, sort_seq, packed_info_data
                FROM [{table}] WHERE create_time BETWEEN ? AND ? AND (local_type & 4294967295) IN (1,3,34,49)
                ORDER BY create_time DESC,sort_seq DESC,local_id DESC"""
                n = 0
                for (
                    lid,
                    sid,
                    typ,
                    ts,
                    sender,
                    body,
                    compression,
                    seq,
                    packed,
                ) in con.execute(query, (start, min(end, before[0]))):
                    typ = typ & 0xFFFFFFFF
                    key = (
                        uid(cid, "srv", str(sid)) if sid else uid(cid, "local", ts, lid)
                    )
                    rank = [ts, int(seq or lid), key]
                    if tuple(rank) >= before:
                        continue
                    who = senders.get(sender, "")
                    txt = decompress_content(body, compression) or ""
                    if meta["group"] and ":\n" in txt:
                        prefix, body_text = txt.split(":\n", 1)
                        if prefix == who or not who or who == chat:
                            txt = body_text
                            who = prefix
                    mine = bool(own and who == own) or (
                        not meta["group"] and bool(who) and who != chat
                    )
                    if mine and not b.get("mine"):
                        continue
                    if meta["group"] and (not who or who == chat):
                        continue
                    if typ == 1:
                        if not txt.strip() or txt.lstrip().startswith(
                            ("<?xml", "<msg>")
                        ):
                            continue
                        if b["mode"] == "orders" and not orderlike(txt):
                            continue
                    elif typ == 49 and not file_info(txt):
                        continue
                    if b.get("image"):
                        if key != b["image"] or typ not in (3, 49):
                            continue
                        return image(
                            Path(app.db_dir).parent, chat, lid, ts, packed, txt, typ
                        )
                    if b.get("voice"):
                        if key != b["voice"] or typ != 34:
                            continue
                        return dict(audio=voice(app, chat, lid, ts, sid or 0))
                    stamp = datetime.fromtimestamp(ts)
                    records[key] = dict(
                        id=key,
                        cid=cid,
                        chat=meta["name"],
                        author="我"
                        if mine
                        else names.get(
                            who, "群成员" if meta["group"] else meta["name"]
                        ),
                        group=meta["group"],
                        sender=uid(cid, who if meta["group"] else chat),
                        mine=mine,
                        at=stamp.strftime("%Y-%m-%d %H:%M:%S"),
                        ts=ts,
                        rank=rank,
                        kind={1: "text", 3: "image", 34: "voice", 49: "image"}[typ],
                        text=txt.strip() if typ == 1 else "",
                    )
                    n += 1
                    if len(records) > take * 4:
                        records = {
                            r["id"]: r
                            for r in sorted(
                                records.values(), key=lambda t: t["rank"], reverse=True
                            )[:take]
                        }
                    if n >= take:
                        break
    results = sorted(records.values(), key=lambda x: x["rank"], reverse=True)
    return dict(rows=results[:take], unavailable=unavailable, missing=len(sel - found))


if __name__ == "__main__":
    try:
        result = reader(json.load(sys.stdin))
    except Exception:
        result = dict(
            error="本机微信记录暂时不可用，请检查 wechat-cli 是否已配置并能读取当前微信账号"
        )
    print(json.dumps(result, ensure_ascii=False))
