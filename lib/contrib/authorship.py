"""Who wrote the code that is in production today.

For every code file at each target's production ref, `git blame -w -C -C -M`
credits each non-blank line to the commit that last changed it in substance:
whitespace-only changes are ignored (-w), moved or copied lines keep their
original author (-C -C -M), and formatting, bulk-import and merge commits are
skipped over (--ignore-revs-file). Lines blame can't get past (a repo's first
commit, a vendor drop) are counted as "imported", not credited to anyone.

Read-only on the target repos. Results go to the `authorship` table.
"""

from __future__ import annotations

import re
import tempfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from contrib.db import get_sync, set_sync
from contrib.bugs import NOISE_RE
from contrib.gitx import SKIP_PATH_RE, git

CODE_EXT_RE = re.compile(r"\.(php|js|jsx|mjs|ts|tsx|vue|css|scss|less|py|twig|html?|sql|sh)$", re.I)
IMPORTED = "(imported or generated)"
MAX_FILE_LINES = 5000  # longer files are almost always generated or bundled


def _ignored(con, target: str) -> set[str]:
    shas = {r["sha"] for r in con.execute(
        "SELECT sha FROM commits WHERE target = ? AND (bulk = 1 OR merge = 1)", (target,))}
    shas |= {r["sha"] for r in con.execute("SELECT sha, subject FROM commits WHERE target = ?", (target,))
             if NOISE_RE.search(r["subject"])}
    return shas


def blame_lines(repo: Path, rev: str, path: str, ignore_file: str, ignored: set[str], authors: dict) -> list[tuple[str, bool]]:
    """(author, line is blank) for each line of `path` at `rev`, by `git blame -w -C -C -M`
    past the commits in `ignore_file`; [] if blame fails."""
    try:
        out = git(repo, "blame", "-w", "-C", "-C", "-M", "--line-porcelain",
                  f"--ignore-revs-file={ignore_file}", rev, "--", path)
    except RuntimeError:
        return []
    lines, sha = [], None
    for line in out.splitlines():
        if line.startswith("\t"):
            lines.append((IMPORTED if sha in ignored or sha not in authors else authors[sha], not line[1:].strip()))
        elif len(line) > 40 and line[40] == " " and re.match(r"^[0-9a-f]{40} ", line):
            sha = line[:40]
    return lines


def _blame(repo: Path, ref: str, path: str, ignore_file: str, ignored: set[str], authors: dict) -> Counter:
    lines = blame_lines(repo, ref, path, ignore_file, ignored, authors)
    if len(lines) > MAX_FILE_LINES:
        return Counter()
    return Counter(who for who, blank in lines if not blank)


def run(con, targets: dict[str, tuple[Path, str, list[str]]], log=print) -> dict:
    """targets: name -> (repo, production ref, excluded dir names)."""
    stats = Counter()
    for target, (repo, ref, exclude) in targets.items():
        try:
            head = git(repo, "rev-parse", ref).strip()
        except RuntimeError:
            stats["targets without the production ref"] += 1
            continue
        if get_sync(con, f"authorship:{target}") == head:
            stats["targets unchanged since last run"] += 1
            continue
        excl = re.compile(r"(^|/)(%s)/" % "|".join(map(re.escape, exclude))) if exclude else None
        paths = [p for p in git(repo, "ls-tree", "-r", "--name-only", ref).splitlines()
                 if CODE_EXT_RE.search(p) and not SKIP_PATH_RE.search(p) and not (excl and excl.search(p))]
        ignored = _ignored(con, target)
        authors = {r["sha"]: r["author"] for r in con.execute(
            "SELECT sha, author FROM commits WHERE target = ?", (target,))}
        with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False) as fh:
            fh.write("\n".join(sorted(ignored)) + "\n")
            ignore_file = fh.name
        try:
            with ThreadPoolExecutor(max_workers=8) as pool:
                results = list(pool.map(lambda p: (p, _blame(repo, head, p, ignore_file, ignored, authors)), paths))
        finally:
            Path(ignore_file).unlink(missing_ok=True)
        con.execute("DELETE FROM authorship WHERE target = ?", (target,))
        for path, counts in results:
            for author, n in counts.items():
                con.execute("INSERT INTO authorship VALUES (?,?,?,?)", (target, path, author, n))
        set_sync(con, f"authorship:{target}", head)
        con.commit()
        stats["targets blamed"] += 1
        stats["files"] += len(paths)
        log(f"    {target}: {len(paths)} files")
    return dict(stats)
