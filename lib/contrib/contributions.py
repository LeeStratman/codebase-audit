"""A review of each contribution: what it did to code quality, and the work it
left for other people.

A contribution is a change as metrics.py defines it (a merged feature branch,
or one person's direct commits on one repository in a day). For each one in
the last `window_months`:

- findings it added and removed (the per-change quality delta, when measured);
- cleanup by others: its code lines that someone else rewrote or deleted
  within `cleanup_days` (from the rework blame), the commits that did it, and
  how many of those were fixes (a fix word in the subject, or linked to a
  counted production bug);
- reverted: a later `Revert "..."` commit naming one of its commits;
- its own rework (lines rewritten within `rework_days`, by anyone);
- production bugs SZZ traced to it;
- whether it touched tests and carried a Jira key.

Each gets flags, not a grade: a finding worth a look, with its evidence.
Cleanup within the same change (a teammate's commit on the same branch) is
part of the change, not cleanup. Lines rewritten by later requirement changes
count the same as fixes: the fix share is what tells them apart.
"""

from __future__ import annotations

import datetime as dt
import re
from collections import Counter, defaultdict
from dataclasses import dataclass

from contrib.bugs import FIX_WORD_RE, TEST_PATH_RE
from contrib.db import CONFIG
from contrib.gitx import SKIP_PATH_RE

R = CONFIG["rework"]
CLEANUP_DAYS = int(R.get("cleanup_days", 90))
REWORK_DAYS = int(R["rework_days"])
CODE_FILE_RE = re.compile(r"\.(php|js|jsx|mjs|cjs|ts|tsx)$", re.I)
REVERT_RE = re.compile(r'^Revert "(.+)"$')
MAX_PER_PERSON = 400
# Flag thresholds: a share is only a flag with enough lines behind it.
CLEANUP_FLAG_PCT = 25
CLEANUP_FLAG_MIN_LINES = 20
FINDINGS_FLAG_POINTS = 6


NO_TESTS_MIN_CODE_LINES = 50   # code lines added before "no tests touched" is worth saying
NO_KEY_MIN_LINES = 20          # changed lines before "no Jira key" is worth saying


@dataclass
class ChangeLog:
    """The changes metrics.py found, and the commits they are made of."""
    commits: dict    # (target, sha) -> commit row
    changes: list    # (target, author, date, lines, has_key, shas)
    info: list       # aligned with changes: kind, label, Jira keys, merge subject


@dataclass
class Evidence:
    """What other steps found about the commits."""
    quality: dict          # (target, tip sha[:12]) -> {"added", "removed", "rules"} weighted findings
    defects_by_sha: dict   # (target, sha) -> production bug keys SZZ traced to it
    bug_fix_shas: set      # (target, sha) linked to a counted production bug
    test_shas: set         # (target, sha) touching a test


def build(con, log: ChangeLog, evidence: Evidence, today: dt.date) -> dict:
    """Returns {"by_person": {name: [row, ...]}, "summary": {name: {...}},
    "values": {(target, name): {...}}} for the report cards."""
    since = (today - dt.timedelta(days=int(R["window_months"]) * 30.5)).isoformat()
    reviewer = Reviewer(con, log, evidence)
    rework = reviewer.rework
    recent = (i for i, change in enumerate(log.changes) if change[2] >= since)
    reviews = [review for review in map(reviewer.review, recent) if review]  # None: no commits left to review
    tally = Tally()
    for review in reviews:
        tally.add(review)
    return {"by_person": rows_by_person(reviews), "summary": tally.summary(rework.done_for_others),
            "values": tally.values_with(rework.done_for_others_t)}


def _when(c) -> dt.datetime:
    return dt.datetime.fromisoformat(c["date"])


# ─── per-change facts ───────────────────────────────────────────────────────

def index_changes(changes) -> dict:
    """(target, sha) -> index of the change it belongs to."""
    return {(t, s): i for i, (t, _a, _d, _n, _k, shas) in enumerate(changes) for s in shas}


def code_added_by_change(con, change_of) -> Counter:
    """Change index -> code lines added, outside vendor, build and test paths."""
    added = Counter()
    for r in con.execute("SELECT target, sha, path, added FROM commit_files"):
        i = change_of.get((r["target"], r["sha"]))
        if i is not None and CODE_FILE_RE.search(r["path"]) and not SKIP_PATH_RE.search(r["path"]) \
                and not TEST_PATH_RE.search(r["path"]):
            added[i] += r["added"]
    return added


@dataclass
class Rework:
    cleanup: dict              # change index -> Counter{reworking commit (target, sha): lines}
    own: Counter               # change index -> lines rewritten within REWORK_DAYS, by anyone
    done_for_others: Counter   # person -> lines of others' recent changes they rewrote
    done_for_others_t: Counter  # (target, person) -> the same


def trace_rework(con, commits, change_of) -> Rework:
    """Lines each change wrote that a later commit rewrote: its own rework, and
    cleanup by someone else in another change within CLEANUP_DAYS."""
    rework = Rework(defaultdict(Counter), Counter(), Counter(), Counter())
    for r in con.execute("SELECT target, sha, intro_sha, sum(lines) AS n FROM rework GROUP BY target, sha, intro_sha"):
        t = r["target"]
        intro, later = commits.get((t, r["intro_sha"])), commits.get((t, r["sha"]))
        i = change_of.get((t, r["intro_sha"]))
        if not intro or not later or i is None:
            continue
        age = _when(later) - _when(intro)
        if age < dt.timedelta(0):
            continue
        if age <= dt.timedelta(days=REWORK_DAYS):
            rework.own[i] += r["n"]
        by_someone_else = later["author"] != intro["author"] and change_of.get((t, r["sha"])) != i
        if by_someone_else and age <= dt.timedelta(days=CLEANUP_DAYS):
            rework.cleanup[i][(t, r["sha"])] += r["n"]
            rework.done_for_others[later["author"]] += r["n"]
            rework.done_for_others_t[(t, later["author"])] += r["n"]
    return rework


def reverts_by_subject(commits) -> dict:
    """(target, reverted subject) -> the commits that reverted it."""
    reverts = defaultdict(list)
    for (t, _), c in commits.items():
        m = REVERT_RE.match(c["subject"] or "")
        if m:
            reverts[(t, m.group(1))].append(c)
    return reverts


# ─── one change's review ────────────────────────────────────────────────────

@dataclass
class ChangeReview:
    target: str
    author: str
    date: str
    lines: int
    has_key: bool
    info: dict
    own: list           # its commits
    code_added: int
    cleanup: list       # reworking commits, most lines first
    own_rework: int
    reverted_by: list
    findings: dict | None
    bugs: list
    tests: bool
    days_old: int

    @property
    def closed(self) -> bool:
        """Old enough that the cleanup window has run out."""
        return self.days_old >= CLEANUP_DAYS

    @property
    def cleanup_lines(self) -> int:
        return sum(x["lines"] for x in self.cleanup)

    @property
    def fix_lines(self) -> int:
        return sum(x["lines"] for x in self.cleanup if x["fix"])

    @property
    def cleanup_pct(self):
        return round(100 * self.cleanup_lines / self.code_added, 1) if self.code_added else None

    @property
    def needed_cleanup(self) -> bool:
        return self.cleanup_lines >= CLEANUP_FLAG_MIN_LINES and (self.cleanup_pct or 0) >= CLEANUP_FLAG_PCT

    def flags(self) -> list:
        """(level, text) findings worth a look, worst first."""
        return [*self._problem_flags(), *self._findings_flags(), *self._hygiene_flags(), *self._clean_flag()]

    def _problem_flags(self):
        if self.reverted_by:
            yield "bad", "Reverted"
        if self.bugs:
            yield "bad", f"Production bug{'s' if len(self.bugs) > 1 else ''} traced here: {', '.join(self.bugs)}"
        if self.needed_cleanup:
            fixes, cleaned = self.fix_lines, self.cleanup_lines
            yield ("bad" if fixes * 2 >= cleaned else "warn",
                   f"{self.cleanup_pct:.0f}% of its code rewritten by others within {CLEANUP_DAYS} days"
                   + (f", {round(100 * fixes / cleaned)}% in fixes" if fixes else ""))

    def _findings_flags(self):
        if not self.findings:
            return
        net = self.findings["added"] - self.findings["removed"]
        if net >= FINDINGS_FLAG_POINTS:
            yield "warn", f"Added {net:.0f} weighted findings (net)"
        if -net >= FINDINGS_FLAG_POINTS:
            yield "good", f"Removed {self.findings['removed'] - self.findings['added']:.0f} weighted findings (net)"

    def _hygiene_flags(self):
        if self.code_added >= NO_TESTS_MIN_CODE_LINES and not self.tests:
            yield "info", "No tests touched"
        if self.lines >= NO_KEY_MIN_LINES and not self.has_key:
            yield "info", "No Jira key"

    def _clean_flag(self):
        if self.code_added and self.closed and not self.cleanup_lines and not self.bugs and not self.reverted_by:
            yield "good", f"Nothing cleaned up by others in {CLEANUP_DAYS} days"

    def row(self) -> dict:
        return {
            "repo": self.target, "date": self.date, "kind": self.info["kind"], "label": self.info["label"],
            "keys": self.info.get("keys", []), "commits": len(self.own), "lines": self.lines, "code_added": self.code_added,
            "findings": self._findings_row(),
            "cleanup": {"lines": self.cleanup_lines, "pct": self.cleanup_pct, "fix_lines": self.fix_lines,
                        "commits": self.cleanup[:8], "commit_count": len(self.cleanup),
                        "people": len({x["author"] for x in self.cleanup}),
                        "window_open": not self.closed, "days_old": self.days_old},
            "own_rework": self.own_rework,
            "reverted_by": [{"sha": c["sha"][:8], "date": c["date"][:10], "author": c["author"]} for c in self.reverted_by],
            "bugs": self.bugs, "tests": self.tests,
            "flags": [{"level": level, "text": text} for level, text in self.flags()],
        }

    def _findings_row(self):
        if not self.findings:
            return None
        top_added = [{"tool": tool, "rule": rule, "tier": tier, "n": n}
                     for (tool, rule, tier), n in self.findings["rules"].most_common() if n > 0][:5]
        return {"added": round(self.findings["added"], 1), "removed": round(self.findings["removed"], 1),
                "top_added": top_added}


class Reviewer:
    """Turns a change index into its ChangeReview, from what the store says about every change."""

    def __init__(self, con, log, evidence):
        self.log, self.evidence = log, evidence
        change_of = index_changes(log.changes)
        self.rework = trace_rework(con, log.commits, change_of)
        self.code_added = code_added_by_change(con, change_of)
        self.reverts = reverts_by_subject(log.commits)

    def review(self, i) -> ChangeReview | None:
        t, author, date, lines, has_key, shas = self.log.changes[i]
        own = [self.log.commits[(t, s)] for s in shas if (t, s) in self.log.commits]
        if not own:
            return None
        last = max(_when(c) for c in own)
        return ChangeReview(
            target=t, author=author, date=date, lines=lines, has_key=has_key, info=self.log.info[i], own=own,
            code_added=self.code_added[i], cleanup=self.cleanup_commits(i), own_rework=self.rework.own[i],
            reverted_by=self.reverted_by(i, own), findings=self.findings(t, shas),
            bugs=sorted({k for s in shas for k in self.evidence.defects_by_sha.get((t, s), ())}),
            tests=any((t, s) in self.evidence.test_shas for s in shas),
            days_old=(dt.datetime.now(last.tzinfo) - last).days)

    def cleanup_commits(self, i) -> list:
        rows = []
        for (t, sha), n in self.rework.cleanup[i].most_common():
            c = self.log.commits[(t, sha)]
            fix = (t, sha) in self.evidence.bug_fix_shas or bool(FIX_WORD_RE.search(c["subject"] or ""))
            rows.append({"sha": sha[:8], "date": c["date"][:10], "author": c["author"], "subject": c["subject"],
                         "lines": n, "fix": fix})
        return rows

    def reverted_by(self, i, own) -> list:
        """Later commits that revert one of the change's commits, or its merge."""
        t, shas, info = self.log.changes[i][0], self.log.changes[i][5], self.log.info[i]
        subjects = {c["subject"] for c in own}
        if info.get("merge_subject"):
            subjects.add(info["merge_subject"])
        return [c for subj in subjects for c in self.reverts.get((t, subj), []) if c["sha"] not in shas]

    def findings(self, t, shas):
        """The change's weighted findings added and removed, summed over its measured tips; None if unmeasured."""
        total = None
        for s in shas:
            d = self.evidence.quality.get((t, s[:12]))
            if d:
                total = total or {"added": 0.0, "removed": 0.0, "rules": Counter()}
                total["added"] += d["added"]
                total["removed"] += d["removed"]
                total["rules"].update(d["rules"])
        return total


# ─── per person ─────────────────────────────────────────────────────────────

def rows_by_person(reviews) -> dict:
    """Each person's reviewed changes, newest first, at most MAX_PER_PERSON."""
    by_person = defaultdict(list)
    for review in reviews:
        by_person[review.author].append(review.row())
    for rows in by_person.values():
        rows.sort(key=lambda r: r["date"], reverse=True)
        del rows[MAX_PER_PERSON:]
    return dict(by_person)


class Tally:
    """Per-person counts for the summary, and per (repository, person) sums for the per-repo card.
    Cleanup rates count closed changes only: a recent change's window is still open."""

    def __init__(self):
        self.counts = defaultdict(Counter)
        self.values = defaultdict(Counter)

    def add(self, review):
        s = self.counts[review.author]
        s["changes"] += 1
        s["reverted"] += bool(review.reverted_by)
        s["with_bugs"] += bool(review.bugs)
        s["flagged"] += any(level == "bad" for level, _ in review.flags())
        if review.closed:
            s["closed_changes"] += 1
            s["closed_code_added"] += review.code_added
            s["closed_cleanup_lines"] += review.cleanup_lines
            s["closed_fix_lines"] += review.fix_lines
            s["needed_cleanup"] += review.needed_cleanup
            self.values[(review.target, review.author)]["added"] += review.code_added
            self.values[(review.target, review.author)]["cleanup"] += review.cleanup_lines

    def summary(self, done_for_others) -> dict:
        out = {who: self._person(s, done_for_others[who]) for who, s in self.counts.items()}
        for who in done_for_others:
            out.setdefault(who, {"done_for_others_lines": done_for_others[who]})
        return out

    @staticmethod
    def _person(s, done_for_others) -> dict:
        added = s["closed_code_added"]
        return {
            "changes": s["changes"], "flagged": s["flagged"], "reverted": s["reverted"], "with_bugs": s["with_bugs"],
            "closed_changes": s["closed_changes"], "needed_cleanup": s["needed_cleanup"],
            "code_added": added, "cleanup_lines": s["closed_cleanup_lines"], "cleanup_fix_lines": s["closed_fix_lines"],
            "cleanup_pct": round(100 * s["closed_cleanup_lines"] / added, 1) if added else None,
            "done_for_others_lines": done_for_others,
        }

    def values_with(self, done_for_others_t) -> dict:
        for k, n in done_for_others_t.items():
            self.values[k]["done_for_others"] += n
        return dict(self.values)
