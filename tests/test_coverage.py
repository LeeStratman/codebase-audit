"""Coverage files fed to the application viewer for CRAP scores (lib/audit.py stage_coverage, set_commit_times,
coverage_status, coverage_sentence).

Run: .venv/bin/python -m unittest discover -s tests
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import audit  # noqa: E402

VIEWER_USED = {"coverage": [{"path": "build/clover.xml", "generatedAt": "2026-12-10T09:00:00.000Z"}],
               "coverageDiagnostics": [], "issueCounts": {"change-risk": 3}}


def staged(configured=(), copied=(), missing=(), history=False):
    return {"configured": list(configured), "copied": list(copied), "missing": list(missing), "history": history}


class StageCoverage(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo, self.src = Path(self.tmp.name) / "repo", Path(self.tmp.name) / "src"
        (self.repo / "build").mkdir(parents=True)
        self.src.mkdir()
        (self.repo / "build" / "clover.xml").write_text("<coverage/>")

    def tearDown(self):
        self.tmp.cleanup()

    def test_copies_a_configured_file_from_the_live_repo_into_the_export(self):
        out = audit.stage_coverage(self.repo, self.src, ["build/clover.xml"], history=False)

        self.assertEqual((out["copied"], out["missing"]), (["build/clover.xml"], []))
        self.assertEqual((self.src / "build" / "clover.xml").read_text(), "<coverage/>")

    def test_a_file_not_in_the_repo_is_missing(self):
        out = audit.stage_coverage(self.repo, self.src, ["coverage/lcov.info"], history=False)

        self.assertEqual((out["copied"], out["missing"]), ([], ["coverage/lcov.info"]))

    def test_a_path_that_leaves_the_repo_is_missing_and_never_read(self):
        (Path(self.tmp.name) / "secret.xml").write_text("<coverage/>")

        out = audit.stage_coverage(self.repo, self.src, ["../secret.xml"], history=False)

        self.assertEqual((out["copied"], out["missing"]), ([], ["../secret.xml"]))
        self.assertEqual(list(self.src.rglob("*")), [])

    def test_a_history_snapshot_copies_nothing(self):
        out = audit.stage_coverage(self.repo, self.src, ["build/clover.xml"], history=True)

        self.assertEqual((out["copied"], out["history"]), ([], True))
        self.assertFalse((self.src / "build").exists())


class SetCommitTimes(unittest.TestCase):
    def test_each_exported_file_gets_the_time_it_last_changed_in_git(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo, src = Path(tmp) / "repo", Path(tmp) / "src"
            repo.mkdir()
            git = lambda *a, when=None: subprocess.run(  # noqa: E731
                ["git", "-C", repo, *a], check=True, capture_output=True,
                env={**os.environ, "GIT_AUTHOR_DATE": f"{when} +0000", "GIT_COMMITTER_DATE": f"{when} +0000",
                     "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
                     "GIT_COMMITTER_EMAIL": "t@t"})
            git("init", "-q")
            (repo / "a.php").write_text("1")
            (repo / "b.php").write_text("1")
            git("add", ".")
            git("commit", "-qm", "one", when=1_700_000_000)
            (repo / "a.php").write_text("2")
            git("commit", "-qam", "two", when=1_700_100_000)
            sha = subprocess.run(["git", "-C", repo, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
            src.mkdir()
            for name in ("a.php", "b.php"):
                (src / name).write_text((repo / name).read_text())

            audit.set_commit_times(repo, sha, src)

            self.assertEqual([int((src / n).stat().st_mtime) for n in ("a.php", "b.php")],
                             [1_700_100_000, 1_700_000_000])


class CoverageStatus(unittest.TestCase):
    def test_states(self):
        cases = {
            "not-configured": (staged(), VIEWER_USED),
            "snapshot": (staged(["c.xml"], history=True), None),
            "missing": (staged(["c.xml"], missing=["c.xml"]), VIEWER_USED),
            "not-read": (staged(["c.xml"], copied=["c.xml"]), None),
            "unusable": (staged(["c.xml"], copied=["c.xml"]), {**VIEWER_USED, "coverage": []}),
            "used": (staged(["c.xml"], copied=["c.xml"]), VIEWER_USED),
        }
        self.assertEqual({k: audit.coverage_status(*v)["state"] for k, v in cases.items()}, {k: k for k in cases})

    def test_used_carries_sources_and_the_change_risk_count(self):
        status = audit.coverage_status(staged(["build/clover.xml"], copied=["build/clover.xml"]), VIEWER_USED)

        self.assertEqual((status["sources"], status["change_risk"]),
                         ([{"path": "build/clover.xml", "generated_at": "2026-12-10T09:00:00.000Z"}], 3))
        self.assertEqual(audit.coverage_sentence(status),
                         "used: build/clover.xml, generated 2026-12-10; 3 change-risk (CRAP) findings")

    def test_change_risk_is_none_unless_coverage_was_used(self):
        status = audit.coverage_status(staged(["c.xml"], copied=["c.xml"]), {**VIEWER_USED, "coverage": []})

        self.assertIsNone(status["change_risk"])

    def test_warnings_come_from_staging_and_the_viewer(self):
        viewer = {**VIEWER_USED, "coverageDiagnostics": [{"path": "a.xml", "message": "2 of the 9 files it covers changed"}]}

        status = audit.coverage_status(staged(["a.xml", "b.xml"], copied=["a.xml"], missing=["b.xml"]), viewer)

        self.assertEqual(status["warnings"], ["b.xml: not found in the repo", "a.xml: 2 of the 9 files it covers changed"])
        self.assertTrue(audit.coverage_sentence(status).endswith(
            "(2 warnings: b.xml: not found in the repo; a.xml: 2 of the 9 files it covers changed)"))


if __name__ == "__main__":
    unittest.main()
