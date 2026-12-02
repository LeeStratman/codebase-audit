#!/usr/bin/env python3
"""Local report viewer for the audit.

Serves the built dashboard (dashboard/dist, from `npm run build`) and every reports/<target>/<run>/summary.json on 127.0.0.1
only, so report data (secret findings, authors) never leaves this machine.
Raw tool output under raw/ is never served, except each run's architecture
map (raw/architecture-map.html: names, paths and line numbers, no source text).
Source code is served only through /api/source: one file at a time, read from
the local repo at the commit a run audited, and only if git tracks it there.
"""

from __future__ import annotations

import argparse
import functools
import json
import re
import subprocess
import webbrowser
from dataclasses import dataclass
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qs, unquote

from concerns import tag_summary

ROOT = Path(__file__).resolve().parent.parent
REPORTS = ROOT / "reports"
STATIC = ROOT / "dashboard" / "dist"


def current_tiers() -> dict[str, str]:
    """Each target's tier as targets.json says now, overriding the one stored in old
    runs, so retagging a target (e.g. "archived": no longer in production) needs no re-audit."""
    conf = json.loads((ROOT / "targets.json").read_text())
    return {n: t["tier"] for n, t in conf["targets"].items() if t.get("tier")}


def read_summary(run_dir: Path) -> dict | None:
    try:
        data = json.loads((run_dir / "summary.json").read_text())
    except (OSError, ValueError):
        return None
    data["run"] = run_dir.name
    return tag_summary(data)


# Per-person and list detail a trend point doesn't need: grades read only
# scalars, so lists and author maps are dropped to keep the payload small.
TREND_DROP_KEYS = {"authors", "lines_changed_by_author"}


def slim(v, depth=0):
    if isinstance(v, dict):
        return {k: slim(x, depth + 1) for k, x in v.items()
                if not isinstance(x, list) and k not in TREND_DROP_KEYS and depth < 5}
    return v


def trend_points(target_dir: Path, runs: list[dict]) -> list[dict]:
    """The target over time, oldest commit first: history snapshots (bin/trend) plus
    its regular runs of the ref it's audited at now, one point per commit (a regular
    run wins a tie: it has the live-site steps)."""
    hist_dir = target_dir / "history"
    history = [d for d in (hist_dir.iterdir() if hist_dir.is_dir() else []) if (d / "summary.json").exists()]
    points = {}
    for data in filter(None, map(read_summary, history)):
        points[data.get("sha")] = data
    ref = runs[-1].get("ref") if runs else None
    for data in runs:
        if data.get("ref") == ref:
            points[data.get("sha")] = data
    ordered = sorted(points.values(), key=lambda d: (d.get("commit_date") or "", d.get("audited_on") or ""))
    return [slim(d) for d in ordered]


def collect() -> dict:
    """Every run of every target, oldest run first within a target, and its trend."""
    targets = []
    tiers = current_tiers()
    for target_dir in sorted(d for d in REPORTS.iterdir() if d.is_dir()):
        # Same-day runs: the sha in the dir name says nothing about order, so the
        # most recently written summary sorts last (matches lib/scorecard.py).
        # History snapshots live a level down (history/) and are only trend points.
        run_dirs = [d for d in target_dir.iterdir() if (d / "summary.json").exists()]
        run_dirs.sort(key=lambda d: (d.name[:10], (d / "summary.json").stat().st_mtime))
        runs = list(filter(None, map(read_summary, run_dirs)))
        for data in runs:
            data["tier"] = tiers.get(target_dir.name, data.get("tier"))
        if runs:
            hist = target_dir / "history"
            targets.append({"target": target_dir.name, "runs": runs, "trend": trend_points(target_dir, runs),
                            "history_snapshots": sum(1 for d in hist.iterdir() if (d / "summary.json").exists())
                            if hist.is_dir() else 0})
    return {"generated": datetime.now().isoformat(timespec="seconds"), "targets": targets}


SAFE_NAME = re.compile(r"^[A-Za-z0-9._-]+$")
MAP_GENERATOR = b'<meta name="generator" content="application-viewer">'


def architecture_map(target: str, run: str) -> Path | None:
    """A run's architecture map, or None. Only that one file under reports/ is reachable."""
    if not (SAFE_NAME.match(target) and SAFE_NAME.match(run)) or ".." in (target, run):
        return None
    path = (REPORTS / target / run / "raw" / "architecture-map.html").resolve()
    if not path.is_relative_to(REPORTS.resolve()) or not path.is_file():
        return None
    with path.open("rb") as f:
        head = f.read(4096)
    return path if MAP_GENERATOR in head else None


SourceErrorKind = Literal["bad-request", "unknown-run", "not-git", "repo-missing", "not-found", "binary", "too-large"]
MAX_SOURCE_BYTES = 1_000_000
WORKTREE = "working-tree"  # the sha lib/audit.py records for a target that isn't in git


@dataclass(frozen=True)
class SourceFile:
    file: str
    sha: str
    text: str


class SourceUnavailable(Exception):
    def __init__(self, kind: SourceErrorKind, message: str):
        super().__init__(message)
        self.kind, self.message = kind, message


def _git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "--literal-pathspecs", "-C", str(repo), *args],
                          capture_output=True, timeout=10)


def _clean_file(file: str) -> str:
    """A repo-relative path, or SourceUnavailable: no absolute paths, no .. and no control characters."""
    file = file.removeprefix("./")
    parts = file.split("/")
    if (not file or file.startswith("/") or "\\" in file or any(ord(c) < 32 for c in file)
            or any(p in ("", ".", "..") for p in parts)):
        raise SourceUnavailable("bad-request", "That isn't a file path inside the repository.")
    return file


def read_source(target: str, run: str, file: str) -> SourceFile:
    """The file as it was at the run's audited commit. Raises SourceUnavailable."""
    if not (SAFE_NAME.match(target) and SAFE_NAME.match(run)) or ".." in (target, run):
        raise SourceUnavailable("bad-request", "That isn't a known repository and run.")
    file = _clean_file(file)
    summary = read_summary(REPORTS / target / run)
    if not summary:
        raise SourceUnavailable("unknown-run", f"There's no run {run} for {target}.")
    sha = summary.get("sha") or ""
    if sha == WORKTREE or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise SourceUnavailable("not-git", "This run copied a folder that isn't in git, so there's no commit to read the file from.")
    workspace = (ROOT / json.loads((ROOT / "targets.json").read_text())["workspace_root"]).resolve()
    repo = (workspace / summary.get("repo", "")).resolve()
    if not (repo.is_relative_to(workspace) and repo.is_dir()) or _git(repo, "cat-file", "-e", f"{sha}^{{commit}}").returncode:
        raise SourceUnavailable("repo-missing", f"The repository for {target} at commit {sha[:8]} isn't on this machine.")
    listed = _git(repo, "ls-tree", "-l", "-z", sha, "--", file).stdout.decode("utf-8", "replace").rstrip("\0")
    meta, _, name = listed.partition("\t")
    fields = meta.split()
    if name != file or len(fields) != 4 or fields[1] != "blob":
        raise SourceUnavailable("not-found", f"{file} isn't tracked at commit {sha[:8]}.")
    if int(fields[3]) > MAX_SOURCE_BYTES:
        raise SourceUnavailable("too-large", f"{file} is over {MAX_SOURCE_BYTES // 1_000_000} MB, too large to show here.")
    data = _git(repo, "cat-file", "blob", fields[2]).stdout
    if b"\0" in data[:8192]:
        raise SourceUnavailable("binary", f"{file} is a binary file.")
    return SourceFile(file=file, sha=sha, text=data.decode("utf-8", "replace"))


class Handler(SimpleHTTPRequestHandler):
    def send_json(self, status: int, payload) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        route = self.path.split("?", 1)[0]
        if route == "/api/source":
            q = parse_qs(self.path.split("?", 1)[1] if "?" in self.path else "")
            try:
                src = read_source(*(q.get(k, [""])[0] for k in ("target", "run", "file")))
                self.send_json(200, {"ok": True, "file": src.file, "sha": src.sha, "text": src.text})
            except SourceUnavailable as e:
                self.send_json(400 if e.kind == "bad-request" else 404, {"ok": False, "error": e.kind, "message": e.message})
            return
        if route.startswith("/map/"):
            parts = route.split("/")[2:]
            found = architecture_map(*map(unquote, parts)) if len(parts) == 2 else None
            if not found:
                self.send_error(404)
                return
            body = found.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if route in ("/api/reports.json", "/api/contributors.json", "/api/bugrisk.json"):
            if route == "/api/reports.json":
                body = json.dumps(collect()).encode()
            else:
                path = ROOT / "data" / route.rsplit("/", 1)[-1]
                body = path.read_bytes() if path.exists() else b"null"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description="Serve the audit dashboard on localhost.")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-open", action="store_true", help="don't open a browser")
    args = parser.parse_args()

    if not (STATIC / "index.html").is_file():
        raise SystemExit("The dashboard isn't built: run bin/setup, or npm install && npm run build in dashboard/.")
    handler = functools.partial(Handler, directory=str(STATIC))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Dashboard at {url}  (Ctrl+C to stop)")
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
