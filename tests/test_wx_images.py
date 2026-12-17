import base64
import hashlib
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

from wx_images import file_info, image


class ImageSource(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.chat = "purchase@chatroom"
        self.lid = 42
        self.ts = int(datetime(2026, 12, 13, 11, 45).timestamp())
        self.sub = hashlib.md5(self.chat.encode()).hexdigest()
        self.msg = self.root / "cache" / "2026-12" / "Message" / self.sub
        self.digest = "ab" * 16
        self.packed = b"\x12 " + self.digest.encode()
        self.raw = b"\x89PNG\r\n\x1a\n" + b"x" * 49

    def fetch(self, txt="", typ=3):
        return image(self.root, self.chat, self.lid, self.ts, self.packed, txt, typ)

    def put(self, path, body):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        return path

    def test_wait_for_exact_readable_photo(self):
        folder = self.msg / "ImageTemp"
        self.put(folder / f"41_{self.ts}_hd_temp", self.raw)
        self.put(folder / f"42_{self.ts + 1}_hd_temp", self.raw)
        self.put(
            self.msg.parent / "other" / "ImageTemp" / f"42_{self.ts}_hd_temp", self.raw
        )
        self.assertNotIn("photo", self.fetch())
        self.put(
            self.root
            / "msg"
            / "attach"
            / self.sub
            / "2026-12"
            / "Img"
            / (self.digest + ".dat"),
            b"\x07\x08V2" + b"\0" * 32,
        )
        self.assertIn("专用缓存", self.fetch()["reason"])
        self.put(
            self.msg / "Thumb" / f"42_{self.ts}_thumb.jpg", b"\xff\xd8\xff" + b"t" * 24
        )
        self.assertEqual(self.fetch()["source"], "微信缩略图")
        self.put(folder / f"42_{self.ts}_hd_temp", self.raw)
        self.assertEqual(base64.b64decode(self.fetch()["photo"]), self.raw)

    def test_never_accept_a_link(self):
        target = self.put(self.root / "elsewhere", self.raw)
        dest = self.msg / "ImageTemp" / f"42_{self.ts}_mid_temp"
        dest.parent.mkdir(parents=True)
        try:
            dest.symlink_to(target)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                self.skipTest("Windows 当前账户无权创建符号链接（WinError 1314）")
            raise
        self.assertNotIn("photo", self.fetch())

    def test_image_file_requires_verified_hash(self):
        title = "清单.png"
        xml = (
            "<msg><appmsg><type>6</type><title>"
            + title
            + "</title><md5>"
            + hashlib.md5(self.raw).hexdigest()
            + "</md5></appmsg></msg>"
        )
        self.assertIsNone(file_info(xml.replace(title, "../" + title)))
        self.assertIsNone(file_info(xml.replace(title, "清单.xlsx")))
        folder = self.root / "msg" / "file" / "2026-12"
        self.put(folder / title, self.raw + b"wrong")
        self.assertNotIn("photo", self.fetch(xml, 49))
        self.put(folder / "清单(1).png", self.raw)
        self.assertEqual(self.fetch(xml, 49)["source"], "微信图片文件")
        self.assertNotIn("photo", self.fetch(xml.replace("md5", "unused"), 49))
