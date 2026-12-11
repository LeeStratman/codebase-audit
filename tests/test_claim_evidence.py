"""The evidence Fix-first's calibration weighs claims against: switched-off checks and their reasons
(lib/design.py), the project's own escaping functions (lib/audit.py), Semgrep's taint rules, the
web-root and open-endpoint claims (lib/webroot.py, lib/wpauth.py), and who writes a global.

Run: .venv/bin/python -m unittest discover -s tests
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

LIB = Path(__file__).resolve().parent.parent / "lib"
sys.path.insert(0, str(LIB))
import audit  # noqa: E402
import design  # noqa: E402
import webroot  # noqa: E402
import wpauth  # noqa: E402


class CheckExceptions(unittest.TestCase):
    def test_reads_the_reason_after_the_double_dash(self):
        raw = "<?php\n$wpdb->query( $sql ); // phpcs:ignore WordPress.DB.PreparedSQL.NotPrepared -- built from placeholders above\n"
        [x] = design.check_exceptions("a.php", raw)
        self.assertEqual((x["tool"], x["line"], x["checks"]), ("phpcs", 2, ["WordPress.DB.PreparedSQL.NotPrepared"]))
        self.assertEqual(x["reason"], "built from placeholders above")

    def test_falls_back_to_the_comment_above(self):
        raw = "<?php\n// Table name comes from $wpdb->prefix, never input.\n// phpcs:disable WordPress.DB.DirectDatabaseQuery\n$x = 1;\n"
        [x] = design.check_exceptions("a.php", raw)
        self.assertEqual(x["reason"], "Table name comes from $wpdb->prefix, never input.")

    def test_bare_ignore_and_nosemgrep(self):
        raw = "<?php\necho $a; // phpcs:ignore\n// nosemgrep: echoed-request -- value escaped by the caller\necho $b;\n"
        phpcs, semgrep = design.check_exceptions("a.php", raw)
        self.assertEqual((phpcs["checks"], phpcs["reason"]), (["*"], ""))
        self.assertEqual((semgrep["tool"], semgrep["checks"], semgrep["reason"]),
                         ("semgrep", ["echoed-request"], "value escaped by the caller"))

    def test_keeps_the_old_prepared_sql_shape(self):
        raw = "<?php\n// phpcs:ignore WordPress.DB.PreparedSQL.InterpolatedNotPrepared -- placeholders only\n"
        [x] = design.db_sql_suppressions(design.check_exceptions("a.php", raw))
        self.assertEqual((x["sniffs"], x["reason"]), (["PreparedSQL"], "placeholders only"))


class ReasonNear(unittest.TestCase):
    def test_trailing_comment_then_docblock_above(self):
        raw = "<?php\n/**\n * Public: lists published events only.\n * @return array\n */\nregister_rest_route('a', '/b', []);\n$x = 1; // cron only\n"
        self.assertEqual(design.reason_near(raw, 6), "Public: lists published events only.")
        self.assertEqual(design.reason_near(raw, 7), "cron only")
        self.assertEqual(design.reason_near(raw, 99), "")


class Globals(unittest.TestCase):
    def test_assignment_is_a_write_and_a_comparison_is_not(self):
        self.assertTrue(design.writes_var("$cfg['a'] = 1;", "cfg"))
        self.assertTrue(design.writes_var("$GLOBALS['cfg'] = [];", "cfg"))
        self.assertFalse(design.writes_var("if ($cfg == 1) echo $cfg;", "cfg"))


class Claims(unittest.TestCase):
    def test_a_guessed_web_root_is_unchecked(self):
        self.assertEqual(webroot.served_claim("targets.json web_root")["state"], "confirmed")
        self.assertEqual(webroot.served_claim("conventional public folder")["state"], "unchecked")

    def test_open_endpoint_claim_follows_writes_and_methods(self):
        self.assertEqual(wpauth.open_claim("WP_REST_Server::READABLE", [], True)["state"], "weakened")
        self.assertEqual(wpauth.open_claim(None, [], True)["state"], "weakened")  # register_rest_route defaults to GET
        self.assertEqual(wpauth.open_claim("'POST'", [], True)["state"], "unchecked")
        self.assertEqual(wpauth.open_claim("GET", ["update_option"], True)["state"], "confirmed")
        self.assertEqual(wpauth.open_claim(None, None, False)["state"], "unchecked")

    def test_semgrep_taint_comes_from_the_rule_not_the_output(self):
        ids = {"injection-sql"}
        self.assertTrue(audit.semgrep_taint("x.config.injection-sql", ids))
        self.assertTrue(audit.semgrep_taint("php.lang.security.tainted-sql-string", ids))
        self.assertIsNone(audit.semgrep_taint("php.lang.security.curl-ssl-verifypeer-off", ids))
        self.assertIn("injection-sql", audit.taint_rule_ids())


class ProjectEscapers(unittest.TestCase):
    def test_reads_custom_functions_from_the_projects_phpcs_xml(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "phpcs.xml.dist").write_text(
                '<ruleset><rule ref="WordPress.Security.EscapeOutput"><properties>'
                '<property name="customEscapingFunctions" type="array"><element value="My_Esc"/></property>'
                '<property name="customSanitizingFunctions" value="clean_a, clean_b"/>'
                '</properties></rule></ruleset>')
            self.assertEqual(audit.project_escapers(SimpleNamespace(src=Path(d))), {"my_esc", "clean_a", "clean_b"})


class WpauthWrites(unittest.TestCase):
    """The scanner's writes list, one helper deep, for REST callbacks and nopriv handlers."""

    def scan(self, code):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "p.php").write_text(code)
            out = subprocess.run(["php", str(LIB / "wpauth_scan.php"), d, str(Path(d, "p.php"))],
                                 capture_output=True, check=True).stdout
            return json.loads(out)

    def test_read_only_route_and_writing_handler(self):
        out = self.scan("""<?php
register_rest_route('ev/v1', '/list', ['methods' => 'GET', 'callback' => 'ev_list', 'permission_callback' => '__return_true']);
function ev_list() { return get_posts(['post_type' => 'event']); }
add_action('wp_ajax_nopriv_vote', 'ev_vote');
function ev_vote() { ev_save(); }
function ev_save() { global $wpdb; $wpdb->insert('votes', []); }
add_action('wp_ajax_nopriv_x', $handler);
""")
        [route] = out["rest"]
        self.assertEqual(route["writes"], [])
        vote, unknown = out["hooks"]
        self.assertEqual(vote["writes"], ["insert"])
        self.assertIsNone(unknown["writes"])


if __name__ == "__main__":
    unittest.main()
