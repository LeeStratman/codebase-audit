"""Team and per-person metrics from the store, written to data/contributors.json.

Guardrails from the spec: commit counts are never reported as a measure of
anyone's work (changes are only a denominator), and people no longer active
get no individual profile: their work counts toward team figures only. The
one ranked view is code contribution, which the team asked for: lines in
production code today, blamed past whitespace and formatting, beside lines
added outside formatting and bulk commits; former people are one combined row.
"""

from __future__ import annotations

import datetime as dt
import json
import re
from collections import Counter, defaultdict

from contrib import contributions
from contrib.db import CONFIG, DATA
from contrib.authorship import IMPORTED
from contrib.bugs import NOISE_RE, TEST_PATH_RE
from contrib.gitx import SKIP_PATH_RE

# Folders that hold no product code: left out of knowledge areas.
NON_CODE_AREAS = {"docs", "doc", "plan", "plans", "docker", "dist", "build", "tmp", "logs"}

PEOPLE_PATH = DATA / "people.json"  # optional overrides: {"Name": "current" | "former" | "contractor" | "bot" | "excluded"}
DROPPED = {"bot", "excluded"}  # left out of every figure: automation, and people who are not developers
FEATURE_MIN_LINES = 20
BAND_METRICS = ("issues_resolved_weighted", "defects_per_100_changes_4q")
BAND_MIN_PEOPLE = 3   # fewer active people than this: no band, it would point at individuals
BAND_MIN_CHANGES = 5  # a rolling defect rate needs at least this many changes behind it
QUALITY_MIN_CHANGES = 10  # measured changes before a person's delta rate counts
CODE_FILE_RE = re.compile(r"\.(php|js|jsx|mjs|cjs|ts|tsx)$", re.I)


def quantile(sorted_vals, q):
    """Linear-interpolated quantile of an already sorted list."""
    pos = (len(sorted_vals) - 1) * q
    lo = int(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)
HIGH = {"highest", "blocker", "critical", "urgent"}
MID = {"high", "major", "significant"}


def quarter(date: str) -> str:
    y, m = int(date[:4]), int(date[5:7])
    return f"{y}-Q{(m - 1) // 3 + 1}"


def severity(issue) -> int:
    names = {(issue["priority"] or "").lower(), (issue["type"] or "").lower()}
    return 3 if names & HIGH else 2 if names & MID else 1


def build(con, scope: dict) -> dict:
    today = dt.date.today()
    overrides = json.loads(PEOPLE_PATH.read_text()) if PEOPLE_PATH.exists() else {}

    def dropped(name):
        return overrides.get(name) in DROPPED

    commits = {(r["target"], r["sha"]): r for r in con.execute("SELECT * FROM commits")}
    coauthors = defaultdict(list)
    for r in con.execute("SELECT * FROM coauthors"):
        coauthors[(r["target"], r["sha"])].append(r["name"])
    in_branch = {(r["target"], r["sha"]): r["branch"] for r in con.execute("SELECT * FROM branch_commits")}
    keyed = {(r["target"], r["sha"]) for r in con.execute("SELECT target, sha FROM commit_issues")}
    branch_keyed = {(r["target"], r["branch"]) for r in con.execute(
        "SELECT DISTINCT bc.target, bc.branch FROM branch_commits bc JOIN commit_issues ci ON ci.target = bc.target AND ci.sha = bc.sha")}

    # ---- changes: the denominator. A merged feature branch is one change; a
    # commit made straight on an integration branch is grouped by author and day.
    # Work is often merged twice (a DM branch into test, then an RFC branch to
    # production), so each commit belongs to the first branch that merged it;
    # a later branch with no new commits is a promotion, not a new change.
    changes = []  # (target, author, date, lines, has_key, shas)
    change_info = []  # aligned with changes: kind, label, Jira keys, merge subject
    sha_keys = defaultdict(set)
    for r in con.execute("SELECT DISTINCT target, sha, issue_key FROM commit_issues"):
        sha_keys[(r["target"], r["sha"])].add(r["issue_key"])
    branch_shas = defaultdict(list)
    for r in con.execute("SELECT * FROM branch_commits"):
        branch_shas[(r["target"], r["branch"])].append(r["sha"])
    claimed = set()
    for r in con.execute("SELECT * FROM branches ORDER BY date"):
        new = [s for s in branch_shas[(r["target"], r["branch"])] if (r["target"], s) not in claimed]
        if not new:
            continue
        claimed.update((r["target"], s) for s in new)
        lines = sum(commits[(r["target"], s)]["added"] + commits[(r["target"], s)]["deleted"]
                    for s in new if (r["target"], s) in commits)
        authors_new = Counter(commits[(r["target"], s)]["author"] for s in new if (r["target"], s) in commits)
        owner = authors_new.most_common(1)[0][0] if authors_new else r["author"]
        changes.append((r["target"], owner, r["date"][:10], lines, (r["target"], r["branch"]) in branch_keyed, new))
        mc = commits.get((r["target"], r["merge_sha"]))
        change_info.append({"kind": "branch", "label": r["branch"], "merge_subject": mc["subject"] if mc else None,
                            "keys": sorted({k for s in [*new, r["merge_sha"]] for k in sha_keys[(r["target"], s)]})})
    direct = defaultdict(lambda: [0, False, []])
    for (t, sha), c in commits.items():
        if c["merge"] or c["bulk"] or (t, sha) in in_branch:
            continue
        g = direct[(t, c["author"], c["date"][:10])]
        g[0] += c["added"] + c["deleted"]
        g[1] = g[1] or (t, sha) in keyed
        g[2].append(sha)
    for (t, a, d), (n, k, shas) in direct.items():
        changes.append((t, a, d, n, k, shas))
        subj = [commits[(t, s)]["subject"] for s in shas]
        change_info.append({"kind": "commits", "label": subj[0] + (f" (+{len(subj) - 1} more)" if len(subj) > 1 else ""),
                            "subjects": subj[:10], "keys": sorted({k for s in shas for k in sha_keys[(t, s)]})})

    # Bots and excluded people (e.g. product managers) count in no figure,
    # team totals included.
    kept = [i for i, c in enumerate(changes) if not dropped(c[1])]
    changes = [changes[i] for i in kept]
    change_info = [change_info[i] for i in kept]

    # ---- people and activity
    issues ={r["key"]: r for r in con.execute("SELECT * FROM issues")}

    last_seen, first_seen = {}, {}
    for c in commits.values():
        d = c["date"][:10]
        last_seen[c["author"]] = max(last_seen.get(c["author"], d), d)
        first_seen[c["author"]] = min(first_seen.get(c["author"], d), d)

    def status(name):
        if name in overrides:
            return overrides[name]
        last = last_seen.get(name)
        if not last:
            return "unknown"
        idle = (today - dt.date.fromisoformat(last)).days
        return "inactive" if idle > CONFIG["people"]["inactive_after_days"] else "current"

    # ---- production defects: each counted bug splits 1.0 across the people
    # whose lines the fix changed, by line share (co-authors share a commit).
    defects = defaultdict(float)          # person -> defects
    defects_q = defaultdict(float)        # (person, quarter introduced) -> defects
    team_defects_q = defaultdict(float)
    per_bug = defaultdict(Counter)
    for r in con.execute("SELECT bug_key, target, intro_sha, lines FROM szz"):
        c = commits.get((r["target"], r["intro_sha"]))
        if not c:
            continue
        people = [c["author"]] + coauthors[(r["target"], r["intro_sha"])]
        for p in people:
            per_bug[r["bug_key"]][(p, quarter(c["date"]))] += r["lines"] / len(people)
    for key, shares in per_bug.items():
        total = sum(shares.values())
        for (p, q), lines in shares.items():
            defects[p] += lines / total
            defects_q[(p, q)] += lines / total
            team_defects_q[q] += lines / total

    # ---- issues resolved and bugs fixed, credited to the authors of linked commits
    issue_people = defaultdict(set)
    for r in con.execute("SELECT DISTINCT target, sha, issue_key FROM commit_issues"):
        c = commits.get((r["target"], r["sha"]))
        if c and not c["merge"]:
            issue_people[r["issue_key"]].add(c["author"])
            issue_people[r["issue_key"]].update(coauthors[(r["target"], r["sha"])])
    bug_class = {r["key"]: r for r in con.execute("SELECT * FROM bug_class")}
    introducers = defaultdict(set)
    for key, shares in per_bug.items():
        introducers[key] = {p for p, _ in shares}
    resolved = defaultdict(float)
    resolved_q = defaultdict(float)
    fixed = Counter()
    fixed_others = Counter()
    for key, people in issue_people.items():
        i = issues.get(key)
        if not i or i["status_category"] != "done" or i["project"] in CONFIG["production_bugs"]["never_counted_projects"]:
            continue
        w = severity(i)
        for p in people:
            resolved[p] += w / len(people)
            if i["resolved"]:
                resolved_q[(p, quarter(i["resolved"]))] += w / len(people)
        b = bug_class.get(key)
        if b and b["counted"]:
            for p in people:
                fixed[p] += 1
                if introducers[key] and p not in introducers[key]:
                    fixed_others[p] += 1

    # ---- knowledge areas: share of changed lines per top-level folder, last 24 months
    since = (today - dt.timedelta(days=730)).isoformat()
    area_lines = defaultdict(Counter)
    for r in con.execute("SELECT f.target, f.path, f.added + f.deleted AS n, c.author FROM commit_files f "
                         "JOIN commits c ON c.target = f.target AND c.sha = f.sha "
                         "WHERE c.merge = 0 AND c.bulk = 0 AND c.date >= ?", (since,)):
        parts = r["path"].split("/")
        if SKIP_PATH_RE.search(r["path"]) or parts[0].startswith(".") or parts[0] in NON_CODE_AREAS:
            continue
        area =f"{r['target']}/{parts[0]}" if len(parts) > 1 else r["target"]
        area_lines[area][r["author"]] += r["n"]
    owners = defaultdict(list)
    single_owner_areas = []
    for area, lines in area_lines.items():
        total = sum(lines.values())
        if total < 200:
            continue
        top, n = lines.most_common(1)[0]
        for p, k in lines.items():
            if k / total >= 0.4:
                owners[p].append({"area": area, "share_pct": round(100 * k / total), "lines": total})
        if n / total >= 0.8:
            single_owner_areas.append({"area": area, "person_share_pct": round(100 * n / total), "lines": total})

    # ---- per-person profiles (active people only)
    changes_by = Counter(a for _, a, *_ in changes)
    changes_q = Counter((a, quarter(d)) for _, a, d, *_ in changes)
    everyone = {p for p in set(last_seen) | set(resolved) if not dropped(p)}

    # ---- quarterly series for everyone, and the anonymous team band each
    # person is shown against: the median and middle half (25th-75th
    # percentile) of everyone active that quarter, former colleagues included.
    # No band for a quarter with fewer than BAND_MIN_PEOPLE active.
    all_q = sorted({q for _, q in changes_q} | {q for _, q in resolved_q})

    def series(p):
        out = {}
        for idx, q in enumerate(all_q):
            window = all_q[max(0, idx - 3): idx + 1]
            ch = sum(changes_q[(p, x)] for x in window)
            out[q] = {
                "active": changes_q[(p, q)] > 0 or resolved_q[(p, q)] > 0,
                "issues_resolved_weighted": round(resolved_q[(p, q)], 1),
                # Rolling four quarters: one quarter holds too few bugs to read.
                "defects_per_100_changes_4q": round(100 * sum(defects_q[(p, x)] for x in window) / ch, 2)
                if ch >= BAND_MIN_CHANGES else None,
            }
        return out

    all_series = {p: series(p) for p in everyone}
    bands = {m: [] for m in BAND_METRICS}
    for q in all_q:
        for m in BAND_METRICS:
            vals = sorted(s[q][m] for s in all_series.values() if s[q]["active"] and s[q][m] is not None)
            if len(vals) >= BAND_MIN_PEOPLE:
                bands[m].append({"quarter": q, "median": round(quantile(vals, 0.5), 2),
                                 "p25": round(quantile(vals, 0.25), 2), "p75": round(quantile(vals, 0.75), 2)})

    # ---- human-readable work: Jira summaries grouped under their epic
    def epic_of(key):
        for _ in range(3):
            i = issues.get(key)
            if not i:
                return None
            if i["type"] == "Epic":
                return key
            key = i["parent"]
        return None

    person_issues = defaultdict(set)
    for key, ppl in issue_people.items():
        for p in ppl:
            person_issues[p].add(key)

    def features(p):
        groups = defaultdict(list)
        for key in person_issues[p]:
            i = issues.get(key)
            if not i or i["status_category"] != "done" or i["type"] == "Epic" \
                    or i["project"] in CONFIG["production_bugs"]["never_counted_projects"]:
                continue
            groups[epic_of(i["parent"]) if i["parent"] else None].append(i)
        out = []
        for epic, items in groups.items():
            items.sort(key=lambda i: i["resolved"] or "", reverse=True)
            out.append({"epic": epic, "epic_summary": issues[epic]["summary"] if epic in issues else None,
                        "latest": items[0]["resolved"], "count": len(items),
                        "issues": [{"key": i["key"], "summary": i["summary"], "type": i["type"], "resolved": i["resolved"]}
                                   for i in items[:8]]})
        return sorted(out, key=lambda g: g["latest"] or "", reverse=True)[:20]

    # Each attributed bug, with what fixed it and which of the person's commits
    # it was traced to, so they can check or dispute it.
    szz_rows = defaultdict(list)
    for r in con.execute("SELECT DISTINCT bug_key, target, fix_sha, intro_sha FROM szz"):
        szz_rows[r["bug_key"]].append(r)
    defect_detail = defaultdict(list)
    for key, shares in per_bug.items():
        total = sum(shares.values())
        share_by = Counter()
        for (p, _), lines in shares.items():
            share_by[p] += lines / total
        rows = szz_rows[key]
        fixes = sorted({commits[(r["target"], r["fix_sha"])]["subject"] for r in rows if (r["target"], r["fix_sha"]) in commits})
        for p, share in share_by.items():
            intro = {(r["target"], r["intro_sha"]) for r in rows}
            mine = [commits[k] for k in intro if k in commits and
                    (commits[k]["author"] == p or p in coauthors[k])]
            defect_detail[p].append({
                "key": key, "summary": issues[key]["summary"], "reported": issues[key]["created"],
                "share": round(share, 2), "fixed_by": fixes[:3],
                "traced_to": [{"repo": c["target"], "sha": c["sha"][:8], "date": c["date"][:10], "subject": c["subject"]}
                              for c in sorted(mine, key=lambda c: c["date"], reverse=True)[:4]],
            })
    people = []
    team_only = Counter()
    for p in sorted(everyone):
        st = status(p)
        if st in DROPPED:
            continue
        if st not in ("current", "contractor"):
            team_only[st] += 1
            continue
        quarters = sorted({q for (who, q) in list(changes_q) + list(resolved_q) + list(defects_q) if who == p})
        people.append({
            "name": p,
            "status": st,
            "first_commit": first_seen.get(p),
            "last_commit": last_seen.get(p),
            "changes": changes_by[p],
            "production_defects_attributed": round(defects[p], 2),
            "production_defect_rate_per_100_changes": round(100 * defects[p] / changes_by[p], 1) if changes_by[p] else None,
            "issues_resolved_weighted": round(resolved[p], 1),
            "production_bugs_fixed": fixed[p],
            "production_bugs_fixed_in_others_code": fixed_others[p],
            "knowledge_areas": sorted(owners[p], key=lambda a: -a["lines"])[:10],
            "by_quarter": [{"quarter": q, "changes": changes_q[(p, q)],
                            "defects_introduced": round(defects_q[(p, q)], 2),
                            "defects_per_100_changes_4q": all_series[p][q]["defects_per_100_changes_4q"],
                            "issues_resolved_weighted": round(resolved_q[(p, q)], 1)} for q in quarters],
            "features": features(p),
            "defects": sorted(defect_detail[p], key=lambda d: d["reported"], reverse=True),
        })

    # ---- code contribution: lines in production today (blame past whitespace,
    # formatting and imports) and lines added outside merge, bulk and formatting commits
    in_prod = defaultdict(Counter)   # person -> target -> lines
    imported = 0
    for r in con.execute("SELECT target, author, sum(lines) AS n FROM authorship GROUP BY target, author"):
        if r["author"] == IMPORTED:
            imported += r["n"]
        elif not dropped(r["author"]):
            in_prod[r["author"]][r["target"]] += r["n"]
    added = Counter()
    for c in commits.values():
        if not c["merge"] and not c["bulk"] and not NOISE_RE.search(c["subject"]) and not dropped(c["author"]):
            added[c["author"]] += c["added"]
    prod_total = sum(sum(v.values()) for v in in_prod.values())
    added_total = sum(added.values())
    rows = defaultdict(lambda: {"in_production": 0, "added": 0, "repos": Counter(), "people": 0})
    for p in set(in_prod) | set(added):
        st = status(p)
        name = p if st in ("current", "contractor") else "Former team members"
        row = rows[name]
        row["in_production"] += sum(in_prod[p].values())
        row["added"] += added[p]
        row["repos"].update(in_prod[p])
        row["people"] += 1
    code_contribution = sorted(({
        "name": name, "people": r["people"] if name == "Former team members" else None,
        "lines_in_production": r["in_production"],
        "share_of_production_pct": round(100 * r["in_production"] / prod_total, 1) if prod_total else None,
        "lines_added": r["added"],
        "share_of_added_pct": round(100 * r["added"] / added_total, 1) if added_total else None,
        "top_repos": [{"repo": t, "lines": n} for t, n in r["repos"].most_common(5)],
    } for name, r in rows.items() if r["in_production"] or r["added"]), key=lambda r: -r["lines_in_production"])
    for prof in people:
        row = next((r for r in code_contribution if r["name"] == prof["name"]), None)
        prof["code"] = row

    # ---- code quality: the audit's findings credited by blame (current), and
    # the findings each change added or removed (delta). Weights per tier from
    # config/contributors.json quality; formatting and doc comments weigh 0.
    QC = CONFIG["quality"]
    code_lines = Counter()
    for r in con.execute("SELECT path, author, lines FROM authorship"):
        if CODE_FILE_RE.search(r["path"]):
            code_lines[r["author"]] += r["lines"]
    excluded_sniffs = tuple(QC.get("phpcs_excluded_sniffs", []))
    delta_stan_ignore = set(QC.get("phpstan_delta_ignore_identifiers", []))
    # Files a change made (more) unreachable, e.g. a redirect and die() at the
    # top of a retired page. PHPStan stops analysing code it can't reach, so its
    # findings there vanish without the code being fixed.
    made_unreachable = {(r["target"], r["change_id"], r["path"]) for r in con.execute(
        "SELECT target, change_id, path FROM quality_delta "
        "WHERE tool = 'phpstan' AND rule = 'deadCode.unreachable' AND after > before")}

    # Files a change deleted. Their findings are "retired" and reported on their
    # own: deleting a retired feature isn't the same as fixing code that stays.
    deleted_files = {tuple(r) for r in con.execute("SELECT target, change_id, path FROM quality_deleted")}

    def retired(r):
        return (r["target"], r["change_id"], r["path"]) in deleted_files

    def counts(r, delta=False, include_retired=False):
        if r["tool"] == "phpcs" and r["rule"].startswith(excluded_sniffs):
            return False  # style, not quality
        if delta and not include_retired and retired(r):
            return False  # counted as retired, not removed
        if not (delta and r["tool"] == "phpstan"):
            return True
        # PHPStan on a change's files alone can't see the rest of the codebase,
        # so "not found" errors in the per-change run are missing context, not defects.
        if r["rule"] in delta_stan_ignore:
            return False
        # Errors PHPStan stopped reporting because the code became unreachable
        # weren't removed, only hidden.
        return not (r["after"] < r["before"] and (r["target"], r["change_id"], r["path"]) in made_unreachable)

    cur_points = defaultdict(Counter)   # person -> tier -> points
    cur_examples = defaultdict(list)
    for r in con.execute("SELECT * FROM quality_current WHERE author != ?", (IMPORTED,)):
        if not counts(r):
            continue
        cur_points[r["author"]][r["tier"]] += r["points"]
        cur_examples[r["author"]].append(r)
    tiers = [t for t, w in QC["weights"].items() if w > 0]

    def per_k(points, lines):
        return round(1000 * points / lines, 2) if lines else None

    def cur_rates(p):
        lines = code_lines[p]
        return {"total": per_k(sum(cur_points[p].values()), lines), **{t: per_k(cur_points[p][t], lines) for t in tiers}}

    delta_points = defaultdict(lambda: {"added": 0.0, "removed": 0.0})
    change_net = defaultdict(lambda: [0.0, 0.0])
    for r in con.execute("SELECT d.*, c.author FROM quality_delta d JOIN quality_changes c "
                         "ON c.target = d.target AND c.change_id = d.change_id"):
        if not counts(r, delta=True):
            continue
        w = QC["weights"].get(r["tier"], 0)
        diff = (r["after"] - r["before"]) * w
        key = "added" if diff > 0 else "removed"
        delta_points[r["author"]][key] += abs(diff)
        change_net[(r["target"], r["change_id"])][0 if diff > 0 else 1] += abs(diff)
    # Findings in files a change deleted: per person, per (repo, person), per repo, per change.
    retired_points, retired_t, retired_proj, retired_change = Counter(), Counter(), Counter(), Counter()
    for r in con.execute("SELECT d.*, c.author FROM quality_delta d JOIN quality_changes c "
                         "ON c.target = d.target AND c.change_id = d.change_id WHERE c.status = 'measured'"):
        if retired(r) and counts(r, delta=True, include_retired=True):
            pts = max(0, r["before"] - r["after"]) * QC["weights"].get(r["tier"], 0)
            retired_points[r["author"]] += pts
            retired_t[(r["target"], r["author"])] += pts
            retired_proj[r["target"]] += pts
            retired_change[(r["target"], r["change_id"])] += pts
    change_rules = defaultdict(Counter)
    for r in con.execute("SELECT * FROM quality_delta"):
        if counts(r, delta=True) and QC["weights"].get(r["tier"], 0):
            change_rules[(r["target"], r["change_id"])][(r["tool"], r["rule"], r["tier"])] += r["after"] - r["before"]
    quality_by_tip = {}                 # (target, tip sha[:12]) -> the change's delta
    for r in con.execute("SELECT target, change_id FROM quality_changes WHERE status = 'measured'"):
        k = (r["target"], r["change_id"])
        add, rem = change_net.get(k, (0.0, 0.0))
        quality_by_tip[(r["target"], r["change_id"].split("-")[1])] = {"added": add, "removed": rem, "rules": change_rules[k]}
    measured = defaultdict(list)
    for r in con.execute("SELECT * FROM quality_changes WHERE status = 'measured'"):
        measured[r["author"]].append(r)

    def delta_rates(p):
        ch = measured[p]
        lines = sum(c["lines"] for c in ch)
        d = delta_points[p]
        return {"changes": len(ch), "lines_changed": lines, "added": round(d["added"], 1), "removed": round(d["removed"], 1),
                "retired": round(retired_points[p], 1),
                "added_per_1k": per_k(d["added"], lines), "removed_per_1k": per_k(d["removed"], lines),
                "retired_per_1k": per_k(retired_points[p], lines),
                "net_per_1k": per_k(d["added"] - d["removed"], lines)}

    def spread(vals):
        vals = sorted(v for v in vals if v is not None)
        if len(vals) < BAND_MIN_PEOPLE:
            return None
        return {"median": round(quantile(vals, 0.5), 2), "p25": round(quantile(vals, 0.25), 2),
                "p75": round(quantile(vals, 0.75), 2), "n": len(vals)}

    rated = [p for p in code_lines if p != IMPORTED and not dropped(p) and code_lines[p] >= QC["min_lines_for_rate"]]
    delta_rated = [p for p in measured if not dropped(p) and len(measured[p]) >= QUALITY_MIN_CHANGES]
    quality_bands = {
        "current": {k: spread(cur_rates(p)[k] for p in rated) for k in ["total", *tiers]},
        "delta": {k: spread(delta_rates(p)[k] for p in delta_rated) for k in ("added_per_1k", "removed_per_1k", "retired_per_1k", "net_per_1k")},
        "people_in_current": len(rated), "people_in_delta": len(delta_rated),
    }
    change_rows = {(r["target"], r["change_id"]): r for rows in measured.values() for r in rows}

    def quality_for(p):
        ex = sorted(cur_examples[p], key=lambda r: -r["points"])[:15]
        mine = [(k, v) for k, v in change_net.items() if k in change_rows and change_rows[k]["author"] == p]
        def chg(k, v):
            c = change_rows[k]
            return {"repo": c["target"], "date": c["date"], "label": c["label"], "files": c["files"],
                    "added": round(v[0], 1), "removed": round(v[1], 1), "retired": round(retired_change[k], 1)}
        return {
            "current": {"lines": code_lines[p], "rated": p in rated, "points": round(sum(cur_points[p].values()), 1),
                        "per_1k": cur_rates(p),
                        "examples": [{"repo": r["target"], "path": r["path"], "line": r["line"], "tool": r["tool"],
                                      "rule": r["rule"], "tier": r["tier"], "share": r["share"]} for r in ex]},
            "delta": {**delta_rates(p), "rated": p in delta_rated,
                      "worst": [chg(k, v) for k, v in sorted(mine, key=lambda kv: -(kv[1][0] - kv[1][1]))[:5] if v[0] > v[1]],
                      "best": [chg(k, v) for k, v in sorted(mine, key=lambda kv: kv[1][0] - kv[1][1])[:5] if v[1] > v[0]]},
        }

    for prof in people:
        prof["quality"] = quality_for(prof["name"])


    # ---- releases: a day of changes landing on a production branch. Each
    # commit belongs to the first release that brought it in, so a bug SZZ
    # traces to a commit is traced on to the release that shipped it.
    rel_since = (today - dt.timedelta(days=int(CONFIG["releases"]["window_months"]) * 30.5)).isoformat()
    release_of, rel_commits = {}, defaultdict(list)
    for r in con.execute("SELECT target, day, sha FROM release_commits"):
        release_of[(r["target"], r["sha"])] = r["day"]
        rel_commits[(r["target"], r["day"])].append(r["sha"])
    rel_rows = {(r["target"], r["day"]): r for r in con.execute("SELECT * FROM releases")}
    bug_people = {}
    for key, shares in per_bug.items():
        total = sum(shares.values())
        bp = Counter()
        for (who, _), lines in shares.items():
            bp[who] += lines / total
        bug_people[key] = bp
    shipped = defaultdict(set)      # (target, day) -> bug keys
    bug_release = {}                # bug key -> earliest (day, target)
    for key, rows in szz_rows.items():
        if key not in per_bug:
            continue
        for r in rows:
            day = release_of.get((r["target"], r["intro_sha"]))
            if day:
                shipped[(r["target"], day)].add(key)
                if key not in bug_release or day < bug_release[key][0]:
                    bug_release[key] = (day, r["target"])

    # ---- time to restore: from a production bug's report to the first release
    # on the same repository that shipped its fix commit. Fixes released before
    # the report (found and fixed before anyone filed it) are left out.
    restores = defaultdict(list)    # target -> [{key, reported, fixed, days}]
    for key, rows in szz_rows.items():
        if key not in per_bug or key not in issues or not issues[key]["created"]:
            continue
        reported = dt.date.fromisoformat(issues[key]["created"][:10])
        for t in {r["target"] for r in rows}:
            days = [release_of.get((t, r["fix_sha"])) for r in rows if r["target"] == t]
            days = [d for d in days if d]
            if not days:
                continue
            fixed = min(days)
            gap = (dt.date.fromisoformat(fixed) - reported).days
            if gap >= 0:
                restores[t].append({"key": key, "reported": reported.isoformat(), "fixed": fixed, "days": gap})

    def median(vals):
        vals = sorted(vals)
        return vals[len(vals) // 2] if vals else None

    def public_name(who):
        return who if status(who) in ("current", "contractor") else "Former team member"

    def release_row(t, day):
        r = rel_rows[(t, day)]
        shas = rel_commits[(t, day)]
        ages = sorted((dt.date.fromisoformat(day) - dt.date.fromisoformat(commits[(t, x)]["date"][:10])).days
                      for x in shas if (t, x) in commits)
        authors = {commits[(t, x)]["author"] for x in shas if (t, x) in commits}
        bugs = []
        for key in sorted(shipped.get((t, day), ())):
            i = issues[key]
            gap = (dt.date.fromisoformat(i["created"][:10]) - dt.date.fromisoformat(day)).days
            people_share = Counter()
            for who, sh in bug_people[key].items():
                people_share[public_name(who)] += sh
            bugs.append({"key": key, "summary": i["summary"], "reported": i["created"],
                         "days_to_report": gap if gap >= 0 else None,
                         "people": [{"name": n, "share": round(v, 2)} for n, v in people_share.most_common()]})
        return {"repo": t, "date": day, "rfc": r["keys"], "branches": r["branches"], "commits": r["commits"],
                "authors": len(authors), "lead_time_days": ages[len(ages) // 2] if ages else None, "defects": bugs}

    rel_summary = []
    rel_by_q = defaultdict(lambda: [0, 0])
    for (t, day) in rel_rows:
        rel_by_q[quarter(day)][0] += 1
        rel_by_q[quarter(day)][1] += int(bool(shipped.get((t, day))))
    for t in sorted({t for t, _ in rel_rows}):
        days = sorted(d for tt, d in rel_rows if tt == t)
        recent_days = [d for d in days if d >= rel_since]
        rows = [release_row(t, d) for d in recent_days]
        leads = sorted(r["lead_time_days"] for r in rows if r["lead_time_days"] is not None)
        failed = sum(bool(r["defects"]) for r in rows)
        rest_recent = [x["days"] for x in restores.get(t, ()) if x["fixed"] >= rel_since]
        rel_summary.append({"repo": t, "releases_12m": len(recent_days), "failed_12m": failed,
                            "deploys_per_month_12m": round(len(recent_days) / (int(CONFIG["releases"]["window_months"])), 1),
                            "median_restore_days": median(rest_recent),
                            "restores_12m": len(rest_recent),
                            "median_restore_days_all_time": median(x["days"] for x in restores.get(t, ())),
                            "restores_all_time": len(restores.get(t, ())),
                            "change_failure_pct": round(100 * failed / len(recent_days), 1) if recent_days else None,
                            "median_lead_time_days": leads[len(leads) // 2] if leads else None,
                            "last_release": days[-1] if days else None,
                            "releases_all_time": len(days),
                            "failed_all_time": sum(bool(shipped.get((t, d))) for d in days)})
    release_list = sorted((release_row(t, d) for (t, d) in rel_rows if d >= rel_since or shipped.get((t, d))),
                          key=lambda r: r["date"], reverse=True)

    # ---- DORA: the four keys across all repositories, last window_months.
    window = int(CONFIG["releases"]["window_months"])
    recent_rel = [r for r in release_list if r["date"] >= rel_since]
    all_restores = [x for t in restores for x in restores[t]]
    recent_restores = [x for x in all_restores if x["fixed"] >= rel_since]
    dora = {
        "window_months": window,
        "deployment_frequency_per_month": round(len(recent_rel) / window, 1),
        "deployments": len(recent_rel),
        "active_repos": len({r["repo"] for r in recent_rel}),
        "lead_time_days": median(r["lead_time_days"] for r in recent_rel if r["lead_time_days"] is not None),
        "change_failure_pct": round(100 * sum(bool(r["defects"]) for r in recent_rel) / len(recent_rel), 1) if recent_rel else None,
        "failed_deployments": sum(bool(r["defects"]) for r in recent_rel),
        "time_to_restore_days": median(x["days"] for x in recent_restores),
        "restores": len(recent_restores),
        "time_to_restore_days_all_time": median(x["days"] for x in all_restores),
        "restores_all_time": len(all_restores),
        "restore_list": sorted(({"repo": t, **x, "summary": issues[x["key"]]["summary"]}
                                for t in restores for x in restores[t]), key=lambda x: x["fixed"], reverse=True),
    }
    for prof in people:
        for d in prof["defects"]:
            br = bug_release.get(d["key"])
            if br:
                rr = rel_rows[(br[1], br[0])]
                d["shipped_in"] = {"repo": br[1], "date": br[0], "rfc": rr["keys"]}

    # ---- developer report card: each measure against the anonymous team band
    # (everyone with enough data, former colleagues included). No letter grades
    # for people: a position (strength / typical / growth area) and the evidence.
    win_since = (today - dt.timedelta(days=365)).isoformat()
    rework_lines = Counter()
    rework_t = Counter()                # (target, person) -> lines
    rework_days = CONFIG["rework"]["rework_days"]
    for r in con.execute("SELECT target, sha, intro_sha, sum(lines) AS n FROM rework GROUP BY target, sha, intro_sha"):
        c = commits.get((r["target"], r["intro_sha"]))
        rc = commits.get((r["target"], r["sha"]))
        if c and rc and dt.timedelta(0) <= dt.datetime.fromisoformat(rc["date"]) - dt.datetime.fromisoformat(c["date"]) <= dt.timedelta(days=rework_days):
            rework_lines[c["author"]] += r["n"]
            rework_t[(r["target"], c["author"])] += r["n"]
    code_added = Counter()
    code_added_t = Counter()
    test_shas = set()
    for r in con.execute("SELECT f.target, f.sha, f.path, f.added, c.author, c.date, c.merge, c.bulk, c.subject "
                         "FROM commit_files f JOIN commits c ON c.target = f.target AND c.sha = f.sha"):
        if TEST_PATH_RE.search(r["path"]):
            test_shas.add((r["target"], r["sha"]))
        elif (r["date"] >= win_since and not r["merge"] and not r["bulk"] and CODE_FILE_RE.search(r["path"])
              and not SKIP_PATH_RE.search(r["path"]) and not NOISE_RE.search(r["subject"])):
            code_added[r["author"]] += r["added"]
            code_added_t[(r["target"], r["author"])] += r["added"]
    defects_by_sha = defaultdict(set)
    for key, rows in szz_rows.items():
        if key in per_bug:
            for r in rows:
                defects_by_sha[(r["target"], r["intro_sha"])].add(key)
    bug_fix_shas = {(r["target"], r["sha"]) for r in con.execute(
        "SELECT ci.target, ci.sha FROM commit_issues ci JOIN bug_class b ON b.key = ci.issue_key WHERE b.counted = 1")}
    contrib = contributions.build(con, commits, changes, change_info, quality_by_tip, defects_by_sha, bug_fix_shas,
                                  test_shas, keyed, today)
    cleanup_vals = contrib["values"]
    cleanup_sum = defaultdict(Counter)
    for (t, who), v in cleanup_vals.items():
        cleanup_sum[who].update(v)
    recent_changes = defaultdict(list)
    for t, a, d, n, k, shas in changes:
        if d >= win_since:
            recent_changes[a].append((t, n, k, shas))
    # Completed test cases in the Jira test-management project, if one is configured.
    test_project = CONFIG["jira"].get("test_case_project")
    tm_cases = Counter()
    for i in issues.values():
        if test_project and i["project"] == test_project and i["status_category"] == "done":
            for who in {i["assignee"], i["reporter"]} - {None}:
                tm_cases[who] += 1

    def pct_of(part, whole, minimum):
        return round(100 * part / whole, 1) if whole >= minimum else None

    def card_value(mid, who):
        ch = recent_changes[who]
        feat = [c for c in ch if c[1] >= FEATURE_MIN_LINES]
        return {
            "code_findings": cur_rates(who)["total"] if who in rated else None,
            "change_added": delta_rates(who)["added_per_1k"] if who in delta_rated else None,
            "change_removed": delta_rates(who)["removed_per_1k"] if who in delta_rated else None,
            "change_retired": delta_rates(who)["retired_per_1k"] if who in delta_rated else None,
            "defect_rate": round(100 * defects[who] / changes_by[who], 2) if changes_by[who] >= 20 else None,
            "fixes_others": round(100 * fixed_others[who] / changes_by[who], 2) if changes_by[who] >= 20 else None,
            "rework": pct_of(rework_lines[who], code_added[who], 500),
            "cleanup": pct_of(cleanup_sum[who]["cleanup"], cleanup_sum[who]["added"], 500),
            "tests": pct_of(sum(any((t, x) in test_shas for x in shas) for t, _, _, shas in ch), len(ch), 10),
            "traceability": pct_of(sum(k for _, _, k, _ in feat), len(feat), 10),
        }[mid]

    def card_basis(mid, who):
        """What a report-card value was measured from, so a reader can weigh it."""
        ch = recent_changes[who]
        part = lambda n, unit: {"count": int(n), "unit": unit}
        if mid == "code_findings":
            return [part(code_lines[who], "lines of PHP/JS in production")]
        if mid in ("change_added", "change_removed", "change_retired"):
            d = delta_rates(who)
            return [part(d["changes"], "changes measured"), part(d["lines_changed"], "lines changed")]
        if mid in ("defect_rate", "fixes_others"):
            return [part(changes_by[who], "changes")]
        if mid in ("rework", "cleanup"):
            added = code_added[who] if mid == "rework" else cleanup_sum[who]["added"]
            return [part(added, "code lines added, last 12 months")]
        if mid == "tests":
            return [part(len(ch), "changes, last 12 months")]
        return [part(sum(c[1] >= FEATURE_MIN_LINES for c in ch), "feature-sized changes, last 12 months")]

    CARD = [
        ("code_findings", "Findings in code they wrote, per 1,000 lines", "low", "Code quality"),
        ("change_added", "Findings their changes added, per 1,000 lines changed", "low", "Code quality"),
        ("change_removed", "Findings their changes removed, per 1,000 lines changed", "high", "Code quality"),
        ("change_retired", "Findings retired by deleting files, per 1,000 lines changed", "high", "Code quality"),
        ("defect_rate", "Production defects traced to their changes, per 100 changes", "low", "Reliability"),
        ("fixes_others", "Production bugs fixed in code others wrote, per 100 changes", "high", "Reliability"),
        ("rework", "Their new code rewritten within 21 days (last 12 months)", "low", "Reliability"),
        ("cleanup", f"Their new code rewritten or deleted by someone else within {contributions.CLEANUP_DAYS} days "
                    "(last 12 months)", "low", "Reliability"),
        ("tests", "Changes that touch tests (last 12 months)", "high", "Testing"),
        ("traceability", "Feature-sized changes with a Jira key (last 12 months)", "high", "Process"),
    ]
    CARD_MIN_PEOPLE = 5   # below this the quartiles only rank a handful of people
    pool = [x for x in everyone if not dropped(x)]
    card_bands = {}
    for mid, *_ in CARD:
        card_bands[mid] = spread(card_value(mid, x) for x in pool)

    def position(v, band, direction):
        if v is None or not band or band["n"] < CARD_MIN_PEOPLE:
            return None
        if band["p25"] == band["p75"]:
            return "typical"
        better = v < band["p25"] if direction == "low" else v > band["p75"]
        worse = v > band["p75"] if direction == "low" else v < band["p25"]
        return "strength" if better else "growth" if worse else "typical"

    for prof in people:
        ms = []
        for mid, label, direction, area in CARD:
            v = card_value(mid, prof["name"])
            ms.append({"id": mid, "label": label, "area": area, "better": direction, "value": v,
                       "band": card_bands[mid], "position": position(v, card_bands[mid], direction),
                       "basis": card_basis(mid, prof["name"])})
        prof["report_card"] = {
            "measures": ms,
            "strengths": [m["label"] for m in ms if m["position"] == "strength"],
            "growth_areas": [m["label"] for m in ms if m["position"] == "growth"],
            "tm_test_cases": tm_cases[prof["name"]] if test_project else None,
        }
        prof["contributions"] = {"summary": contrib["summary"].get(prof["name"]),
                                 "list": contrib["by_person"].get(prof["name"], [])}


    # ---- per-repository report card: the same measures scoped to one
    # repository, for each current contributor with enough data there. Values
    # are placed against every (person, repository) pair with enough data, so
    # the band is wide enough to mean something. Former colleagues count toward
    # the band but get no row.
    code_lines_t = Counter()
    for r in con.execute("SELECT target, path, author, lines FROM authorship"):
        if CODE_FILE_RE.search(r["path"]):
            code_lines_t[(r["target"], r["author"])] += r["lines"]
    cur_points_t = Counter()
    for r in con.execute("SELECT * FROM quality_current WHERE author != ?", (IMPORTED,)):
        if counts(r):
            cur_points_t[(r["target"], r["author"])] += r["points"]
    delta_t = defaultdict(lambda: [0.0, 0.0])
    for r in con.execute("SELECT d.*, c.author FROM quality_delta d JOIN quality_changes c "
                         "ON c.target = d.target AND c.change_id = d.change_id"):
        if counts(r, delta=True):
            diff = (r["after"] - r["before"]) * QC["weights"].get(r["tier"], 0)
            delta_t[(r["target"], r["author"])][0 if diff > 0 else 1] += abs(diff)
    measured_t = defaultdict(lambda: [0, 0])     # changes, lines
    for rows in measured.values():
        for r in rows:
            measured_t[(r["target"], r["author"])][0] += 1
            measured_t[(r["target"], r["author"])][1] += r["lines"]
    # a bug's 1.0 split by the traced lines in each repository, by their author
    defects_t = Counter()
    szz_lines = defaultdict(Counter)
    for r in con.execute("SELECT bug_key, target, intro_sha, sum(lines) AS n FROM szz GROUP BY bug_key, target, intro_sha"):
        c = commits.get((r["target"], r["intro_sha"]))
        if r["bug_key"] in per_bug and c:
            szz_lines[r["bug_key"]][(r["target"], c["author"])] += r["n"] or 0
    for key, shares in szz_lines.items():
        total = sum(shares.values())
        for k, n in shares.items():
            if total:
                defects_t[k] += n / total
    changes_t = Counter((t, a) for t, a, *_ in changes)
    recent_t = defaultdict(list)
    for t, a, d, n, k, shas in changes:
        if d >= win_since:
            recent_t[(t, a)].append((n, k, shas))

    def repo_value(mid, t, who):
        k = (t, who)
        ch = recent_t[k]
        feat = [c for c in ch if c[0] >= FEATURE_MIN_LINES]
        mc, ml = measured_t[k]
        if mid == "code_findings":
            return per_k(cur_points_t[k], code_lines_t[k]) if code_lines_t[k] >= QC["min_lines_for_rate"] else None
        if mid in ("change_added", "change_removed", "change_retired"):
            if mc < QUALITY_MIN_CHANGES or not ml:
                return None
            if mid == "change_retired":
                return per_k(retired_t[k], ml)
            return per_k(delta_t[k][0 if mid == "change_added" else 1], ml)
        if mid == "defect_rate":
            return round(100 * defects_t[k] / changes_t[k], 2) if changes_t[k] >= 20 else None
        if mid == "rework":
            return pct_of(rework_t[k], code_added_t[k], 500)
        if mid == "cleanup":
            v = cleanup_vals.get(k, {})
            return pct_of(v.get("cleanup", 0), v.get("added", 0), 500)
        if mid == "tests":
            return pct_of(sum(any((t, x) in test_shas for x in shas) for _, _, shas in ch), len(ch), 10)
        if mid == "traceability":
            return pct_of(sum(kk for _, kk, _ in feat), len(feat), 10)
        return None

    REPO_CARD = [m for m in CARD if m[0] != "fixes_others"]
    pairs = {(t, a) for t, a in set(changes_t) | set(code_lines_t) if a != IMPORTED and not dropped(a)}
    repo_vals = {(mid, t, a): repo_value(mid, t, a) for mid, *_ in REPO_CARD for t, a in pairs}
    repo_card_bands = {mid: spread(v for (m, _, _), v in repo_vals.items() if m == mid) for mid, *_ in REPO_CARD}
    repo_cards = defaultdict(list)
    for t, a in sorted(pairs):
        if status(a) not in ("current", "contractor"):
            continue
        ms = []
        for mid, label, direction, area in REPO_CARD:
            v = repo_vals[(mid, t, a)]
            ms.append({"id": mid, "value": v, "position": position(v, repo_card_bands[mid], direction)})
        if sum(m["value"] is not None for m in ms) >= 2:
            repo_cards[t].append({"name": a, "measures": ms,
                                  "strengths": sum(m["position"] == "strength" for m in ms),
                                  "growth_areas": sum(m["position"] == "growth" for m in ms)})

    # ---- report card by author: the audit's graded findings and the lines they
    # are measured against, credited by blame (lib/contrib/grades.py). The
    # dashboard turns them into rates and grades them on the report card's scales.
    # Former colleagues are combined; lines blame can't credit stay as imported.
    gc = defaultdict(Counter)
    for r in con.execute("SELECT target, author, measure, n FROM grade_counts"):
        gc[(r["target"], r["author"])][r["measure"]] += r["n"]
    grade_rows = defaultdict(lambda: defaultdict(lambda: {"counts": Counter(), "people": set()}))
    person_grades = defaultdict(dict)
    for (t, who), c in gc.items():
        if who != IMPORTED and dropped(who):
            continue
        name = who if who == IMPORTED else public_name(who)
        grade_rows[t][name]["counts"].update(c)
        grade_rows[t][name]["people"].add(who)
        if name not in (IMPORTED, "Former team member"):
            person_grades[who][t] = c
    tidy = lambda c: {k: round(v, 2) for k, v in sorted(c.items()) if v}  # noqa: E731
    repo_grades = {t: sorted(({"name": n, "people": len(r["people"]) if n == "Former team member" else None,
                               "counts": tidy(r["counts"])} for n, r in rows.items()),
                             key=lambda r: -(r["counts"].get("php_lines", 0) + r["counts"].get("js_lines", 0)))
                   for t, rows in grade_rows.items()}
    for prof in people:
        mine = person_grades.get(prof["name"], {})
        total = Counter()
        for c in mine.values():
            total.update(c)
        prof["grades"] = {"total": tidy(total),
                          "repos": sorted(({"repo": t, "counts": tidy(c)} for t, c in mine.items()),
                                          key=lambda r: -(r["counts"].get("php_lines", 0) + r["counts"].get("js_lines", 0)))}

    # ---- per-project contributor sections
    prod_by_target = defaultdict(Counter)
    for r in con.execute("SELECT target, author, sum(lines) AS n FROM authorship WHERE author != ? GROUP BY target, author",
                         (IMPORTED,)):
        if not dropped(r["author"]):
            prod_by_target[r["target"]][r["author"]] += r["n"]
    changes_by_target = defaultdict(Counter)
    last_by_target = defaultdict(dict)
    for t, a, d, n, k, shas in changes:
        if d >= win_since:
            changes_by_target[t][a] += 1
        last_by_target[t][a] = max(last_by_target[t].get(a, ""), d)
    proj_delta = defaultdict(lambda: [0.0, 0.0])
    for r in con.execute("SELECT * FROM quality_delta"):
        if not counts(r, delta=True):
            continue
        diff = (r["after"] - r["before"]) * QC["weights"].get(r["tier"], 0)
        proj_delta[r["target"]][0 if diff > 0 else 1] += abs(diff)
    proj_lines = Counter()
    for r in con.execute("SELECT target, sum(lines) AS n FROM quality_changes WHERE status = 'measured' GROUP BY target"):
        proj_lines[r["target"]] = r["n"]
    fixed_here = defaultdict(set)
    for key, rows in szz_rows.items():
        for r in rows:
            fixed_here[r["target"]].add(key)
    rel_by_repo = {r["repo"]: r for r in rel_summary}
    # Ownership map: every production code file with its blamed lines per
    # person (former colleagues combined, bots and excluded people dropped) and its imported lines.
    # [path, imported, [[name, lines], ...]], owners largest first.
    file_owners = defaultdict(lambda: defaultdict(lambda: [0, Counter()]))
    for r in con.execute("SELECT target, path, author, lines FROM authorship"):
        f = file_owners[r["target"]][r["path"]]
        if r["author"] == IMPORTED:
            f[0] += r["lines"]
        elif not dropped(r["author"]):
            f[1][public_name(r["author"])] += r["lines"]
    ownership = {t: sorted(([path, imp, [[n, k] for n, k in who.most_common()]]
                            for path, (imp, who) in files.items() if imp or who), key=lambda f: f[0])
                 for t, files in file_owners.items()}
    projects = {}
    for t in sorted(set(prod_by_target) | set(changes_by_target) | {t for t, _ in rel_rows} | set(repo_grades)):
        rows = defaultdict(lambda: {"changes_12m": 0, "lines_in_production": 0, "last_change": "", "people": 0})
        for who in set(prod_by_target[t]) | set(last_by_target[t]):
            name = public_name(who)
            row = rows[name]
            row["changes_12m"] += changes_by_target[t][who]
            row["lines_in_production"] += prod_by_target[t][who]
            row["last_change"] = max(row["last_change"], last_by_target[t].get(who, ""))
            row["people"] += 1
        tot_ch = sum(r["changes_12m"] for r in rows.values())
        tot_ln = sum(r["lines_in_production"] for r in rows.values())
        contributors = sorted(({"name": n, "people": r["people"] if n == "Former team member" else None,
                                "changes_12m": r["changes_12m"],
                                "share_of_changes_pct": round(100 * r["changes_12m"] / tot_ch, 1) if tot_ch else None,
                                "lines_in_production": r["lines_in_production"],
                                "share_of_production_pct": round(100 * r["lines_in_production"] / tot_ln, 1) if tot_ln else None,
                                "last_change": r["last_change"] or None}
                               for n, r in rows.items() if r["changes_12m"] or r["lines_in_production"]),
                              key=lambda r: (-r["changes_12m"], -r["lines_in_production"]))
        areas = []
        for area, lines in area_lines.items():
            if area != t and not area.startswith(f"{t}/"):
                continue
            total = sum(lines.values())
            if total < 200:
                continue
            owners_here = [(public_name(w), round(100 * k / total)) for w, k in lines.most_common() if k / total >= 0.4]
            areas.append({"area": area.split("/", 1)[1] if "/" in area else "(root)", "lines": total,
                          "owners": [{"name": n, "share_pct": sh} for n, sh in owners_here]})
        bugs_here = sorted(fixed_here[t], key=lambda k: issues[k]["created"], reverse=True)
        added, removed = proj_delta[t]
        projects[t] = {
            "contributors": contributors,
            "knowledge_areas": sorted(areas, key=lambda a: -a["lines"])[:12],
            "defects": [{"key": k, "summary": issues[k]["summary"], "reported": issues[k]["created"],
                         "shipped": bug_release[k][0] if k in bug_release and bug_release[k][1] == t else None}
                        for k in bugs_here],
            "change_quality": {"lines_changed": proj_lines[t],
                               "added_per_1k": round(1000 * added / proj_lines[t], 1) if proj_lines[t] else None,
                               "removed_per_1k": round(1000 * removed / proj_lines[t], 1) if proj_lines[t] else None,
                               "retired_per_1k": round(1000 * retired_proj[t] / proj_lines[t], 1) if proj_lines[t] else None},
            "releases": rel_by_repo.get(t),
            "recent_releases": [r for r in release_list if r["repo"] == t][:15],
            "report_card": sorted(repo_cards.get(t, []), key=lambda c: c["name"]),
            "grades": repo_grades.get(t, []),
            "ownership": ownership.get(t, []),
        }

    # ---- team figures
    tracked = defaultdict(lambda: [0, 0])
    for t, _, d, n, k, _shas in changes:
        if n >= FEATURE_MIN_LINES:
            tracked[(t, d[:4])][0] += 1
            tracked[(t, d[:4])][1] += int(k)
    team_changes_q = Counter(quarter(d) for _, _, d, *_ in changes)
    bug_counts = Counter(f"{r['class']}{'' if r['counted'] else ' (not counted)'}" for r in bug_class.values())

    triage = []
    recent = (today - dt.timedelta(days=90)).isoformat()
    for key, b in sorted(bug_class.items()):
        if b["class"] == "candidate" and not b["counted"]:
            i = issues[key]
            triage.append({"key": key, "summary": i["summary"], "reason": b["reason"], "created": i["created"],
                           "status": i["status"], "linked_to_code": key in issue_people, "recent": i["created"] >= recent})
    suggestions = [dict(r) for r in con.execute(
        "SELECT s.bug_key, i.summary AS bug_summary, s.target, s.sha, s.score, c.subject, substr(c.date, 1, 10) AS date "
        "FROM fix_suggestions s JOIN commits c ON c.target = s.target AND c.sha = s.sha "
        "LEFT JOIN issues i ON i.key = s.bug_key ORDER BY s.bug_key, s.score DESC")]

    return {
        "generated": dt.datetime.now().isoformat(timespec="seconds"),
        "scope": scope,
        "team": {
            "production_bugs": dict(bug_counts),
            "defects_and_changes_by_quarter": [
                {"quarter": q, "changes": team_changes_q[q], "defects_introduced": round(team_defects_q[q], 2)}
                for q in sorted(set(team_changes_q) | set(team_defects_q))],
            "tracked_work": [
                {"target": t, "year": y, "feature_changes": n, "with_jira_key": k, "pct": round(100 * k / n, 1)}
                for (t, y), (n, k) in sorted(tracked.items())],
            "single_owner_areas": sorted(single_owner_areas, key=lambda a: -a["lines"])[:30],
            "bands": bands,
            "quality_bands": quality_bands,
            "quality_weights": CONFIG["quality"]["weights"],
            "band_min_people": BAND_MIN_PEOPLE,
            "people_without_profiles": dict(team_only),
            "volume_totals": {"issues_resolved_weighted": round(sum(resolved[p] for p in everyone), 1),
                              "production_bugs_fixed_in_others_code": sum(fixed_others[p] for p in everyone)},
            "code_contribution": {"rows": code_contribution, "lines_in_production": prod_total,
                                  "imported_or_generated_lines": imported, "lines_added": added_total},
        },
        "people": people,
        "projects": projects,
        "releases": {"summary": rel_summary, "list": release_list, "dora": dora,
                     "by_quarter": [{"quarter": q, "releases": n, "failed": f, "change_failure_pct": round(100 * f / n, 1)}
                                    for q, (n, f) in sorted(rel_by_q.items())],
                     "card_bands": card_bands},
        "repo_report_card": {"measures": [{"id": m, "label": l, "better": d, "area": a, "band": repo_card_bands[m]}
                                          for m, l, d, a in REPO_CARD]},
        "grades": {"imported": IMPORTED, **CONFIG.get("grades", {})},
        "triage": {"candidates": triage, "fix_suggestions": suggestions},
        "notes": [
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
            f"{CONFIG['quality']['delta_months']} months; changes touching more than {CONFIG['quality']['delta_max_files']} code files are skipped.",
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
        ],
    }
