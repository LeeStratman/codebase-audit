"""Which references past a surface the modules step lists (lib/modules.py, worst_breaks).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import modules  # noqa: E402

BY_ID = {"mod:Core": "Core"}


def brk(target, path="a.php", line=1, end=None):
    return {"fromModuleId": None, "toModuleId": "mod:Core", "targetId": target, "kind": "calls",
            "location": {"path": path, "startLine": line, "endLine": end or line}}


FEED = "php:core/feed.php#App\\Core\\Feed"


class ReachedTest(unittest.TestCase):
    def test_a_member_target_names_its_class_and_member(self):
        self.assertEqual(modules.reached(FEED + "::health"),
                         {"unit": "Feed", "member": "health", "unit_file": "core/feed.php"})

    def test_a_target_without_a_symbol_is_named_by_its_file(self):
        self.assertEqual(modules.reached("php:core/boot.php")["unit"], "boot.php")


class WorstBreaksTest(unittest.TestCase):
    def test_the_most_reached_unit_comes_first_with_its_total(self):
        rows = modules.worst_breaks([brk("php:core/x.php#X", line=9)] + [brk(FEED, line=n) for n in (3, 4)], BY_ID)
        self.assertEqual([(r["unit"], r["unit_reached"]) for r in rows], [("Feed", 2), ("Feed", 2), ("X", 1)])

    def test_one_unit_shows_at_most_a_few_references(self):
        rows = modules.worst_breaks([brk(FEED, line=n) for n in range(1, 10)], BY_ID)
        self.assertEqual(len(rows), modules.BREAKS_PER_UNIT)

    def test_a_break_keeps_its_end_line(self):
        self.assertEqual(modules.worst_breaks([brk(FEED, line=5, end=8)], BY_ID)[0]["end"], 8)


if __name__ == "__main__":
    unittest.main()
