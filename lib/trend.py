#!/usr/bin/env python3
"""Trend snapshots: audit each target as it stood at the end of past quarters.

  bin/trend example-app                   last 2 years, one snapshot a quarter
  bin/trend --all                         every target except archived ones
  bin/trend example-site --back 36 --every 6
  bin/trend example-app --dry-run         list the commits, audit nothing

For each period end (calendar months divisible by --every: Mar, Jun, Sep,
Dec by default) the snapshot is the last commit on the target's audited ref
(targets.json `ref`) on or before that day, following first parents, so it
is what that branch held then. Each one is audited with `bin/audit --ref
<sha> --history` into reports/<target>/history/<commit date>-<sha>/. A
period with no new commit reuses the one before, so it is audited once.
Snapshots already on disk are skipped (--force redoes them), so a later run
only adds the newest quarter.

Same pinned tools and same rules as today's audit, so the numbers compare
across time. The target's configured paths are today's: code that lived
elsewhere back then is missed, and the snapshot is smaller for it.
"""

from __future__ import annotations

import argparse
import calendar
import datetime as dt
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from audit import REF_HELP, ROOT, is_git_root, load_target, ref_overrides, run  # noqa: E402


def period_ends(back_months: int, every: int, today: dt.date) -> list[dt.date]:
    """Month ends before today whose month is divisible by `every`, newest first."""
    out = []
    y, m = today.year, today.month
    for _ in range(back_months):
        m -= 1
        if m == 0:
            y, m = y - 1, 12
        if m % every == 0:
            out.append(dt.date(y, m, calendar.monthrange(y, m)[1]))
    return out


def snapshots(repo: Path, ref: str, ends: list[dt.date]) -> list[tuple[str, str]]:
    """[(sha, commit date)] for each period end, oldest first, one per distinct commit."""
    seen, out = set(), []
    for end in sorted(ends):
        _, sha, _ = run(["git", "-C", repo, "rev-list", "-1", "--first-parent",
                         f"--before={end.isoformat()}T23:59:59", ref])
        sha = sha.strip()
        if not sha or sha in seen:
            continue
        seen.add(sha)
        _, date, _ = run(["git", "-C", repo, "log", "-1", "--format=%cs", sha])
        out.append((sha, date.strip()))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("targets", nargs="*")
    ap.add_argument("--all", action="store_true", help="every target in targets.json except archived ones")
    ap.add_argument("--back", type=int, default=24, help="months of history (default 24)")
    ap.add_argument("--every", type=int, default=3, choices=[1, 2, 3, 4, 6, 12],
                    help="months between snapshots (default 3: quarter ends)")
    ap.add_argument("--fetch", action="store_true", help="git fetch each target first")
    ap.add_argument("--force", action="store_true", help="re-audit snapshots that already exist")
    ap.add_argument("--dry-run", action="store_true", help="list the snapshots, audit nothing")
    ap.add_argument("--ref", action="append", metavar="[TARGET=]REF", help=REF_HELP)
    args = ap.parse_args()

    conf = json.loads((ROOT / "targets.json").read_text())
    names = args.targets or ([n for n, t in conf["targets"].items() if t.get("tier") != "archived"] if args.all else [])
    if not names:
        ap.error("name one or more targets, or pass --all")
    refs = ref_overrides(args.ref, names)

    ends = period_ends(args.back, args.every, dt.date.today())
    todo = []
    for name in names:
        cfg, repo = load_target(name)
        if not is_git_root(repo):
            print(f"· {name}: not a git repository, no history to snapshot")
            continue
        if args.fetch:
            run(["git", "-C", repo, "fetch", "--quiet", "origin"])
        hist = ROOT / "reports" / name / "history"
        for sha, date in snapshots(repo, refs.get(name, cfg["ref"]), ends):
            done = (hist / f"{date}-{sha[:8]}" / "summary.json").exists()
            print(f"· {name}: {date} {sha[:8]}{'  (have it)' if done else ''}")
            if args.force or not done:
                todo.append((name, sha, date))

    if args.dry_run or not todo:
        print(f"{len(todo)} snapshot(s) to audit" + (" (dry run)" if args.dry_run and todo else ""))
        return
    failed = []
    for i, (name, sha, date) in enumerate(todo, 1):
        print(f"\n━━ [{i}/{len(todo)}] {name} as of {date} ({sha[:8]})", flush=True)
        t0 = time.time()
        code = subprocess.call([sys.executable, str(ROOT / "lib" / "audit.py"), name,
                                "--ref", sha, "--history"], cwd=ROOT)
        print(f"   {time.time() - t0:.0f}s", flush=True)
        if code:
            failed.append(f"{name} {sha[:8]}")
    print(f"\n✓ {len(todo) - len(failed)} snapshot(s) audited" + (f"; failed: {', '.join(failed)}" if failed else ""))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
