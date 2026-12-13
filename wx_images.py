"""Exact, local media matching. Never choose a nearby photo or follow a path from chat XML."""

import base64
import hashlib
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

MAX_BYTES = 15 * 1024 * 1024
EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".heic",
    ".heif",
    ".png",
    ".webp",
    ".bmp",
    ".tif",
    ".tiff",
}


def image_type(data):
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    if data[4:12] in (b"ftypheic", b"ftypheix", b"ftypmif1"):
        return "heic"
    if data.startswith((b"II*\0", b"MM\0*")):
        return "tiff"
    if data.startswith(b"BM"):
        return "bmp"
    return ""


def file_info(text):
    """WeChat images sent as ordinary file attachments (appmsg type 6)."""
    if len(text) > 1000000 or "<!DOCTYPE" in text or "<!ENTITY" in text:
        return None
    try:
        root = ET.fromstring(text.strip())
    except (ValueError, ET.ParseError):
        return None
    a = root if root.tag == "appmsg" else root.find(".//appmsg")
    if a is None or a.findtext("type") != "6":
        return None
    title = (a.findtext("title") or "").strip()
    if (
        not title
        or len(title) > 252
        or any(s in title for s in ("/", "\\", "\x00"))
        or Path(title).suffix.lower() not in EXTENSIONS
    ):
        return None
    md5 = (
        (
            a.findtext("md5")
            or a.findtext("appattach/md5")
            or a.findtext("appattach/filemd5")
            or ""
        )
        .lower()
        .strip()
    )
    return title, md5 if re.fullmatch(r"[0-9a-f]{32}", md5) else ""


def candidates(root, chat, lid, stamp, packed, text, typ):
    ym = datetime.fromtimestamp(stamp).strftime("%Y-%m")
    sub = hashlib.md5(chat.encode()).hexdigest()
    place = root / "cache" / ym / "Message" / sub
    ident = f"{int(lid)}_{int(stamp)}"
    # A file attachment is verified by content hash, never by its display name alone.
    if typ == 49:
        found = file_info(text)
        if found and found[1]:
            filename, digest = found
            folder = root / "msg" / "file" / ym
            yield folder / filename, "微信图片文件", digest
            if folder.is_dir():
                for p in folder.iterdir():
                    if (
                        p.name.startswith(Path(filename).stem + "(")
                        and p.suffix.lower() == Path(filename).suffix.lower()
                    ):
                        yield p, "微信图片文件", digest
    else:
        digests = re.findall(
            rb"(?<![0-9a-fA-F])[a-fA-F0-9]{32}(?![0-9a-fA-F])", packed or b""
        )
        for digest in dict.fromkeys(digests):
            stem = digest.decode().lower()
            for suf in ("_h.dat", ".dat", ".jpg", ".png"):
                yield (
                    root / "msg" / "attach" / sub / ym / "Img" / (stem + suf),
                    "微信原图",
                    "",
                )
            yield place / "Bubble" / (stem + "_b.dat"), "微信图片", ""
    for suffix in (
        "_hd_temp_convert",
        "_hd_temp",
        "_mid_temp_convert",
        "_mid_temp",
        "_temp_convert",
        "_temp",
    ):
        yield place / "ImageTemp" / (ident + suffix), "微信已加载图片", ""
    for ext in ("jpg", "png", "jpeg"):
        yield place / "Thumb" / (ident + "_thumb." + ext), "微信缩略图", ""


def image(root, chat, lid, stamp, packed, text, typ):
    root = Path(root).resolve()
    restricted = False
    for p, source, expected in candidates(root, chat, lid, stamp, packed, text, typ):
        try:
            if (
                not p.is_file()
                or p.is_symlink()
                or not p.resolve().is_relative_to(root)
            ):
                continue
            stat = p.stat()
            if not 16 <= stat.st_size <= MAX_BYTES:
                continue
            with p.open("rb") as f:
                head = f.read(24)
                ext = image_type(head)
                if not ext:
                    restricted = True
                    continue
                data = head + f.read(MAX_BYTES)
            if len(data) != stat.st_size or p.stat().st_mtime_ns != stat.st_mtime_ns:
                continue
            if expected and hashlib.md5(data).hexdigest() != expected:
                continue
            return dict(photo=base64.b64encode(data).decode(), source=source, ext=ext)
        except (OSError, ValueError):
            continue
    return dict(
        reason="仅找到微信专用缓存，可尝试在电脑微信点开原图"
        if restricted
        else "等待电脑微信加载图片"
    )
