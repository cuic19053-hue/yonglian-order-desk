import tempfile
import unittest
from pathlib import Path

import server as app
from engine import number


class Order(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.old = app.DATA
        self.addCleanup(setattr, app, "DATA", self.old)
        app.DATA = Path(self.tmp.name)
        app.init()
        self.s = self.new()

    def new(self, name="食堂甲"):
        with app.database() as db:
            return app.create(db, name)

    def add(self, t):
        with app.database() as db:
            app.ingest(db, self.s, t)

    def do(self, action, **kw):
        with app.database() as db:
            self.s = app.change(db, self.s, dict(action=action, **kw))

    def cart(self):
        return [(r["name"], r["qty"], r["unit"]) for r in self.s["rows"]]

    def test_correction(self):
        self.add("细面20斤")
        self.add("改成十二斤")
        self.assertEqual(self.cart(), [("细面", 12, "斤")])
        self.add("细面不要了，换成手擀面")
        self.assertEqual(self.s["pending"][0]["target"], "细面")
        self.do(
            "review",
            pid=1,
            mode="replace",
            target="细面",
            name="手擀面",
            qty=12,
            unit="斤",
        )
        self.assertEqual(self.cart(), [("手擀面", 12, "斤")])

    def test_voice_without_punctuation(self):
        self.add("西红柿20斤")
        self.add("西紅柿改成12斤另外加5斤土豆")
        self.assertEqual(self.cart(), [("西红柿", 12, "斤"), ("土豆", 5, "斤")])
        self.assertFalse(self.s["pending"])

    def test_mixed(self):
        self.add(
            "陈老师：先来两板鸡蛋，番茄10斤，土豆3公斤\n08:55 陈老师：西红柿改成十二斤，另外加五斤青菜"
        )
        self.assertEqual(
            self.cart(),
            [
                ("鸡蛋", 2, "板"),
                ("西红柿", 12, "斤"),
                ("土豆", 3, "公斤"),
                ("青菜", 5, "斤"),
            ],
        )

    def test_ambiguity(self):
        self.add("面条二包，明早一起送")
        self.assertFalse(self.cart())
        self.assertIn("细面", self.s["pending"][0]["choices"])
        with self.assertRaises(ValueError):
            self.do("confirm")
        with self.assertRaises(ValueError):
            app.export(self.s)

    def test_unknown(self):
        self.add("有机红富士4件，鸭蛋，青菜 3，土豆3斤半")
        self.assertFalse(self.cart())
        self.assertEqual(len(self.s["pending"]), 4)

    def test_repeat(self):
        self.add("细面 20 斤")
        self.add("细面20斤。")
        self.add("再加五斤细面\n再加五斤细面")
        self.assertEqual(self.cart(), [("细面", 25, "斤")])
        self.assertEqual(len(self.s["pending"]), 2)

    def test_decimal_and_units(self):
        self.add("鸡蛋1.5斤")
        self.add("鸡蛋15斤")
        self.add("鸡蛋改成12板")
        self.assertEqual(self.cart(), [("鸡蛋", 1.5, "斤")])
        self.assertEqual(
            [p["reason"] for p in self.s["pending"]],
            ["追加还是改量？", "单位变化，请核实"],
        )

    def test_referent(self):
        self.add("鸡蛋一板，细面3斤")
        self.add("改成2斤")
        self.assertEqual(len(self.s["pending"]), 1)
        self.add("刚才那个不要了，换成另外一种")
        self.assertEqual(len(self.cart()), 2)
        self.assertEqual(len(self.s["pending"]), 2)

    def test_cancel(self):
        self.add("鸡蛋一板")
        self.add("鸡蛋不要了")
        self.assertFalse(self.cart())

    def test_history(self):
        self.add("牛奶2箱")
        self.do("confirm")
        with self.assertRaises(ValueError):
            self.add("再加一箱牛奶")
        self.do("reopen")
        self.add("牛奶改成三箱")
        with app.database() as db:
            s = app.load(db, self.s["id"])
        self.assertEqual(s["rows"][0]["qty"], 3)
        self.do("undo")
        self.assertEqual(self.cart(), [("牛奶", 2, "箱")])

    def test_favorites(self):
        self.add("手擀面2包")
        self.do("confirm")
        self.s = self.new()
        self.add("面条2包")
        self.assertEqual(self.s["pending"][0]["common"], ["手擀面"])
        self.assertEqual(self.s["pending"][0]["choices"][0], "手擀面")
        self.s = self.new("乙学校")
        self.add("面条2包")
        self.assertEqual(self.s["pending"][0]["common"], [])

    def test_numbers(self):
        self.assertEqual(
            [number(s) for s in ("二十五", "半", "二百零一", "十二点五")],
            [25, 0.5, 201, 12.5],
        )

    def test_missing_source(self):
        self.add("土豆改成十五斤")
        self.assertFalse(self.cart())
        self.assertEqual(len(self.s["pending"]), 1)
