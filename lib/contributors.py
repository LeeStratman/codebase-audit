#!/usr/bin/env python3
"""Contributor metrics pipeline. See README.md (Contributor metrics).

  extract   read git history of every target and Jira issues into data/contributors.db
  analyze   classify production bugs, run SZZ, blame authorship and current
            findings, write data/contributors.json
  quality   findings delta per change (slow the first time; cached), then analyze
  run       extract, then analyze

Read-only on every target repo and on Jira. Output is per-person data and
stays in data/ (gitignored).
"""

from __future__ import annotations

import argparse
import json
import sys
import time

from audit import is_git_root, load_target
from contrib import authorship, bugs, db, gitx, grades, jirax, metrics, quality, releases, rework


def git_targets(only=None, with_cfg=False):
    conf = json.loads((db.ROOT / "targets.json").read_text())
    out, cfgs = {}, {}
    for name in conf["targets"]:
        if only and name not in only:
            continue
        cfg, repo = load_target(name)
        if repo.exists() and is_git_root(repo):
            out[name] = (repo, cfg.get("ref", "origin/main"), cfg.get("exclude", []))
            cfgs[name] = cfg
    return (out, cfgs) if with_cfg else out


def extract(con, args):
    targets = git_targets(args.targets)
    for name, (repo, ref, _) in targets.items():
        t0 = time.time()
        try:
            stats = gitx.extract_target(con, name, repo, ref)
        except RuntimeError as e:
            print(f"  ✗ {name}: {e}")
            continue
        con.commit()
        print(f"  ✓ {name}: {stats['commits']} commits, {stats['branches']} feature branches ({time.time() - t0:.0f}s)")
    if not args.skip_jira:
        n = jirax.extract(con, full=args.full_jira)
        con.commit()
        print(f"  ✓ Jira: {n} issues added or updated")


def analyze(con, args):
    counts = bugs.classify(con)
    con.commit()
    print("  Production bugs:", ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
    targets = {k: v[0] for k, v in git_targets().items()}
    stats = bugs.run_szz(con, targets)
    con.commit()
    print("  SZZ:", ", ".join(f"{k} {v}" for k, v in stats.items()))
    print("  Authorship (blame of production code):")
    own = authorship.run(con, git_targets())
    print("   ", ", ".join(f"{k} {v}" for k, v in own.items()))
    targets_all, cfgs_all = git_targets(with_cfg=True)
    print("  Releases (first-parent history of each production branch):")
    rel = releases.build(con, targets_all, cfgs_all)
    print("   ", ", ".join(f"{k} {v}" for k, v in rel.items()))
    print("  Rework (lines rewritten within 21 days):")
    rw = rework.run(con, targets_all)
    print("   ", ", ".join(f"{k} {v}" for k, v in rw.items()))
    print("  Code quality, current findings by author:")
    cur = quality.current(con, git_targets())
    print("   ", ", ".join(f"{k} {v}" for k, v in cur.items()))
    print("  Report card by author (the audit's graded findings, credited by blame):")
    gr = grades.run(con, targets_all, cfgs_all)
    print("   ", ", ".join(f"{k} {v}" for k, v in gr.items()))
    first = con.execute("SELECT min(substr(date, 1, 10)) FROM commits").fetchone()[0]
    scope = {
        "targets": [r[0] for r in con.execute("SELECT DISTINCT target FROM commits ORDER BY target")],
        "first_commit": first,
        "jira_projects": db.CONFIG["jira"]["projects"],
        "jira_issues": con.execute("SELECT count(*) FROM issues").fetchone()[0],
        "szz": stats,
    }
    out = metrics.build(con, scope)
    path = db.DATA / "contributors.json"
    path.write_text(json.dumps(out, indent=2))
    print(f"  ✓ {path.relative_to(db.ROOT)}: {len(out['people'])} profiles, "
          f"{len(out['triage']['candidates'])} bugs to triage")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=["extract", "analyze", "quality", "run"])
    p.add_argument("--targets", nargs="*", help="limit git extraction (or the quality delta) to these targets")
    p.add_argument("--skip-jira", action="store_true", help="don't call Jira during extract")
    p.add_argument("--full-jira", action="store_true", help="re-read every Jira issue, not just updated ones")
    args = p.parse_args()
    con = db.connect()
    try:
        if args.command in ("extract", "run"):
            print("Extracting")
            extract(con, args)
        if args.command == "quality":
            print("Findings delta per change")
            targets, cfgs = git_targets(args.targets, with_cfg=True)
            stats = quality.deltas(con, targets, cfgs)
            print("   ", ", ".join(f"{k} {v}" for k, v in stats.items()))
        if args.command in ("analyze", "quality", "run"):
            print("Analyzing")
            analyze(con, args)
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
