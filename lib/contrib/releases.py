"""Production releases, and which release first shipped each commit.

A release is a day's worth of changes landing on a repository's production
branch (its first-parent history): one or more merges, or direct commits.
Each commit belongs to the first release that brought it in, so a bug traced
by SZZ to a commit can be traced on to the release that shipped it.

Read-only on the target repos. Results go to the `releases` and
`release_commits` tables, rebuilt when a production branch moves.
"""

from __future__ import annotations

from collections import Counter

from contrib.db import get_sync, set_sync
from contrib.gitx import git, keys_in, parse_merge


def production_ref(repo, cfg: dict) -> str | None:
    """The branch that is deployed: `production_ref` in targets.json, else the
    audited ref when it is a remote branch, else origin/main or origin/master."""
    ref = cfg.get("ref", "")
    for cand in (cfg.get("production_ref"), ref if ref.startswith("origin/") else None, "origin/main", "origin/master"):
        if not cand:
            continue
        try:
            git(repo, "rev-parse", "--verify", "-q", f"{cand}^{{commit}}")
            return cand
        except RuntimeError:
            continue
    return None


def build(con, targets: dict, cfgs: dict, log=print) -> dict:
    stats = Counter()
    for target, (repo, _ref, _excl) in targets.items():
        prod = production_ref(repo, cfgs[target])
        if not prod:
            stats["no production branch"] += 1
            continue
        head = git(repo, "rev-parse", prod).strip()
        if get_sync(con, f"releases:{target}") == f"{prod}:{head}":
            stats["unchanged"] += 1
            continue
        con.execute("DELETE FROM releases WHERE target = ?", (target,))
        con.execute("DELETE FROM release_commits WHERE target = ?", (target,))
        log_out = git(repo, "log", "--first-parent", "--reverse", "--format=%H%x1f%P%x1f%cI%x1f%s", prod)
        days = {}
        for line in log_out.splitlines():
            sha, parents, landed, subject = (line.split("\x1f") + ["", "", "", ""])[:4]
            parents = parents.split()
            day = landed[:10]
            if len(parents) > 1:
                shas = git(repo, "rev-list", "--no-merges", f"{parents[0]}..{parents[1]}").split()
                branch, _pr = parse_merge(subject)
            else:
                shas, branch = [sha], None
            rel = days.setdefault(day, {"points": 0, "labels": set(), "keys": set(), "commits": 0})
            rel["points"] += 1
            rel["keys"] |= keys_in(subject) | keys_in(branch or "")
            if branch:
                rel["labels"].add(branch)
            for s in shas:
                con.execute("INSERT INTO release_commits VALUES (?,?,?)", (target, day, s))
            rel["commits"] += len(shas)
        for day, rel in days.items():
            con.execute("INSERT INTO releases VALUES (?,?,?,?,?,?,?)",
                        (target, day, prod, rel["points"], rel["commits"],
                         ", ".join(sorted(rel["keys"])), ", ".join(sorted(rel["labels"]))[:300]))
        set_sync(con, f"releases:{target}", f"{prod}:{head}")
        con.commit()
        stats["repositories"] += 1
        stats["release days"] += len(days)
        log(f"    {target}: {len(days)} release days on {prod}")
    return dict(stats)
