"""Team and per-person metrics from the store, written to data/contributors.json.

Guardrails from the spec: commit counts are never reported as a measure of
anyone's work (changes are only a denominator), and people no longer active
get no individual profile: their work counts toward team figures only. The
one ranked view is code contribution, which the team asked for: lines in
production code today, blamed past whitespace and formatting, beside lines
added outside formatting and bulk commits; former people are one combined row.

build() is the only entry point. It loads the shared facts once (load_facts),
then each section below turns them into one part of the output.
"""

from __future__ import annotations

import datetime as dt
import json
import re
import sqlite3
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import cached_property
from typing import NamedTuple

from contrib import contributions
from contrib.db import CONFIG, DATA
from contrib.authorship import IMPORTED
from contrib.bugs import NOISE_RE, TEST_PATH_RE
from contrib.gitx import SKIP_PATH_RE

# Folders that hold no product code: left out of knowledge areas.
NON_CODE_AREAS = {"docs", "doc", "plan", "plans", "docker", "dist", "build", "tmp", "logs"}

PEOPLE_PATH = DATA / "people.json"  # optional overrides: {"Name": "current" | "former" | "contractor" | "bot" | "excluded"}
DROPPED = {"bot", "excluded"}  # left out of every figure: automation, and people who are not developers
ACTIVE = ("current", "contractor")  # statuses that get a profile and appear by name
FORMER = "Former team member"        # combined row for everyone else
FORMER_PLURAL = "Former team members"  # the same row's label in the code-contribution table

FEATURE_MIN_LINES = 20
BAND_METRICS = ("issues_resolved_weighted", "defects_per_100_changes_4q")
BAND_MIN_PEOPLE = 3   # fewer active people than this: no band, it would point at individuals
BAND_MIN_CHANGES = 5  # a rolling defect rate needs at least this many changes behind it
QUALITY_MIN_CHANGES = 10  # measured changes before a person's delta rate counts
CODE_FILE_RE = re.compile(r"\.(php|js|jsx|mjs|cjs|ts|tsx)$", re.I)

AREA_WINDOW_DAYS = 730
AREA_MIN_LINES = 200        # smaller folders say nothing about who knows them
AREA_OWNER_SHARE = 0.4      # share of a folder's changed lines that makes someone an owner
AREA_SINGLE_OWNER_SHARE = 0.8

CARD_MIN_PEOPLE = 5         # below this the quartiles only rank a handful of people
CARD_MIN_CHANGES = 20       # changes behind a per-100-changes rate
CARD_MIN_LINES_ADDED = 500  # code lines added behind a rework or cleanup share
CARD_MIN_COUNT = 10         # changes behind a tests or traceability share
TRIAGE_RECENT_DAYS = 90

HIGH = {"highest", "blocker", "critical", "urgent"}
MID = {"high", "major", "significant"}


def quantile(sorted_vals, q):
    """Linear-interpolated quantile of an already sorted list."""
    pos = (len(sorted_vals) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def quarter(date: str) -> str:
    y, m = int(date[:4]), int(date[5:7])
    return f"{y}-Q{(m - 1) // 3 + 1}"


def severity(issue) -> int:
    names = {(issue["priority"] or "").lower(), (issue["type"] or "").lower()}
    return 3 if names & HIGH else 2 if names & MID else 1


def median(vals):
    vals = sorted(vals)
    return vals[len(vals) // 2] if vals else None


def per_k(points, lines):
    return round(1000 * points / lines, 2) if lines else None


def pct_of(part, whole, minimum):
    return round(100 * part / whole, 1) if whole >= minimum else None


def spread(vals):
    """Median and middle half of the values present, or None when too few to be anonymous."""
    vals = sorted(v for v in vals if v is not None)
    if len(vals) < BAND_MIN_PEOPLE:
        return None
    return {"median": round(quantile(vals, 0.5), 2), "p25": round(quantile(vals, 0.25), 2),
            "p75": round(quantile(vals, 0.75), 2), "n": len(vals)}


def quality_weight(tier) -> float:
    return CONFIG["quality"]["weights"].get(tier, 0)


def is_countable_work(issue) -> bool:
    """A done Jira issue outside the projects that never count."""
    return bool(issue) and issue["status_category"] == "done" \
        and issue["project"] not in CONFIG["production_bugs"]["never_counted_projects"]


# ---------------------------------------------------------------------------
# Entry point


def build(con, scope: dict) -> dict:
    facts = load_facts(con)
    quality = load_code_quality(facts)
    releases = load_releases(facts)
    release_report = report_releases(facts, releases)
    inputs = load_card_inputs(facts, quality)
    card, repo_card = PersonCard(facts, quality, inputs), RepoCard(facts, quality, inputs)
    repo_grades, person_grades = grade_sections(facts)
    contribution = code_contribution(facts)
    people, team_only = person_profiles(facts)
    enrich_profiles(people, contribution["rows"], quality, releases)
    add_report_cards(people, card, inputs)
    add_grades(people, person_grades)
    return {
        "generated": dt.datetime.now().isoformat(timespec="seconds"),
        "scope": scope,
        "team": team_section(facts, quality, team_only, contribution),
        "people": people,
        "projects": project_sections(facts, quality, release_report, RepoReports(repo_card.cards(), repo_grades)),
        "releases": {**release_report.public(), "card_bands": card.bands},
        "repo_report_card": {"measures": [{"id": m.id, "label": m.label, "better": m.better, "area": m.area,
                                           "band": repo_card.bands[m.id]} for m in REPO_CARD]},
        "grades": {"imported": IMPORTED, **CONFIG.get("grades", {})},
        "triage": triage_section(facts),
        "notes": notes(),
    }


# ---------------------------------------------------------------------------
# Shared facts, loaded once


class Change(NamedTuple):
    """A merged feature branch, or one person's direct commits on one repository in a day."""
    target: str
    author: str
    date: str
    lines: int
    has_key: bool
    shas: list


@dataclass
class History:
    commits: dict        # (target, sha) -> commit row
    coauthors: dict      # (target, sha) -> co-author names
    sha_keys: dict       # (target, sha) -> Jira keys
    branch_shas: dict    # (target, branch) -> shas
    keyed: set           # (target, sha) linked to a Jira key
    branch_keyed: set    # (target, branch) with any commit linked to a Jira key

    @cached_property
    def in_branch(self) -> set:
        return {(t, s) for (t, _), shas in self.branch_shas.items() for s in shas}

    def authors_of(self, target, sha) -> list:
        return [self.commits[(target, sha)]["author"]] + self.coauthors[(target, sha)]


def load_history(con) -> History:
    commits = {(r["target"], r["sha"]): r for r in con.execute("SELECT * FROM commits")}
    coauthors = defaultdict(list)
    for r in con.execute("SELECT * FROM coauthors"):
        coauthors[(r["target"], r["sha"])].append(r["name"])
    sha_keys = defaultdict(set)
    for r in con.execute("SELECT DISTINCT target, sha, issue_key FROM commit_issues"):
        sha_keys[(r["target"], r["sha"])].add(r["issue_key"])
    branch_shas = defaultdict(list)
    for r in con.execute("SELECT * FROM branch_commits"):
        branch_shas[(r["target"], r["branch"])].append(r["sha"])
    branch_keyed = {(r["target"], r["branch"]) for r in con.execute(
        "SELECT DISTINCT bc.target, bc.branch FROM branch_commits bc "
        "JOIN commit_issues ci ON ci.target = bc.target AND ci.sha = bc.sha")}
    return History(commits=commits, coauthors=coauthors, sha_keys=sha_keys, branch_shas=branch_shas,
                   keyed=set(sha_keys), branch_keyed=branch_keyed)


@dataclass
class Roster:
    """Who counts, and how: data/people.json overrides, else activity."""
    overrides: dict
    first_seen: dict
    last_seen: dict
    today: dt.date

    def dropped(self, name) -> bool:
        return self.overrides.get(name) in DROPPED

    def status(self, name) -> str:
        if name in self.overrides:
            return self.overrides[name]
        last = self.last_seen.get(name)
        if not last:
            return "unknown"
        idle = (self.today - dt.date.fromisoformat(last)).days
        return "inactive" if idle > CONFIG["people"]["inactive_after_days"] else "current"

    def is_active(self, name) -> bool:
        return self.status(name) in ACTIVE

    def public_name(self, name) -> str:
        return name if self.is_active(name) else FORMER


def load_roster(commits, today) -> Roster:
    overrides = json.loads(PEOPLE_PATH.read_text()) if PEOPLE_PATH.exists() else {}
    first_seen, last_seen = {}, {}
    for c in commits.values():
        day = c["date"][:10]
        last_seen[c["author"]] = max(last_seen.get(c["author"], day), day)
        first_seen[c["author"]] = min(first_seen.get(c["author"], day), day)
    return Roster(overrides=overrides, first_seen=first_seen, last_seen=last_seen, today=today)


def build_changes(con, history, roster) -> tuple[list, list]:
    """Changes, the denominator, with what each was (aligned lists).

    Bots and excluded people (e.g. product managers) count in no figure, team totals included.
    """
    kept = [(change, info) for change, info in [*branch_changes(con, history), *direct_changes(history)]
            if not roster.dropped(change.author)]
    return [change for change, _ in kept], [info for _, info in kept]


def branch_changes(con, history):
    """A merged feature branch is one change, owned by whoever wrote most of its new commits.

    Work is often merged twice (a DM branch into test, then an RFC branch to
    production), so each commit belongs to the first branch that merged it;
    a later branch with no new commits is a promotion, not a new change.
    """
    claimed = set()
    for r in con.execute("SELECT * FROM branches ORDER BY date"):
        t = r["target"]
        new = [s for s in history.branch_shas[(t, r["branch"])] if (t, s) not in claimed]
        if not new:
            continue
        claimed.update((t, s) for s in new)
        known = [history.commits[(t, s)] for s in new if (t, s) in history.commits]
        authors = Counter(c["author"] for c in known)
        owner = authors.most_common(1)[0][0] if authors else r["author"]
        merge = history.commits.get((t, r["merge_sha"]))
        change = Change(t, owner, r["date"][:10], sum(c["added"] + c["deleted"] for c in known),
                        (t, r["branch"]) in history.branch_keyed, new)
        info = {"kind": "branch", "label": r["branch"], "merge_subject": merge["subject"] if merge else None,
                "keys": sorted({k for s in [*new, r["merge_sha"]] for k in history.sha_keys[(t, s)]})}
        yield change, info


def direct_changes(history):
    """Commits made straight on an integration branch, grouped by repository, author and day."""
    groups = defaultdict(list)
    for (t, sha), c in history.commits.items():
        if not (c["merge"] or c["bulk"] or (t, sha) in history.in_branch):
            groups[(t, c["author"], c["date"][:10])].append(sha)
    for (t, author, day), shas in groups.items():
        rows = [history.commits[(t, s)] for s in shas]
        subjects = [c["subject"] for c in rows]
        more = f" (+{len(subjects) - 1} more)" if len(subjects) > 1 else ""
        change = Change(t, author, day, sum(c["added"] + c["deleted"] for c in rows),
                        any((t, s) in history.keyed for s in shas), shas)
        info = {"kind": "commits", "label": subjects[0] + more, "subjects": subjects[:10],
                "keys": sorted({k for s in shas for k in history.sha_keys[(t, s)]})}
        yield change, info


@dataclass
class DefectAttribution:
    """Production defects: each counted bug splits 1.0 across the people whose
    lines the fix changed, by line share (co-authors share a commit)."""
    per_bug: dict             # bug key -> Counter{(person, quarter introduced): traced lines}
    szz_rows: dict            # bug key -> distinct (target, fix_sha, intro_sha) rows
    by_person: dict
    by_person_quarter: dict
    by_quarter: dict          # team

    def shares(self, key) -> Counter:
        """Each person's share of one bug's 1.0."""
        shares = self.per_bug[key]
        total = sum(shares.values())
        out = Counter()
        for (person, _), lines in shares.items():
            out[person] += lines / total
        return out

    def introducers(self, key) -> set:
        return {person for person, _ in self.per_bug.get(key, ())}


def attribute_defects(con, history) -> DefectAttribution:
    per_bug = trace_bug_lines(con, history)
    by_person, by_person_quarter, by_quarter = defaultdict(float), defaultdict(float), defaultdict(float)
    for shares in per_bug.values():
        total = sum(shares.values())
        for (person, q), lines in shares.items():
            by_person[person] += lines / total
            by_person_quarter[(person, q)] += lines / total
            by_quarter[q] += lines / total
    szz_rows = defaultdict(list)
    for r in con.execute("SELECT DISTINCT bug_key, target, fix_sha, intro_sha FROM szz"):
        szz_rows[r["bug_key"]].append(r)
    return DefectAttribution(per_bug=per_bug, szz_rows=szz_rows, by_person=by_person,
                             by_person_quarter=by_person_quarter, by_quarter=by_quarter)


def trace_bug_lines(con, history) -> dict:
    """Bug key -> lines SZZ traced to each (person, quarter introduced)."""
    per_bug = defaultdict(Counter)
    for r in con.execute("SELECT bug_key, target, intro_sha, lines FROM szz"):
        c = history.commits.get((r["target"], r["intro_sha"]))
        if not c:
            continue
        people = history.authors_of(r["target"], r["intro_sha"])
        for p in people:
            per_bug[r["bug_key"]][(p, quarter(c["date"]))] += r["lines"] / len(people)
    return per_bug


@dataclass
class IssueCredit:
    """Issues resolved and bugs fixed, credited to the authors of linked commits."""
    issue_people: dict    # issue key -> people
    resolved: dict        # person -> severity-weighted issues
    resolved_q: dict      # (person, quarter) -> severity-weighted issues
    fixed: Counter
    fixed_others: Counter


def load_issue_people(con, history) -> dict:
    issue_people = defaultdict(set)
    for r in con.execute("SELECT DISTINCT target, sha, issue_key FROM commit_issues"):
        c = history.commits.get((r["target"], r["sha"]))
        if c and not c["merge"]:
            issue_people[r["issue_key"]].add(c["author"])
            issue_people[r["issue_key"]].update(history.coauthors[(r["target"], r["sha"])])
    return issue_people


def credit_issues(issue_people, issues, bug_class, defects) -> IssueCredit:
    credit = IssueCredit(issue_people, defaultdict(float), defaultdict(float), Counter(), Counter())
    for key, people in issue_people.items():
        issue = issues.get(key)
        if not is_countable_work(issue):
            continue
        weight = severity(issue) / len(people)
        for p in people:
            credit.resolved[p] += weight
            if issue["resolved"]:
                credit.resolved_q[(p, quarter(issue["resolved"]))] += weight
        bug = bug_class.get(key)
        if bug and bug["counted"]:
            introducers = defects.introducers(key)
            for p in people:
                credit.fixed[p] += 1
                if introducers and p not in introducers:
                    credit.fixed_others[p] += 1
    return credit


@dataclass
class KnowledgeAreas:
    """Share of changed lines per top-level folder, last 24 months."""
    area_lines: dict          # "target/folder" -> Counter{person: lines}
    owners: dict              # person -> areas they hold 40% or more of
    single_owner_areas: list


def load_knowledge_areas(con, today) -> KnowledgeAreas:
    area_lines = changed_lines_by_area(con, today)
    owners, single_owner_areas = defaultdict(list), []
    for area, lines in area_lines.items():
        total = sum(lines.values())
        if total < AREA_MIN_LINES:
            continue
        for p, k in lines.items():
            if k / total >= AREA_OWNER_SHARE:
                owners[p].append({"area": area, "share_pct": round(100 * k / total), "lines": total})
        _, top = lines.most_common(1)[0]
        if top / total >= AREA_SINGLE_OWNER_SHARE:
            single_owner_areas.append({"area": area, "person_share_pct": round(100 * top / total), "lines": total})
    return KnowledgeAreas(area_lines=area_lines, owners=owners, single_owner_areas=single_owner_areas)


def changed_lines_by_area(con, today) -> dict:
    since = (today - dt.timedelta(days=AREA_WINDOW_DAYS)).isoformat()
    area_lines = defaultdict(Counter)
    for r in con.execute("SELECT f.target, f.path, f.added + f.deleted AS n, c.author FROM commit_files f "
                         "JOIN commits c ON c.target = f.target AND c.sha = f.sha "
                         "WHERE c.merge = 0 AND c.bulk = 0 AND c.date >= ?", (since,)):
        parts = r["path"].split("/")
        if SKIP_PATH_RE.search(r["path"]) or parts[0].startswith(".") or parts[0] in NON_CODE_AREAS:
            continue
        area = f"{r['target']}/{parts[0]}" if len(parts) > 1 else r["target"]
        area_lines[area][r["author"]] += r["n"]
    return area_lines


@dataclass
class Facts:
    """Everything loaded from the store that more than one section reads."""
    con: sqlite3.Connection
    today: dt.date
    history: History
    roster: Roster
    issues: dict
    bug_class: dict
    changes: list
    change_info: list
    defects: DefectAttribution
    credit: IssueCredit
    areas: KnowledgeAreas

    @cached_property
    def everyone(self) -> set:
        """People with a commit or a resolved issue, bots and excluded people left out."""
        return {p for p in set(self.roster.last_seen) | set(self.credit.resolved) if not self.roster.dropped(p)}

    @cached_property
    def changes_by(self) -> Counter:
        return Counter(c.author for c in self.changes)

    @cached_property
    def changes_q(self) -> Counter:
        return Counter((c.author, quarter(c.date)) for c in self.changes)

    @cached_property
    def quarters(self) -> list:
        return sorted({q for _, q in self.changes_q} | {q for _, q in self.credit.resolved_q})

    @cached_property
    def all_series(self) -> dict:
        return {p: quarterly_series(p, self) for p in self.everyone}

    @cached_property
    def year_ago(self) -> str:
        return (self.today - dt.timedelta(days=365)).isoformat()

    @cached_property
    def recent_by_person(self) -> dict:
        return group_recent(self.changes, self.year_ago, lambda c: c.author)

    @cached_property
    def recent_by_repo_person(self) -> dict:
        return group_recent(self.changes, self.year_ago, lambda c: (c.target, c.author))


def group_recent(changes, since, key) -> dict:
    out = defaultdict(list)
    for c in changes:
        if c.date >= since:
            out[key(c)].append(c)
    return out


def load_facts(con) -> Facts:
    today = dt.date.today()
    history = load_history(con)
    roster = load_roster(history.commits, today)
    changes, change_info = build_changes(con, history, roster)
    issues = {r["key"]: r for r in con.execute("SELECT * FROM issues")}
    bug_class = {r["key"]: r for r in con.execute("SELECT * FROM bug_class")}
    defects = attribute_defects(con, history)
    credit = credit_issues(load_issue_people(con, history), issues, bug_class, defects)
    return Facts(con=con, today=today, history=history, roster=roster, issues=issues, bug_class=bug_class,
                 changes=changes, change_info=change_info, defects=defects, credit=credit,
                 areas=load_knowledge_areas(con, today))


# ---------------------------------------------------------------------------
# Quarterly series and the anonymous team band each person is shown against:
# the median and middle half (25th-75th percentile) of everyone active that
# quarter, former colleagues included. No band for a quarter with fewer than
# BAND_MIN_PEOPLE active.


def quarterly_series(p, facts) -> dict:
    changes_q, resolved_q = facts.changes_q, facts.credit.resolved_q
    defects_q = facts.defects.by_person_quarter
    out = {}
    for idx, q in enumerate(facts.quarters):
        window = facts.quarters[max(0, idx - 3): idx + 1]
        changes = sum(changes_q[(p, x)] for x in window)
        out[q] = {
            "active": changes_q[(p, q)] > 0 or resolved_q[(p, q)] > 0,
            "issues_resolved_weighted": round(resolved_q[(p, q)], 1),
            # Rolling four quarters: one quarter holds too few bugs to read.
            "defects_per_100_changes_4q": round(100 * sum(defects_q[(p, x)] for x in window) / changes, 2)
            if changes >= BAND_MIN_CHANGES else None,
        }
    return out


def team_bands(all_series, quarters) -> dict:
    bands = {m: [] for m in BAND_METRICS}
    for q in quarters:
        for m in BAND_METRICS:
            vals = sorted(s[q][m] for s in all_series.values() if s[q]["active"] and s[q][m] is not None)
            if len(vals) >= BAND_MIN_PEOPLE:
                bands[m].append({"quarter": q, "median": round(quantile(vals, 0.5), 2),
                                 "p25": round(quantile(vals, 0.25), 2), "p75": round(quantile(vals, 0.75), 2)})
    return bands


# ---------------------------------------------------------------------------
# Per-person profiles (active people only)


def person_profiles(facts) -> tuple[list, Counter]:
    """Profiles for active people, and a count by status of everyone else."""
    work = WorkHistory(facts)
    details = defect_details(facts)
    people, team_only = [], Counter()
    for p in sorted(facts.everyone):
        status = facts.roster.status(p)
        if status in DROPPED:
            continue
        if status not in ACTIVE:
            team_only[status] += 1
            continue
        people.append({**profile_figures(p, status, facts, facts.all_series[p]),
                       "features": work.features(p),
                       "defects": sorted(details[p], key=lambda d: d["reported"], reverse=True)})
    return people, team_only


def profile_figures(p, status, facts, series) -> dict:
    defects, credit, changes = facts.defects.by_person[p], facts.credit, facts.changes_by[p]
    return {
        "name": p,
        "status": status,
        "first_commit": facts.roster.first_seen.get(p),
        "last_commit": facts.roster.last_seen.get(p),
        "changes": changes,
        "production_defects_attributed": round(defects, 2),
        "production_defect_rate_per_100_changes": round(100 * defects / changes, 1) if changes else None,
        "issues_resolved_weighted": round(credit.resolved[p], 1),
        "production_bugs_fixed": credit.fixed[p],
        "production_bugs_fixed_in_others_code": credit.fixed_others[p],
        "knowledge_areas": sorted(facts.areas.owners[p], key=lambda a: -a["lines"])[:10],
        "by_quarter": by_quarter(p, facts, series),
    }


def by_quarter(p, facts, series) -> list:
    # Every team quarter, so each profile shares the team's axis, plus any
    # quarter a defect of theirs was introduced in.
    defects_q = facts.defects.by_person_quarter
    quarters = sorted(set(facts.quarters) | {q for who, q in defects_q if who == p})
    return [{"quarter": q, "changes": facts.changes_q[(p, q)],
             "defects_introduced": round(defects_q[(p, q)], 2),
             "defects_per_100_changes_4q": series[q]["defects_per_100_changes_4q"],
             "issues_resolved_weighted": round(facts.credit.resolved_q[(p, q)], 1)} for q in quarters]


class WorkHistory:
    """Human-readable work: a person's Jira summaries grouped under their epic."""

    def __init__(self, facts):
        self.issues = facts.issues
        self.by_person = defaultdict(set)
        for key, people in facts.credit.issue_people.items():
            for p in people:
                self.by_person[p].add(key)

    def epic_of(self, key):
        for _ in range(3):
            issue = self.issues.get(key)
            if not issue:
                return None
            if issue["type"] == "Epic":
                return key
            key = issue["parent"]
        return None

    def features(self, p) -> list:
        groups = defaultdict(list)
        # Sorted, not set order: issues resolved the same day must list the same way every run.
        for key in sorted(self.by_person[p]):
            issue = self.issues.get(key)
            if is_countable_work(issue) and issue["type"] != "Epic":
                groups[self.epic_of(issue["parent"]) if issue["parent"] else None].append(issue)
        out = [self.epic_group(epic, items) for epic, items in groups.items()]
        return sorted(out, key=lambda g: g["latest"] or "", reverse=True)[:20]

    def epic_group(self, epic, items) -> dict:
        items.sort(key=lambda i: i["resolved"] or "", reverse=True)
        return {"epic": epic, "epic_summary": self.issues[epic]["summary"] if epic in self.issues else None,
                "latest": items[0]["resolved"], "count": len(items),
                "issues": [{"key": i["key"], "summary": i["summary"], "type": i["type"], "resolved": i["resolved"]}
                           for i in items[:8]]}


def defect_details(facts) -> dict:
    """Each attributed bug per person, with what fixed it and which of their
    commits it was traced to, so they can check or dispute it."""
    commits, coauthors = facts.history.commits, facts.history.coauthors
    detail = defaultdict(list)
    for key in facts.defects.per_bug:
        rows = facts.defects.szz_rows[key]
        fixes = sorted({commits[(r["target"], r["fix_sha"])]["subject"]
                        for r in rows if (r["target"], r["fix_sha"]) in commits})
        intro = {(r["target"], r["intro_sha"]) for r in rows}
        for p, share in facts.defects.shares(key).items():
            mine = [commits[k] for k in intro if k in commits and (commits[k]["author"] == p or p in coauthors[k])]
            issue = facts.issues[key]
            detail[p].append({
                "key": key, "summary": issue["summary"], "reported": issue["created"],
                "share": round(share, 2), "fixed_by": fixes[:3],
                "traced_to": [{"repo": c["target"], "sha": c["sha"][:8], "date": c["date"][:10], "subject": c["subject"]}
                              for c in sorted(mine, key=lambda c: c["date"], reverse=True)[:4]],
            })
    return detail


def enrich_profiles(people, contribution_rows, quality, releases):
    for prof in people:
        prof["code"] = next((r for r in contribution_rows if r["name"] == prof["name"]), None)
    for prof in people:
        prof["quality"] = quality.for_person(prof["name"])
    for prof in people:
        for d in prof["defects"]:
            shipped = releases.bug_release.get(d["key"])
            if shipped:
                day, target = shipped
                d["shipped_in"] = {"repo": target, "date": day, "rfc": releases.rows[(target, day)]["keys"]}


# ---------------------------------------------------------------------------
# Code contribution: lines in production today (blame past whitespace,
# formatting and imports) and lines added outside merge, bulk and formatting commits


def code_contribution(facts) -> dict:
    in_prod, imported = lines_in_production(facts)
    added = lines_added(facts)
    prod_total = sum(sum(v.values()) for v in in_prod.values())
    added_total = sum(added.values())
    rows = defaultdict(lambda: {"in_production": 0, "added": 0, "repos": Counter(), "people": 0})
    for p in set(in_prod) | set(added):
        row = rows[p if facts.roster.is_active(p) else FORMER_PLURAL]
        row["in_production"] += sum(in_prod[p].values())
        row["added"] += added[p]
        row["repos"].update(in_prod[p])
        row["people"] += 1
    table = sorted((contribution_row(name, r, prod_total, added_total)
                    for name, r in rows.items() if r["in_production"] or r["added"]),
                   key=lambda r: -r["lines_in_production"])
    return {"rows": table, "lines_in_production": prod_total,
            "imported_or_generated_lines": imported, "lines_added": added_total}


def lines_in_production(facts) -> tuple[dict, int]:
    """Person -> target -> blamed lines, and the lines blame credits to no one."""
    in_prod, imported = defaultdict(Counter), 0
    for r in facts.con.execute("SELECT target, author, sum(lines) AS n FROM authorship GROUP BY target, author"):
        if r["author"] == IMPORTED:
            imported += r["n"]
        elif not facts.roster.dropped(r["author"]):
            in_prod[r["author"]][r["target"]] += r["n"]
    return in_prod, imported


def lines_added(facts) -> Counter:
    added = Counter()
    for c in facts.history.commits.values():
        if not c["merge"] and not c["bulk"] and not NOISE_RE.search(c["subject"]) \
                and not facts.roster.dropped(c["author"]):
            added[c["author"]] += c["added"]
    return added


def contribution_row(name, r, prod_total, added_total) -> dict:
    return {
        "name": name, "people": r["people"] if name == FORMER_PLURAL else None,
        "lines_in_production": r["in_production"],
        "share_of_production_pct": round(100 * r["in_production"] / prod_total, 1) if prod_total else None,
        "lines_added": r["added"],
        "share_of_added_pct": round(100 * r["added"] / added_total, 1) if added_total else None,
        "top_repos": [{"repo": t, "lines": n} for t, n in r["repos"].most_common(5)],
    }


# ---------------------------------------------------------------------------
# Code quality: the audit's findings credited by blame (current), and the
# findings each change added or removed (delta). Weights per tier from
# config/contributors.json quality; formatting and doc comments weigh 0.


class FindingFilter:
    """Which audit findings count toward code quality."""

    def __init__(self, con):
        qc = CONFIG["quality"]
        self.excluded_sniffs = tuple(qc.get("phpcs_excluded_sniffs", []))
        self.delta_ignore = set(qc.get("phpstan_delta_ignore_identifiers", []))
        # Files a change made (more) unreachable, e.g. a redirect and die() at the
        # top of a retired page. PHPStan stops analysing code it can't reach, so its
        # findings there vanish without the code being fixed.
        self.made_unreachable = {(r["target"], r["change_id"], r["path"]) for r in con.execute(
            "SELECT target, change_id, path FROM quality_delta "
            "WHERE tool = 'phpstan' AND rule = 'deadCode.unreachable' AND after > before")}
        # Files a change deleted. Their findings are "retired" and reported on their
        # own: deleting a retired feature isn't the same as fixing code that stays.
        self.deleted_files = {tuple(r) for r in con.execute("SELECT target, change_id, path FROM quality_deleted")}

    def retired(self, r) -> bool:
        return (r["target"], r["change_id"], r["path"]) in self.deleted_files

    def counts_current(self, r) -> bool:
        return not (r["tool"] == "phpcs" and r["rule"].startswith(self.excluded_sniffs))  # style, not quality

    def counts_delta(self, r, include_retired=False) -> bool:
        if not self.counts_current(r):
            return False
        if not include_retired and self.retired(r):
            return False  # counted as retired, not removed
        if r["tool"] != "phpstan":
            return True
        # PHPStan on a change's files alone can't see the rest of the codebase,
        # so "not found" errors in the per-change run are missing context, not defects.
        if r["rule"] in self.delta_ignore:
            return False
        # Errors PHPStan stopped reporting because the code became unreachable
        # weren't removed, only hidden.
        return not (r["after"] < r["before"] and (r["target"], r["change_id"], r["path"]) in self.made_unreachable)


@dataclass
class DeltaPoints:
    """Weighted findings changes added and removed."""
    by_person: dict        # person -> {"added", "removed", "own"}: moves left out; own = their own earlier findings
    by_change: dict        # (target, change id) -> [added, removed], removed including own
    by_repo_person: dict   # (target, person) -> [added, removed, own]


@dataclass
class RetiredPoints:
    """Weighted findings in files a change deleted."""
    by_person: Counter
    by_repo_person: Counter
    by_repo: Counter
    by_change: Counter


@dataclass
class CodeQuality:
    roster: Roster
    findings: FindingFilter
    tiers: list
    code_lines: Counter        # person -> lines of PHP/JS in production
    code_lines_t: Counter      # (target, person) -> the same, per repository
    cur_points: dict           # person -> Counter{tier: points}
    cur_points_t: Counter      # (target, person) -> points
    cur_examples: dict         # person -> findings
    delta: DeltaPoints
    retired: RetiredPoints
    measured: dict             # person -> measured change rows

    @cached_property
    def rated(self) -> list:
        return [p for p in self.code_lines if p != IMPORTED and not self.roster.dropped(p)
                and self.code_lines[p] >= CONFIG["quality"]["min_lines_for_rate"]]

    @cached_property
    def delta_rated(self) -> list:
        return [p for p in self.measured if not self.roster.dropped(p) and len(self.measured[p]) >= QUALITY_MIN_CHANGES]

    @cached_property
    def change_rows(self) -> dict:
        return {(r["target"], r["change_id"]): r for rows in self.measured.values() for r in rows}

    def cur_rates(self, p) -> dict:
        lines = self.code_lines[p]
        return {"total": per_k(sum(self.cur_points[p].values()), lines),
                **{t: per_k(self.cur_points[p][t], lines) for t in self.tiers}}

    def delta_rates(self, p) -> dict:
        changes = self.measured[p]
        lines = sum(c["lines"] for c in changes)
        d, retired = self.delta.by_person[p], self.retired.by_person[p]
        return {"changes": len(changes), "lines_changed": lines, "added": round(d["added"], 1),
                "removed": round(d["removed"], 1), "own_fixed": round(d["own"], 1), "retired": round(retired, 1),
                "added_per_1k": per_k(d["added"], lines), "removed_per_1k": per_k(d["removed"], lines),
                "own_fixed_per_1k": per_k(d["own"], lines), "retired_per_1k": per_k(retired, lines),
                "net_per_1k": per_k(d["added"] - d["removed"] - d["own"], lines)}

    def bands(self) -> dict:
        return {
            "current": {k: spread(self.cur_rates(p)[k] for p in self.rated) for k in ["total", *self.tiers]},
            "delta": {k: spread(self.delta_rates(p)[k] for p in self.delta_rated)
                      for k in ("added_per_1k", "removed_per_1k", "retired_per_1k", "net_per_1k")},
            "people_in_current": len(self.rated), "people_in_delta": len(self.delta_rated),
        }

    def for_person(self, p) -> dict:
        examples = sorted(self.cur_examples[p], key=lambda r: -r["points"])[:15]
        mine = [(k, v) for k, v in self.delta.by_change.items()
                if k in self.change_rows and self.change_rows[k]["author"] == p]
        worst = sorted(mine, key=lambda kv: -(kv[1][0] - kv[1][1]))[:5]
        best = sorted(mine, key=lambda kv: kv[1][0] - kv[1][1])[:5]
        return {
            "current": {"lines": self.code_lines[p], "rated": p in self.rated,
                        "points": round(sum(self.cur_points[p].values()), 1), "per_1k": self.cur_rates(p),
                        "examples": [{"repo": r["target"], "path": r["path"], "line": r["line"], "tool": r["tool"],
                                      "rule": r["rule"], "tier": r["tier"], "share": r["share"]} for r in examples]},
            "delta": {**self.delta_rates(p), "rated": p in self.delta_rated,
                      "worst": [self.change_summary(k, v) for k, v in worst if v[0] > v[1]],
                      "best": [self.change_summary(k, v) for k, v in best if v[1] > v[0]]},
        }

    def change_summary(self, key, net) -> dict:
        c = self.change_rows[key]
        return {"repo": c["target"], "date": c["date"], "label": c["label"], "files": c["files"],
                "added": round(net[0], 1), "removed": round(net[1], 1),
                "retired": round(self.retired.by_change[key], 1)}


def load_code_quality(facts) -> CodeQuality:
    con, findings = facts.con, FindingFilter(facts.con)
    code_lines, code_lines_t = code_lines_by_author(con)
    cur_points, cur_points_t, cur_examples = current_points(con, findings)
    measured = defaultdict(list)
    for r in con.execute("SELECT * FROM quality_changes WHERE status = 'measured'"):
        measured[r["author"]].append(r)
    return CodeQuality(roster=facts.roster, findings=findings, tiers=[t for t, w in CONFIG["quality"]["weights"].items() if w > 0],
                          code_lines=code_lines, code_lines_t=code_lines_t, cur_points=cur_points,
                          cur_points_t=cur_points_t, cur_examples=cur_examples,
                          delta=delta_points(con, findings), retired=retired_points(con, findings), measured=measured)


def code_lines_by_author(con) -> tuple[Counter, Counter]:
    by_person, by_repo_person = Counter(), Counter()
    for r in con.execute("SELECT target, path, author, lines FROM authorship"):
        if CODE_FILE_RE.search(r["path"]):
            by_person[r["author"]] += r["lines"]
            by_repo_person[(r["target"], r["author"])] += r["lines"]
    return by_person, by_repo_person


def current_points(con, findings) -> tuple[dict, Counter, dict]:
    by_person, by_repo_person, examples = defaultdict(Counter), Counter(), defaultdict(list)
    for r in con.execute("SELECT * FROM quality_current WHERE author != ?", (IMPORTED,)):
        if findings.counts_current(r):
            by_person[r["author"]][r["tier"]] += r["points"]
            by_repo_person[(r["target"], r["author"])] += r["points"]
            examples[r["author"]].append(r)
    return by_person, by_repo_person, examples


def delta_points(con, findings) -> DeltaPoints:
    """Weighted findings each change added and removed, in date order.

    A change that drops a rule's findings from one file and adds as many to
    another moved code; neither side counts. A removed finding is credited by
    who added it last (a stack per file and rule): one its own author added in
    an earlier change is `own`, which cancels that addition in the net but is
    not cleanup. One older than the measured changes counts as cleanup."""
    delta = DeltaPoints(defaultdict(lambda: {"added": 0.0, "removed": 0.0, "own": 0.0}),
                        defaultdict(lambda: [0.0, 0.0]), defaultdict(lambda: [0.0, 0.0, 0.0]))
    by_change = defaultdict(lambda: defaultdict(list))   # change -> (tool, rule) -> rows
    order = []
    for r in con.execute("SELECT d.*, c.author, c.date FROM quality_delta d JOIN quality_changes c "
                         "ON c.target = d.target AND c.change_id = d.change_id ORDER BY c.date, d.change_id"):
        if not findings.counts_delta(r):
            continue
        diff = (r["after"] - r["before"]) * quality_weight(r["tier"])
        if diff:
            k = (r["target"], r["change_id"], r["author"])
            if k not in by_change:
                order.append(k)
            by_change[k][(r["tool"], r["rule"])].append((r["path"], diff))
    added_by = defaultdict(list)   # (target, path, tool, rule) -> [[author or None, points], ...]
    for target, change_id, author in order:
        for (tool, rule), rows in by_change[(target, change_id, author)].items():
            gone = [(path, -d) for path, d in rows if d < 0]
            new = [(path, d) for path, d in rows if d > 0]
            moved = min(sum(d for _, d in gone), sum(d for _, d in new))
            # Take each removal off its file's stack: who added what went.
            taken = []
            for path, pts in gone:
                stack = added_by[(target, path, tool, rule)]
                while pts > 1e-9:
                    if not stack:
                        taken.append([None, pts])
                        break
                    who, have = stack[-1]
                    use = min(have, pts)
                    taken.append([who, use])
                    pts -= use
                    if have - use > 1e-9:
                        stack[-1][1] = have - use
                    else:
                        stack.pop()
            # The moved share keeps its authors in the file it went to.
            carry, left = [], moved
            for entry in taken:
                if left <= 1e-9:
                    break
                use = min(entry[1], left)
                carry.append([entry[0], use])
                entry[1] -= use
                left -= use
            for path, pts in new:
                stack = added_by[(target, path, tool, rule)]
                while carry and pts > 1e-9:
                    use = min(carry[0][1], pts)
                    stack.append([carry[0][0], use])
                    carry[0][1] -= use
                    pts -= use
                    if carry[0][1] <= 1e-9:
                        carry.pop(0)
                if pts > 1e-9:
                    stack.append([author, pts])
                    delta.by_person[author]["added"] += pts
                    delta.by_change[(target, change_id)][0] += pts
                    delta.by_repo_person[(target, author)][0] += pts
            for who, pts in taken:
                if pts <= 1e-9:
                    continue
                key = "own" if who == author else "removed"
                delta.by_person[author][key] += pts
                delta.by_change[(target, change_id)][1] += pts
                delta.by_repo_person[(target, author)][1 if key == "removed" else 2] += pts
    return delta


def retired_points(con, findings) -> RetiredPoints:
    retired = RetiredPoints(Counter(), Counter(), Counter(), Counter())
    for r in con.execute("SELECT d.*, c.author FROM quality_delta d JOIN quality_changes c "
                         "ON c.target = d.target AND c.change_id = d.change_id WHERE c.status = 'measured'"):
        if findings.retired(r) and findings.counts_delta(r, include_retired=True):
            points = max(0, r["before"] - r["after"]) * quality_weight(r["tier"])
            retired.by_person[r["author"]] += points
            retired.by_repo_person[(r["target"], r["author"])] += points
            retired.by_repo[r["target"]] += points
            retired.by_change[(r["target"], r["change_id"])] += points
    return retired


def quality_by_tip(con, quality) -> dict:
    """(target, tip sha[:12]) -> the change's weighted findings added and removed, and by rule."""
    rules = defaultdict(Counter)
    for r in con.execute("SELECT * FROM quality_delta"):
        if quality.findings.counts_delta(r) and quality_weight(r["tier"]):
            rules[(r["target"], r["change_id"])][(r["tool"], r["rule"], r["tier"])] += r["after"] - r["before"]
    out = {}
    for r in con.execute("SELECT target, change_id FROM quality_changes WHERE status = 'measured'"):
        k = (r["target"], r["change_id"])
        added, removed = quality.delta.by_change.get(k, (0.0, 0.0))
        out[(r["target"], r["change_id"].split("-")[1])] = {"added": added, "removed": removed, "rules": rules[k]}
    return out


# ---------------------------------------------------------------------------
# Releases: a day of changes landing on a production branch. Each commit
# belongs to the first release that brought it in, so a bug SZZ traces to a
# commit is traced on to the release that shipped it.


@dataclass
class Releases:
    since: str
    window_months: int
    release_of: dict     # (target, sha) -> release day
    commits_in: dict     # (target, day) -> shas
    rows: dict           # (target, day) -> release row
    shipped: dict        # (target, day) -> bug keys
    bug_release: dict    # bug key -> earliest (day, target)
    restores: dict       # target -> [{key, reported, fixed, days}]

    def failed(self, target, day) -> bool:
        return bool(self.shipped.get((target, day)))


def load_releases(facts) -> Releases:
    window = int(CONFIG["releases"]["window_months"])
    release_of, commits_in = {}, defaultdict(list)
    for r in facts.con.execute("SELECT target, day, sha FROM release_commits"):
        release_of[(r["target"], r["sha"])] = r["day"]
        commits_in[(r["target"], r["day"])].append(r["sha"])
    shipped, bug_release = shipped_bugs(facts.defects, release_of)
    return Releases(since=(facts.today - dt.timedelta(days=window * 30.5)).isoformat(), window_months=window,
                    release_of=release_of, commits_in=commits_in,
                    rows={(r["target"], r["day"]): r for r in facts.con.execute("SELECT * FROM releases")},
                    shipped=shipped, bug_release=bug_release, restores=restores(facts, release_of))


def shipped_bugs(defects, release_of) -> tuple[dict, dict]:
    shipped, bug_release = defaultdict(set), {}
    for key, rows in defects.szz_rows.items():
        if key not in defects.per_bug:
            continue
        for r in rows:
            day = release_of.get((r["target"], r["intro_sha"]))
            if day:
                shipped[(r["target"], day)].add(key)
                if key not in bug_release or day < bug_release[key][0]:
                    bug_release[key] = (day, r["target"])
    return shipped, bug_release


def restores(facts, release_of) -> dict:
    """Time to restore: from a production bug's report to the first release on
    the same repository that shipped its fix commit. Fixes released before the
    report (found and fixed before anyone filed it) are left out."""
    out = defaultdict(list)
    for key, rows in facts.defects.szz_rows.items():
        issue = facts.issues.get(key)
        if key not in facts.defects.per_bug or not issue or not issue["created"]:
            continue
        reported = dt.date.fromisoformat(issue["created"][:10])
        for t in {r["target"] for r in rows}:
            days = [d for d in (release_of.get((t, r["fix_sha"])) for r in rows if r["target"] == t) if d]
            if not days:
                continue
            fixed = min(days)
            gap = (dt.date.fromisoformat(fixed) - reported).days
            if gap >= 0:
                out[t].append({"key": key, "reported": reported.isoformat(), "fixed": fixed, "days": gap})
    return out


def release_row(facts, releases, t, day) -> dict:
    commits = facts.history.commits
    r = releases.rows[(t, day)]
    shas = [x for x in releases.commits_in[(t, day)] if (t, x) in commits]
    ages = sorted((dt.date.fromisoformat(day) - dt.date.fromisoformat(commits[(t, x)]["date"][:10])).days
                  for x in shas)
    bugs = [shipped_bug(facts, key, day) for key in sorted(releases.shipped.get((t, day), ()))]
    return {"repo": t, "date": day, "rfc": r["keys"], "branches": r["branches"], "commits": r["commits"],
            "authors": len({commits[(t, x)]["author"] for x in shas}),
            "lead_time_days": ages[len(ages) // 2] if ages else None, "defects": bugs}


def shipped_bug(facts, key, day) -> dict:
    issue = facts.issues[key]
    gap = (dt.date.fromisoformat(issue["created"][:10]) - dt.date.fromisoformat(day)).days
    people_share = Counter()
    for who, share in facts.defects.shares(key).items():
        people_share[facts.roster.public_name(who)] += share
    return {"key": key, "summary": issue["summary"], "reported": issue["created"],
            "days_to_report": gap if gap >= 0 else None,
            "people": [{"name": n, "share": round(v, 2)} for n, v in people_share.most_common()]}


@dataclass
class ReleaseReport:
    summary: list
    releases: list
    dora: dict
    by_quarter: list
    bug_release: dict

    def public(self) -> dict:
        return {"summary": self.summary, "list": self.releases, "dora": self.dora, "by_quarter": self.by_quarter}


def report_releases(facts, releases) -> ReleaseReport:
    summary = [repo_release_summary(facts, releases, t) for t in sorted({t for t, _ in releases.rows})]
    listed = sorted((release_row(facts, releases, t, d) for (t, d) in releases.rows
                     if d >= releases.since or releases.failed(t, d)), key=lambda r: r["date"], reverse=True)
    return ReleaseReport(summary=summary, releases=listed, dora=dora(facts, releases, listed),
                         by_quarter=releases_by_quarter(releases), bug_release=releases.bug_release)


def repo_release_summary(facts, releases, t) -> dict:
    days = sorted(d for tt, d in releases.rows if tt == t)
    recent_days = [d for d in days if d >= releases.since]
    rows = [release_row(facts, releases, t, d) for d in recent_days]
    leads = sorted(r["lead_time_days"] for r in rows if r["lead_time_days"] is not None)
    failed = sum(bool(r["defects"]) for r in rows)
    restored = releases.restores.get(t, ())
    restored_recent = [x["days"] for x in restored if x["fixed"] >= releases.since]
    return {"repo": t, "releases_12m": len(recent_days), "failed_12m": failed,
            "deploys_per_month_12m": round(len(recent_days) / releases.window_months, 1),
            "median_restore_days": median(restored_recent), "restores_12m": len(restored_recent),
            "median_restore_days_all_time": median(x["days"] for x in restored),
            "restores_all_time": len(restored),
            "change_failure_pct": round(100 * failed / len(recent_days), 1) if recent_days else None,
            "median_lead_time_days": leads[len(leads) // 2] if leads else None,
            "last_release": days[-1] if days else None, "releases_all_time": len(days),
            "failed_all_time": sum(releases.failed(t, d) for d in days)}


def dora(facts, releases, listed) -> dict:
    """The four keys across all repositories, last window_months."""
    recent = [r for r in listed if r["date"] >= releases.since]
    failed = sum(bool(r["defects"]) for r in recent)
    restored = [x for t in releases.restores for x in releases.restores[t]]
    restored_recent = [x for x in restored if x["fixed"] >= releases.since]
    return {
        "window_months": releases.window_months,
        "deployment_frequency_per_month": round(len(recent) / releases.window_months, 1),
        "deployments": len(recent),
        "active_repos": len({r["repo"] for r in recent}),
        "lead_time_days": median(r["lead_time_days"] for r in recent if r["lead_time_days"] is not None),
        "change_failure_pct": round(100 * failed / len(recent), 1) if recent else None,
        "failed_deployments": failed,
        "time_to_restore_days": median(x["days"] for x in restored_recent),
        "restores": len(restored_recent),
        "time_to_restore_days_all_time": median(x["days"] for x in restored),
        "restores_all_time": len(restored),
        "restore_list": sorted(({"repo": t, **x, "summary": facts.issues[x["key"]]["summary"]}
                                for t in releases.restores for x in releases.restores[t]),
                               key=lambda x: x["fixed"], reverse=True),
    }


def releases_by_quarter(releases) -> list:
    counts = defaultdict(lambda: [0, 0])
    for (t, day) in releases.rows:
        counts[quarter(day)][0] += 1
        counts[quarter(day)][1] += int(releases.failed(t, day))
    return [{"quarter": q, "releases": n, "failed": f, "change_failure_pct": round(100 * f / n, 1)}
            for q, (n, f) in sorted(counts.items())]


# ---------------------------------------------------------------------------
# Developer report card: each measure against the anonymous team band
# (everyone with enough data, former colleagues included). No letter grades
# for people: a position (strength / typical / growth area) and the evidence.


class Measure(NamedTuple):
    id: str
    label: str
    better: str   # "low" or "high"
    area: str


CARD = [
    Measure("code_findings", "Findings in code they wrote, per 1,000 lines", "low", "Code quality"),
    Measure("change_added", "Findings their changes added, per 1,000 lines changed", "low", "Code quality"),
    Measure("change_removed", "Existing findings their changes removed, per 1,000 lines changed", "high", "Code quality"),
    Measure("change_retired", "Findings retired by deleting files, per 1,000 lines changed", "high", "Code quality"),
    Measure("defect_rate", "Production defects traced to their changes, per 100 changes", "low", "Reliability"),
    Measure("fixes_others", "Production bugs fixed in code others wrote, per 100 changes", "high", "Reliability"),
    Measure("rework", "Their new code rewritten within 21 days (last 12 months)", "low", "Reliability"),
    Measure("cleanup", f"Their new code rewritten or deleted by someone else within {contributions.CLEANUP_DAYS} days "
                       "(last 12 months)", "low", "Reliability"),
    Measure("tests", "Changes that touch tests (last 12 months)", "high", "Testing"),
    Measure("traceability", "Feature-sized changes with a Jira key (last 12 months)", "high", "Process"),
]
REPO_CARD = [m for m in CARD if m.id != "fixes_others"]


def position(value, band, better) -> str | None:
    if value is None or not band or band["n"] < CARD_MIN_PEOPLE:
        return None
    if band["p25"] == band["p75"]:
        return "typical"
    is_better = value < band["p25"] if better == "low" else value > band["p75"]
    is_worse = value > band["p75"] if better == "low" else value < band["p25"]
    return "strength" if is_better else "growth" if is_worse else "typical"


@dataclass
class CardInputs:
    """What the report cards measure that no other section needs."""
    rework: Counter          # person -> lines of their code rewritten within rework_days
    rework_t: Counter        # (target, person) -> the same
    code_added: Counter      # person -> code lines added, last 12 months
    code_added_t: Counter    # (target, person) -> the same
    test_shas: set           # (target, sha) touching a test
    cleanup_vals: dict       # (target, person) -> {"cleanup", "added", ...}
    cleanup_sum: dict        # person -> the same, all repositories
    contributions: dict      # contributions.build output
    tm_cases: Counter        # person -> completed test cases in the test-management project


def load_card_inputs(facts, quality) -> CardInputs:
    rework, rework_t = rework_lines(facts)
    code_added, code_added_t, test_shas = recent_code_added(facts)
    contrib = contributions.build(
        facts.con,
        contributions.ChangeLog(commits=facts.history.commits, changes=facts.changes, info=facts.change_info),
        contributions.Evidence(quality=quality_by_tip(facts.con, quality), defects_by_sha=defects_by_sha(facts.defects),
                               bug_fix_shas=bug_fix_shas(facts.con), test_shas=test_shas),
        facts.today)
    cleanup_sum = defaultdict(Counter)
    for (_, who), v in contrib["values"].items():
        cleanup_sum[who].update(v)
    return CardInputs(rework=rework, rework_t=rework_t, code_added=code_added, code_added_t=code_added_t,
                      test_shas=test_shas, cleanup_vals=contrib["values"], cleanup_sum=cleanup_sum,
                      contributions=contrib, tm_cases=test_cases_by_person(facts.issues))


def rework_lines(facts) -> tuple[Counter, Counter]:
    commits, limit = facts.history.commits, dt.timedelta(days=CONFIG["rework"]["rework_days"])
    by_person, by_repo_person = Counter(), Counter()
    for r in facts.con.execute("SELECT target, sha, intro_sha, sum(lines) AS n FROM rework GROUP BY target, sha, intro_sha"):
        intro, later = commits.get((r["target"], r["intro_sha"])), commits.get((r["target"], r["sha"]))
        if intro and later and dt.timedelta(0) <= dt.datetime.fromisoformat(later["date"]) \
                - dt.datetime.fromisoformat(intro["date"]) <= limit:
            by_person[intro["author"]] += r["n"]
            by_repo_person[(r["target"], intro["author"])] += r["n"]
    return by_person, by_repo_person


def recent_code_added(facts) -> tuple[Counter, Counter, set]:
    by_person, by_repo_person, test_shas = Counter(), Counter(), set()
    for r in facts.con.execute("SELECT f.target, f.sha, f.path, f.added, c.author, c.date, c.merge, c.bulk, c.subject "
                               "FROM commit_files f JOIN commits c ON c.target = f.target AND c.sha = f.sha"):
        if TEST_PATH_RE.search(r["path"]):
            test_shas.add((r["target"], r["sha"]))
        elif (r["date"] >= facts.year_ago and not r["merge"] and not r["bulk"] and CODE_FILE_RE.search(r["path"])
              and not SKIP_PATH_RE.search(r["path"]) and not NOISE_RE.search(r["subject"])):
            by_person[r["author"]] += r["added"]
            by_repo_person[(r["target"], r["author"])] += r["added"]
    return by_person, by_repo_person, test_shas


def defects_by_sha(defects) -> dict:
    out = defaultdict(set)
    for key, rows in defects.szz_rows.items():
        if key in defects.per_bug:
            for r in rows:
                out[(r["target"], r["intro_sha"])].add(key)
    return out


def bug_fix_shas(con) -> set:
    return {(r["target"], r["sha"]) for r in con.execute(
        "SELECT ci.target, ci.sha FROM commit_issues ci JOIN bug_class b ON b.key = ci.issue_key WHERE b.counted = 1")}


def test_cases_by_person(issues) -> Counter:
    """Completed test cases in the Jira test-management project, if one is configured."""
    project = CONFIG["jira"].get("test_case_project")
    cases = Counter()
    for issue in issues.values():
        if project and issue["project"] == project and issue["status_category"] == "done":
            for who in {issue["assignee"], issue["reporter"]} - {None}:
                cases[who] += 1
    return cases


def touches_tests(changes, test_shas) -> int:
    return sum(any((c.target, x) in test_shas for x in c.shas) for c in changes)


def with_jira_key(changes) -> tuple[int, int]:
    """Feature-sized changes with a Jira key, and all feature-sized changes."""
    features = [c for c in changes if c.lines >= FEATURE_MIN_LINES]
    return sum(c.has_key for c in features), len(features)


class PersonCard:
    def __init__(self, facts, quality, inputs):
        self.facts, self.quality, self.inputs = facts, quality, inputs
        self._measures = {
            "code_findings": self._code_findings, "change_added": self._change_added,
            "change_removed": self._change_removed, "change_retired": self._change_retired,
            "defect_rate": self._defect_rate, "fixes_others": self._fixes_others, "rework": self._rework,
            "cleanup": self._cleanup, "tests": self._tests, "traceability": self._traceability,
        }

    def value(self, mid, who):
        return self._measures[mid](who)

    def _code_findings(self, who):
        return self.quality.cur_rates(who)["total"] if who in self.quality.rated else None

    def _change_rate(self, who, key):
        return self.quality.delta_rates(who)[key] if who in self.quality.delta_rated else None

    def _change_added(self, who):
        return self._change_rate(who, "added_per_1k")

    def _change_removed(self, who):
        return self._change_rate(who, "removed_per_1k")

    def _change_retired(self, who):
        return self._change_rate(who, "retired_per_1k")

    def _per_100_changes(self, who, count):
        changes = self.facts.changes_by[who]
        return round(100 * count / changes, 2) if changes >= CARD_MIN_CHANGES else None

    def _defect_rate(self, who):
        return self._per_100_changes(who, self.facts.defects.by_person[who])

    def _fixes_others(self, who):
        return self._per_100_changes(who, self.facts.credit.fixed_others[who])

    def _rework(self, who):
        return pct_of(self.inputs.rework[who], self.inputs.code_added[who], CARD_MIN_LINES_ADDED)

    def _cleanup(self, who):
        v = self.inputs.cleanup_sum[who]
        return pct_of(v["cleanup"], v["added"], CARD_MIN_LINES_ADDED)

    def _tests(self, who):
        recent = self.facts.recent_by_person[who]
        return pct_of(touches_tests(recent, self.inputs.test_shas), len(recent), CARD_MIN_COUNT)

    def _traceability(self, who):
        return pct_of(*with_jira_key(self.facts.recent_by_person[who]), CARD_MIN_COUNT)

    def basis(self, mid, who) -> list:
        """What a report-card value was measured from, so a reader can weigh it."""
        def part(n, unit):
            return {"count": int(n), "unit": unit}
        recent = self.facts.recent_by_person[who]
        if mid == "code_findings":
            return [part(self.quality.code_lines[who], "lines of PHP/JS in production")]
        if mid in ("change_added", "change_removed", "change_retired"):
            d = self.quality.delta_rates(who)
            return [part(d["changes"], "changes measured"), part(d["lines_changed"], "lines changed")]
        if mid in ("defect_rate", "fixes_others"):
            return [part(self.facts.changes_by[who], "changes")]
        if mid in ("rework", "cleanup"):
            added = self.inputs.code_added[who] if mid == "rework" else self.inputs.cleanup_sum[who]["added"]
            return [part(added, "code lines added, last 12 months")]
        if mid == "tests":
            return [part(len(recent), "changes, last 12 months")]
        return [part(with_jira_key(recent)[1], "feature-sized changes, last 12 months")]

    @cached_property
    def bands(self) -> dict:
        return {m.id: spread(self.value(m.id, p) for p in self.facts.everyone) for m in CARD}

    def for_person(self, who) -> list:
        measures = []
        for m in CARD:
            v, band = self.value(m.id, who), self.bands[m.id]
            measures.append({"id": m.id, "label": m.label, "area": m.area, "better": m.better, "value": v,
                             "band": band, "position": position(v, band, m.better),
                             "basis": self.basis(m.id, who)})
        return measures


def add_report_cards(people, card, inputs):
    has_test_project = bool(CONFIG["jira"].get("test_case_project"))
    for prof in people:
        measures = card.for_person(prof["name"])
        prof["report_card"] = {
            "measures": measures,
            "strengths": [m["label"] for m in measures if m["position"] == "strength"],
            "growth_areas": [m["label"] for m in measures if m["position"] == "growth"],
            "tm_test_cases": inputs.tm_cases[prof["name"]] if has_test_project else None,
        }
        prof["contributions"] = {"summary": inputs.contributions["summary"].get(prof["name"]),
                                 "list": inputs.contributions["by_person"].get(prof["name"], [])}


# ---------------------------------------------------------------------------
# Per-repository report card: the same measures scoped to one repository,
# for each current contributor with enough data there. Values are placed
# against every (person, repository) pair with enough data, so the band is
# wide enough to mean something. Former colleagues count toward the band but
# get no row.


class RepoCard:
    def __init__(self, facts, quality, inputs):
        self.facts, self.quality, self.inputs = facts, quality, inputs
        self.changes_t = Counter((c.target, c.author) for c in facts.changes)
        self.measured_t = measured_by_repo_person(quality.measured)
        self.defects_t = defects_by_repo_person(facts)
        roster = facts.roster
        self.pairs = {(t, a) for t, a in set(self.changes_t) | set(quality.code_lines_t)
                      if a != IMPORTED and not roster.dropped(a)}
        self.values = {(m.id, t, a): self.value(m.id, t, a) for m in REPO_CARD for t, a in self.pairs}
        self.bands = {m.id: spread(v for (mid, _, _), v in self.values.items() if mid == m.id) for m in REPO_CARD}

    def value(self, mid, t, who):
        k = (t, who)
        if mid == "code_findings":
            lines = self.quality.code_lines_t[k]
            return per_k(self.quality.cur_points_t[k], lines) if lines >= CONFIG["quality"]["min_lines_for_rate"] else None
        if mid in ("change_added", "change_removed", "change_retired"):
            return self._change_rate(mid, k)
        if mid == "defect_rate":
            return round(100 * self.defects_t[k] / self.changes_t[k], 2) if self.changes_t[k] >= CARD_MIN_CHANGES else None
        if mid == "rework":
            return pct_of(self.inputs.rework_t[k], self.inputs.code_added_t[k], CARD_MIN_LINES_ADDED)
        if mid == "cleanup":
            v = self.inputs.cleanup_vals.get(k, {})
            return pct_of(v.get("cleanup", 0), v.get("added", 0), CARD_MIN_LINES_ADDED)
        recent = self.facts.recent_by_repo_person[k]
        if mid == "tests":
            return pct_of(touches_tests(recent, self.inputs.test_shas), len(recent), CARD_MIN_COUNT)
        if mid == "traceability":
            return pct_of(*with_jira_key(recent), CARD_MIN_COUNT)
        return None

    def _change_rate(self, mid, k):
        changes, lines = self.measured_t[k]
        if changes < QUALITY_MIN_CHANGES or not lines:
            return None
        if mid == "change_retired":
            return per_k(self.quality.retired.by_repo_person[k], lines)
        return per_k(self.quality.delta.by_repo_person[k][0 if mid == "change_added" else 1], lines)

    def cards(self) -> dict:
        cards = defaultdict(list)
        for t, a in sorted(self.pairs):
            if not self.facts.roster.is_active(a):
                continue
            measures = [{"id": m.id, "value": self.values[(m.id, t, a)],
                         "position": position(self.values[(m.id, t, a)], self.bands[m.id], m.better)}
                        for m in REPO_CARD]
            if sum(m["value"] is not None for m in measures) >= 2:
                cards[t].append({"name": a, "measures": measures,
                                 "strengths": sum(m["position"] == "strength" for m in measures),
                                 "growth_areas": sum(m["position"] == "growth" for m in measures)})
        return cards


def measured_by_repo_person(measured) -> dict:
    """(target, person) -> [measured changes, lines changed]."""
    out = defaultdict(lambda: [0, 0])
    for rows in measured.values():
        for r in rows:
            out[(r["target"], r["author"])][0] += 1
            out[(r["target"], r["author"])][1] += r["lines"]
    return out


def defects_by_repo_person(facts) -> Counter:
    """A bug's 1.0 split by the traced lines in each repository, by their author."""
    lines = defaultdict(Counter)
    for r in facts.con.execute("SELECT bug_key, target, intro_sha, sum(lines) AS n FROM szz "
                               "GROUP BY bug_key, target, intro_sha"):
        c = facts.history.commits.get((r["target"], r["intro_sha"]))
        if r["bug_key"] in facts.defects.per_bug and c:
            lines[r["bug_key"]][(r["target"], c["author"])] += r["n"] or 0
    out = Counter()
    for shares in lines.values():
        total = sum(shares.values())
        for k, n in shares.items():
            if total:
                out[k] += n / total
    return out


# ---------------------------------------------------------------------------
# Report card by author: the audit's graded findings and the lines they are
# measured against, credited by blame (lib/contrib/grades.py). The dashboard
# turns them into rates and grades them on the report card's scales. Former
# colleagues are combined; lines blame can't credit stay as imported.


def tidy(counts) -> dict:
    return {k: round(v, 2) for k, v in sorted(counts.items()) if v}


def by_code_lines(row) -> int:
    return -(row["counts"].get("php_lines", 0) + row["counts"].get("js_lines", 0))


def grade_sections(facts) -> tuple[dict, dict]:
    """Graded-finding counts per repository by public name, and per active person by repository."""
    counts = defaultdict(Counter)
    for r in facts.con.execute("SELECT target, author, measure, n FROM grade_counts"):
        counts[(r["target"], r["author"])][r["measure"]] += r["n"]
    rows = defaultdict(lambda: defaultdict(lambda: {"counts": Counter(), "people": set()}))
    person_grades = defaultdict(dict)
    for (t, who), c in counts.items():
        if who != IMPORTED and facts.roster.dropped(who):
            continue
        name = who if who == IMPORTED else facts.roster.public_name(who)
        rows[t][name]["counts"].update(c)
        rows[t][name]["people"].add(who)
        if name not in (IMPORTED, FORMER):
            person_grades[who][t] = c
    repo_grades = {t: sorted(({"name": n, "people": len(r["people"]) if n == FORMER else None,
                               "counts": tidy(r["counts"])} for n, r in names.items()), key=by_code_lines)
                   for t, names in rows.items()}
    return repo_grades, person_grades


def add_grades(people, person_grades):
    for prof in people:
        mine = person_grades.get(prof["name"], {})
        total = Counter()
        for c in mine.values():
            total.update(c)
        prof["grades"] = {"total": tidy(total),
                          "repos": sorted(({"repo": t, "counts": tidy(c)} for t, c in mine.items()), key=by_code_lines)}


# ---------------------------------------------------------------------------
# Per-project contributor sections


@dataclass
class RepoReports:
    cards: dict     # target -> per-person report cards
    grades: dict    # target -> graded-finding rows


@dataclass
class ProjectFacts:
    prod_lines: dict      # target -> Counter{person: blamed lines}
    recent_changes: dict  # target -> Counter{person: changes, last 12 months}
    last_change: dict     # target -> {person: last change date}
    delta: dict           # target -> [added, removed] weighted findings
    lines_changed: Counter  # target -> lines in measured changes
    bugs: dict            # target -> bug keys traced there
    ownership: dict       # target -> [[path, imported, [[name, lines], ...]], ...]


def load_project_facts(facts, findings) -> ProjectFacts:
    con, roster = facts.con, facts.roster
    prod_lines = defaultdict(Counter)
    for r in con.execute("SELECT target, author, sum(lines) AS n FROM authorship WHERE author != ? "
                         "GROUP BY target, author", (IMPORTED,)):
        if not roster.dropped(r["author"]):
            prod_lines[r["target"]][r["author"]] += r["n"]
    recent_changes, last_change = defaultdict(Counter), defaultdict(dict)
    for c in facts.changes:
        if c.date >= facts.year_ago:
            recent_changes[c.target][c.author] += 1
        last_change[c.target][c.author] = max(last_change[c.target].get(c.author, ""), c.date)
    lines_changed = Counter()
    for r in con.execute("SELECT target, sum(lines) AS n FROM quality_changes WHERE status = 'measured' GROUP BY target"):
        lines_changed[r["target"]] = r["n"]
    bugs = defaultdict(set)
    for key, rows in facts.defects.szz_rows.items():
        for r in rows:
            bugs[r["target"]].add(key)
    return ProjectFacts(prod_lines=prod_lines, recent_changes=recent_changes, last_change=last_change,
                        delta=project_delta(con, findings), lines_changed=lines_changed, bugs=bugs,
                        ownership=ownership_map(facts))


def project_delta(con, findings) -> dict:
    delta = defaultdict(lambda: [0.0, 0.0])
    for r in con.execute("SELECT * FROM quality_delta"):
        if findings.counts_delta(r):
            diff = (r["after"] - r["before"]) * quality_weight(r["tier"])
            delta[r["target"]][0 if diff > 0 else 1] += abs(diff)
    return delta


def ownership_map(facts) -> dict:
    """Every production code file with its blamed lines per person (former
    colleagues combined, bots and excluded people dropped) and its imported lines.
    [path, imported, [[name, lines], ...]], owners largest first."""
    files = defaultdict(lambda: defaultdict(lambda: [0, Counter()]))
    for r in facts.con.execute("SELECT target, path, author, lines FROM authorship"):
        f = files[r["target"]][r["path"]]
        if r["author"] == IMPORTED:
            f[0] += r["lines"]
        elif not facts.roster.dropped(r["author"]):
            f[1][facts.roster.public_name(r["author"])] += r["lines"]
    return {t: sorted(([path, imported, [[n, k] for n, k in who.most_common()]]
                       for path, (imported, who) in by_path.items() if imported or who), key=lambda f: f[0])
            for t, by_path in files.items()}


def project_sections(facts, quality, release_report, reports) -> dict:
    pf = load_project_facts(facts, quality.findings)
    retired_by_repo = quality.retired.by_repo
    rel_by_repo = {r["repo"]: r for r in release_report.summary}
    targets = set(pf.prod_lines) | set(pf.recent_changes) | {r["repo"] for r in release_report.summary} \
        | set(reports.grades)
    projects = {}
    for t in sorted(targets):
        lines = pf.lines_changed[t]
        added, removed = pf.delta[t]
        projects[t] = {
            "contributors": project_contributors(facts, pf, t),
            "knowledge_areas": project_areas(facts, t),
            "defects": project_defects(facts, pf.bugs[t], release_report.bug_release, t),
            "change_quality": {"lines_changed": lines,
                               "added_per_1k": round(1000 * added / lines, 1) if lines else None,
                               "removed_per_1k": round(1000 * removed / lines, 1) if lines else None,
                               "retired_per_1k": round(1000 * retired_by_repo[t] / lines, 1) if lines else None},
            "releases": rel_by_repo.get(t),
            "recent_releases": [r for r in release_report.releases if r["repo"] == t][:15],
            "report_card": sorted(reports.cards.get(t, []), key=lambda c: c["name"]),
            "grades": reports.grades.get(t, []),
            "ownership": pf.ownership.get(t, []),
        }
    return projects


def project_contributors(facts, pf, t) -> list:
    rows = defaultdict(lambda: {"changes_12m": 0, "lines_in_production": 0, "last_change": "", "people": 0})
    for who in set(pf.prod_lines[t]) | set(pf.last_change[t]):
        row = rows[facts.roster.public_name(who)]
        row["changes_12m"] += pf.recent_changes[t][who]
        row["lines_in_production"] += pf.prod_lines[t][who]
        row["last_change"] = max(row["last_change"], pf.last_change[t].get(who, ""))
        row["people"] += 1
    total_changes = sum(r["changes_12m"] for r in rows.values())
    total_lines = sum(r["lines_in_production"] for r in rows.values())
    return sorted(({"name": n, "people": r["people"] if n == FORMER else None,
                    "changes_12m": r["changes_12m"],
                    "share_of_changes_pct": round(100 * r["changes_12m"] / total_changes, 1) if total_changes else None,
                    "lines_in_production": r["lines_in_production"],
                    "share_of_production_pct": round(100 * r["lines_in_production"] / total_lines, 1)
                    if total_lines else None,
                    "last_change": r["last_change"] or None}
                   for n, r in rows.items() if r["changes_12m"] or r["lines_in_production"]),
                  key=lambda r: (-r["changes_12m"], -r["lines_in_production"]))


def project_areas(facts, t) -> list:
    areas = []
    for area, lines in facts.areas.area_lines.items():
        if area != t and not area.startswith(f"{t}/"):
            continue
        total = sum(lines.values())
        if total < AREA_MIN_LINES:
            continue
        owners = [(facts.roster.public_name(w), round(100 * k / total))
                  for w, k in lines.most_common() if k / total >= AREA_OWNER_SHARE]
        areas.append({"area": area.split("/", 1)[1] if "/" in area else "(root)", "lines": total,
                      "owners": [{"name": n, "share_pct": share} for n, share in owners]})
    return sorted(areas, key=lambda a: -a["lines"])[:12]


def project_defects(facts, keys, bug_release, t) -> list:
    out = []
    for k in sorted(keys, key=lambda k: facts.issues[k]["created"], reverse=True):
        shipped = bug_release.get(k)
        out.append({"key": k, "summary": facts.issues[k]["summary"], "reported": facts.issues[k]["created"],
                    "shipped": shipped[0] if shipped and shipped[1] == t else None})
    return out


# ---------------------------------------------------------------------------
# Team figures, triage and notes


def team_section(facts, quality, team_only, contribution) -> dict:
    team_changes_q = Counter(quarter(c.date) for c in facts.changes)
    team_defects_q = facts.defects.by_quarter
    return {
        "production_bugs": dict(Counter(f"{r['class']}{'' if r['counted'] else ' (not counted)'}"
                                        for r in facts.bug_class.values())),
        "defects_and_changes_by_quarter": [
            {"quarter": q, "changes": team_changes_q[q], "defects_introduced": round(team_defects_q[q], 2)}
            for q in sorted(set(team_changes_q) | set(team_defects_q))],
        "tracked_work": tracked_work(facts.changes),
        "single_owner_areas": sorted(facts.areas.single_owner_areas, key=lambda a: -a["lines"])[:30],
        "bands": team_bands(facts.all_series, facts.quarters),
        "quality_bands": quality.bands(),
        "quality_weights": CONFIG["quality"]["weights"],
        "band_min_people": BAND_MIN_PEOPLE,
        "people_without_profiles": dict(team_only),
        "volume_totals": {"issues_resolved_weighted": round(sum(facts.credit.resolved[p] for p in facts.everyone), 1),
                          "production_bugs_fixed_in_others_code": sum(facts.credit.fixed_others[p]
                                                                      for p in facts.everyone)},
        "code_contribution": contribution,
    }


def tracked_work(changes) -> list:
    """Feature-sized changes with a Jira key, per repository and year."""
    tracked = defaultdict(lambda: [0, 0])
    for c in changes:
        if c.lines >= FEATURE_MIN_LINES:
            tracked[(c.target, c.date[:4])][0] += 1
            tracked[(c.target, c.date[:4])][1] += int(c.has_key)
    return [{"target": t, "year": y, "feature_changes": n, "with_jira_key": k, "pct": round(100 * k / n, 1)}
            for (t, y), (n, k) in sorted(tracked.items())]


def triage_section(facts) -> dict:
    recent = (facts.today - dt.timedelta(days=TRIAGE_RECENT_DAYS)).isoformat()
    candidates = []
    for key, b in sorted(facts.bug_class.items()):
        if b["class"] == "candidate" and not b["counted"]:
            i = facts.issues[key]
            candidates.append({"key": key, "summary": i["summary"], "reason": b["reason"], "created": i["created"],
                               "status": i["status"], "linked_to_code": key in facts.credit.issue_people,
                               "recent": i["created"] >= recent})
    suggestions = [dict(r) for r in facts.con.execute(
        "SELECT s.bug_key, i.summary AS bug_summary, s.target, s.sha, s.score, c.subject, substr(c.date, 1, 10) AS date "
        "FROM fix_suggestions s JOIN commits c ON c.target = s.target AND c.sha = s.sha "
        "LEFT JOIN issues i ON i.key = s.bug_key ORDER BY s.bug_key, s.score DESC")]
    return {"candidates": candidates, "fix_suggestions": suggestions}


def notes() -> list:
    qc = CONFIG["quality"]
    return [
        "A change is a merged feature branch, or a day's direct commits by one person on one repository.",
        "Defects are production bugs (per config/contributors.json and data/triage.json) attributed with SZZ; "
        "each bug splits 1.0 across the people whose lines its fix changed.",
        "Issues resolved credits every author of a linked commit, split equally, weighted by severity (3/2/1).",
        "Knowledge areas: share of changed lines in a top-level folder over the last 24 months (40% or more).",
        "Code in production: non-blank lines of code files at each repository's production ref, credited by "
        "git blame -w -C -C -M to the last substantive change (whitespace, formatting, merge and bulk-import "
        "commits are skipped). Lines added: added lines in all other commits, outside vendor and build paths. "
        "Neither measures quality or difficulty; read them with defects and issues resolved.",
        "Code quality, current: the latest audit's PHPCS, PHPStan, semgrep, complexity and duplication findings, "
        "credited by blame to whoever wrote the lines, weighted 3 (correctness and security), 2 (maintainability) "
        "or 1 (conventions); formatting and doc comments weigh 0. Per 1,000 lines of PHP/JS that person has in production.",
        "Code quality, per change: the same tools on the files each change touched, before and after it; the weighted "
        "findings it added and removed, per 1,000 lines changed. Last "
        f"{qc['delta_months']} months; changes touching more than {qc['delta_max_files']} code files are skipped.",
        "Releases: a day of changes landing on a repository's production branch (first-parent history). Each commit "
        "belongs to the first release that brought it in. A release failed when SZZ traces a counted production bug "
        "to one of its commits; with few bugs linked to code, change failure rates are a floor, not the true rate. "
        "Lead time: median days from a release's commits to the release. "
        "Time to restore: days from a production bug's Jira report to the first release on that repository that "
        "shipped its fix commit; fixes released before the report are left out.",
        "Rework: lines a commit changed or deleted that were written less than 21 days earlier (blame, whitespace "
        "and formatting skipped), as a share of the code the author added in the last 12 months.",
        f"Cleanup by others: lines of a change that someone else rewrote or deleted within {contributions.CLEANUP_DAYS} "
        "days (blame, whitespace and formatting skipped; commits inside the same change don't count), as a share of "
        f"the code it added. Only changes at least {contributions.CLEANUP_DAYS} days old count toward the rate. A "
        "rewrite is a fix when its subject has a fix word or it is linked to a production bug; the rest is often "
        "a later requirement change, not a mistake.",
        "People with no commit in the last "
        f"{CONFIG['people']['inactive_after_days']} days get no profile; override in data/people.json.",
    ]
