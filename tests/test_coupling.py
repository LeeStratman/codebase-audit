"""The commit history the application viewer's class coupling counts (lib/audit.py change_history,
lib/smells.py filter_commits) and the summary facts made from its result (coupling_facts).

Run: .venv/bin/python -m unittest discover -s tests
"""
import datetime as dt
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import audit  # noqa: E402
import smells  # noqa: E402


class FilterCommits(unittest.TestCase):
    def test_skips_sweeps_and_takes_hub_files_out_of_every_commit(self):
        sweep = [f"f{i}.php" for i in range(smells.COUPLING_MAX_FILES + 1)]
        # main.php is in 10 of the 30 kept commits (a hub); every other file in one
        commits = ([["main.php", "a.php", "b.php"]] + [["main.php", f"c{i}.php"] for i in range(9)]
                   + [[f"d{i}.php"] for i in range(20)] + [sweep])
        out = smells.filter_commits(commits, hub_share=0.25)
        self.assertEqual(out["hubs"], {"main.php"})
        self.assertEqual(out["sweeps"], 1)
        self.assertEqual(out["commits"][0], ["a.php", "b.php"])
        self.assertEqual(len(out["commits"]), 30)

    def test_needs_ten_commits_before_calling_a_file_a_hub(self):
        self.assertEqual(smells.filter_commits([["a.php", "b.php"]] * 9)["hubs"], set())


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                   env={"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com", "GIT_COMMITTER_NAME": "t",
                        "GIT_COMMITTER_EMAIL": "t@example.com", "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"})


class ChangeHistory(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Path(self.tmp.name)
        git(self.repo, "init", "-q", "-b", "main")

    def tearDown(self):
        self.tmp.cleanup()

    def commit(self, files: dict[str, str], message: str, remove=()):
        for name in remove:
            git(self.repo, "rm", "-q", name)
        for name, body in files.items():
            (self.repo / name).parent.mkdir(parents=True, exist_ok=True)
            (self.repo / name).write_text(body)
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", message)

    def ctx(self):
        sha = subprocess.run(["git", "-C", str(self.repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        prod = sorted(p for p in self.repo.rglob("*.php") if ".git" not in p.parts)
        return SimpleNamespace(is_git=True, repo=self.repo, sha=sha, src=self.repo, prod_files=prod,
                               as_of=dt.date.today(), rel=lambda p: str(Path(p).relative_to(self.repo)),
                               of=lambda files, exts: [f for f in files if f.suffix in exts])

    def test_follows_a_rename_so_old_commits_count_under_todays_path(self):
        body = "<?php\nclass Orders {\n" + "\n".join(f"  public function m{i}() {{ return {i}; }}" for i in range(30)) + "\n}\n"
        self.commit({"src/Old.php": body, "src/B.php": "<?php class B {}\n"}, "first")
        self.commit({"src/Old.php": body + "// two\n", "src/B.php": "<?php class B { }\n"}, "second")
        git(self.repo, "mv", "src/Old.php", "src/Orders.php")
        git(self.repo, "commit", "-q", "-m", "rename")
        self.commit({"src/Orders.php": body + "// three\n", "src/B.php": "<?php class B {  }\n"}, "third")

        history = audit.change_history(self.ctx())
        self.assertEqual(history["schemaVersion"], 1)
        files = [c["files"] for c in history["commits"]]
        self.assertEqual(files, [["src/B.php", "src/Orders.php"], ["src/Orders.php"],
                                 ["src/B.php", "src/Orders.php"], ["src/B.php", "src/Orders.php"]])

    def test_drops_files_deleted_since(self):
        self.commit({"src/Gone.php": "<?php class Gone {}\n", "src/B.php": "<?php class B {}\n"}, "first")
        self.commit({}, "delete", remove=["src/Gone.php"])
        history = audit.change_history(self.ctx())
        self.assertEqual([c["files"] for c in history["commits"]], [["src/B.php"]])

    def test_none_without_git(self):
        self.assertIsNone(audit.change_history(SimpleNamespace(is_git=False)))


class CouplingFacts(unittest.TestCase):
    def test_not_measured_passes_the_reason_through(self):
        self.assertEqual(audit.coupling_facts({"coupling": {"notMeasured": "no history"}}),
                         {"not_measured": {"coupling": "no history"}})

    def test_names_each_class_and_lists_pairs_changing_together_before_stable_ones(self):
        pair = lambda a, b, cat, together, share: {  # noqa: E731
            "pair": {"a": a, "b": b}, "category": cat, "together": together, "share": share,
            "tightest": None if cat == "hidden" else "calls", "links": {} if cat == "hidden" else {"calls": 2}}
        data = {"coupling": {
            "window": {"since": "2025-12-08", "until": "2026-12-08"}, "commitsCounted": 40, "unitsCounted": 9,
            "counts": {"hidden": 1, "confirmed": 0, "stable": 1},
            "pairs": [pair("php:a#A", "php:b#B", "hidden", 5, 0.8333), pair("php:a#A", "php:c#C", "stable", 0, 0)],
            "units": [{"unitId": "php:a#A", "changes": 12, "changePartners": 1, "codePartners": 1, "rank": 1}],
            "unitNames": {"php:a#A": {"name": "Shop\\A", "file": "src/A.php"}, "php:b#B": {"name": "Shop\\B", "file": "src/B.php"},
                          "php:c#C": {"name": "Shop\\C", "file": "src/C.php"}},
            "sharedFiles": [], "skipped": {"hubFiles": ["plugin.php"]}, "thresholds": {"minTogether": 4}}}
        facts = audit.coupling_facts(data)
        self.assertEqual((facts["hidden"], facts["stable"], facts["commits"]), (1, 1, 40))
        self.assertEqual([(p["a"], p["b"], p["category"], p["share_pct"]) for p in facts["top_pairs"]],
                         [("Shop\\A", "Shop\\B", "hidden", 83.3), ("Shop\\A", "Shop\\C", "stable", 0)])
        self.assertEqual(facts["top_units"][0]["file"], "src/A.php")
        self.assertEqual(facts["hub_files"], ["plugin.php"])


if __name__ == "__main__":
    unittest.main()
