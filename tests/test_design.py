"""Where the design step's findings sit in a file (lib/design.py, run_design).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import design  # noqa: E402

HANDLER = textwrap.dedent("""\
    <?php
    /*
     * A block comment
     * over three lines.
     */
    class Notes_Handler {

    \tpublic function __construct() {
    \t\tadd_action( 'init', array( $this, 'init' ) );
    \t}

    \tpublic function save() {
    \t\tglobal $wpdb, $notes_state;
    \t\t$id = $_POST['id'];
    \t\t$wpdb->query( 'DELETE' ); // gone
    \t}
    }
""")
PLUGIN = "<?php\n/*\n * Plugin Name: Notes\n */\nadd_action( 'init', 'notes_init' );\nadd_filter( 'x', 'y' );\n"


def run(files: dict[str, str]) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name, text in files.items():
            (root / name).write_text(text)
        ctx = SimpleNamespace(prod_files=[root / n for n in files], test_files=[], src=root,
                              rel=lambda f: str(Path(f).relative_to(root)))
        return design.run_design(ctx)


class FindingLinesTest(unittest.TestCase):
    def setUp(self):
        self.r = run({"notes.php": PLUGIN, "class-handler.php": HANDLER})

    def test_comments_are_stripped_without_moving_the_lines_after_them(self):
        self.assertEqual(self.r["db_top"][0]["lines"], [15])

    def test_request_input_records_its_line(self):
        self.assertEqual(self.r["input_top"][0]["lines"], [14])

    def test_a_global_records_the_line_it_is_declared_on(self):
        self.assertEqual(self.r["custom_global_top"][0]["lines"], [13])

    def test_a_constructor_that_adds_hooks_spans_its_body(self):
        ctor = self.r["constructors_with_hooks_list"][0]
        self.assertEqual((ctor["class"], ctor["line"], ctor["end"]), ("Notes_Handler", 8, 10))


class StripCommentsTest(unittest.TestCase):
    def test_a_block_comment_keeps_its_newlines(self):
        self.assertEqual(design.strip_comments("a\n/* x\ny */b"), "a\n\nb")


if __name__ == "__main__":
    unittest.main()
