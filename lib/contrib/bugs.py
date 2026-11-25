"""Production-bug classification and SZZ bug attribution.

Classification follows the spec's rules (config/contributors.json
production_bugs); data/triage.json holds the team's sprint-planning decisions,
which override the rules. SZZ blames the lines a fix changed, as they stood
before the fix, to find the commits that introduced the bug.
"""

from __future__ import annotations

import json
import re
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

from contrib.db import CONFIG, DATA
from contrib.gitx import SKIP_PATH_RE, git, is_integration

PB = CONFIG["production_bugs"]
TRIAGE_PATH = DATA / "triage.json"
NOISE_RE = re.compile(CONFIG["szz"]["noise_subject"], re.I)
TEST_PATH_RE = re.compile(r"(^|/)(tests?|__tests__|spec|fixtures)/|\.(test|spec)\.[jt]sx?$|Test\.php$")
FIX_WORD_RE = re.compile(r"\b(fix|fixes|fixed|hotfix|bug|broken|patch)\b", re.I)
HUNK_RE = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+")
WORD_RE = re.compile(r"[a-z0-9]{3,}")
SQUASH_RE = re.compile(r"^Merged in (\S+) \(pull request #\d+\)")
MAX_FIX_FILES = CONFIG["szz"].get("max_fix_files", 15)


def load_triage() -> dict:
    """{"DM-123": "confirmed" | "not_a_bug"} from sprint-planning triage."""
    return json.loads(TRIAGE_PATH.read_text()) if TRIAGE_PATH.exists() else {}


def classify(con) -> Counter:
    con.execute("DELETE FROM bug_class")
    triage = load_triage()
    words = [w.lower() for w in PB["candidate_summary_words"]]
    hotfix_keys = {r["issue_key"] for r in con.execute(
        "SELECT DISTINCT ci.issue_key FROM commit_issues ci JOIN branch_commits bc ON bc.target = ci.target AND bc.sha = ci.sha "
        "WHERE lower(bc.branch) LIKE 'hotfix%' OR lower(bc.branch) LIKE '%/hotfix%'")}
    first_commit = con.execute("SELECT min(substr(date, 1, 10)) FROM commits").fetchone()[0] or "0000"
    counts = Counter()
    for i in con.execute("SELECT * FROM issues WHERE created >= ?", (first_commit,)).fetchall():
        if i["project"] in PB["never_counted_projects"]:
            continue
        labels = json.loads(i["labels"])
        summary = i["summary"].lower()
        cls = reason = None
        in_bug_project = not PB["bug_projects"] or i["project"] in PB["bug_projects"]
        if in_bug_project and i["type"] == "Bug":
            cls, reason = "confirmed", f"{i['project']} Bug"
        elif PB["confirmed_label"] in labels:
            cls, reason = "confirmed", f"label {PB['confirmed_label']}"
        elif i["project"] == PB.get("change_request_project") and i["type"] in PB["likely_rfc_types"]:
            cls, reason = "likely", f"{i['type']} RFC"
        elif set(labels) & set(PB["candidate_labels"]):
            cls, reason = "candidate", "label " + ", ".join(sorted(set(labels) & set(PB["candidate_labels"])))
        elif in_bug_project and i["type"] in ("Task", "Sub-task") and any(w in summary for w in words):
            cls, reason = "candidate", "bug words in summary"
        elif i["key"] in hotfix_keys:
            cls, reason = "candidate", "fixed from a hotfix branch"
        decision = triage.get(i["key"])
        if decision == "not_a_bug":
            counted = 0
        elif decision == "confirmed":
            cls, counted = cls or "confirmed", 1
            reason = (reason + "; " if reason else "") + "confirmed in triage"
        else:
            counted = int(cls in ("confirmed", "likely"))
        if cls:
            con.execute("INSERT INTO bug_class VALUES (?,?,?,?)", (i["key"], cls, reason, counted))
            counts[f"{cls}{'' if counted else ' (not counted)'}"] += 1
    return counts


def changed_old_lines(repo: Path, sha: str) -> dict[str, list[tuple[int, int]]]:
    """Per file in the parent: (start, count) ranges a commit deleted or modified."""
    out = git(repo, "diff", "-U0", "--no-color", "-M", f"{sha}^", sha)
    ranges, current = defaultdict(list), None
    for line in out.splitlines():
        if line.startswith("--- "):
            current = None if line == "--- /dev/null" else line[6:] if line.startswith("--- a/") else None
        elif current and (m := HUNK_RE.match(line)):
            start, count = int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1)
            if count:
                ranges[current].append((start, count))
    return ranges


def blame(repo: Path, sha: str, path: str, ranges, ignore_file: str) -> Counter:
    args = ["blame", "-w", "-C", "-C", "--line-porcelain", f"--ignore-revs-file={ignore_file}"]
    for start, count in ranges:
        args += ["-L", f"{start},+{count}"]
    try:
        out = git(repo, *args, f"{sha}^", "--", path)
    except RuntimeError:
        return Counter()
    found = Counter()
    for line in out.splitlines():
        m = re.match(r"^\^?([0-9a-f]{40}) \d+ \d+", line)
        if m and not line.startswith("^"):
            found[m.group(1)] += 1
    return found


def run_szz(con, targets: dict[str, Path], log=print) -> dict:
    con.execute("DELETE FROM szz")
    con.execute("DELETE FROM fix_suggestions")
    bugs = {r["key"]: r for r in con.execute(
        "SELECT i.key, i.created, i.resolved, i.summary FROM bug_class b JOIN issues i ON i.key = b.key WHERE b.counted = 1")}
    stats = Counter()
    by_target = defaultdict(list)
    # Fix commits per bug. A Bitbucket squash merge copies a whole PR into one
    # commit, so blaming it pulls in every file the PR touched; when the bug
    # also has the original branch commits, use those instead. Fixes that touch
    # too many files to say which change fixed the bug are skipped.
    fixes = defaultdict(dict)
    for r in con.execute(
            "SELECT ci.issue_key, ci.target, ci.sha, ci.source, c.subject, c.files FROM commit_issues ci "
            "JOIN commits c ON c.target = ci.target AND c.sha = ci.sha WHERE c.merge = 0 AND c.bulk = 0"):
        sq = SQUASH_RE.match(r["subject"])
        if sq and is_integration(sq.group(1)):
            continue  # "Merged in master (pull request #97)" syncs branches; it fixes nothing itself
        if r["issue_key"] in bugs:
            row = fixes[r["issue_key"]].setdefault((r["target"], r["sha"]), {
                "squash": bool(SQUASH_RE.match(r["subject"])), "files": r["files"], "subject": r["subject"], "sources": set()})
            row["sources"].add(r["source"])
    linked = set(fixes)
    for key, found in fixes.items():
        rows = [(t, s, v) for (t, s), v in found.items()]
        originals = [x for x in rows if not x[2]["squash"]] or rows
        # Which commits are the fix: ones naming the bug; else fix-worded commits
        # on its branch; else the whole branch only when it is small.
        named = [x for x in originals if "message" in x[2]["sources"]]
        worded = [x for x in originals if FIX_WORD_RE.search(x[2]["subject"])]
        chosen = named or worded or (originals if len(originals) <= 3 else [])
        if not chosen:
            stats["bug branch too large to pick the fix"] += 1
        for target, sha, v in chosen:
            files = v["files"]
            if files > MAX_FIX_FILES:
                stats["fix commits too broad to attribute"] += 1
                continue
            by_target[target].append((key, sha))

    for target, rows in by_target.items():
        repo = targets.get(target)
        if not repo:
            continue
        dates = {r["sha"]: r["date"] for r in con.execute("SELECT sha, date FROM commits WHERE target = ?", (target,))}
        ignore = [r["sha"] for r in con.execute(
            "SELECT sha, subject FROM commits WHERE target = ? AND (bulk = 1 OR merge = 1)", (target,))]
        ignore += [r["sha"] for r in con.execute("SELECT sha, subject FROM commits WHERE target = ?", (target,))
                   if NOISE_RE.search(r["subject"])]
        ignored = set(ignore)
        with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False) as fh:
            fh.write("\n".join(ignore) + "\n")
            ignore_file = fh.name
        try:
            for key, fix in rows:
                bug = bugs[key]
                try:
                    changed = changed_old_lines(repo, fix)
                except RuntimeError:
                    stats["fix diff failed"] += 1
                    continue
                for path, ranges in changed.items():
                    if SKIP_PATH_RE.search(path) or TEST_PATH_RE.search(path):
                        continue
                    for intro, lines in blame(repo, fix, path, ranges, ignore_file).items():
                        # The introducing change must predate the bug report.
                        # Root, bulk-import and formatting commits can't be blamed past; skip them.
                        if intro == fix or intro in ignored or (dates.get(intro) or "9999")[:10] > bug["created"]:
                            continue
                        con.execute("INSERT INTO szz VALUES (?,?,?,?,?,?)", (key, target, fix, intro, path, lines))
                stats["fix commits analysed"] += 1
        finally:
            Path(ignore_file).unlink(missing_ok=True)

    attributed = {r[0] for r in con.execute("SELECT DISTINCT bug_key FROM szz")}
    stats["counted bugs"] = len(bugs)
    stats["with a linked fix"] = len(linked)
    stats["attributed"] = len(attributed)
    stats["fix found, nothing to blame (added code only, or only tests/config)"] = len(linked - attributed)
    suggest_fixes(con, {k: v for k, v in bugs.items() if k not in linked})
    stats["no linked fix (suggestions made)"] = len(bugs) - len(linked)
    return dict(stats)


def suggest_fixes(con, bugs: dict) -> None:
    """For bugs with no linked fix: unkeyed fix-like commits near the resolution
    date whose subject shares words with the issue summary. Suggestions only;
    a person confirms them in triage by adding the key to the commit or branch."""
    unkeyed = con.execute(
        "SELECT c.target, c.sha, substr(c.date, 1, 10) AS day, c.subject FROM commits c "
        "WHERE c.merge = 0 AND NOT EXISTS (SELECT 1 FROM commit_issues ci WHERE ci.target = c.target AND ci.sha = c.sha)").fetchall()
    unkeyed = [r for r in unkeyed if FIX_WORD_RE.search(r["subject"])]
    for key, bug in bugs.items():
        words = set(WORD_RE.findall(bug["summary"].lower())) - {"the", "and", "for", "with", "not", "bug", "fix"}
        if not words or not bug["resolved"]:
            continue
        scored = []
        for c in unkeyed:
            if not (bug["created"] <= c["day"] <= bug["resolved"]):
                continue
            cw = set(WORD_RE.findall(c["subject"].lower()))
            score = len(words & cw) / len(words | cw) if cw else 0
            if score >= 0.2:
                scored.append((score, c["target"], c["sha"]))
        for score, target, sha in sorted(scored, reverse=True)[:3]:
            con.execute("INSERT INTO fix_suggestions VALUES (?,?,?,?)", (key, target, sha, round(score, 2)))
