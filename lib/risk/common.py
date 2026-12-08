"""Shared pieces for the likely-bug detectors: targets at their production
commit, exports of that commit, fix commits, leads, and a result cache.

Read-only on every target: code is read through `git` or from an export
made with the audit's own export_tree (a shared clone, .git removed).
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import subprocess
from pathlib import Path

from audit import STEP_FUNCS, Ctx, export_tree, is_git_root, load_target
from contrib.bugs import FIX_WORD_RE, NOISE_RE, SQUASH_RE, TEST_PATH_RE
from contrib.db import DATA, ROOT
from contrib.gitx import SKIP_PATH_RE, git, is_integration
from contrib.releases import production_ref

CFG = json.loads((ROOT / "config" / "bugrisk.json").read_text())
WORK = ROOT / "work" / "bugrisk"
CACHE = DATA / "bugrisk-cache"
TRIAGE_PATH = DATA / "bugrisk-triage.json"
CODE_RE = re.compile(r"\.(php|js|jsx|mjs|cjs|ts|tsx)$", re.I)


def cfg_hash(*parts) -> str:
    return hashlib.sha1(json.dumps(parts, sort_keys=True, default=str).encode()).hexdigest()[:10]


def code_hash(module_file: str) -> str:
    """A detector's own source, so a change to how it works invalidates its cache."""
    return hashlib.sha1(Path(module_file).read_bytes()).hexdigest()[:10]


def months_ago(n: float, today: dt.date | None = None) -> str:
    return ((today or dt.date.today()) - dt.timedelta(days=int(n * 30.5))).isoformat()


class Target:
    """A target at the commit its production branch points to."""

    def __init__(self, name: str, cfg: dict, repo: Path, ref: str, sha: str):
        self.name, self.cfg, self.repo, self.ref, self.sha = name, cfg, repo, ref, sha
        self.work = WORK / name
        self._ctx = None
        self._reachable = {}

    def code_path(self, path: str) -> bool:
        return bool(CODE_RE.search(path)) and not SKIP_PATH_RE.search(path) and not TEST_PATH_RE.search(path)

    def ctx(self) -> Ctx:
        """The audit's view of the production commit: prod files only, third-party
        and compiled files dropped, exactly as `bin/audit` would measure them."""
        if self._ctx is None:
            self._ctx = snapshot(self, self.sha, "prod")
        return self._ctx

    def prod_code(self, ctx: Ctx | None = None) -> list[str]:
        ctx = ctx or self.ctx()
        return [ctx.rel(f) for f in ctx.prod_files if self.code_path(ctx.rel(f))]

    def reachable(self, rev: str | None = None) -> set[str]:
        rev = rev or self.sha
        if rev not in self._reachable:
            self._reachable[rev] = set(git(self.repo, "rev-list", rev).split())
        return self._reachable[rev]

    def rev_at(self, day: str) -> str | None:
        out = git(self.repo, "rev-list", "-1", "--first-parent", f"--before={day}T23:59:59", self.sha).strip()
        return out or None


def snapshot(t: Target, sha: str, label: str) -> Ctx:
    """Export `sha` (once; reused while it is unchanged) and build the audit's Ctx on it."""
    base = t.work / label
    src, marker = base / "src", base / "sha"
    if not (src.is_dir() and marker.exists() and marker.read_text() == sha):
        base.mkdir(parents=True, exist_ok=True)
        export_tree(t.repo, sha, src)
        marker.write_text(sha)
    ctx = Ctx(t.name, t.cfg, t.repo, sha, sha, src, base / "out", base)
    ctx.results["size"] = STEP_FUNCS["size"](ctx)
    return ctx


def targets(only=None, refs=None) -> list[Target]:
    """Each target at its production commit, or at refs[name] when overridden."""
    refs = refs or {}
    conf = json.loads((ROOT / "targets.json").read_text())
    out = []
    for name in conf["targets"]:
        if only and name not in only:
            continue
        if conf["targets"][name].get("tier") == "archived" and not only:
            continue
        cfg, repo = load_target(name)
        if not (repo.exists() and is_git_root(repo)):
            continue
        ref = refs.get(name) or production_ref(repo, cfg)
        if not ref:
            continue
        try:
            sha = git(repo, "rev-parse", "--verify", "-q", f"{ref}^{{commit}}").strip()
        except RuntimeError:
            raise SystemExit(f"{name}: ref {ref!r} not found in {repo}")
        out.append(Target(name, cfg, repo, ref, sha))
    return out


# ---- fix commits ------------------------------------------------------------

def fix_commits(con, t: Target, since: str | None = None, until: str | None = None,
                reachable_from: str | None = None) -> dict[str, dict]:
    """Commits that fixed something, reachable from production.

    strength "bug": linked (message or branch) to a counted production bug, or an
    SZZ fix commit. strength "fix-worded": a fix word in the subject. Merge,
    bulk-import, formatting and branch-sync commits never count.
    """
    reach = t.reachable(reachable_from)
    bugs = {r["key"]: r for r in con.execute(
        "SELECT b.key, i.summary FROM bug_class b JOIN issues i ON i.key = b.key WHERE b.counted = 1")}
    linked = {}
    for r in con.execute("SELECT sha, issue_key FROM commit_issues WHERE target = ?", (t.name,)):
        if r["issue_key"] in bugs:
            linked.setdefault(r["sha"], set()).add(r["issue_key"])
    for r in con.execute("SELECT fix_sha, bug_key FROM szz WHERE target = ?", (t.name,)):
        linked.setdefault(r["fix_sha"], set()).add(r["bug_key"])
    out = {}
    for c in con.execute("SELECT sha, subject, date, files, merge, bulk, author FROM commits WHERE target = ?", (t.name,)):
        sha, subject, day = c["sha"], c["subject"], c["date"][:10]
        if c["merge"] or c["bulk"] or sha not in reach or NOISE_RE.search(subject):
            continue
        if (since and day < since) or (until and day > until):
            continue
        sq = SQUASH_RE.match(subject)
        if sq and is_integration(sq.group(1)):
            continue
        keys = linked.get(sha)
        if keys:
            strength = "bug"
        elif FIX_WORD_RE.search(subject):
            strength = "fix-worded"
        else:
            continue
        # A squash merge copies a whole PR into one commit: it fixed the bug
        # somewhere in there, but each line in it is weaker evidence.
        out[sha] = {"sha": sha, "strength": strength, "subject": subject, "date": day, "files": c["files"],
                    "author": c["author"], "squash": bool(sq),
                    "precise": strength == "bug" and not sq,
                    "bugs": [{"key": k, "summary": bugs[k]["summary"]} for k in sorted(keys or []) if k in bugs]}
    return out


# ---- leads ------------------------------------------------------------------

def norm(line: str) -> str:
    return re.sub(r"\s+", " ", line).strip()


def lead(target: str, kind: str, confidence: str, path: str, line: int, title: str,
         evidence: dict, key: str = "") -> dict:
    """One likely bug. Its id survives line shifts: it hashes what the lead is
    about (the code or rule), not where it sits."""
    ident = hashlib.sha1(f"{target}|{kind}|{path}|{key or line}".encode()).hexdigest()[:10]
    return {"id": ident, "target": target, "kind": kind, "confidence": confidence, "path": path,
            "line": line, "title": title, "evidence": evidence}


def load_triage() -> dict:
    """{"<lead id>": "bug" | "not_a_bug" | "fixed"}, recorded as leads are checked."""
    try:
        return json.loads(TRIAGE_PATH.read_text())
    except (OSError, ValueError):
        return {}


# ---- cache ------------------------------------------------------------------

def cached(stage: str, t: Target, key: str, fn):
    """Run fn() once per (stage, target, production commit, config): results
    for an unchanged production branch are read back."""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"{t.name}.{stage}.json"
    stamp = f"{t.sha}:{key}"
    try:
        data = json.loads(path.read_text())
        if data.get("stamp") == stamp:
            return data["result"]
    except (OSError, ValueError):
        pass
    result = fn()
    path.write_text(json.dumps({"stamp": stamp, "result": result}))
    return result


def run(cmd, cwd=None, env=None, timeout=3600) -> str:
    import os
    p = subprocess.run([str(c) for c in cmd], cwd=cwd, env={**os.environ, **(env or {})},
                       capture_output=True, text=True, errors="replace", timeout=timeout)
    return p.stdout
