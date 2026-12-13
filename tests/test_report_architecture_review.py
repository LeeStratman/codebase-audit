"""The architecture review's part of the Markdown report (lib/report.py, _architecture_review).

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import report  # noqa: E402

REF = "app/billing/invoice.php:12"


def scope_review(name="Billing", **overrides):
    review = {
        "overview": "Billing mixes queries into its handlers.",
        "current": {"style": "procedural plugin", "verdict": "drift", "rationale": "Layers existed once.",
                    "modules": [{"title": "Invoices", "explanation": "owns invoice totals", "refs": [REF],
                                 "should_not_own": "SQL"}],
                    "violations": [{"title": "Queries in handlers", "explanation": "Handlers run SQL.", "refs": [REF],
                                    "why_it_matters": "Every change touches both.", "measured_as": "boundary-violation"}],
                    "healthy": []},
        "direction": {"style": "layered", "rationale": "Restore the split.",
                      "layers": [{"name": "Domain", "owns": "invoice rules", "never_owns": "SQL"}],
                      "dependency_rules": ["Handlers call services, never the database."], "folders": []},
        "first_moves": [{"title": "Extract a repository", "explanation": "Move the queries.", "refs": [REF],
                         "why_first": "It unblocks the rest.", "next_skill": "refactor-safely", "depends_on": [],
                         "done_when": "No handler runs SQL."},
                        {"title": "Route through it", "explanation": "Use it.", "refs": [REF],
                         "why_first": "Finishes the split.", "next_skill": "refactor-safely", "depends_on": [1],
                         "done_when": "One query path."}],
    }
    return {"scope": name, "status": "ok", "review": review, "dropped": [], "team_context": "described",
            "cost_usd": 0.5, "duration_s": 30, "skills_used": [], **overrides}


def result(*scopes, **overrides):
    return {"status": "ok", "tool": "Claude Code (claude -p) with the Lattice architecture-compass skill",
            "model": "Claude Code default", "scope_source": "whole repository", "scopes": list(scopes),
            "left_out": [], "no_code": [], "cost_usd": 0.5, "note": "Advice, not a measurement.", **overrides}


class ArchitectureReviewReportTest(unittest.TestCase):
    def test_a_report_that_never_ran_it_has_no_section(self):
        self.assertEqual(report._architecture_review(None), "")

    def test_a_skipped_step_says_why(self):
        md = report._architecture_review({"status": "skipped", "reason": "the claude CLI is not installed"})

        self.assertIn("_skipped: the claude CLI is not installed_", md)

    def test_one_scope_needs_no_heading_of_its_own(self):
        md = report._architecture_review(result(scope_review(name="Whole repository")))

        self.assertNotIn("### Whole repository", md)

    def test_each_app_gets_its_own_heading(self):
        md = report._architecture_review(result(scope_review("Billing"), scope_review("Reports")))

        self.assertIn("### Reports", md)

    def test_a_failed_app_shows_its_reason(self):
        failed = {"scope": "Reports", "status": "error", "reason": "claude -p took longer than 900s",
                  "team_context": "inferred", "cost_usd": 0, "duration_s": 0, "skills_used": []}

        md = report._architecture_review(result(scope_review(), failed))

        self.assertIn("_error: claude -p took longer than 900s_", md)

    def test_the_verdict_is_said_in_words(self):
        md = report._architecture_review(result(scope_review()))

        self.assertIn("It has drifted from a sound design (restore it).", md)

    def test_a_problem_names_the_audit_finding_it_explains(self):
        md = report._architecture_review(result(scope_review()))

        self.assertIn("*Explains:* boundary-violation.", md)

    def test_a_first_move_says_which_skill_to_use_and_what_comes_before(self):
        md = report._architecture_review(result(scope_review()))

        self.assertIn("*Next:* `/lattice:refactor-safely`. After move 1.", md)

    def test_a_style_that_ends_in_a_full_stop_gets_only_one(self):
        sr = scope_review()
        sr["review"]["current"]["style"] = "Layered by convention."

        md = report._architecture_review(result(sr))

        self.assertIn("**Now:** Layered by convention. It has", md)

    def test_a_first_move_without_a_known_skill_names_none(self):
        sr = scope_review()
        sr["review"]["first_moves"][0]["next_skill"] = ""

        md = report._architecture_review(result(sr))

        self.assertIn("*Done when:* No handler runs SQL.\n", md)

    def test_the_footer_names_apps_with_no_code(self):
        md = report._architecture_review(result(scope_review(), no_code=["Shared platform"]))

        self.assertIn("Not reviewed, no production code: Shared platform.", md)

    def test_the_footer_names_apps_left_out_and_inferred_intent(self):
        inferred = scope_review(team_context="inferred")

        md = report._architecture_review(result(inferred, left_out=["Shared platform"]))

        self.assertIn("Left out (over max_apps): Shared platform. Team intent inferred, not described, for: Billing.", md)


if __name__ == "__main__":
    unittest.main()
