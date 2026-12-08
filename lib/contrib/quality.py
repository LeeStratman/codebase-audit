"""Code quality by contributor, from the audit's own tools.

Two measures, both using the rule set and weights in config/contributors.json
(quality). Formatting and doc-comment sniffs weigh 0: style is not quality.

1. Current findings by author. Each finding in a target's latest audit run
   (PHPCS, PHPStan, semgrep, lizard complexity, duplication, ESLint) is credited to the
   people who wrote the lines it covers, via `git blame -w -C -C -M` at the
   audited commit, skipping formatting, merge and bulk-import commits. A
   snapshot: whoever last touched a line owns its findings.

2. Findings delta per change. For each change in the last `delta_months`
   (a merged feature branch, or a direct commit), PHPCS, PHPStan, semgrep,
   ESLint and lizard run on the files it touched, as they were before and after it. The
   difference, per rule and file, is what the change added or removed. This
   rewards cleaning up old code; moved code and fixes to one's own earlier
   findings are told apart when the figures are calculated (metrics.delta_points). Findings in files a change deleted are
   recorded so they can be reported apart, as retired; a renamed file is
   compared with its old path. The same work on two branches (same patch id)
   is measured once. PHPStan errors that vanish from a file the
   change made unreachable are hidden, not fixed, and are left out when the
   figures are calculated (lib/contrib/metrics.py). Duplication is left out: clone detection
   needs the whole codebase, not a change's files.

Read-only on the target repos: files are copied out with `git show`.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import shutil
import subprocess
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from audit import (CA_BUNDLE, ESLINT, ESLINT_CONFIG, PHPSTAN_BASE, VENDOR, VENV_BIN, WP_PLUGIN_STUBS, php_base, phpcs_category,
                   php_version_id, write_phpcs_ruleset)
from contrib.authorship import IMPORTED, blame_lines
from contrib.bugs import NOISE_RE
from contrib.db import CONFIG, ROOT, get_sync, set_sync
from contrib.gitx import SKIP_PATH_RE, git

Q = CONFIG["quality"]
WEIGHTS = Q["weights"]
PHPSTAN_IGNORE = set(Q["phpstan_ignore_identifiers"])
CODE_RE = re.compile(r"\.(php|js|jsx|mjs|cjs|ts|tsx)$", re.I)
SEMGREP_CONFIGS = ["p/php", "p/javascript", "p/typescript", "p/secrets"]
WORK = ROOT / "work" / "quality"
# Keys applied when figures are calculated (lib/contrib/metrics.py), not when
# the tools run: changing them must not force every change to be re-measured.
AGGREGATION_ONLY = {"phpstan_delta_ignore_identifiers", "phpcs_excluded_sniffs"}
# Bump MEASURE_VERSION when how a change is measured changes, so every change is
# re-measured. 2: deleted files count, renames compare with the old path.
MEASURE_VERSION = 2
CONFIG_HASH = hashlib.sha1(json.dumps({**{k: v for k, v in Q.items() if k not in AGGREGATION_ONLY},
                                       "measure_version": MEASURE_VERSION},
                                      sort_keys=True).encode()).hexdigest()[:8]
BATCH = 60  # changes per tool run


def tier_of(tool: str, f: dict) -> str:
    if tool == "phpcs":
        return Q["phpcs_category_tier"].get(phpcs_category(f["source"], f.get("fixable")), "conventions")
    if tool == "phpstan":
        return "correctness_security"
    if tool == "semgrep":
        return Q["semgrep_severity_tier"].get(f.get("severity"), "conventions")
    return "maintainability"


def _run(cmd, cwd=None, env=None, timeout=1800) -> str:
    import os
    full_env = {**os.environ, **(env or {})}
    try:
        p = subprocess.run([str(c) for c in cmd], cwd=cwd, env=full_env, capture_output=True,
                           text=True, errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired:
        return ""
    return p.stdout


# ---- tool output parsers. `rel` maps a tool's path to (bucket, repo path),
# where bucket is "" for part 1 and "<change>/<side>" for part 2.

def parse_phpcs(data: dict, rel) -> list[dict]:
    out = []
    for path, f in (data or {}).get("files", {}).items():
        for m in f["messages"]:
            tier = tier_of("phpcs", m)
            out.append({"tool": "phpcs", "rule": m["source"], "tier": tier, "where": rel(path),
                        "start": m["line"], "end": m["line"]})
    return out


def parse_phpstan(text: str, rel) -> list[dict]:
    if "{" not in text:
        return []
    try:
        data = json.loads(text[text.index("{"):])
    except ValueError:
        return []
    out = []
    for path, f in data.get("files", {}).items():
        for m in f["messages"]:
            ident = m.get("identifier", "unknown")
            if ident in PHPSTAN_IGNORE:
                continue
            out.append({"tool": "phpstan", "rule": ident, "tier": "correctness_security", "where": rel(path),
                        "start": m.get("line") or 1, "end": m.get("line") or 1})
    return out


def parse_semgrep(data: dict, rel) -> list[dict]:
    out = []
    for r in (data or {}).get("results", []):
        sev = r["extra"].get("severity")
        out.append({"tool": "semgrep", "rule": r["check_id"].split(".")[-1],
                    "tier": Q["semgrep_severity_tier"].get(sev, "conventions"), "where": rel(r["path"]),
                    "start": r["start"]["line"], "end": r["end"]["line"]})
    return out


def parse_eslint(data: dict, rel) -> list[dict]:
    meta = (data or {}).get("metadata", {}).get("rulesMeta", {})
    out = []
    for f in (data or {}).get("results", []):
        for m in f["messages"]:
            rule = m.get("ruleId")
            if not rule or rule not in meta:
                continue  # parse errors, and disable comments naming rules the neutral set doesn't load
            tier = Q["eslint_rule_tier"].get(rule) or Q["eslint_type_tier"].get((meta[rule] or {}).get("type"), "conventions")
            out.append({"tool": "eslint", "rule": rule, "tier": tier, "where": rel(f["filePath"]),
                        "start": m.get("line") or 1, "end": m.get("endLine") or m.get("line") or 1})
    return out


def parse_lizard(text: str, rel) -> list[dict]:
    out = []
    for r in csv.reader(io.StringIO(text)):
        if len(r) < 11:
            continue
        nloc, ccn, _tok, _params, _length, _loc, path, fn, _long, start, end = r[:11]
        for rule, hit in (("complexity", int(ccn) > Q["complexity_max_ccn"]),
                          ("long-function", int(nloc) > Q["function_max_nloc"])):
            if hit:
                out.append({"tool": "lizard", "rule": rule, "tier": "maintainability", "where": rel(path),
                            "start": int(start), "end": int(end), "function": fn})
    return out


def parse_duplication(text: str, rel, keep: set[tuple[str, int]] | None = None) -> list[dict]:
    """Each clone block is one finding, its weight split across its copies. `keep`, when
    given, holds the (file, first line) of the blocks that do work (the duplication
    step's raw/duplication-substantive.json); the rest are boilerplate."""
    out, block = [], None
    for line in text.splitlines():
        if line.startswith("Duplicate block:"):
            block = []
            out.append(block)
        elif block is not None and re.match(r"^\S.*:\d+ ~ \d+$", line):
            path, span = line.rsplit(":", 1)
            a, b = (int(x) for x in span.split("~"))
            block.append((path, a, b))
        elif line.startswith("^^^"):
            block = None
    found, seen = [], set()
    for b in out:
        key = tuple((p, a) for p, a, _ in b)
        if len(b) < 2 or key in seen or b[0][2] - b[0][1] + 1 < Q["duplicate_min_lines"]:
            continue
        if keep is not None and (rel(b[0][0])[1], b[0][1]) not in keep:
            continue
        seen.add(key)
        for path, a, z in b:
            found.append({"tool": "duplication", "rule": "duplicate-block", "tier": "maintainability",
                          "where": rel(path), "start": a, "end": z, "split": len(b)})
    return found


# ---- part 1: current findings, credited by blame -----------------------------

def ignore_revs(con, target: str) -> set[str]:
    shas = {r["sha"] for r in con.execute(
        "SELECT sha FROM commits WHERE target = ? AND (bulk = 1 OR merge = 1)", (target,))}
    shas |= {r["sha"] for r in con.execute("SELECT sha, subject FROM commits WHERE target = ?", (target,))
             if NOISE_RE.search(r["subject"])}
    return shas


def latest_run(target: str) -> Path | None:
    d = ROOT / "reports" / target
    # Same-day runs: the sha in the dir name says nothing about order, so the
    # most recently written summary wins (as in lib/dashboard.py and lib/scorecard.py).
    runs = sorted((r for r in d.iterdir() if r.is_dir() and (r / "summary.json").exists()
                   and not r.name.endswith("-worktree")),
                  key=lambda r: (r.name[:10], (r / "summary.json").stat().st_mtime)) if d.is_dir() else []
    return runs[-1] if runs else None


def current(con, targets: dict, log=print) -> dict:
    stats = Counter()
    for target, (repo, _ref, _excl) in targets.items():
        run_dir = latest_run(target)
        if not run_dir:
            stats["targets without an audit run"] += 1
            continue
        summary = json.loads((run_dir / "summary.json").read_text())
        sha = summary.get("sha")
        stamp = f"{run_dir.name}:{CONFIG_HASH}:{int((run_dir / 'raw' / 'eslint.json').exists())}"
        if not sha or get_sync(con, f"quality_current:{target}") == stamp:
            stats["targets unchanged"] += 1
            continue
        raw = run_dir / "raw"
        src_prefix = f"/work/{target}/src/"

        def rel(p):
            return "", p.split(src_prefix, 1)[-1]

        findings = []
        if (raw / "phpcs.json").exists():
            findings += parse_phpcs(json.loads((raw / "phpcs.json").read_text() or "{}"), rel)
        level = raw / f"phpstan-level{Q['phpstan_level']}.json"
        if level.exists():
            findings += parse_phpstan(level.read_text(), rel)
        if (raw / "semgrep.json").exists():
            try:
                findings += parse_semgrep(json.loads((raw / "semgrep.json").read_text()), rel)
            except ValueError:
                pass
        if (raw / "lizard.csv").exists():
            findings += parse_lizard((raw / "lizard.csv").read_text(), rel)
        if (raw / "eslint.json").exists():
            try:
                findings += parse_eslint(json.loads((raw / "eslint.json").read_text()), rel)
            except ValueError:
                pass
        if (raw / "duplication.txt").exists():
            substantive = raw / "duplication-substantive.json"
            keep = ({(b[0]["file"], b[0]["start"]) for b in json.loads(substantive.read_text())}
                    if substantive.exists() else None)
            findings += parse_duplication((raw / "duplication.txt").read_text(), rel, keep)
        findings = [f for f in findings if WEIGHTS[f["tier"]] > 0]

        ignored = ignore_revs(con, target)
        authors = {r["sha"]: r["author"] for r in con.execute("SELECT sha, author FROM commits WHERE target = ?", (target,))}
        files = sorted({f["where"][1] for f in findings})
        with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False) as fh:
            fh.write("\n".join(sorted(ignored)) + "\n")
            ignore_file = fh.name
        try:
            with ThreadPoolExecutor(max_workers=8) as pool:
                blamed = dict(pool.map(lambda p: (p, blame_lines(repo, sha, p, ignore_file, ignored, authors)), files))
        finally:
            Path(ignore_file).unlink(missing_ok=True)

        con.execute("DELETE FROM quality_current WHERE target = ?", (target,))
        for f in findings:
            path = f["where"][1]
            lines = blamed.get(path) or []
            span = lines[max(0, f["start"] - 1): max(f["start"], f["end"])]
            who = Counter(w for w, _blank in span) or Counter({IMPORTED: 1})
            total = sum(who.values())
            points = WEIGHTS[f["tier"]] / f.get("split", 1)
            for author, n in who.items():
                con.execute("INSERT INTO quality_current VALUES (?,?,?,?,?,?,?,?,?)",
                            (target, f["tool"], f["rule"], f["tier"], path, f["start"], author,
                             round(n / total, 4), round(points * n / total, 4)))
        set_sync(con, f"quality_current:{target}", stamp)
        con.commit()
        stats["targets credited"] += 1
        stats["findings"] += len(findings)
        log(f"    {target}: {len(findings)} weighted findings in {len(files)} files")
    return dict(stats)


# ---- part 2: findings delta per change ----------------------------------------

def changes_for(con, target: str, repo: Path, since: str) -> list[dict]:
    """Merged feature branches (first branch to merge a commit claims it) and
    direct commits, since `since`, skipping merge, bulk and formatting commits."""
    commits = {r["sha"]: r for r in con.execute("SELECT * FROM commits WHERE target = ?", (target,))}
    in_branch = {r["sha"] for r in con.execute("SELECT sha FROM branch_commits WHERE target = ?", (target,))}
    branch_shas = defaultdict(list)
    for r in con.execute("SELECT branch, sha FROM branch_commits WHERE target = ?", (target,)):
        branch_shas[r["branch"]].append(r["sha"])
    out, claimed = [], set()
    for r in con.execute("SELECT * FROM branches WHERE target = ? ORDER BY date", (target,)):
        new = [s for s in branch_shas[r["branch"]] if s not in claimed and s in commits]
        if not new:
            continue
        claimed.update(new)
        if r["date"] < since:
            continue
        owner = Counter(commits[s]["author"] for s in new).most_common(1)[0][0]
        out.append({"kind": "branch", "merge": r["merge_sha"], "author": owner, "date": r["date"][:10],
                    "label": r["branch"]})
    for sha, c in commits.items():
        if c["merge"] or c["bulk"] or sha in in_branch or c["date"] < since or NOISE_RE.search(c["subject"]):
            continue
        out.append({"kind": "commit", "sha": sha, "author": c["author"], "date": c["date"][:10], "label": c["subject"]})
    return out


def resolve(repo: Path, ch: dict):
    try:
        if ch["kind"] == "branch":
            p1, p2 = git(repo, "rev-parse", f"{ch['merge']}^1", f"{ch['merge']}^2").split()
            return git(repo, "merge-base", p1, p2).strip(), p2
        return git(repo, "rev-parse", f"{ch['sha']}^").strip(), ch["sha"]
    except (RuntimeError, ValueError):
        return None, None


def changed_files(repo: Path, before: str, after: str, excl) -> list[tuple[str | None, str | None]]:
    """The code files a change added, modified, renamed or deleted, as
    (path before, path after); None on the side where the file doesn't exist.
    A deleted file's findings count as removed, and a renamed file is compared
    with its old self rather than treated as all new."""
    out = []
    for line in git(repo, "diff", "--name-status", "-M", "--diff-filter=AMRD", before, after).splitlines():
        status, *paths = line.split("\t")
        if not paths:
            continue
        old, new = paths[0], paths[-1]
        if status.startswith("A"):
            old = None
        elif status.startswith("D"):
            new = None
        key = new or old
        if CODE_RE.search(key) and not SKIP_PATH_RE.search(key) and not (excl and excl.search(key)):
            out.append((old, new))
    return out


def file_key(pair: tuple[str | None, str | None]) -> str:
    """The path a file's findings are compared under, on both sides."""
    return pair[1] or pair[0]


def patch_id(repo: Path, before: str, after: str) -> str | None:
    """Git's patch id for a change: the same work on two branches (rebased or
    cherry-picked) gets the same id, whatever its commit SHAs."""
    diff = subprocess.run(["git", "-C", str(repo), "diff", before, after], capture_output=True)
    if diff.returncode or not diff.stdout:
        return None
    r = subprocess.run(["git", "-C", str(repo), "patch-id", "--stable"], input=diff.stdout, capture_output=True)
    return r.stdout.split()[0].decode() if r.stdout.strip() else None


def materialize(repo: Path, rev: str, files: list[tuple[str, str]], dest: Path) -> list[str]:
    """Copy each (path at `rev`, path to write under `dest`) out of git."""
    written = []
    for src, key in files:
        r = subprocess.run(["git", "-C", str(repo), "show", f"{rev}:{src}"], capture_output=True)
        if r.returncode:
            continue
        f = dest / key
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(r.stdout)
        written.append(key)
    return written


def phpstan_neon(cfg: dict, tmp: Path, paths: list[Path]) -> Path:
    neon = tmp / "phpstan.neon"
    stubs = [VENDOR / "php-stubs" / s for s in WP_PLUGIN_STUBS] if cfg.get("standard", "wordpress") == "wordpress" else []
    lst = lambda items: "".join(f"\n        - {json.dumps(str(i))}" for i in items) or " []"  # noqa: E731
    neon.write_text(
        "includes:\n"
        f"    - {php_base(cfg, 'phpstan_base', PHPSTAN_BASE)}\n"
        "parameters:\n"
        f"    phpVersion: {php_version_id(cfg.get('phpstan_php_version') or cfg.get('test_version'))}\n"
        f"    tmpDir: {tmp / 'phpstan-tmp'}\n"
        f"    paths:{lst(paths)}\n"
        f"    scanFiles:{lst(stubs)}\n")
    return neon


def run_tools(batch_dir: Path, php_cfg: dict, phpstan_dirs: list[Path]) -> list[dict]:
    """Every tool over a batch laid out as <batch>/<change>/<before|after>/<path>."""
    def rel(p):
        parts = Path(p).resolve().relative_to(batch_dir.resolve()).parts
        return f"{parts[0]}/{parts[1]}", "/".join(parts[2:])

    php = [str(p) for p in batch_dir.rglob("*.php")]
    code = [str(p) for p in batch_dir.rglob("*") if p.is_file() and CODE_RE.search(p.name)]
    findings = []
    if php:
        ruleset = write_phpcs_ruleset(php_cfg, batch_dir / "phpcs.xml")
        report = batch_dir / "phpcs.json"
        _run([VENDOR / "bin" / "phpcs", f"--standard={ruleset}", "-q", "--no-colors",
              f"--report-json={report}", *php])
        if report.exists():
            try:
                findings += parse_phpcs(json.loads(report.read_text()), rel)
            except ValueError:
                pass
    js = [p for p in code if not p.endswith(".php")]
    if js and ESLINT.exists():
        out = _run([ESLINT, "-c", ESLINT_CONFIG, "--no-config-lookup", "--no-warn-ignored",
                    "--format", "json-with-metadata", *js])
        try:
            findings += parse_eslint(json.loads(out), rel)
        except ValueError:
            pass
    if code:
        findings += parse_lizard(_run([VENV_BIN / "lizard", "--csv", *code]), rel)
        env = {"REQUESTS_CA_BUNDLE": str(CA_BUNDLE), "SSL_CERT_FILE": str(CA_BUNDLE)} if CA_BUNDLE.exists() else {}
        args = [VENV_BIN / "semgrep", "scan", "--metrics=off", "--json", "--quiet", "--disable-version-check",
                "--no-git-ignore"]
        for c in SEMGREP_CONFIGS:
            args += ["--config", c]
        out = _run([*args, "."], cwd=batch_dir, env=env)
        try:
            findings += parse_semgrep(json.loads(out), lambda p: rel(batch_dir / p))
        except ValueError:
            pass

    def stan(d: Path):
        tmp = Path(tempfile.mkdtemp(prefix="qstan-"))
        try:
            neon = phpstan_neon(php_cfg, tmp, [d.resolve()])
            return parse_phpstan(_run([VENDOR / "bin" / "phpstan", "analyse", "-c", neon,
                                       f"--level={Q['phpstan_level']}", "--error-format=json", "--no-progress",
                                       "--memory-limit=1G"], timeout=600), rel)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        for found in pool.map(stan, phpstan_dirs):
            findings += found
    return [f for f in findings if WEIGHTS[f["tier"]] > 0]


def deltas(con, targets: dict, target_cfgs: dict, log=print) -> dict:
    import datetime as dt
    since = (dt.date.today() - dt.timedelta(days=int(Q["delta_months"]) * 30.5)).isoformat()
    stats = Counter()
    WORK.mkdir(parents=True, exist_ok=True)
    for target in targets:
        for table in ("quality_changes", "quality_delta", "quality_deleted"):
            con.execute(f"DELETE FROM {table} WHERE target = ? AND change_id NOT LIKE ?", (target, f"%-{CONFIG_HASH}"))
    con.commit()
    for target, (repo, _ref, exclude) in targets.items():
        done = {r["change_id"] for r in con.execute("SELECT change_id FROM quality_changes WHERE target = ?", (target,))}
        excl = re.compile(r"(^|/)(%s)/" % "|".join(map(re.escape, exclude))) if exclude else None
        todo = []
        seen_patches = set()
        # Oldest first, so when the same work landed twice the first copy is measured.
        for ch in sorted(changes_for(con, target, repo, since), key=lambda c: (c["date"], c["label"])):
            before, after = resolve(repo, ch)
            if not before:
                continue
            cid = f"{before[:12]}-{after[:12]}-{CONFIG_HASH}"
            pid = patch_id(repo, before, after)
            if pid in seen_patches:
                con.execute("INSERT OR REPLACE INTO quality_changes VALUES (?,?,?,?,?,?,?,?)",
                            (target, cid, ch["author"], ch["date"], ch["label"][:200], 0, 0, "duplicate"))
                con.execute("DELETE FROM quality_delta WHERE target = ? AND change_id = ?", (target, cid))
                stats["duplicate"] += 1
                continue
            if pid:
                seen_patches.add(pid)
            files = changed_files(repo, before, after, excl)
            # Which files the change deleted, so their findings are reported as
            # retired rather than removed. Refreshed for cached changes too.
            con.execute("DELETE FROM quality_deleted WHERE target = ? AND change_id = ?", (target, cid))
            con.executemany("INSERT INTO quality_deleted VALUES (?,?,?)",
                            [(target, cid, old) for old, new in files if new is None])
            if cid in done:
                continue
            ch.update(id=cid, before=before, after=after, files=files)
            todo.append(ch)
        con.commit()
        if not todo:
            continue
        log(f"    {target}: {len(todo)} changes")
        php_cfg = target_cfgs[target].get("php", {})
        for i in range(0, len(todo), BATCH):
            batch = todo[i:i + BATCH]
            batch_dir = WORK / target
            shutil.rmtree(batch_dir, ignore_errors=True)
            stan_dirs = []
            measured = []
            for ch in batch:
                status = "measured"
                if not ch["files"]:
                    status = "no code files"
                elif len(ch["files"]) > Q["delta_max_files"]:
                    status = "too broad"
                else:
                    for side, rev, i in (("before", ch["before"], 0), ("after", ch["after"], 1)):
                        d = batch_dir / ch["id"] / side
                        here = [(f[i], file_key(f)) for f in ch["files"] if f[i]]
                        if materialize(repo, rev, here, d) and any(k.endswith(".php") for _, k in here):
                            stan_dirs.append(d)
                    measured.append(ch)
                ch["status"] = status
            found = run_tools(batch_dir, php_cfg, stan_dirs) if measured else []
            counts = defaultdict(Counter)  # change id -> (tool, rule, tier, file, side) -> n
            for f in found:
                bucket, path = f["where"]
                cid, side = bucket.split("/")
                key = (f["tool"], f["rule"], f["tier"], path, f.get("function", ""))
                counts[cid][(key, side)] += 1
            for ch in batch:
                lines = 0
                if ch["status"] == "measured":
                    paths = sorted({p for f in ch["files"] for p in f if p})
                    numstat = git(repo, "diff", "--numstat", "-M", ch["before"], ch["after"], "--", *paths)
                    lines = sum(int(a) + int(d) for a, d, *_ in (l.split("\t") for l in numstat.splitlines())
                                if a.isdigit() and d.isdigit())
                con.execute("INSERT OR REPLACE INTO quality_changes VALUES (?,?,?,?,?,?,?,?)",
                            (target, ch["id"], ch["author"], ch["date"], ch["label"][:200], len(ch["files"]), lines,
                             ch["status"]))
                con.execute("DELETE FROM quality_delta WHERE target = ? AND change_id = ?", (target, ch["id"]))
                keys = {k for k, _ in counts[ch["id"]]}
                for key in keys:
                    b = counts[ch["id"]][(key, "before")]
                    a = counts[ch["id"]][(key, "after")]
                    if a != b:
                        tool, rule, tier, path, fn = key
                        con.execute("INSERT INTO quality_delta VALUES (?,?,?,?,?,?,?,?)",
                                    (target, ch["id"], tool, rule, tier, path, b, a))
                stats[ch["status"]] += 1
            con.commit()
            shutil.rmtree(batch_dir, ignore_errors=True)
            log(f"      {min(i + BATCH, len(todo))}/{len(todo)}")
    return dict(stats)
