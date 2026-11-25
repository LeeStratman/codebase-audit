"""Static-analysis findings that are bugs more often than not, in production code.

PHPStan and ESLint report thousands of things; most are typing or hygiene.
This keeps only the identifiers and rules in config/bugrisk.json (analysis)
that usually mean the code does the wrong thing: wrong argument counts,
undefined variables, conditions that are always true or false, unreachable
code, calls on what may be null. The latest audit's output is reused when it
audited the production commit; otherwise the audit's own PHPStan and ESLint
steps run on the production export, with the same configuration.
"""

from __future__ import annotations

import json
import re

from audit import STEP_FUNCS, UNRESOLVED_IDS
from contrib.quality import latest_run
from risk.common import code_hash, CFG, Target, cfg_hash, lead, norm

A = CFG["analysis"]
PHPSTAN = {**{i: "low" for i in A.get("phpstan_low", [])}, **{i: "medium" for i in A["phpstan_medium"]},
           **{i: "high" for i in A["phpstan_high"]}}
ESLINT = {**{r: "low" for r in A.get("eslint_low", [])}, **{r: "medium" for r in A["eslint_medium"]},
          **{r: "high" for r in A["eslint_high"]}}
KNOWN_GLOBALS = set(A.get("eslint_known_globals", []))
UNDEF_RE = re.compile(r"^'([^']+)' is not defined")
# Calls that set variables PHPStan can't see being set (by reference, or extract()).
BYREF_RE = re.compile(r"\b(bind_result|preg_match(_all)?|parse_str|exec|list|extract|getimagesize|openssl_\w+)\s*\(")
EXTRA_ARGS_RE = re.compile(r"invoked with (\d+) parameters?, (?:\d+-)?(\d+) required")


def _rel(path: str) -> str:
    return path.split("/src/", 1)[-1] if "/src/" in path else path


def raw_outputs(t: Target, log) -> dict:
    """{"phpstan": text|None, "eslint": text|None, "source": ...} for the production commit."""
    level = A["phpstan_level"]
    run_dir = latest_run(t.name)
    out = {"phpstan": None, "eslint": None, "source": {}}
    if run_dir:
        summary = json.loads((run_dir / "summary.json").read_text())
        if summary.get("sha") == t.sha:
            p = run_dir / "raw" / f"phpstan-level{level}.json"
            e = run_dir / "raw" / "eslint.json"
            if p.exists():
                out["phpstan"], out["source"]["phpstan"] = p.read_text(), f"audit {run_dir.name}"
            if e.exists():
                out["eslint"], out["source"]["eslint"] = e.read_text(), f"audit {run_dir.name}"
    steps = t.cfg.get("steps")
    wanted = {"phpstan": out["phpstan"] is None and (not steps or "phpstan" in steps),
              "js_lint": out["eslint"] is None and (not steps or "js_lint" in steps)}
    if any(wanted.values()):
        ctx = t.ctx()
        ctx.cfg = {**t.cfg, "php": {**t.cfg.get("php", {}), "phpstan_levels": [level]}}
        if wanted["phpstan"]:
            log(f"    {t.name}: PHPStan level {level} on the production commit …")
            res = STEP_FUNCS["phpstan"](ctx)
            f = ctx.raw / f"phpstan-level{level}.json"
            if res.get("status") == "ok" and f.exists():
                out["phpstan"], out["source"]["phpstan"] = f.read_text(), "run on production export"
            else:
                out["source"]["phpstan"] = f"{res.get('status')}: {res.get('reason', '')[:120]}"
        if wanted["js_lint"]:
            log(f"    {t.name}: ESLint on the production commit …")
            res = STEP_FUNCS["js_lint"](ctx)
            f = ctx.raw / "eslint.json"
            if res.get("status") == "ok" and f.exists():
                out["eslint"], out["source"]["eslint"] = f.read_text(), "run on production export"
            else:
                out["source"]["eslint"] = f"{res.get('status')}: {res.get('reason', '')[:120]}"
        ctx.cfg = t.cfg
    return out


def findings(t: Target, raw: dict) -> list[dict]:
    prod = set(t.prod_code())
    found = []
    text = raw.get("phpstan") or ""
    if "{" in text:
        try:
            data = json.loads(text[text.index("{"):])
        except ValueError:
            data = {}
        for path, f in data.get("files", {}).items():
            rel = _rel(path)
            if rel not in prod:
                continue
            for m in f.get("messages", []):
                ident = m.get("identifier", "")
                if ident in UNRESOLVED_IDS or ident not in PHPSTAN:
                    continue
                conf = PHPSTAN[ident]
                if ident == "variable.undefined" and "might not be defined" in m.get("message", ""):
                    conf = "low"  # set in an include, by a template's caller, or on one branch
                found.append({"tool": "phpstan", "rule": ident, "confidence": conf, "path": rel,
                              "line": m.get("line") or 1, "message": m.get("message", "")})
    if raw.get("eslint"):
        try:
            data = json.loads(raw["eslint"])
        except ValueError:
            data = {}
        for f in data.get("results", []):
            rel = _rel(f["filePath"])
            if rel not in prod:
                continue
            for m in f.get("messages", []):
                rule = m.get("ruleId")
                if rule not in ESLINT:
                    continue
                if rule == "no-undef" and (g := UNDEF_RE.match(m.get("message", ""))) and g.group(1) in KNOWN_GLOBALS:
                    continue  # a browser or WordPress global the neutral ESLint config doesn't declare
                found.append({"tool": "eslint", "rule": rule, "confidence": ESLINT[rule], "path": rel,
                              "line": m.get("line") or 1, "message": m.get("message", "")})
    return found


def run_target(t: Target, cached, log=print) -> dict:
    key = cfg_hash(code_hash(__file__), A)
    res = cached("analysis", t, key, lambda: (lambda raw: {"findings": findings(t, raw), "source": raw["source"]})(
        raw_outputs(t, log)))
    src = t.ctx().src
    leads, cache = [], {}
    # One lead per message per file: "$creds might not be defined" on four lines is one problem.
    grouped = {}
    for f in res["findings"]:
        g = grouped.setdefault((f["path"], f["rule"], f["message"]), {**f, "lines": []})
        g["lines"].append(f["line"])
    for f in grouped.values():
        if f["path"] not in cache:
            try:
                cache[f["path"]] = (src / f["path"]).read_text(errors="replace").splitlines()
            except OSError:
                cache[f["path"]] = []
        lines = cache[f["path"]]
        code = lines[f["line"] - 1].rstrip() if 0 < f["line"] <= len(lines) else ""
        conf = f["confidence"]
        if f["rule"] == "variable.undefined" and (BYREF_RE.search(code) or any("extract(" in l for l in lines)):
            conf = "low"  # set by reference or by extract(), which PHPStan can't follow
        elif f["rule"] == "arguments.count" and (m := EXTRA_ARGS_RE.search(f["message"])) and int(m[1]) > int(m[2]):
            conf = "low"  # extra arguments: PHP ignores them for userland functions
        elif f["rule"] == "property.notFound" and re.search(r"->\w+\s*=[^=]", code):
            conf = "low"  # writing a dynamic property: deprecated in PHP 8.2, still works
        leads.append(lead(t.name, f"analysis:{f['tool']}", conf, f["path"], f["line"],
                          f"{f['rule']}: {f['message'][:140]}",
                          {"tool": f["tool"], "rule": f["rule"], "message": f["message"], "code": code,
                           "lines": sorted(set(f["lines"]))},
                          key=f"{f['rule']}|{norm(code)}|{f['message']}"))
    return {"leads": leads, "source": res["source"]}
