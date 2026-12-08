"""The repository's measures split by sub-app (the `subapps` step).

Some targets are several apps in one repository: an admin site whose tools each
have their own folder, routes and client bundle. This step credits the same
tool output the report card grades to the sub-app whose paths a file is under,
the way lib/contrib/grades.py credits it to the person who wrote each line, so
the dashboard can grade every sub-app on the report card's own scales.

Which sub-apps: config/architecture/<target>.json's `subapps` section, or the
`mmi.domainModules` when it has none (they already name each app's paths).

  "subapps": {
    "apps": [{"name": "Billing", "include": ["src/Billing/**"], "tests": ["tests/Billing/**"]}],
    "tests": {"Billing": ["client/e2e/billing/**"]},
    "rest": "Shared platform"
  }

`apps` is optional (default: the domain modules); `tests` adds test globs to
apps taken from the domain modules; `rest` names the bucket for code no app
claims (default "Shared platform"). Globs are fnmatch, matched in order, the
first app to match a file wins.

Counted per sub-app, as grades.py counts them per person: php/js/ts lines,
test lines, secrets, semgrep, PHPCS (and its security errors), PHPStan, ESLint
(and its security rules), tsc, functions and those over complexity 10, lines in
a substantive duplicate block. Code smells are run again on each sub-app's own
functions and history (lib/smells.py), so a data clump or change coupling is one
inside that sub-app.

Not split, because they belong to the repository: dependency and copied-in
library advisories, the maintainability index, Delivery, Team, and the live-site
categories.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
from collections import Counter, defaultdict
from fnmatch import fnmatch
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DESCRIPTIONS = ROOT / "config" / "architecture"
DEFAULT_REST = "Shared platform"


def description(target: str) -> dict | None:
    """{apps: [{name, include, tests}], rest} for the target, or None when it names no sub-apps."""
    own = DESCRIPTIONS / f"{target}.json"
    if not own.exists():
        return None
    cfg = json.loads(own.read_text())
    sub = cfg.get("subapps") or {}
    apps = sub.get("apps") or [{"name": m["name"], "include": m["include"]}
                               for m in (cfg.get("mmi") or {}).get("domainModules", [])]
    if not apps:
        return None
    extra = sub.get("tests", {})
    apps = [{"name": a["name"], "include": list(a["include"]), "tests": [*a.get("tests", []), *extra.get(a["name"], [])]}
            for a in apps]
    return {"apps": apps, "rest": sub.get("rest", DEFAULT_REST),
            "source": f"config/architecture/{target}.json " + ("subapps" if sub.get("apps") else "mmi.domainModules")}


def assigner(desc: dict):
    apps, rest = desc["apps"], desc["rest"]

    def app_of(path: str, test: bool = False) -> str:
        for a in apps:
            if any(fnmatch(path, g) for g in a["include"]) or (test and any(fnmatch(path, g) for g in a["tests"])):
                return a["name"]
        return rest
    return app_of


def run_subapps(ctx, *, smells_conf: dict, commits: list[list[str]]) -> dict:
    from audit import skipped  # local module
    from contrib.grades import _findings  # local package
    import smells  # local module

    desc = description(ctx.name)
    if desc is None:
        return skipped("no sub-apps named: add a `subapps` section (or mmi.domainModules) to "
                       f"config/architecture/{ctx.name}.json")
    src = str(ctx.src.resolve()) + "/"

    def rel(p: str) -> str:
        p = str(p)
        if src in p:
            return p.split(src, 1)[1]
        return ctx.rel(p) if p.startswith("/") else p

    app_of = assigner(desc)
    found, files, functions = _findings(ctx.raw, rel, {"results": ctx.results})
    prod = files["php"] | files["js"]
    blank_cache: dict[str, list[bool]] = {}

    def nonblank(p: str) -> list[bool]:
        if p not in blank_cache:
            try:
                blank_cache[p] = [bool(line.strip()) for line in (ctx.src / p).read_text(errors="replace").splitlines()]
            except OSError:
                blank_cache[p] = []
        return blank_cache[p]

    counts: dict[str, Counter] = defaultdict(Counter)
    for kind, paths in (("php_lines", files["php"]), ("js_lines", files["js"]), ("ts_lines", files["ts"])):
        for p in paths:
            counts[app_of(p)][kind] += sum(nonblank(p))
    for f in ctx.test_files:
        p = ctx.rel(f)
        if f.suffix in {".php", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"} and p not in prod:
            counts[app_of(p, test=True)]["test_lines"] += sum(nonblank(p))
    dup_seen = set()
    for measure, path, line in found:
        if measure == "dup_lines":
            if (path, line) in dup_seen or path not in prod:
                continue
            dup_seen.add((path, line))
            nb = nonblank(path)
            if 0 < line <= len(nb) and not nb[line - 1]:
                continue  # blank lines aren't in the denominator either
        counts[app_of(path)][measure] += 1
    for path, ccn, _start, _end in functions:
        a = app_of(path)
        counts[a]["functions"] += 1
        counts[a]["ccn10"] += int(ccn > 10)

    # Smells on each sub-app's own functions and commits.
    rows: dict[str, list[dict]] = defaultdict(list)
    lizard = ctx.raw / "lizard.csv"
    if lizard.exists():
        for r in csv.reader(io.StringIO(lizard.read_text())):
            if len(r) < 11:
                continue
            p = rel(r[6])
            rows[app_of(p)].append({"nloc": int(r[0]), "file": p, "function": r[7], "long_name": r[8], "line": int(r[9]),
                                    "destructured": smells.destructured(ctx.src / p, int(r[9]))})
    smell_res = {}
    for a, rs in rows.items():
        mine = {r["file"] for r in rs}
        res = smells.analyze(rs, counts[a]["php_lines"] + counts[a]["js_lines"], [[f for f in c if f in mine] for c in commits],
                             ignore_param_sets=smells_conf.get("ignore_param_sets", []),
                             hub_share=smells_conf.get("hub_share", smells.HUB_SHARE),
                             accepted_clumps=smells_conf.get("accepted_data_clumps", {}).get(ctx.name, []))
        smell_res[a] = {"counts": res["counts"], "total": res["total"], "per_kloc": res["per_kloc"]}

    out = []
    for a in [*(x["name"] for x in desc["apps"]), desc["rest"]]:
        c = counts.get(a, Counter())
        if not (c["php_lines"] or c["js_lines"] or c["test_lines"]):
            continue
        app = next((x for x in desc["apps"] if x["name"] == a), None)
        out.append({
            "name": a,
            "rest": app is None,
            "include": app["include"] if app else [],
            "tests": app["tests"] if app else [],
            "counts": {k: round(v, 2) for k, v in sorted(c.items())},
            "smells": smell_res.get(a),
        })
    totals = Counter()
    for c in counts.values():
        totals.update(c)
    return {
        "tool": "the report card's findings, credited to the sub-app whose paths each file is under",
        "source": desc["source"],
        "apps": out,
        "rest": desc["rest"],
        "lines": {"php": totals["php_lines"], "js": totals["js_lines"], "test": totals["test_lines"]},
        "not_split": ["dependency and copied-in library advisories", "maintainability index of classes",
                      "Delivery", "Team & process", "Performance", "Accessibility"],
    }


def window_commits(ctx, git, window_days: int) -> list[list[str]]:
    """The production code files each commit in the window touched (as the smells step reads them)."""
    if not ctx.is_git:
        return []
    prod = {ctx.rel(f) for f in ctx.prod_files}
    since = (ctx.as_of - dt.timedelta(days=window_days)).isoformat()
    log = git(ctx, "log", ctx.sha, "--no-merges", f"--since={since}", f"--until={ctx.as_of.isoformat()}T23:59:59",
              "--name-only", "--format=format:@@")
    return [[f for f in c.split("\n") if f in prod] for c in log.split("@@")[1:]]
