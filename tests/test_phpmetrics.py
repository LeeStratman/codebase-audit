"""Where a listed phpmetrics class ends (lib/audit.py, class_end).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import audit  # noqa: E402

FUNCTIONS = [
    {"file": "a.php", "function": "Notes::save", "line": 10, "end": 20},
    {"file": "a.php", "function": "Notes::load", "line": 22, "end": 40},
    {"file": "a.php", "function": "Notes_Admin::render", "line": 50, "end": 90},
    {"file": "b.php", "function": "Notes::other", "line": 1, "end": 200},
]


class ClassEndTest(unittest.TestCase):
    def test_a_class_ends_with_its_last_method_in_its_own_file(self):
        self.assertEqual(audit.class_end(FUNCTIONS, "a.php", "Plugin\\Notes"), 40)

    def test_a_class_whose_name_prefixes_another_takes_only_its_own_methods(self):
        self.assertEqual(audit.class_end(FUNCTIONS, "a.php", "Notes_Admin"), 90)

    def test_a_class_with_no_methods_found_has_no_end(self):
        self.assertIsNone(audit.class_end(FUNCTIONS, "a.php", "Empty"))


if __name__ == "__main__":
    unittest.main()
