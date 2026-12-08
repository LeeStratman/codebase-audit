"""The repository report card, split by who wrote the code.

For each target's latest audit run, the same tool output the report card grades
(gitleaks, semgrep, PHPCS, PHPStan, ESLint, tsc, lizard complexity and duplication)
is credited line by line to whoever wrote it, with `git blame -w -C -C -M` at
the audited commit, skipping formatting, merge and bulk-import commits (as
lib/contrib/authorship.py does). The lines each person owns in the files the
audit measured are counted from the same blame, so a person's rate uses the
report card's own units: PHPStan errors per 1,000 of *their* PHP lines, the
share of *their* functions over complexity 10, and so on. The dashboard then
grades those rates on the report card's scales (dashboard/src/lib/grading/model.ts CATEGORIES).

Counted the way lib/audit.py counts them for the repository:
  secrets         gitleaks findings in the current tree, by the line they're on
  semgrep         every semgrep finding (per 1,000 PHP/JS lines)
  phpcs_security  PHPCS errors in the security category (per 1,000 PHP lines),
                  only where the ruleset has security sniffs
  phpcs           PHPCS errors, formatting excluded (per 1,000 PHP lines)
  phpstan         PHPStan errors at the graded level, unresolved symbols excluded
  eslint          ESLint findings from rules the neutral set loads, security rules
                  excluded (per 1,000 JS/TS lines)
  eslint_security ESLint findings from eslint-plugin-security (per 1,000 JS/TS lines)
  tsc             tsc errors, unresolved modules and types excluded (per 1,000
                  of the TypeScript lines tsc checked, ts_lines)
  functions, ccn10  lizard functions, and those over complexity 10, split by
                  the share of each function's lines a person wrote
  dup_lines       lines inside a lizard duplicate block that does work (the
                  duplication step's raw/duplication-substantive.json; older
                  runs, every block in duplication.txt) (per 100 PHP/JS lines)
  test_lines      PHP/JS lines under the target's test_paths

A finding with one line (all but functions and clones) goes to that line's
author. Lines blame can't get past are credited to IMPORTED, as elsewhere.
Results go to the `grade_counts` table.

Not split by person, because they belong to the repository rather than to a
line someone wrote: dependency and copied-in library advisories, the
maintainability index of classes (a whole-class score), code smells (several
are about classes, history or the whole codebase), and Delivery.

Read-only on the target repos.
"""

from __future__ import annotations

import csv
import io
import json
import re
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from audit import JS_EXT, PHP_EXT, TSC_CASCADE, TSC_UNRESOLVED, UNRESOLVED_IDS, phpcs_category
from contrib.authorship import IMPORTED, blame_lines
from contrib.db import CONFIG, get_sync, set_sync
from contrib.gitx import git
from contrib.quality import ignore_revs, latest_run

# Bump when what is counted changes, so every target is counted again.
VERSION = 3
CODE_EXT = PHP_EXT | JS_EXT


def _load(path: Path):
    """A tool's JSON object report; PHPStan can print warnings before it."""
    try:
        text = path.read_text()
        return json.loads(text[text.index("{"):])
    except (OSError, ValueError):
        return None


def _findings(raw: Path, rel, summary: dict) -> tuple[list[tuple[str, str, int]], dict[str, set], list]:
    """(measure, path, line) findings; the measured file sets; lizard functions."""
    found: list[tuple[str, str, int]] = []
    files = {"php": set(), "js": set(), "ts": set()}

    phpcs = _load(raw / "phpcs.json")
    phpcs_res = (summary.get("results") or {}).get("phpcs") or {}
    security_sniffs = phpcs_res.get("security_sniffs", not str(phpcs_res.get("tool", "")).startswith("PHPCS PSR-12"))
    if phpcs:
        for path, f in phpcs.get("files", {}).items():
            p = rel(path)
            files["php"].add(p)
            for m in f["messages"]:
                if m["type"] != "ERROR":
                    continue
                cat = phpcs_category(m["source"], m.get("fixable"))
                if cat != "formatting":
                    found.append(("phpcs", p, m["line"]))
                if cat == "security" and security_sniffs:
                    found.append(("phpcs_security", p, m["line"]))

    stan = _load(raw / f"phpstan-level{CONFIG['quality']['phpstan_level']}.json")
    if stan:
        for path, f in stan.get("files", {}).items():
            for m in f["messages"]:
                if m.get("identifier") not in UNRESOLVED_IDS and m.get("line"):
                    found.append(("phpstan", rel(path), m["line"]))

    eslint = _load(raw / "eslint.json")
    if eslint:
        meta = eslint.get("metadata", {}).get("rulesMeta", {})
        for f in eslint.get("results", []):
            p = rel(f["filePath"])
            files["js"].add(p)
            for m in f["messages"]:
                if m.get("ruleId") in meta and m.get("line"):
                    found.append(("eslint_security" if m["ruleId"].startswith("security/") else "eslint", p, m["line"]))

    # As lib/audit.py's typecheck step; ts_lines are the files it checked.
    tsc = (summary.get("results") or {}).get("typecheck") or {}
    if tsc.get("status") == "ok" and (raw / "tsc.json").exists():
        tsc_out = json.loads((raw / "tsc.json").read_text())
        rows = tsc_out["errors"]
        unresolved_in = {r["file"] for r in rows if r["code"] in TSC_UNRESOLVED}
        for r in rows:
            if r["code"] not in TSC_UNRESOLVED and not (r["code"] in TSC_CASCADE and r["file"] in unresolved_in):
                found.append(("tsc", r["file"], r["line"]))
        files["ts"] = set(tsc_out["checked"])

    semgrep = _load(raw / "semgrep.json")
    for r in (semgrep or {}).get("results", []):
        found.append(("semgrep", rel(r["path"]), r["start"]["line"]))

    # As lib/audit.py: a secret is still present when the history scan found it
    # and the same rule fires in the same file of the audited tree.
    try:
        history = {(f["RuleID"], f["File"]) for f in json.loads((raw / "gitleaks.json").read_text() or "[]")}
        tree = json.loads((raw / "gitleaks-tree.json").read_text() or "[]")
    except (OSError, ValueError):
        history, tree = set(), []
    for f in tree:
        if (f["RuleID"], rel(f["File"])) in history:
            found.append(("secrets", rel(f["File"]), f.get("StartLine") or 1))

    functions = []
    if (raw / "lizard.csv").exists():
        for r in csv.reader(io.StringIO((raw / "lizard.csv").read_text())):
            if len(r) < 11:
                continue
            p = rel(r[6])
            functions.append((p, int(r[1]), int(r[9]), int(r[10])))
            files["php" if p.endswith(".php") else "js"].add(p)

    if (raw / "duplication-substantive.json").exists():
        for block in json.loads((raw / "duplication-substantive.json").read_text()):
            for loc in block:
                found.extend(("dup_lines", loc["file"], n) for n in range(loc["start"], loc["end"] + 1))
    elif (raw / "duplication.txt").exists():
        block = None
        for line in (raw / "duplication.txt").read_text().splitlines():
            if line.startswith("Duplicate block:"):
                block = True
            elif block and re.match(r"^\S.*:\d+ ~ \d+$", line):
                path, span = line.rsplit(":", 1)
                a, b = (int(x) for x in span.split("~"))
                for n in range(a, b + 1):
                    found.append(("dup_lines", rel(path), n))
            elif line.startswith("^^^"):
                block = None
    return found, files, functions


def run(con, targets: dict, cfgs: dict, log=print) -> dict:
    """targets: name -> (repo, ref, exclude); cfgs: name -> target config."""
    stats = Counter()
    for target, (repo, _ref, exclude) in targets.items():
        run_dir = latest_run(target)
        if not run_dir:
            stats["targets without an audit run"] += 1
            continue
        summary = json.loads((run_dir / "summary.json").read_text())
        sha = summary.get("sha")
        stamp = f"{run_dir.name}:{VERSION}"
        if not sha or get_sync(con, f"grades:{target}") == stamp:
            stats["targets unchanged"] += 1
            continue
        src_prefix = f"/work/{target}/src/"

        def rel(p):
            return p.split(src_prefix, 1)[-1]

        found, files, functions = _findings(run_dir / "raw", rel, summary)
        prod = files["php"] | files["js"]
        tests = set()
        test_paths = [p.rstrip("/") for p in cfgs.get(target, {}).get("test_paths", [])]
        if test_paths:
            excl = re.compile(r"(^|/)(%s)/" % "|".join(map(re.escape, exclude))) if exclude else None
            try:
                listed = git(repo, "ls-tree", "-r", "--name-only", sha, "--", *test_paths).splitlines()
            except RuntimeError:
                listed = []
            tests = {p for p in listed if Path(p).suffix in CODE_EXT and not (excl and excl.search(p))} - prod

        ignored = ignore_revs(con, target)
        authors = {r["sha"]: r["author"] for r in con.execute("SELECT sha, author FROM commits WHERE target = ?", (target,))}
        to_blame = sorted(prod | tests | {p for _, p, _ in found})
        with tempfile.NamedTemporaryFile("w", suffix=".revs", delete=False) as fh:
            fh.write("\n".join(sorted(ignored)) + "\n")
            ignore_file = fh.name
        try:
            with ThreadPoolExecutor(max_workers=8) as pool:
                blamed = dict(pool.map(lambda p: (p, blame_lines(repo, sha, p, ignore_file, ignored, authors)), to_blame))
        finally:
            Path(ignore_file).unlink(missing_ok=True)

        counts = defaultdict(Counter)  # author -> measure -> n

        def author_at(path, line):
            lines = blamed.get(path) or []
            return lines[line - 1][0] if 0 < line <= len(lines) else IMPORTED

        for kind, paths in (("php_lines", files["php"]), ("js_lines", files["js"]), ("ts_lines", files["ts"]), ("test_lines", tests)):
            for p in paths:
                for who, blank in blamed.get(p) or []:
                    if not blank:
                        counts[who][kind] += 1
        dup_seen = set()
        for measure, path, line in found:
            if measure == "dup_lines":
                if (path, line) in dup_seen or path not in prod:
                    continue
                dup_seen.add((path, line))
                lines = blamed.get(path) or []
                if 0 < line <= len(lines) and lines[line - 1][1]:
                    continue  # blank lines aren't in the denominator either
            counts[author_at(path, line)][measure] += 1
        for path, ccn, start, end in functions:
            lines = [w for w, blank in (blamed.get(path) or [])[max(0, start - 1):end] if not blank]
            who = Counter(lines) or Counter({IMPORTED: 1})
            total = sum(who.values())
            for author, n in who.items():
                counts[author]["functions"] += n / total
                if ccn > 10:
                    counts[author]["ccn10"] += n / total

        con.execute("DELETE FROM grade_counts WHERE target = ?", (target,))
        con.executemany("INSERT INTO grade_counts VALUES (?,?,?,?)",
                        [(target, who, m, round(n, 4)) for who, ms in counts.items() for m, n in ms.items() if n])
        set_sync(con, f"grades:{target}", stamp)
        con.commit()
        stats["targets counted"] += 1
        log(f"    {target}: {len(to_blame)} files, {len(counts)} authors")
    return dict(stats)
