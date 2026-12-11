"""Where a mismatched doc comment is reported (lib/comments.py, doc_mismatches).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import textwrap
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import comments  # noqa: E402

PHP = textwrap.dedent("""\
    <?php
    class Notes {
    \t/**
    \t * Saves a note.
    \t *
    \t * @param int $post_id The post.
    \t */
    \tpublic function save( $id ) {
    \t}
    }
""")


class DocMismatchLinesTest(unittest.TestCase):
    def test_a_mismatch_records_where_its_doc_comment_starts_and_the_function_line(self):
        [found] = comments.doc_mismatches(comments.lex(PHP, "php"), PHP, "notes.php", "php")
        self.assertEqual((found["doc_line"], found["line"]), (3, 8))


if __name__ == "__main__":
    unittest.main()
