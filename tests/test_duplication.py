"""Which duplicated blocks the duplication step reports (lib/audit.py, boilerplate).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import audit  # noqa: E402

# A DataViews field array: lizard matches one entry's end and the next one's
# start against another pair, as it did in a real fields.tsx.
FIELDS = textwrap.dedent("""\
    export const fields = [
    \t{
    \t\tid: 'status',
    \t\tlabel: __( 'Status', 'demo' ),
    \t\telements: optionsFor( 'statuses' ),
    \t\tfilterBy: { operators: [ 'isAny' ] },
    \t\tenableSorting: false,
    \t\tgetValue: ( { item } ) => item.status,
    \t},
    \t{
    \t\tid: 'review',
    \t\tlabel: __( 'Review', 'demo' ),
    \t\telements: optionsFor( 'standings' ),
    \t\tfilterBy: { operators: [ 'is' ] },
    \t\tenableSorting: false,
    \t\tgetValue: ( { item } ) => item.review,
    \t},
    ];
""")

# The same request options pasted into two functions: worth one helper.
FETCHES = textwrap.dedent("""\
    export function save( input ) {
    \treturn fetch( '/api/connections', {
    \t\tmethod: 'POST',
    \t\theaders: { 'Content-Type': 'application/json' },
    \t\tbody: JSON.stringify( input ),
    \t} );
    }
    export function update( input ) {
    \treturn fetch( '/api/connections', {
    \t\tmethod: 'POST',
    \t\theaders: { 'Content-Type': 'application/json' },
    \t\tbody: JSON.stringify( input ),
    \t} );
    }
""")

# Logic repeated in two methods: always reported.
LOGIC = textwrap.dedent("""\
    function a( $rows ) {
    \t$out = [];
    \tforeach ( $rows as $row ) {
    \t\tif ( $row['live'] ) {
    \t\t\t$out[] = $row['id'];
    \t\t}
    \t}
    \treturn $out;
    }
    function b( $rows ) {
    \t$out = [];
    \tforeach ( $rows as $row ) {
    \t\tif ( $row['live'] ) {
    \t\t\t$out[] = $row['id'];
    \t\t}
    \t}
    \treturn $out;
    }
""")


class Boilerplate(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.src = Path(self.dir.name)

    def tearDown(self):
        self.dir.cleanup()

    def block(self, name, text, *spans):
        (self.src / name).write_text(text)
        return [{"file": name, "start": a, "end": b} for a, b in spans]

    def test_field_entries_are_settings_not_duplication(self):
        b = self.block("fields.tsx", FIELDS, (5, 12), (13, 17))
        self.assertTrue(audit.boilerplate(self.src, b))

    def test_function_valued_settings_still_count(self):
        self.assertFalse(audit.is_setting("getValue: ( { item } ) => item.status,"))
        self.assertTrue(audit.is_setting("enableSorting: false,"))
        self.assertTrue(audit.is_setting("label: __( 'Status', 'demo' ),"))

    def test_settings_copied_word_for_word_are_reported(self):
        b = self.block("api.ts", FETCHES, (2, 6), (9, 13))
        self.assertFalse(audit.boilerplate(self.src, b))

    def test_repeated_logic_is_reported(self):
        b = self.block("rows.php", LOGIC, (2, 8), (11, 17))
        self.assertFalse(audit.boilerplate(self.src, b))

    def test_switch_and_ternary_lines_are_not_settings(self):
        for line in ("case 'draft':", "default:", ": fallback,", "? a : b,"):
            self.assertFalse(audit.is_setting(line), line)


class EnclosingFunctionTest(unittest.TestCase):
    FUNCTIONS = [
        {"file": "a.ts", "function": "outer", "line": 1, "end": 40},
        {"file": "a.ts", "function": "inner", "line": 10, "end": 20},
        {"file": "b.ts", "function": "other", "line": 1, "end": 40},
        {"file": "a.ts", "function": "old_run", "line": 1},
    ]

    def test_innermost_function_holding_the_copy_names_it(self):
        self.assertEqual(audit.enclosing_function(self.FUNCTIONS, {"file": "a.ts", "start": 12, "end": 15}), "inner")

    def test_a_copy_outside_the_inner_function_takes_the_outer(self):
        self.assertEqual(audit.enclosing_function(self.FUNCTIONS, {"file": "a.ts", "start": 25, "end": 30}), "outer")

    def test_a_copy_outside_every_function_has_no_name(self):
        self.assertIsNone(audit.enclosing_function(self.FUNCTIONS, {"file": "a.ts", "start": 45, "end": 50}))


if __name__ == "__main__":
    unittest.main()
