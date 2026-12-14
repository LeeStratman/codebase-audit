"""The architecture review's pure core (lib/architecture_review.py): which advice is kept, and what the AI is told.

Run: .venv/bin/python -m unittest discover -s tests
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import architecture_review as ar  # noqa: E402

INVOICE = "app/billing/invoice.php"
SHARED_DB = "shared/db.php"
FILES = {INVOICE: 120, SHARED_DB: 40}
SCOPE = {"name": "Billing", "slug": "billing", "paths": "`app/billing/**`"}


def line_count(path):
    return FILES.get(path)


def in_billing(path):
    return path.startswith("app/billing/")


def claim(title, *refs, **extra):
    return {"title": title, "explanation": f"{title} explained", "refs": list(refs), **extra}


def move(title, *refs, depends_on=()):
    return claim(title, *refs, why_first="unblocks the rest", next_skill="refactor-safely",
                 depends_on=list(depends_on), done_when="no direct queries left")


def review(current=None, first_moves=None, **overrides):
    raw = {
        "overview": "Billing mixes queries into its handlers.",
        "current": {"style": "procedural plugin", "verdict": "drift", "rationale": "layers existed once",
                    "modules": [], "violations": [], "healthy": [], **(current or {})},
        "direction": {"style": "layered", "rationale": "restore the split", "layers": [], "dependency_rules": [],
                      "folders": []},
        "first_moves": first_moves if first_moves is not None else [move("Move queries out", f"{INVOICE}:10")],
    }
    return {**raw, **overrides}


def facts(issues=(), design=None, modules=None, team_context="Billing and Reports are separate apps."):
    return {"code_map": {"issues": list(issues)}, "design": design, "modules": modules,
            "team_context": team_context, "tree": "- app/billing/\n- shared/"}


def issue(kind, message, *paths):
    return {"kind": kind, "message": message,
            "locations": [{"path": p, "startLine": 3, "endLine": 9} for p in paths]}


class KeepingClaimsTest(unittest.TestCase):
    def test_a_claim_pointing_inside_the_scope_is_kept(self):
        raw = review(current={"violations": [claim("Queries in handlers", f"{INVOICE}:12")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["review"]["current"]["violations"][0]["refs"], [f"{INVOICE}:12"])

    def test_a_claim_with_no_real_line_is_dropped_as_unverifiable(self):
        raw = review(current={"violations": [claim("Ghost", "app/billing/gone.php:3", f"{INVOICE}:999")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["dropped"], [{"section": "violations", "title": "Ghost", "reason": "no_valid_ref"}])

    def test_a_claim_only_about_other_code_is_dropped_as_out_of_scope(self):
        raw = review(current={"healthy": [claim("Shared DB layer", f"{SHARED_DB}:5")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["dropped"][0]["reason"], "no_ref_in_scope")

    def test_a_claim_keeps_its_evidence_from_across_the_boundary(self):
        raw = review(current={"violations": [claim("Reaches into shared", f"{INVOICE}:12", f"{SHARED_DB}:5")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["review"]["current"]["violations"][0]["refs"], [f"{INVOICE}:12", f"{SHARED_DB}:5"])

    def test_a_line_range_must_end_inside_the_file(self):
        raw = review(current={"modules": [claim("Invoices", f"{INVOICE}:100-130", should_not_own="SQL")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["dropped"][0]["reason"], "no_valid_ref")

    def test_code_in_prose_is_removed(self):
        raw = review(overview="It does this: ```$wpdb->query($sql)``` everywhere.")

        result = ar.validate(raw, in_billing, line_count)

        self.assertNotIn("$wpdb", result["review"]["overview"])


class ReplyShapeTest(unittest.TestCase):
    def test_a_claim_that_is_not_an_object_is_ignored(self):
        raw = review(current={"violations": ["Queries in handlers", claim("Kept", f"{INVOICE}:12")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual([v["title"] for v in result["review"]["current"]["violations"]], ["Kept"])

    def test_a_missing_field_arrives_empty_rather_than_absent(self):
        bare = {"title": "Move queries out", "refs": [f"{INVOICE}:10"]}

        result = ar.validate(review(first_moves=[bare]), in_billing, line_count)

        self.assertEqual(result["review"]["first_moves"][0]["done_when"], "")

    def test_a_next_skill_outside_the_list_arrives_empty(self):
        raw = review(first_moves=[{**move("Move", f"{INVOICE}:10"), "next_skill": "rewrite-everything"}])

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["review"]["first_moves"][0]["next_skill"], "")

    def test_a_repeated_reference_is_kept_once(self):
        raw = review(current={"healthy": [claim("Invoices", f"{INVOICE}:12", f"{INVOICE}:12")]})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["review"]["current"]["healthy"][0]["refs"], [f"{INVOICE}:12"])


class FirstMovesTest(unittest.TestCase):
    def test_at_most_three_moves_are_kept(self):
        raw = review(first_moves=[move(f"Move {n}", f"{INVOICE}:{n}") for n in range(1, 6)])

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual([m["title"] for m in result["review"]["first_moves"]], ["Move 1", "Move 2", "Move 3"])

    def test_dependencies_follow_the_moves_that_are_left(self):
        raw = review(first_moves=[move("Unverifiable", "nowhere.php:1"),
                                  move("Extract repository", f"{INVOICE}:10"),
                                  move("Route through it", f"{INVOICE}:40", depends_on=[1, 2])])

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["review"]["first_moves"][1]["depends_on"], [1])

    def test_a_review_left_with_no_first_move_is_rejected(self):
        raw = review(first_moves=[move("Elsewhere", f"{SHARED_DB}:5")])

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["status"], "error")


class IncompleteReviewTest(unittest.TestCase):
    def test_a_review_without_a_verdict_is_rejected_saying_what_is_missing(self):
        raw = review(current={"verdict": "fine"})

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["reason"], "the review has no drift or mismatch verdict")

    def test_a_review_without_a_direction_is_rejected(self):
        raw = review(direction=None)

        result = ar.validate(raw, in_billing, line_count)

        self.assertEqual(result["reason"], "the review has no recommended direction")


class SchemaTest(unittest.TestCase):
    def test_claude_is_asked_for_at_most_three_first_moves(self):
        self.assertEqual(ar.REVIEW_SCHEMA["properties"]["first_moves"]["maxItems"], ar.MAX_FIRST_MOVES)

    def test_every_part_of_the_review_is_required(self):
        self.assertEqual(ar.REVIEW_SCHEMA["required"], ["overview", "current", "direction", "first_moves"])


class EvidenceTest(unittest.TestCase):
    def test_only_findings_inside_the_scope_are_listed(self):
        found = facts([issue("dead-code", "function render is never referenced", INVOICE),
                       issue("dead-code", "function legacy is never referenced", SHARED_DB)])

        text = ar.evidence_text(found, in_billing)

        self.assertEqual(text, f"- dead-code: 1 in this scope\n  - function render is never referenced ({INVOICE}:3)")

    def test_a_cycle_across_apps_is_placed_where_it_enters_the_scope(self):
        found = facts([issue("cycle", "Circular dependency: shared/db.php → invoice.php", SHARED_DB, INVOICE)])

        text = ar.evidence_text(found, in_billing)

        self.assertIn(f"({INVOICE}:3)", text)

    def test_an_older_code_map_finding_is_placed_by_its_element_path(self):
        old = {"kind": "complexity-hotspot", "message": "Invoice has a length of 576",
               "elementId": f"php:{INVOICE}#Invoice"}

        text = ar.evidence_text(facts([old]), in_billing)

        self.assertIn(f"Invoice has a length of 576 ({INVOICE})", text)

    def test_design_findings_in_the_scope_show_their_first_line(self):
        design = {"db_top": [{"file": INVOICE, "count": 4, "lines": [22, 40]}, {"file": SHARED_DB, "count": 9}]}

        text = ar.evidence_text(facts(design=design), in_billing)

        self.assertEqual(text, f"- database queries: {INVOICE}:22")

    def test_a_scope_with_no_findings_says_so(self):
        self.assertEqual(ar.evidence_text(facts(), in_billing), ar.NO_EVIDENCE)


class BriefTest(unittest.TestCase):
    def test_the_prompt_names_the_scope_and_its_paths(self):
        prompt = ar.brief("shop", SCOPE, in_billing, facts())

        self.assertIn("architecture of `Billing` in the codebase `shop`", prompt)

    def test_without_a_written_description_the_review_is_told_to_infer_intent(self):
        prompt = ar.brief("shop", SCOPE, in_billing, facts(team_context=None))

        self.assertIn(ar.NO_TEAM_CONTEXT, prompt)


class ScopesTest(unittest.TestCase):
    DESC = {"apps": [{"name": "Billing", "include": ["app/billing/**"], "tests": []}], "rest": "Shared platform"}

    def test_the_shared_scope_names_the_app_paths_as_left_out(self):
        (_, _), (shared, in_shared) = ar.scopes(self.DESC)

        self.assertEqual(shared["paths"], "every file that is not in an app; leave out `app/billing/**`, "
                                          "which are reviewed on their own")
        self.assertTrue(in_shared(SHARED_DB))
        self.assertFalse(in_shared(INVOICE))


if __name__ == "__main__":
    unittest.main()
