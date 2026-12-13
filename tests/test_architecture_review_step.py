"""The architecture review step (lib/architecture_review.py): when it runs, what it reviews, and what it reports.

`claude -p` is faked at its boundary (claude_cli.ask_claude, as imported by the step).

Run: .venv/bin/python -m unittest discover -s tests
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import architecture_review as ar  # noqa: E402

INVOICE = "app/billing/invoice.php"
REPORT = "app/reports/report.php"
SHARED = "shared/db.php"
SOURCES = {INVOICE: 120, REPORT: 60, SHARED: 40}
APPS = {"apps": [{"name": "Billing", "include": ["app/billing/**"], "tests": []},
                 {"name": "Reports", "include": ["app/reports/**"], "tests": []}],
        "rest": "Shared platform", "source": "config/architecture/shop.json subapps"}
NO_TARGET = "no-such-target-for-tests"


def compass_answer(ref):
    review = {"overview": "Fine.",
              "current": {"style": "layered", "verdict": "drift", "rationale": "r", "modules": [], "violations": [],
                          "healthy": []},
              "direction": {"style": "layered", "rationale": "r", "layers": [], "dependency_rules": [], "folders": []},
              "first_moves": [{"title": "Split", "explanation": "e", "refs": [ref], "why_first": "w",
                               "next_skill": "refactor-safely", "depends_on": [], "done_when": "d"}]}
    return {"envelope": {"total_cost_usd": 0.5, "duration_ms": 3000}, "raw": review, "skills": [f"lattice:{ar.SKILL}"]}


def claude_failed(reason="claude -p took longer than 900s"):
    return {"status": "error", "reason": reason}


class Export:
    """A throwaway audit context: an export with SOURCES in it and a raw/ folder with a code map."""

    def __init__(self, cfg=None, code_map=True):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        src, raw = root / "src", root / "out" / "raw"
        raw.mkdir(parents=True)
        for path, lines in SOURCES.items():
            (src / path).parent.mkdir(parents=True, exist_ok=True)
            (src / path).write_text("x\n" * lines)
        if code_map:
            (raw / "architecture.json").write_text(json.dumps({"issues": []}))
        self.ctx = SimpleNamespace(name=NO_TARGET, cfg=cfg or {}, src=src, raw=raw, results={},
                                   prod_files=[src / p for p in SOURCES])

    def close(self):
        self.tmp.cleanup()


class StepTestCase(unittest.TestCase):
    def setUp(self):
        self.export = Export()
        self.addCleanup(self.export.close)
        self.installed("architecture_review.shutil.which", "/usr/local/bin/claude")
        self.installed("architecture_review.lattice_version", "2.1.0")

    def installed(self, target, value):
        patcher = mock.patch(target, return_value=value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def run_step(self, answers, desc=None):
        with mock.patch("architecture_review.description", return_value=desc), \
             mock.patch("architecture_review.ask_claude", side_effect=answers):
            return ar.run_architecture_review(self.export.ctx)


class GateTest(StepTestCase):
    def test_a_target_can_turn_the_step_off(self):
        reason = ar.gate(self.export.ctx, {**ar.DEFAULTS, "enabled": False})

        self.assertIn("turned off", reason)

    def test_without_the_claude_cli_the_step_is_skipped(self):
        with mock.patch("architecture_review.shutil.which", return_value=None):
            reason = ar.gate(self.export.ctx, ar.DEFAULTS)

        self.assertEqual(reason, "the claude CLI is not installed")

    def test_a_lattice_without_architecture_compass_is_not_enough(self):
        with mock.patch("architecture_review.lattice_version", return_value=None) as version:
            reason = ar.gate(self.export.ctx, ar.DEFAULTS)

        self.assertEqual((reason, version.call_args.args), (f"the Lattice plugin with {ar.SKILL} is not installed "
                                                            "for Claude Code", (ar.SKILL,)))

    def test_without_a_code_map_the_step_is_skipped(self):
        export = Export(code_map=False)
        self.addCleanup(export.close)

        reason = ar.gate(export.ctx, ar.DEFAULTS)

        self.assertIn("no code map", reason)

    def test_a_skipped_step_never_asks_claude(self):
        self.export.ctx.cfg = {"architecture_review": {"enabled": False}}

        with mock.patch("architecture_review.ask_claude") as ask:
            outcome = ar.run_architecture_review(self.export.ctx)

        self.assertEqual((outcome["status"], ask.called), ("skipped", False))


class ScopesTest(unittest.TestCase):
    def test_a_repository_without_apps_is_reviewed_whole(self):
        found = ar.scopes(None)

        self.assertEqual(([s["name"] for s, _ in found], found[0][1](SHARED)), ([ar.WHOLE_REPO], True))

    def test_each_app_is_reviewed_then_the_shared_platform(self):
        found = ar.scopes(APPS)

        self.assertEqual([s["name"] for s, _ in found], ["Billing", "Reports", "Shared platform"])

    def test_an_app_scope_holds_only_its_own_paths(self):
        billing = ar.scopes(APPS)[0][1]

        self.assertEqual((billing(INVOICE), billing(SHARED)), (True, False))

    def test_the_shared_platform_holds_code_no_app_claims(self):
        shared = ar.scopes(APPS)[2][1]

        self.assertEqual((shared(SHARED), shared(INVOICE)), (True, False))

    def test_a_scope_name_becomes_a_file_safe_slug(self):
        self.assertEqual(ar.scopes(APPS)[2][0]["slug"], "shared-platform")


class PlanTest(unittest.TestCase):
    def test_scopes_past_the_cap_are_named_as_left_out(self):
        plan = ar.planned_scopes(APPS, list(SOURCES), 2)

        self.assertEqual((len(plan["kept"]), plan["left_out"]), (2, ["Shared platform"]))

    def test_a_scope_with_no_production_code_is_not_reviewed(self):
        plan = ar.planned_scopes(APPS, [INVOICE, REPORT], 4)

        self.assertEqual(([s["name"] for s, _ in plan["kept"]], plan["no_code"]), (["Billing", "Reports"], ["Shared platform"]))

    def test_the_cap_counts_only_scopes_with_code(self):
        plan = ar.planned_scopes(APPS, [REPORT, SHARED], 2)

        self.assertEqual(([s["name"] for s, _ in plan["kept"]], plan["left_out"]), (["Reports", "Shared platform"], []))


class LineCountTest(unittest.TestCase):
    def setUp(self):
        self.export = Export()
        self.addCleanup(self.export.close)
        self.line_count = ar.export_line_count(self.export.ctx.src)

    def test_a_file_in_the_export_has_its_line_count(self):
        self.assertEqual(self.line_count(INVOICE), SOURCES[INVOICE])

    def test_a_missing_file_has_none(self):
        self.assertIsNone(self.line_count("app/billing/gone.php"))

    def test_a_path_leading_out_of_the_export_is_never_read(self):
        outside = Path(self.export.tmp.name) / "secret.txt"
        outside.write_text("x\n")

        self.assertIsNone(self.line_count("../secret.txt"))


class RunTest(StepTestCase):
    def test_a_reviewed_scope_reports_the_kept_review(self):
        outcome = self.run_step([compass_answer(f"{INVOICE}:5")])

        self.assertEqual((outcome["status"], outcome["scopes"][0]["review"]["first_moves"][0]["title"]), ("ok", "Split"))

    def test_one_failing_app_does_not_stop_the_others(self):
        outcome = self.run_step([claude_failed(), compass_answer(f"{REPORT}:5"), compass_answer(f"{SHARED}:5")], APPS)

        self.assertEqual([s["status"] for s in outcome["scopes"]], ["error", "ok", "ok"])

    def test_the_step_fails_only_when_every_scope_failed(self):
        outcome = self.run_step([claude_failed("claude -p exit 1: boom")])

        self.assertEqual(outcome["reason"], "every scope failed; first: claude -p exit 1: boom")

    def test_a_review_the_validator_rejects_is_an_error_for_that_scope(self):
        outcome = self.run_step([compass_answer(f"{SHARED}:5"), compass_answer(f"{SHARED}:5")],
                                {**APPS, "apps": APPS["apps"][:1]})

        self.assertEqual(outcome["scopes"][0]["reason"], "no first move pointed at real code in this scope")

    def test_a_reply_in_the_wrong_shape_fails_only_its_own_scope(self):
        outcome = self.run_step([{"envelope": {}, "raw": ["not", "a", "review"], "skills": []},
                                 compass_answer(f"{REPORT}:5"), compass_answer(f"{SHARED}:5")], APPS)

        self.assertEqual([s["status"] for s in outcome["scopes"]], ["error", "ok", "ok"])

    def test_a_target_whose_scopes_hold_no_production_code_is_skipped(self):
        self.export.ctx.prod_files = []

        outcome = self.run_step([])

        self.assertEqual(outcome["reason"], "no production code in any scope")

    def test_cost_is_added_up_across_scopes(self):
        outcome = self.run_step([compass_answer(f"{INVOICE}:5"), compass_answer(f"{REPORT}:5"),
                                 compass_answer(f"{SHARED}:5")], APPS)

        self.assertEqual(outcome["cost_usd"], 1.5)

    def test_without_a_written_description_the_team_context_is_marked_inferred(self):
        outcome = self.run_step([compass_answer(f"{INVOICE}:5")])

        self.assertEqual(outcome["scopes"][0]["team_context"], "inferred")

    def test_each_scope_prompt_is_kept_in_raw(self):
        self.run_step([compass_answer(f"{INVOICE}:5"), compass_answer(f"{REPORT}:5"), compass_answer(f"{SHARED}:5")],
                      APPS)

        saved = sorted(p.name for p in self.export.ctx.raw.glob("architecture-review-*-prompt.md"))
        self.assertEqual(saved, ["architecture-review-billing-prompt.md", "architecture-review-reports-prompt.md",
                                 "architecture-review-shared-platform-prompt.md"])


if __name__ == "__main__":
    unittest.main()
