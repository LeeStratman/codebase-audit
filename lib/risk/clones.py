"""Two detectors that use the fix history to find code a fix missed.

Clone divergence. Lizard finds duplicated blocks in production code; each
copy is blamed at the production commit. When a fix commit changed lines in
or beside one copy and the matching copy has neither that commit nor those
lines, the copy probably still has the bug the fix removed.

Fix propagation. A line a fix removed or rewrote is the buggy pattern. When
that exact line still exists elsewhere in production code, the fix probably
wasn't applied everywhere the pattern was used.
"""

from __future__ import annotations

import re
import tempfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from audit import VENV_BIN
from contrib.bugs import HUNK_RE
from contrib.gitx import git
from risk.common import code_hash, CFG, Target, cfg_hash, fix_commits, lead, months_ago, norm, run

CC = CFG["clones"]
PC = CFG["propagation"]
FX = CFG["fixes"]
TRIVIAL_RE = re.compile(r"^(\}|\{|\)|\(|\];?|\);?|\},?|<\?php|\?>|else|else \{|\} else \{|return;|break;|endif;|endforeach;|"
                        r"//.*|#.*|\*.*|/\*.*|\*/|use .*|import .*|namespace .*|export \{.*|\'.*\',?|\".*\",?)$")
IDENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]{2,}")


KEYWORDS = set("""abstract and array as break callable case catch class clone const continue declare default do echo
else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach
function global goto if implements include include_once instanceof insteadof interface isset list match namespace new
or print private protected public readonly require require_once return static switch throw trait try unset use var
while xor yield null true false self parent this async await let export import from typeof undefined void delete in of
super extends""".split())


DECL_RE = re.compile(r"^(export )?(default )?(async )?(function\b|class\b|interface\b|(const|let|var) \w+ = (\(|async\b|function\b|\w+ =>))"
                     r"|^((abstract|final|public|private|protected|static) )+function\b")


def shape(text: str) -> str:
    """The line with names abstracted: copies that differ only by a rename share a shape."""
    return IDENT_RE.sub(lambda m: m.group(0) if m.group(0).lower() in KEYWORDS else "I", norm(text))


def meaningful(text: str) -> bool:
    n = norm(text)
    return bool(n) and not TRIVIAL_RE.match(n)


# ---- blame ------------------------------------------------------------------

def blame(repo: Path, sha: str, path: str) -> list[tuple[str, str]]:
    """[(commit, line text)] for every line of `path` at `sha`, 1-based by index+1."""
    try:
        out = git(repo, "blame", "-w", "-C", "-C", "--line-porcelain", sha, "--", path)
    except RuntimeError:
        return []
    lines, commit = [], None
    for line in out.splitlines():
        if line.startswith("\t"):
            lines.append((commit, line[1:]))
        elif len(line) > 41 and line[40] == " " and re.match(r"^[0-9a-f]{40} ", line):
            commit = line[:40]
    return lines


# ---- clone divergence -------------------------------------------------------

def clone_groups(t: Target, files: list[str]) -> list[list[tuple[str, int, int]]]:
    src = t.ctx().src
    if not files:
        return []
    out = run([VENV_BIN / "lizard", "-Eduplicate", *[src / f for f in files]])
    prefix = str(src.resolve()) + "/"
    groups, block = [], None
    for line in out.splitlines():
        if line.startswith("Duplicate block:"):
            block = []
            groups.append(block)
        elif block is not None and re.match(r"^\S.*:\d+ ~ \d+$", line):
            path, span = line.rsplit(":", 1)
            a, b = (int(x) for x in span.split("~"))
            path = str(Path(path).resolve())
            block.append((path[len(prefix):] if path.startswith(prefix) else path, a, b))
        elif line.startswith("^^^"):
            block = None
    seen, kept = set(), []
    for g in groups:
        key = tuple(sorted(g))
        if len(g) >= 2 and key not in seen and g[0][2] - g[0][1] + 1 >= CC["min_lines"]:
            seen.add(key)
            kept.append(g)
    return kept


def divergence(t: Target, fixes: dict, files: list[str]) -> list[dict]:
    groups = clone_groups(t, files)
    involved = sorted({p for g in groups for p, _, _ in g})
    with ThreadPoolExecutor(max_workers=8) as pool:
        blamed = dict(zip(involved, pool.map(lambda p: blame(t.repo, t.sha, p), involved)))
    m = CC["margin"]
    leads = {}
    for g in groups:
        for ia, (pa, a1, a2) in enumerate(g):
            la = blamed.get(pa) or []
            if not la:
                continue
            ra = range(max(1, a1 - m), min(len(la), a2 + m) + 1)
            fix_lines = defaultdict(list)
            for n in ra:
                commit, text = la[n - 1]
                if commit in fixes and meaningful(text):
                    fix_lines[commit].append(n)
            if not fix_lines:
                continue
            for ib, (pb, b1, b2) in enumerate(g):
                if ib == ia:
                    continue
                if pb == pa and not (b2 + m < a1 - m or a2 + m < b1 - m):
                    continue  # overlapping windows of one block in one file
                lb = blamed.get(pb) or []
                if not lb:
                    continue
                rb = range(max(1, b1 - m), min(len(lb), b2 + m) + 1)
                commits_b = {lb[n - 1][0] for n in rb}
                texts_b = {norm(lb[n - 1][1]) for n in rb}
                shapes_b = {shape(lb[n - 1][1]) for n in rb}
                for commit, nums in fix_lines.items():
                    if commit in commits_b:
                        continue
                    missing = [n for n in nums if norm(la[n - 1][1]) not in texts_b]
                    if not missing:
                        continue
                    f = fixes[commit]
                    dist = min(0 if a1 <= n <= a2 else min(abs(n - a1), abs(n - a2)) for n in missing)
                    renamed = all(shape(la[n - 1][1]) in shapes_b for n in missing)
                    signature = all(DECL_RE.match(norm(la[n - 1][1])) for n in missing)
                    if renamed or signature:
                        # The copy has the same line with other names (a rename), or the
                        # fix only touched a declaration line (often a signature tidy-up).
                        conf = "low"
                    elif f["precise"] and dist <= 3:
                        conf = "high"
                    elif f["precise"]:
                        conf = "medium"
                    else:
                        conf = "low"  # triage: fix-worded commits alone were rarely the real thing
                    key = f"{commit}|{pa}|{norm(la[missing[0] - 1][1])}"
                    item = lead(t.name, "clone-divergence", conf, pb, b1,
                                f"Copy of {pa}:{a1} that didn't get fix {commit[:8]}", {
                                    "copy": {"path": pb, "start": b1, "end": b2},
                                    "fixed_copy": {"path": pa, "start": a1, "end": a2},
                                    "fix": {k: f[k] for k in ("sha", "subject", "date", "strength", "squash", "bugs")},
                                    "differs_only_in_names": renamed,
                                    "declaration_only": signature,
                                    "fix_lines": [{"line": n, "code": la[n - 1][1].rstrip()} for n in missing[:8]],
                                    "copy_code": [lb[n - 1][1].rstrip() for n in range(b1, min(b2, b1 + 11) + 1) if n <= len(lb)],
                                }, key=key)
                    old = leads.get(item["id"])
                    rank = {"high": 0, "medium": 1, "low": 2}
                    if not old or rank[conf] < rank[old["confidence"]]:
                        leads[item["id"]] = item
    return list(leads.values())


# ---- fix propagation --------------------------------------------------------

def distinctive(text: str) -> bool:
    n = norm(text)
    return (len(n) >= PC["min_chars"] and meaningful(n) and bool(re.search(r"[(\[$>]", n))
            and len(set(IDENT_RE.findall(n))) >= PC["min_identifiers"])


def fix_hunks(t: Target, sha: str) -> list[dict]:
    """[{path, removed: [text], added: [text]}] for a fix commit, code files only."""
    try:
        out = git(t.repo, "diff", "-U0", "--no-color", "-M", f"{sha}^", sha)
    except RuntimeError:
        return []
    hunks, path, cur = [], None, None
    for line in out.splitlines():
        if line.startswith("--- "):
            path = None
        elif line.startswith("+++ "):
            p = line[6:] if line.startswith("+++ b/") else None
            path = p if p and t.code_path(p) else None
            cur = None
        elif path and HUNK_RE.match(line):
            cur = {"path": path, "removed": [], "added": []}
            hunks.append(cur)
        elif cur is not None and line.startswith("-"):
            cur["removed"].append(line[1:])
        elif cur is not None and line.startswith("+"):
            cur["added"].append(line[1:])
    return hunks


def propagation(t: Target, fixes: dict, files: list[str]) -> list[dict]:
    patterns = defaultdict(list)  # stripped removed line -> [(fix sha, hunk)]
    for sha, f in fixes.items():
        if f["files"] > FX["max_files"]:
            continue
        hunks = fix_hunks(t, sha)
        added = {norm(a) for h in hunks for a in h["added"]}
        for h in hunks:
            for r in h["removed"]:
                if distinctive(r) and norm(r) not in added:
                    patterns[r.strip()].append((sha, h))
    if not patterns:
        return []
    prod = set(files)
    with tempfile.NamedTemporaryFile("w", suffix=".pat", delete=False) as fh:
        fh.write("\n".join(patterns) + "\n")
        pat_file = fh.name
    try:
        out = git(t.repo, "grep", "-n", "-I", "-F", "-f", pat_file, t.sha, "--",
                  *[p for p in t.cfg["paths"]]) if t.cfg.get("paths") else ""
    except RuntimeError:
        out = ""  # no match exits 1
    finally:
        Path(pat_file).unlink(missing_ok=True)

    by_pattern = defaultdict(list)
    plist = list(patterns)
    for line in out.splitlines():
        parts = line.split(":", 3)
        if len(parts) < 4 or parts[1] not in prod:
            continue
        _, path, num, content = parts
        for p in plist:
            if p in content:
                by_pattern[p].append((path, int(num)))
    grouped = defaultdict(lambda: {"lines": [], "patterns": set()})
    for p, hits in by_pattern.items():
        if len(hits) > PC["max_hits"]:
            continue
        for sha, h in patterns[p]:
            for path, num in hits:
                g = grouped[(sha, path)]
                g["lines"].append(num)
                g["patterns"].add(p)
                g.setdefault("hunks", []).append(h)
    leads = []
    for (sha, path), g in grouped.items():
        f = fixes[sha]
        multi = len(g["patterns"]) >= 2 and max(g["lines"]) - min(g["lines"]) <= 15
        conf = ("high" if multi else "medium") if f["precise"] else "low"
        first = min(g["lines"])
        fixed_paths = sorted({h["path"] for h in g["hunks"]})
        replaced = []
        for h in g["hunks"]:
            if h not in replaced:
                replaced.append(h)
        leads.append(lead(t.name, "fix-propagation", conf, path, first,
                          f"Code fix {sha[:8]} changed in {fixed_paths[0]} is still here", {
                              "fix": {k: f[k] for k in ("sha", "subject", "date", "strength", "squash", "bugs")},
                              "fixed_paths": fixed_paths,
                              "lines": sorted(set(g["lines"])),
                              "removed_by_fix": sorted(g["patterns"]),
                              "fix_replaced_with": [a.rstrip() for h in replaced[:2] for a in h["added"][:6]],
                          }, key=f"{sha}|{'|'.join(sorted(g['patterns']))}"))
    return leads


def run_target(con, t: Target, cached) -> dict:
    fixes = fix_commits(con, t, since=months_ago(FX["window_months"]))
    all_fixes = fix_commits(con, t)  # clone divergence looks at any fix still visible in blame
    files = t.prod_code()
    key = cfg_hash(code_hash(__file__), CC, PC, FX, sorted((s, f["strength"]) for s, f in all_fixes.items()))
    div = cached("clones", t, key, lambda: divergence(t, all_fixes, files))
    prop = cached("propagation", t, key, lambda: propagation(t, fixes, files))
    return {"leads": div + prop, "stats": {"fix commits (window)": len(fixes), "fix commits (all)": len(all_fixes),
                                            "clone-divergence leads": len(div), "fix-propagation leads": len(prop)}}
