"""Read each target's git history into the store. Read-only on the target repo."""

from __future__ import annotations

import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

from contrib.db import CONFIG, ROOT

MAILMAP = ROOT / "config" / "mailmap"
PROJECTS = CONFIG["jira"]["projects"]
# No Jira projects configured: a pattern that never matches.
KEY_RE = re.compile(r"\b(?:%s)-\d+\b" % "|".join(map(re.escape, PROJECTS)), re.I) if PROJECTS else re.compile(r"(?!)")
COAUTHOR_RE = re.compile(r"^Co-authored-by:\s*(.+?)\s*<([^>]+)>", re.I | re.M)
INTEGRATION = {b.lower() for b in CONFIG["integration_branches"]}
SKIP_PATH_RE = re.compile(CONFIG["szz"]["skip_paths"])

MERGE_PATTERNS = [
    # Bitbucket: "Merged in DM-123-thing (pull request #45)"
    (re.compile(r"^Merged in (\S+) \(pull request #(\d+)\)"), "branch", "pr"),
    # GitHub: "Merge pull request #12 from org/branch"
    (re.compile(r"^Merge pull request #(\d+) from [^/\s]+/(\S+)"), "pr", "branch"),
    # git: "Merge branch 'DM-123-x' into test" / "Merge remote-tracking branch 'origin/x'"
    (re.compile(r"^Merge (?:remote-tracking )?branch '([^']+)'"), "branch", None),
    # "Merge some-branch into test"
    (re.compile(r"^Merge (\S+) into \S+"), "branch", None),
]


def git(repo: Path, *args: str) -> str:
    out = subprocess.run(["git", "-C", str(repo), "-c", f"mailmap.file={MAILMAP}", *args],
                         capture_output=True, text=True, errors="replace")
    if out.returncode:
        raise RuntimeError(f"git {' '.join(args[:2])} in {repo.name}: {out.stderr.strip()[:200]}")
    return out.stdout


def mailmap_names() -> dict[str, str]:
    """Lower-cased email -> canonical name, from config/mailmap (local only; empty if it's missing)."""
    names = {}
    if not MAILMAP.exists():
        return names
    for line in MAILMAP.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^([^<]+?)\s*<([^>]+)>(?:\s*[^<]*<([^>]+)>)?", line)
        if m:
            name, proper, commit_email = m.group(1), m.group(2), m.group(3)
            names[proper.lower()] = name
            if commit_email:
                names[commit_email.lower()] = name
    return names


def keys_in(text: str) -> set[str]:
    return {k.upper() for k in KEY_RE.findall(text or "")}


def history_args(repo: Path, ref: str) -> list[str]:
    """Every origin branch when there are any (work happens on development/stage), else the ref."""
    return ["--remotes=origin"] if git(repo, "branch", "-r", "--list", "origin/*").strip() else [ref]


def parse_merge(subject: str):
    for rx, first, second in MERGE_PATTERNS:
        m = rx.match(subject)
        if m:
            vals = {first: m.group(1)}
            if second:
                vals[second] = m.group(2)
            branch = re.sub(r"^(origin|remotes/origin)/", "", vals["branch"])
            return branch, int(vals["pr"]) if vals.get("pr") else None
    return None, None


def is_integration(branch: str) -> bool:
    b = branch.lower()
    return b in INTEGRATION or b.split("/")[-1] in INTEGRATION or bool(re.fullmatch(r"(release|version)[-/]?[\d.]+", b))


def extract_target(con, target: str, repo: Path, ref: str) -> dict:
    for table in ("commits", "commit_files", "coauthors", "branches", "branch_commits", "commit_issues"):
        con.execute(f"DELETE FROM {table} WHERE target = ?", (target,))

    names = mailmap_names()
    hist = history_args(repo, ref)
    fmt = "%x1e%H%x1f%aN%x1f%aE%x1f%aI%x1f%P%x1f%s%x1f%b%x1d"
    log = git(repo, "log", *hist, "--use-mailmap", "--numstat", f"--format={fmt}")
    cfg = CONFIG["szz"]
    merges, authors = [], {}
    for rec in log.split("\x1e")[1:]:
        head, _, stat = rec.partition("\x1d")
        sha, author, email, date, parents, subject, body = (head.split("\x1f") + [""] * 7)[:7]
        parents = parents.split()
        files = added = deleted = 0
        for line in stat.strip().splitlines():
            parts = line.split("\t")
            if len(parts) != 3:
                continue
            a, d, path = parts
            if "=>" in path:
                path = re.sub(r"\{[^}]*=> ([^}]*)\}", r"\1", path).split(" => ")[-1].replace("//", "/")
            a = 0 if a == "-" else int(a)
            d = 0 if d == "-" else int(d)
            con.execute("INSERT INTO commit_files VALUES (?,?,?,?,?)", (target, sha, path, a, d))
            if not SKIP_PATH_RE.search(path):
                files += 1
                added += a
                deleted += d
        bulk = int(not parents or files > cfg["bulk_commit_files"] or added + deleted > cfg["bulk_commit_lines"])
        con.execute("INSERT INTO commits VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                    (target, sha, author, email.lower(), date, int(len(parents) > 1), subject, files, added, deleted, bulk))
        authors[sha] = author
        for name, mail in COAUTHOR_RE.findall(body):
            if "noreply@anthropic.com" in mail.lower() or "[bot]" in name.lower():
                continue
            con.execute("INSERT INTO coauthors VALUES (?,?,?)", (target, sha, names.get(mail.lower(), name)))
        for key in keys_in(subject + "\n" + body):
            con.execute("INSERT INTO commit_issues VALUES (?,?,?,?)", (target, sha, key, "message"))
        if len(parents) == 2:
            merges.append((sha, date, author, subject, parents))

    # Feature branches, from merge commits: the commits a merge brought in are
    # first-parent..second-parent. Merges of integration branches are syncs, not work.
    branch_commits = defaultdict(set)
    branch_meta = {}
    for sha, date, author, subject, (p1, p2) in sorted(merges, key=lambda m: m[1]):
        branch, pr = parse_merge(subject)
        if not branch or is_integration(branch):
            continue
        shas = git(repo, "rev-list", "--no-merges", f"{p1}..{p2}").split()
        if not shas:
            continue
        branch_commits[branch].update(shas)
        meta = branch_meta.setdefault(branch, {"pr": pr, "merge_sha": sha, "date": date, "merger": author})
        if pr and not meta["pr"]:
            meta.update(pr=pr, merge_sha=sha)
    for branch, shas in branch_commits.items():
        meta = branch_meta[branch]
        counts = Counter(authors[s] for s in shas if s in authors)
        owner = counts.most_common(1)[0][0] if counts else meta["merger"]
        con.execute("INSERT INTO branches VALUES (?,?,?,?,?,?,?)",
                    (target, branch, meta["pr"], meta["merge_sha"], meta["date"], owner, len(shas)))
        keys = keys_in(branch)
        for s in shas:
            con.execute("INSERT INTO branch_commits VALUES (?,?,?)", (target, branch, s))
            for key in keys:
                con.execute("INSERT INTO commit_issues VALUES (?,?,?,?)", (target, s, key, "branch"))
    return {"commits": len(authors), "merges": len(merges), "branches": len(branch_commits)}
