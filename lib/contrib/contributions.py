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


def _when(c) -> dt.datetime:
    return dt.datetime.fromisoformat(c["date"])


def build(con, commits: dict, changes: list, info: list, quality: dict, defects_by_sha: dict,
          bug_fix_shas: set, test_shas: set, keyed_shas: set, today: dt.date) -> dict:
    """Returns {"by_person": {name: [row, ...]}, "summary": {name: {...}},
    "values": {(target, name): {...}}} for the report cards."""
    since = (today - dt.timedelta(days=int(R["window_months"]) * 30.5)).isoformat()

    change_of = {}                     # (target, sha) -> change index
    for i, (t, _a, _d, _n, _k, shas) in enumerate(changes):
        for s in shas:
            change_of[(t, s)] = i

    code_added = Counter()             # change index -> code lines added
    for r in con.execute("SELECT target, sha, path, added FROM commit_files"):
        i = change_of.get((r["target"], r["sha"]))
        if i is not None and CODE_FILE_RE.search(r["path"]) and not SKIP_PATH_RE.search(r["path"]) \
                and not TEST_PATH_RE.search(r["path"]):
            code_added[i] += r["added"]

    cleanup = defaultdict(Counter)     # change index -> reworking commit (target, sha) -> lines
    own_rework = Counter()
    done_for_others = Counter()        # person -> lines of others' recent changes they rewrote
    done_for_others_t = Counter()      # (target, person) -> lines
    for r in con.execute("SELECT target, sha, intro_sha, sum(lines) AS n FROM rework GROUP BY target, sha, intro_sha"):
        t = r["target"]
        ic, rc = commits.get((t, r["intro_sha"])), commits.get((t, r["sha"]))
        i = change_of.get((t, r["intro_sha"]))
        if not ic or not rc or i is None:
            continue
        age = _when(rc) - _when(ic)
        if age < dt.timedelta(0):
            continue
        if age <= dt.timedelta(days=REWORK_DAYS):
            own_rework[i] += r["n"]
        same_change = change_of.get((t, r["sha"])) == i
        if rc["author"] != ic["author"] and not same_change and age <= dt.timedelta(days=CLEANUP_DAYS):
            cleanup[i][(t, r["sha"])] += r["n"]
            done_for_others[rc["author"]] += r["n"]
            done_for_others_t[(t, rc["author"])] += r["n"]

    reverts = defaultdict(list)        # (target, reverted subject) -> reverting commits
    for (t, s), c in commits.items():
        m = REVERT_RE.match(c["subject"] or "")
        if m:
            reverts[(t, m.group(1))].append(c)

    by_person = defaultdict(list)
    summary = defaultdict(lambda: Counter())
    values = defaultdict(Counter)      # (target, person) -> sums for the per-repo card
    for i, (t, author, date, lines, has_key, shas) in enumerate(changes):
        if date < since:
            continue
        meta = info[i]
        own = [commits[(t, s)] for s in shas if (t, s) in commits]
        if not own:
            continue
        last = max(_when(c) for c in own)
        days_old = (dt.datetime.now(last.tzinfo) - last).days
        closed = days_old >= CLEANUP_DAYS
        added = code_added[i]

        rows = []
        for (rt, rs), n in cleanup[i].most_common():
            c = commits[(rt, rs)]
            fix = (rt, rs) in bug_fix_shas or bool(FIX_WORD_RE.search(c["subject"] or ""))
            rows.append({"sha": rs[:8], "date": c["date"][:10], "author": c["author"], "subject": c["subject"],
                         "lines": n, "fix": fix})
        cl_lines = sum(x["lines"] for x in rows)
        fix_lines = sum(x["lines"] for x in rows if x["fix"])

        subjects = {c["subject"] for c in own}
        if meta.get("merge_subject"):
            subjects.add(meta["merge_subject"])
        reverted_by = [c for subj in subjects for c in reverts.get((t, subj), []) if c["sha"] not in shas]

        q = None
        for s in shas:
            d = quality.get((t, s[:12]))
            if d:
                q = q or {"added": 0.0, "removed": 0.0, "rules": Counter()}
                q["added"] += d["added"]
                q["removed"] += d["removed"]
                q["rules"].update(d["rules"])
        bugs = sorted({k for s in shas for k in defects_by_sha.get((t, s), ())})
        tests = any((t, s) in test_shas for s in shas)

        flags = []
        pct = round(100 * cl_lines / added, 1) if added else None
        if reverted_by:
            flags.append(("bad", "Reverted"))
        if bugs:
            flags.append(("bad", f"Production bug{'s' if len(bugs) > 1 else ''} traced here: {', '.join(bugs)}"))
        if cl_lines >= CLEANUP_FLAG_MIN_LINES and pct is not None and pct >= CLEANUP_FLAG_PCT:
            flags.append(("bad" if fix_lines * 2 >= cl_lines else "warn",
                          f"{pct:.0f}% of its code rewritten by others within {CLEANUP_DAYS} days"
                          + (f", {round(100 * fix_lines / cl_lines)}% in fixes" if fix_lines else "")))
        if q and q["added"] - q["removed"] >= FINDINGS_FLAG_POINTS:
            flags.append(("warn", f"Added {q['added'] - q['removed']:.0f} weighted findings (net)"))
        if q and q["removed"] - q["added"] >= FINDINGS_FLAG_POINTS:
            flags.append(("good", f"Removed {q['removed'] - q['added']:.0f} weighted findings (net)"))
        if added >= 50 and not tests:
            flags.append(("info", "No tests touched"))
        if lines >= 20 and not has_key:
            flags.append(("info", "No Jira key"))
        if added and closed and not cl_lines and not bugs and not reverted_by:
            flags.append(("good", f"Nothing cleaned up by others in {CLEANUP_DAYS} days"))

        top_rules = [{"tool": tool, "rule": rule, "tier": tier, "n": n}
                     for (tool, rule, tier), n in q["rules"].most_common() if n > 0][:5] if q else []
        by_person[author].append({
            "repo": t, "date": date, "kind": meta["kind"], "label": meta["label"],
            "keys": meta.get("keys", []), "commits": len(own), "lines": lines, "code_added": added,
            "findings": {"added": round(q["added"], 1), "removed": round(q["removed"], 1), "top_added": top_rules} if q else None,
            "cleanup": {"lines": cl_lines, "pct": pct, "fix_lines": fix_lines, "commits": rows[:8],
                        "commit_count": len(rows), "people": len({x["author"] for x in rows}),
                        "window_open": not closed, "days_old": days_old},
            "own_rework": own_rework[i],
            "reverted_by": [{"sha": c["sha"][:8], "date": c["date"][:10], "author": c["author"]} for c in reverted_by],
            "bugs": bugs, "tests": tests,
            "flags": [{"level": lv, "text": tx} for lv, tx in flags],
        })
        s = summary[author]
        s["changes"] += 1
        s["reverted"] += bool(reverted_by)
        s["with_bugs"] += bool(bugs)
        s["flagged"] += any(lv == "bad" for lv, _ in flags)
        if closed:
            s["closed_changes"] += 1
            s["closed_code_added"] += added
            s["closed_cleanup_lines"] += cl_lines
            s["closed_fix_lines"] += fix_lines
            s["needed_cleanup"] += cl_lines >= CLEANUP_FLAG_MIN_LINES and (pct or 0) >= CLEANUP_FLAG_PCT
            values[(t, author)]["added"] += added
            values[(t, author)]["cleanup"] += cl_lines

    out_summary = {}
    for who, s in summary.items():
        out_summary[who] = {
            "changes": s["changes"], "flagged": s["flagged"], "reverted": s["reverted"], "with_bugs": s["with_bugs"],
            "closed_changes": s["closed_changes"], "needed_cleanup": s["needed_cleanup"],
            "code_added": s["closed_code_added"], "cleanup_lines": s["closed_cleanup_lines"],
            "cleanup_fix_lines": s["closed_fix_lines"],
            "cleanup_pct": round(100 * s["closed_cleanup_lines"] / s["closed_code_added"], 1) if s["closed_code_added"] else None,
            "done_for_others_lines": done_for_others[who],
        }
    for who in done_for_others:
        out_summary.setdefault(who, {"done_for_others_lines": done_for_others[who]})
    for k, n in done_for_others_t.items():
        values[k]["done_for_others"] += n
    for who, rows in by_person.items():
        rows.sort(key=lambda r: r["date"], reverse=True)
        del rows[MAX_PER_PERSON:]
    return {"by_person": dict(by_person), "summary": out_summary, "values": dict(values)}
