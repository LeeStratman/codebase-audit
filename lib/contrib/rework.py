"""Rework and cleanup: lines rewritten or deleted soon after they were written.

For each commit in the window, the lines it changed or deleted are blamed as
they stood before it (`git blame -w -C -C`, skipping formatting, merge and
bulk commits). Every hit up to the longer of `rework_days` and `cleanup_days`
old is stored; metrics reads two measures from it:

- rework: lines rewritten within `rework_days` (by anyone), a sign of rushed
  or unclear changes, or of churn from late requirement changes;
- cleanup: lines someone *else* rewrote or deleted within `cleanup_days`,
  the work a change left for other people.

Read-only on the target repos.
"""

from __future__ import annotations

import datetime as dt
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from contrib.bugs import TEST_PATH_RE, blame, changed_old_lines
from contrib.db import CONFIG, get_sync, set_sync
from contrib.gitx import SKIP_PATH_RE
from contrib.quality import CODE_RE, ignore_revs

R = CONFIG["rework"]
KEEP_DAYS = max(int(R["rework_days"]), int(R.get("cleanup_days", 0)))
VERSION = f"keep-{KEEP_DAYS}"


def run(con, targets: dict, log=print) -> dict:
    if get_sync(con, "rework_version") != VERSION:
        # The stored hits were cut at a different age: blame everything again.
        con.execute("DELETE FROM rework")
        con.execute("DELETE FROM rework_done")
        set_sync(con, "rework_version", VERSION)
        con.commit()
    since = (dt.date.today() - dt.timedelta(days=int(R["window_months"]) * 30.5)).isoformat()
    window = dt.timedelta(days=KEEP_DAYS)
    stats = Counter()
    for target, (repo, _ref, _excl) in targets.items():
        done = {r["sha"] for r in con.execute("SELECT sha FROM rework_done WHERE target = ?", (target,))}
        commits = {r["sha"]: r for r in con.execute("SELECT * FROM commits WHERE target = ?", (target,))}
        ignored = ignore_revs(con, target)
        todo = [c for s, c in commits.items() if s not in done and s not in ignored
                and c["date"] >= since and not c["merge"] and not c["bulk"]]
        if not todo:
            continue
        with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False) as fh:
            fh.write("\n".join(sorted(ignored)) + "\n")
            ignore_file = fh.name

        def one(c):
            try:
                changed = changed_old_lines(repo, c["sha"])
            except RuntimeError:
                return c, Counter()
            found = Counter()
            for path, ranges in changed.items():
                if CODE_RE.search(path) and not SKIP_PATH_RE.search(path) and not TEST_PATH_RE.search(path):
                    found.update(blame(repo, c["sha"], path, ranges, ignore_file))
            return c, found

        try:
            with ThreadPoolExecutor(max_workers=8) as pool:
                for c, found in pool.map(one, todo):
                    when = dt.datetime.fromisoformat(c["date"])
                    for intro, lines in found.items():
                        ic = commits.get(intro)
                        if not ic or intro in ignored:
                            continue
                        age = when - dt.datetime.fromisoformat(ic["date"])
                        if dt.timedelta(0) <= age <= window:
                            con.execute("INSERT INTO rework VALUES (?,?,?,?)", (target, c["sha"], intro, lines))
                            stats["lines reworked"] += lines
                    con.execute("INSERT OR REPLACE INTO rework_done VALUES (?,?)", (target, c["sha"]))
                    stats["commits checked"] += 1
        finally:
            Path(ignore_file).unlink(missing_ok=True)
        con.commit()
        log(f"    {target}: {len(todo)} commits")
    return dict(stats)
