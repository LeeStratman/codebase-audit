#!/usr/bin/env python3
"""Report-only code quality audit of one target repository.

Exports a clean tree of the target's ref (never the working copy, never a
write to the target), runs each tool against it, and writes
reports/<target>/<date>-<sha>/summary.{json,md} plus raw tool output under raw/.
With --history, a past commit goes to reports/<target>/history/<commit date>-<sha>/
instead, as a trend snapshot (see bin/trend).
Every step records ok / skipped / error, so one failing tool never sinks the
report; a skipped step says why.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import shutil
import statistics
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENV_BIN = ROOT / ".venv" / "bin"
VENDOR = ROOT / "vendor"
CA_BUNDLE = ROOT / ".venv" / "system-ca.pem"
# Local only (git-ignored): it names people. config/mailmap.example shows the format.
# Without it git uses no mailmap and one person with several addresses counts as several.
MAILMAP = ROOT / "config" / "mailmap"
# Per-person overrides shared with the contributor pipeline (git-ignored).
PEOPLE = ROOT / "data" / "people.json"
DROPPED_STATUSES = {"bot", "excluded"}
GITLEAKS_CONFIG = ROOT / "config" / "gitleaks.toml"
# PHP rule bases; php.phpcs_base / php.phpstan_base in targets.json point at your own.
PHPCS_BASE = ROOT / "config" / "php" / "phpcs-base.xml"
PHPSTAN_BASE = ROOT / "config" / "php" / "phpstan-base.neon"
# Allowlists for your own repositories (git-ignored), appended to the generic config.
GITLEAKS_LOCAL = ROOT / "config" / "gitleaks.local.toml"
ESLINT = ROOT / "tools" / "js-lint" / "node_modules" / ".bin" / "eslint"
ESLINT_CONFIG = ROOT / "tools" / "js-lint" / "eslint.config.mjs"

PHP_EXT = {".php"}
JS_EXT = {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"}
STYLE_EXT = {".css", ".scss"}
LIZARD_EXT = PHP_EXT | JS_EXT

STEPS = [
    "size", "complexity", "duplication", "smells", "comments", "phpcs", "phpstan", "phpmetrics", "architecture", "design",
    "semgrep", "logging", "secrets", "webroot", "slim", "wpauth", "dependencies", "vendored_libs", "js_lint", "typecheck", "tests", "git_health",
    "web", "a11y",
    "practices", "guidance", "modules", "mmi_review", "mmi", "subapps", "architecture_review", "narrative",
]

WINDOW_DAYS = 365
HISTORY_SKIP = {"web", "a11y", "architecture", "architecture_review", "narrative"}
# Run in history snapshots anyway for apps with an MMI description, so the MMI has a trend.
HISTORY_MMI_STEPS = {"architecture", "mmi_review"}
TICKET_RE = re.compile(r"\b[A-Z][A-Z0-9]+-\d+\b")
CONVENTIONAL_RE = re.compile(r"^[a-z]+(\([^)]*\))?!?: ")
FIX_RE = re.compile(r"\b(fix|fixes|fixed|hotfix|bug)\b", re.I)
REVERT_RE = re.compile(r"^revert", re.I)
# Generated or vendored files that would distort commit-size numbers.
NOISE_FILE_RE = re.compile(
    r"(^|/)(package-lock\.json|composer\.lock|yarn\.lock|pnpm-lock\.yaml)$"
    r"|(^|/)(vendor|node_modules|build|dist)/|\.min\.(js|css)$|\.map$"
)
# JS/TS tests kept beside the code they test (foo.test.ts, Bar.spec.tsx, __tests__/).
COLOCATED_TEST_RE = re.compile(r"\.(test|spec)\.(js|jsx|ts|tsx|mjs|cjs)$")


def is_colocated_test(path) -> bool:
    return bool(COLOCATED_TEST_RE.search(path.name)) or "__tests__" in path.parts


# ─── helpers ────────────────────────────────────────────────────────────────

def run(cmd, cwd=None, env=None, log=None, input_bytes=None):
    """Run a command, return (exit code, stdout, stderr). Never raises on exit code."""
    full_env = {**os.environ, **(env or {})}
    proc = subprocess.run(
        [str(c) for c in cmd], cwd=cwd, env=full_env, input=input_bytes,
        capture_output=True,
    )
    out = proc.stdout.decode("utf-8", "replace")
    err = proc.stderr.decode("utf-8", "replace")
    if log:
        log.write_text(f"$ {' '.join(map(str, cmd))}\n# exit {proc.returncode}\n\n--- stderr\n{err}\n"
                       f"--- stdout (first 4000 chars)\n{out[:4000]}\n")
    return proc.returncode, out, err


def deep_merge(base, over):
    out = dict(base)
    for k, v in over.items():
        out[k] = deep_merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def pct(part, whole):
    return round(100.0 * part / whole, 1) if whole else None


def per_kloc(count, sloc):
    return round(1000.0 * count / sloc, 2) if sloc else None


def quantile(values, q):
    if not values:
        return None
    s = sorted(values)
    return s[min(len(s) - 1, int(round(q * (len(s) - 1))))]


def step(fn):
    """Wrap a step so an exception becomes status=error instead of a crash."""
    def wrapper(ctx):
        try:
            result = fn(ctx)
            result.setdefault("status", "ok")
            return result
        except Exception as exc:  # noqa: BLE001 - report, don't crash
            return {"status": "error", "reason": f"{type(exc).__name__}: {exc}"}
    wrapper.__name__ = fn.__name__
    return wrapper


def skipped(reason):
    return {"status": "skipped", "reason": reason}


# ─── context ────────────────────────────────────────────────────────────────

class Ctx:
    def __init__(self, name, cfg, repo, ref, sha, src, out, workdir):
        self.name, self.cfg, self.repo, self.ref, self.sha = name, cfg, repo, ref, sha
        self.src, self.out, self.raw, self.work = src, out, out / "raw", workdir
        self.raw.mkdir(parents=True, exist_ok=True)
        self.exclude = set(cfg.get("exclude", []))
        # Dir names excluded from production code only, e.g. a plugin's own
        # tests/ inside a production path, which test_paths still counts.
        self.prod_exclude = self.exclude | set(cfg.get("prod_exclude", []))
        self.prod_files = self._files(cfg["paths"], self.prod_exclude)
        # Copied libraries and compiled bundles living outside vendor/ or
        # build/ (jQuery plugins in assets/js, a compiled site.css): measured,
        # they'd count as code the team wrote. Listed in the size step.
        self.third_party = [f for f in self.prod_files if looks_third_party(f)]
        third = set(self.third_party)
        self.prod_files = [f for f in self.prod_files if f not in third]
        self.test_files = self._files(cfg.get("test_paths", []), self.exclude)
        # Tests colocated with production code are tests, not production.
        colocated = {f for f in self.prod_files if is_colocated_test(f)}
        self.prod_files = [f for f in self.prod_files if f not in colocated]
        known = set(self.test_files)
        self.test_files += sorted(colocated - known)
        self.results = {}
        self.coverage = stage_coverage(repo, src, [], history=False)  # main() stages the target's own files
        self.local_app = None  # serve.LocalApp once web.serve has started the target
        self.local_error = None
        # Folders the audit itself installed into src (composer install for
        # PHPStan): not the target's own files, so no check may count them.
        self.installed = set()
        self.is_git = ref != WORKTREE
        # The day the measurements are "as of": today, or a history snapshot's
        # commit date, so time windows (commits in the last year) end there.
        self.as_of = dt.date.today()
        self.history = False

    def _files(self, paths, exclude=None):
        exclude = self.exclude if exclude is None else exclude
        files = []
        for p in paths:
            base = self.src / p
            if base.is_file():
                files.append(base)
                continue
            if not base.is_dir():
                continue
            for dirpath, dirnames, filenames in os.walk(base):
                dirnames[:] = [d for d in dirnames if d not in exclude and not d.startswith(".")]
                files.extend(Path(dirpath) / f for f in filenames)
        return sorted(files)

    def rel(self, path):
        p = Path(path)
        try:
            return str(p.resolve().relative_to(self.src.resolve()))
        except ValueError:
            return str(p)

    def of(self, files, exts):
        return [f for f in files if f.suffix in exts]

    def php_paths(self):
        """Configured prod paths that contain PHP (PHPStan rejects empty dirs)."""
        php_files = {self.rel(f) for f in self.of(self.prod_files, PHP_EXT)}
        return [p for p in self.cfg["paths"]
                if any(p in (".", "./") or f == p or f.startswith(p.rstrip("/") + "/") for f in php_files)]

    def sloc(self, kind="prod"):
        return self.results.get("size", {}).get(kind, {}).get("sloc_total", 0)


BANNER_RE = re.compile(r"/\*!|@license|\(c\) \d{4}.*(MIT|BSD|Apache)|Licensed under|jQuery v\d|Foundation for Sites", re.I)


SVG_DATA_RE = re.compile(r"""\b(d|points|viewBox)=["'{]""")


def looks_third_party(path):
    """A copied library or compiled output, judged from the file itself.

    A WordPress theme's own style.css carries a license line in its header, so a
    "Theme Name:" header always counts as the team's.
    """
    if path.suffix not in JS_EXT | STYLE_EXT or path.suffix in (".ts", ".tsx"):
        return False
    try:
        text = path.read_text(errors="replace")
    except OSError:
        return False
    all_lines = text.splitlines()
    head = "\n".join(all_lines[:15])
    if "Theme Name:" in head:
        return False
    lines = [l for l in all_lines if l.strip()]
    # A hand-written icon component can hold one very long SVG path; that's
    # data in the team's own file, not a sign of minification.
    long_code = [l for l in lines if len(l) > 1000 and not SVG_DATA_RE.search(l)]
    minified = bool(lines) and (sum(map(len, lines)) / len(lines) > 300 or bool(long_code))
    bundled = "webpackUniversalModuleDefinition" in text[:3000] or "__webpack_require__" in text[:3000]
    sass_output = path.suffix == ".css" and text.lstrip().startswith('@charset "UTF-8";')
    return (bool(BANNER_RE.search(head)) or "sourceMappingURL=" in text[-500:]
            or minified or bundled or sass_output)


# Markers a generator writes about the file itself. The capitalised ones are
# matched as written: "do not edit" or "auto-generated" in prose is not one.
GENERATED_RE = re.compile(
    r"@generated\b|\bGENERATED FILE\b|\bDO NOT EDIT\b"
    r"|(?i:\b(?:this|the) file (?:is|was|has been) (?:automatically |auto-?)?generated\b)"
    r"|(?i:\bauto-?generated (?:file|code)\b)")


def looks_generated(path):
    """A file a tool writes (a `.generated.` name, or a header saying so):
    the team's code, but its repetition is the generator's, not theirs."""
    if ".generated." in path.name:
        return True
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            head = "".join(line for _, line in zip(range(15), fh))
    except OSError:
        return False
    return bool(GENERATED_RE.search(head))


def nonblank_lines(path):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return sum(1 for line in fh if line.strip())
    except OSError:
        return 0


# ─── steps ──────────────────────────────────────────────────────────────────

@step
def s_size(ctx):
    def summarize(files):
        by_lang = Counter()
        count = Counter()
        for f in files:
            lang = ("php" if f.suffix in PHP_EXT else "js/ts" if f.suffix in JS_EXT
                    else "css/scss" if f.suffix in STYLE_EXT else None)
            if lang:
                by_lang[lang] += nonblank_lines(f)
                count[lang] += 1
        return {"sloc_total": sum(by_lang.values()), "sloc_by_language": dict(by_lang),
                "files_by_language": dict(count)}
    third = sorted(ctx.rel(f) for f in ctx.third_party)
    return {
        "note": "SLOC = non-blank lines (comments included) in .php/.js/.ts/.css/.scss files.",
        "auto_excluded_third_party": {"files": len(third),
                                      "sloc": sum(nonblank_lines(f) for f in ctx.third_party),
                                      "list": third[:40]},
        "prod": summarize(ctx.prod_files),
        "tests": summarize(ctx.test_files),
    }


def lizard_functions(ctx):
    files = ctx.of(ctx.prod_files, LIZARD_EXT)
    if not files:
        return []
    code, out, _ = run([VENV_BIN / "lizard", "--csv", *files], log=ctx.raw / "lizard.log")
    (ctx.raw / "lizard.csv").write_text(out)
    rows = []
    for r in csv.reader(io.StringIO(out)):
        if len(r) < 11:
            continue
        nloc, ccn, _tok, params, length, _loc, path, fn, _long, start, end = r[:11]
        rows.append({"nloc": int(nloc), "ccn": int(ccn), "params": int(params),
                     "length": int(length), "file": ctx.rel(path), "function": fn,
                     "line": int(start), "end": int(end)})
    return rows


@step
def s_complexity(ctx):
    rows = lizard_functions(ctx)
    if not rows:
        return skipped("no PHP/JS/TS files in configured paths")
    ctx.functions = rows
    ccn = [r["ccn"] for r in rows]
    by_lang = defaultdict(list)
    for r in rows:
        by_lang["php" if r["file"].endswith(".php") else "js/ts"].append(r["ccn"])
    worst = sorted(rows, key=lambda r: (-r["ccn"], -r["nloc"]))[:10]
    return {
        "tool": "lizard (cyclomatic complexity, per function)",
        "functions": len(rows),
        "ccn_mean": round(statistics.mean(ccn), 2),
        "ccn_median": statistics.median(ccn),
        "ccn_p90": quantile(ccn, 0.9),
        "ccn_max": max(ccn),
        "functions_ccn_gt_10": sum(c > 10 for c in ccn),
        "functions_ccn_gt_20": sum(c > 20 for c in ccn),
        "pct_ccn_gt_10": pct(sum(c > 10 for c in ccn), len(ccn)),
        "functions_nloc_gt_50": sum(r["nloc"] > 50 for r in rows),
        "functions_params_gt_5": sum(r["params"] > 5 for r in rows),
        "by_language": {k: {"functions": len(v), "ccn_mean": round(statistics.mean(v), 2),
                            "ccn_max": max(v)} for k, v in by_lang.items()},
        "worst": worst,
    }


# Lizard renames every identifier before comparing, so any two files that open
# with the same header and a class holding a static method match token for
# token. Those lines repeat by design; a block is reported only when some of it
# does work. So do registration skeletons: every REST route class registers its
# route the same way, so a hook added in one line and everything inside a
# register_rest_route( ... ) call (register_post_type, registerBlockType ...)
# is declaration, except a closure written inline, whose body is code.
# So is a settings line anywhere (`key: value,` in an object literal): a list of
# DataViews fields or table columns repeats the same keys entry after entry, and
# lizard, ignoring names and strings, matches one entry against the next. A line
# whose value is a function (`getValue: ( { item } ) => item.status,`) is code.
# Settings copied word for word are code again: the same fetch options or lookup
# table pasted into several places is what extraction removes.
HEADER_LINE_RE = re.compile(r"^(use |import |namespace |declare\(|\*|/\*|//|\}|\{|if \( ! defined|exit;|\);?$|export \{)")
DECLARATION_LINE_RE = re.compile(
    r"^((abstract|final|readonly) )*(class|interface|trait|enum) \w+.*[{;]?$"
    r"|^((public|protected|private|static|abstract|final) )*function \w*\s*\(.*[{;]$"
    r"|^((public|protected|private|final) )*const \w+ = [^;(]*;$"
    r"|^export (default )?(abstract )?(class|interface|type|enum) \w+.*[{=;]?$")
HOOK_LINE_RE = re.compile(r"^(add_action|add_filter|remove_action|remove_filter|add_shortcode)\s*\(.*\);$")
REGISTRATION_CALL_RE = re.compile(
    r"\b(?:register_rest_route|register_post_type|register_taxonomy|register_meta|register_post_meta|register_term_meta"
    r"|register_setting|register_block_type|register_post_status|registerBlockType|registerBlockVariation"
    r"|registerFormatType|registerPlugin)\s*\(")
INLINE_CODE_RE = re.compile(r"\bfunction\b|\bfn\s*\(|=>\s*\{|;\s*$")
SETTING_LINE_RE = re.compile(r"""^(?:[\w$]+|'[^']*'|"[^"]*"|\[[^\]]+\])\s*:\s*\S.*?,?$""")
MIN_SUBSTANTIVE_LINES = 3


def is_setting(line):
    """`key: value,` with no function in the value."""
    l = line.strip()
    return bool(SETTING_LINE_RE.match(l)) and "=>" not in l and not INLINE_CODE_RE.search(l)


def does_work(line, declared=False):
    """A non-blank line that is no header, declaration or hook registration. Inside a
    registration call (`declared`) only a closure's lines count."""
    l = line.strip()
    if not l or HEADER_LINE_RE.match(l) or DECLARATION_LINE_RE.match(l) or HOOK_LINE_RE.match(l) or is_setting(l):
        return False
    return not declared or bool(INLINE_CODE_RE.search(l))


def substantive_lines(lines, declared=frozenset()):
    """How many lines do work; `declared` holds indexes of lines inside a registration call."""
    return sum(1 for i, l in enumerate(lines) if does_work(l, i in declared))


def registration_lines(lines):
    """Indexes of the lines from a registration call's opening to its closing parenthesis."""
    inside, i = set(), 0
    while i < len(lines):
        m = REGISTRATION_CALL_RE.search(lines[i])
        if not m:
            i += 1
            continue
        depth, j, col = 0, i, m.end() - 1
        while j < len(lines):
            for ch in lines[j][col:]:
                depth += (ch == "(") - (ch == ")")
                if depth == 0:
                    break
            inside.add(j)
            if depth == 0:
                break
            j, col = j + 1, 0
        i = j + 1
    return inside


def enclosing_function(functions, loc):
    """The innermost function (lizard's rows, with line and end) that holds a copy's first line; None outside any."""
    around = [f for f in functions if f["file"] == loc["file"] and f.get("end") and f["line"] <= loc["start"] <= f["end"]]
    return min(around, key=lambda f: f["end"] - f["line"])["function"] if around else None


def boilerplate(src, block):
    """True when the block's first copy holds too little code that does work to
    be worth extracting. An unreadable copy counts as boilerplate: a finding
    nobody can open is no help."""
    copies = []
    for loc in block:
        try:
            whole = (src / loc["file"]).read_text(errors="replace").splitlines()
        except OSError:
            if not copies:
                return True
            continue
        first = loc["start"] - 1
        copies.append((whole[first:loc["end"]], {i - first for i in registration_lines(whole)}))
    return substantive_count(copies) < MIN_SUBSTANTIVE_LINES


def substantive_count(copies):
    """Lines doing work in the first of `copies` ((lines, declared) pairs), its
    settings lines included when most of them appear word for word in every other copy."""
    lines, declared = copies[0]
    work = substantive_lines(lines, declared)
    settings = [l.strip() for i, l in enumerate(lines) if i not in declared and is_setting(l)]
    others = [{l.strip() for l in c[0]} for c in copies[1:]]
    if settings and others and 2 * sum(all(s in o for o in others) for s in settings) > len(settings):
        work += len(settings)
    return work


@step
def s_duplication(ctx):
    # Generated files repeat whatever the generator emits; counting them grades
    # the generator. They stay in every other measure.
    candidates = ctx.of(ctx.prod_files, LIZARD_EXT)
    generated = [f for f in candidates if looks_generated(f)]
    skip = set(generated)
    files = [f for f in candidates if f not in skip]
    if not files:
        return skipped("no PHP/JS/TS files")
    _, out, _ = run([VENV_BIN / "lizard", "-Eduplicate", *files], log=ctx.raw / "duplication.log")
    (ctx.raw / "duplication.txt").write_text(out)
    rate = re.search(r"Total duplicate rate:\s*([\d.]+)%", out)
    blocks, current = [], None
    for line in out.splitlines():
        if line.startswith("Duplicate block:"):
            current = []
            blocks.append(current)
        elif current is not None and re.match(r"^\S.*:\d+ ~ \d+$", line):
            path, span = line.rsplit(":", 1)
            a, b = (int(x) for x in span.split("~"))
            current.append({"file": ctx.rel(path), "start": a, "end": b})
        elif line.startswith("^^^"):
            current = None

    # Lizard reports overlapping windows of the same clone as separate blocks.
    seen, substantive = set(), []
    for b in blocks:
        key = tuple((loc["file"], loc["start"]) for loc in b)
        if b and key not in seen and not boilerplate(ctx.src, b):
            seen.add(key)
            substantive.append(b)
    substantive.sort(key=lambda b: -(len(b) * (b[0]["end"] - b[0]["start"] + 1)))
    # The share of code lines inside a reported block, every copy counted: what a gate should use.
    (ctx.raw / "duplication-substantive.json").write_text(json.dumps(substantive))
    # Each copy shown by the function it sits in, from the complexity step's rows when it ran first.
    functions = getattr(ctx, "functions", None) or []
    for b in substantive[:8]:
        for loc in b[:4]:
            name = enclosing_function(functions, loc)
            if name:
                loc["function"] = name
    copied = defaultdict(set)
    for b in substantive:
        for loc in b:
            copied[loc["file"]].update(range(loc["start"], loc["end"] + 1))
    copied_lines = 0
    for rel, numbers in copied.items():
        try:
            text = (ctx.src / rel).read_text(errors="replace").splitlines()
        except OSError:
            continue
        copied_lines += sum(1 for n in numbers if n <= len(text) and text[n - 1].strip())
    code_lines = sum(nonblank_lines(f) for f in files)
    return {
        "tool": "lizard -Eduplicate (token-based clone detection)",
        "duplicate_rate_pct": float(rate.group(1)) if rate else None,
        "blocks": len(blocks),
        "blocks_excluding_imports_and_headers": len(substantive),
        "substantive_duplicate_pct": round(100 * copied_lines / code_lines, 2) if code_lines else None,
        "largest": [{"lines": b[0]["end"] - b[0]["start"] + 1, "copies": len(b), "locations": b[:4]}
                    for b in substantive[:8]],
        "generated_files_skipped": sorted(ctx.rel(f) for f in generated),
        "note": "substantive_duplicate_pct is the share of code lines in a block that does work (every copy "
                "counted), and is the graded figure; duplicate_rate_pct is lizard's own, which includes imports, "
                "file headers and registration skeletons (add_action, register_rest_route and their option arrays). "
                "Generated files (a .generated. name or a generated-file header) are left out.",
    }


PHPCS_CATEGORIES = [
    # error_log, print_r, var_dump …: debug calls left in, which can leak data to a log or the page.
    ("debug-logging", ("WordPress.PHP.DevelopmentFunctions",)),
    ("security", ("WordPress.Security.", "WordPress.DB.PreparedSQL", "WordPress.DB.RestrictedFunctions",
                  "WordPress.PHP.RestrictedPHPFunctions", "WordPress.PHP.DiscouragedPHPFunctions.obfuscation",
                  "WordPress.WP.AlternativeFunctions")),
    ("php-compat", ("PHPCompatibility.",)),
    ("db-performance", ("WordPress.DB.DirectDatabaseQuery", "WordPress.DB.SlowDBQuery",
                        "WordPress.WP.PostsPerPage")),
    ("docs", (".Commenting.",)),
    ("naming", ("NamingConventions", "WordPress.Files.FileName")),
    ("i18n", ("WordPress.WP.I18n",)),
]


@step
def s_smells(ctx):
    """Fowler and Beck's code smells (lib/smells.py) from lizard's functions and the git history."""
    import smells  # local module
    files = ctx.of(ctx.prod_files, LIZARD_EXT)
    if not files:
        return skipped("no PHP/JS/TS files in configured paths")
    # The complexity step's lizard output, when it ran on this export; else run it.
    cached = ctx.raw / "lizard.csv"
    out = cached.read_text() if cached.exists() and getattr(ctx, "functions", None) else None
    if out is None:
        _, out, _ = run([VENV_BIN / "lizard", "--csv", *files], log=ctx.raw / "smells-lizard.log")
    rows = []
    for r in csv.reader(io.StringIO(out)):
        if len(r) < 11:
            continue
        rows.append({"nloc": int(r[0]), "file": ctx.rel(r[6]), "function": r[7], "long_name": r[8],
                     "line": int(r[9]), "end": int(r[10]), "destructured": smells.destructured(Path(r[6]), int(r[9]))})
    commits = []
    if ctx.is_git:
        prod = {ctx.rel(f) for f in files}
        since = (ctx.as_of - dt.timedelta(days=WINDOW_DAYS)).isoformat()
        log = git(ctx, "log", ctx.sha, "--no-merges", f"--since={since}", f"--until={ctx.as_of.isoformat()}T23:59:59",
                  "--name-only", "--format=format:@@")
        commits = [[f for f in c.split("\n") if f in prod] for c in log.split("@@")[1:]]
    conf_path = ROOT / "config" / "smells.json"
    conf = json.loads(conf_path.read_text()) if conf_path.exists() else {}
    callbacks = set()
    for f in files:
        try:
            callbacks |= smells.hook_callbacks(Path(f).read_text(errors="replace"), ctx.rel(f))
        except OSError:
            pass
    res = smells.analyze(rows, sum(nonblank_lines(f) for f in files), commits,
                         duplicated_blocks=(ctx.results.get("duplication") or {}).get("blocks"),
                         ignore_param_sets=conf.get("ignore_param_sets", []),
                         hub_share=conf.get("hub_share", smells.HUB_SHARE),
                         hook_callbacks=callbacks,
                         accepted_clumps=conf.get("accepted_data_clumps", {}).get(ctx.name, []))
    if not ctx.is_git:
        res["not_measured"]["change_coupling"] = "not a git repository: no history"
    return res


COMMENTS_TOP = 25


def date_markers(ctx, markers):
    """When each marker line was last written, as of ctx.sha: {(file, line): date or None}.

    One blame per file, of the marker lines only. A file git can't trace
    leaves its markers undated rather than failing the step.
    """
    by_file = defaultdict(list)
    for m in markers:
        by_file[m["file"]].append(m["line"])
    dates = {}
    for path, lines in by_file.items():
        ranges = [arg for n in sorted(set(lines)) for arg in ("-L", f"{n},{n}")]
        try:
            out = git(ctx, "blame", "-w", "-C", "--line-porcelain", *ranges, ctx.sha, "--", path)
        except RuntimeError:
            continue
        final = None
        for row in out.splitlines():
            head = re.match(r"^[0-9a-f]{40} \d+ (\d+)", row)
            if head:
                final = int(head.group(1))
            elif row.startswith("author-time ") and final is not None:
                dates[(path, final)] = dt.datetime.fromtimestamp(int(row.split()[1]), dt.timezone.utc).date()
    return {(m["file"], m["line"]): dates.get((m["file"], m["line"])) for m in markers}


@step
def s_comments(ctx):
    """Commented-out code, TODO/FIXME/HACK markers and their age, and doc comments that don't match
    their function (lib/comments.py). Reported for context; not graded."""
    import comments  # local module
    files = ctx.of(ctx.prod_files, LIZARD_EXT)
    if not files:
        return skipped("no PHP/JS/TS files in configured paths")
    found = {"commented_out": [], "markers": [], "doc_mismatches": []}
    code_lines = 0
    for f in files:
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        code_lines += sum(1 for line in text.splitlines() if line.strip())
        for kind, items in comments.scan(ctx.rel(f), text).items():
            found[kind] += items

    markers = found["markers"]
    if ctx.is_git:
        dates = date_markers(ctx, markers) if markers else {}
        for m in markers:
            d = dates.get((m["file"], m["line"]))
            m["date"] = d.isoformat() if d else None
            m["age_days"] = max(0, (ctx.as_of - d).days) if d else None
        ages = sorted(m["age_days"] for m in markers if m["age_days"] is not None)
        dated = [m for m in markers if m["age_days"] is not None]
        oldest = max(dated, key=lambda m: m["age_days"]) if dated else None
        marker_ages = {
            "median_days": round(statistics.median(ages)) if ages else None,
            "oldest": {k: v for k, v in oldest.items() if k != "text"} if oldest else None,
            "under_1_year": sum(a < 365 for a in ages),
            "years_1_to_3": sum(365 <= a < 3 * 365 for a in ages),
            "over_3_years": sum(a >= 3 * 365 for a in ages),
            "unknown": len(markers) - len(ages),
        }
    else:
        for m in markers:
            m["date"] = m["age_days"] = None
        marker_ages = skipped("not a git repository: no history to date markers from")
    # Full findings, with the commented-out code and the notes' wording, stay in
    # the gitignored raw/; the summary keeps file:line references only.
    (ctx.raw / "comments.json").write_text(json.dumps(found, indent=1))

    blocks = found["commented_out"]
    co_lines = sum(b["lines"] for b in blocks)
    mismatches = found["doc_mismatches"]
    by_age = sorted(markers, key=lambda m: (m["age_days"] is None, -(m["age_days"] or 0)))
    return {
        "tool": "lib/comments.py heuristics over PHP and JS/TS comments; git blame for marker dates. Not graded",
        "files": len(files),
        "code_lines": code_lines,
        "commented_out": {"blocks": len(blocks), "lines": co_lines, "per_kloc": per_kloc(co_lines, code_lines)},
        "doc_mismatches": {"functions": len(mismatches), "per_kloc": per_kloc(len(mismatches), code_lines)},
        "markers": {"total": len(markers), "by_kind": {k: sum(m["kind"] == k for m in markers) for k in ("TODO", "FIXME", "HACK")}},
        "marker_ages": marker_ages,
        "top": {
            "commented_out": [{k: v for k, v in b.items() if k != "preview"}
                              for b in sorted(blocks, key=lambda b: -b["lines"])[:COMMENTS_TOP]],
            "markers": [{k: v for k, v in m.items() if k != "text"} for m in by_age[:COMMENTS_TOP]],
            "doc_mismatches": mismatches[:COMMENTS_TOP],
        },
    }


def phpcs_category(source, fixable):
    for cat, needles in PHPCS_CATEGORIES:
        if any(n in source for n in needles):
            return cat
    return "formatting" if fixable else "other"


def php_settings(ctx):
    return ctx.cfg.get("php", {})


def php_base(cfg, key, default):
    """A PHP rule base from the target's php settings (~ and paths relative to this folder allowed), else the default."""
    own = cfg.get(key)
    return (ROOT / Path(own).expanduser()).resolve() if own else default


def base_label(path):
    """How a rule base is named in reports: relative to this folder when it's here, else with ~."""
    path = Path(path)
    if path.is_relative_to(ROOT):
        return str(path.relative_to(ROOT))
    home = Path.home()
    return f"~/{path.relative_to(home)}" if path.is_relative_to(home) else str(path)


def write_phpcs_ruleset(cfg, ruleset):
    """The PHPCS ruleset the audit applies to a target (cfg = its php settings)."""
    props = ""
    if cfg.get("prefixes"):
        els = "".join(f'<element value="{p}"/>' for p in cfg["prefixes"])
        props += ('<rule ref="WordPress.NamingConventions.PrefixAllGlobals"><properties>'
                  f'<property name="prefixes" type="array">{els}</property></properties></rule>\n')
    if cfg.get("text_domain"):
        domains = cfg["text_domain"] if isinstance(cfg["text_domain"], list) else [cfg["text_domain"]]
        els = "".join(f'<element value="{d}"/>' for d in domains)
        props += ('<rule ref="WordPress.WP.I18n"><properties><property name="text_domain" type="array">'
                  f'{els}</property></properties></rule>\n')
    if cfg.get("standard", "wordpress") == "psr12":
        # Plain PHP libraries: WordPress naming and i18n rules don't apply, so
        # hold them to PSR-12 plus the base's compatibility and strict-types rules.
        base = ('<arg name="extensions" value="php"/>\n<rule ref="PSR12"/>\n'
                '<rule ref="PHPCompatibility"/>\n<rule ref="Generic.PHP.RequireStrictTypes"/>\n')
        props = ""
    else:
        base = f'<rule ref="{php_base(cfg, "phpcs_base", PHPCS_BASE)}"/>\n'
    ruleset.write_text(
        '<?xml version="1.0"?>\n<ruleset name="codebase-audit">\n'
        f"{base}"
        f'<config name="testVersion" value="{cfg.get("test_version", "8.3-")}"/>\n'
        f"{props}</ruleset>\n"
    )
    return ruleset


@step
def s_phpcs(ctx):
    php = ctx.of(ctx.prod_files, PHP_EXT)
    if not php:
        return skipped("no PHP files")
    cfg = php_settings(ctx)
    ruleset = write_phpcs_ruleset(cfg, ctx.work / "phpcs.xml")
    report = ctx.raw / "phpcs.json"
    run([VENDOR / "bin" / "phpcs", f"--standard={ruleset}", "-q", "--no-colors",
         f"--basepath={ctx.src}", f"--report-json={report}", *php],
        log=ctx.raw / "phpcs.log")
    data = json.loads(report.read_text())
    by_cat = defaultdict(lambda: {"errors": 0, "warnings": 0})
    by_sniff = Counter()
    fixable = 0
    files_with_errors = 0
    escapers = project_escapers(ctx)
    via_escapers = 0
    for path, f in data["files"].items():
        if f["errors"]:
            files_with_errors += 1
        for m in f["messages"]:
            if escapers and m["source"].startswith("WordPress.Security.EscapeOutput"):
                found = re.search(r"found '([\w\\:]+)\s*\(?", m.get("message", ""))
                via_escapers += bool(found and re.split(r"[\\:]+", found.group(1))[-1].lower() in escapers)
            cat = phpcs_category(m["source"], m.get("fixable"))
            by_cat[cat]["errors" if m["type"] == "ERROR" else "warnings"] += 1
            by_sniff[(m["source"], m["type"])] += 1
            fixable += bool(m.get("fixable"))
    errors, warnings = data["totals"]["errors"], data["totals"]["warnings"]
    sloc = ctx.results["size"]["prod"]["sloc_by_language"].get("php", 0)
    return {
        "tool": ("PHPCS PSR-12 + PHPCompatibility + strict types (plain PHP library)"
                 if cfg.get("standard") == "psr12" else
                 f"PHPCS with {base_label(php_base(cfg, 'phpcs_base', PHPCS_BASE))} (+ per-project prefixes/text domain/testVersion)"),
        "files": len(php),
        # The PSR-12 ruleset has no escaping, nonce or sanitising sniffs, so a
        # zero security count there means "not checked", not "clean".
        "security_sniffs": cfg.get("standard", "wordpress") != "psr12",
        "errors": errors,
        "warnings": warnings,
        "errors_per_kloc": per_kloc(errors, sloc),
        # Formatting is auto-fixable and depends on which style a repo follows,
        # so this is the figure to compare across repos.
        "non_formatting_errors": errors - by_cat.get("formatting", {}).get("errors", 0),
        "non_formatting_errors_per_kloc": per_kloc(errors - by_cat.get("formatting", {}).get("errors", 0), sloc),
        "warnings_per_kloc": per_kloc(warnings, sloc),
        "auto_fixable": fixable,
        "files_with_errors": files_with_errors,
        "by_category": dict(by_cat),
        "top_sniffs": [{"sniff": s, "type": t, "count": c} for (s, t), c in by_sniff.most_common(12)],
        # The project's own escaping and sanitising functions (its phpcs.xml), which the shared ruleset
        # doesn't know: output through one of them is flagged here but is escaped.
        "project_escapers": sorted(escapers),
        "security_via_project_escapers": via_escapers,
    }


PROJECT_PHPCS = ("phpcs.xml", ".phpcs.xml", "phpcs.xml.dist", ".phpcs.xml.dist")
ESCAPER_PROPS = ("customEscapingFunctions", "customAutoEscapedFunctions", "customSanitizingFunctions",
                 "customUnslashingSanitizingFunctions")


def project_escapers(ctx):
    """Escaping and sanitising functions the target declares in its own PHPCS config, lower-cased."""
    import xml.etree.ElementTree as ET
    names = set()
    for name in PROJECT_PHPCS:
        path = ctx.src / name
        if not path.is_file():
            continue
        try:
            root = ET.parse(path).getroot()
        except (ET.ParseError, OSError):
            continue
        for prop in root.iter("property"):
            if prop.get("name") not in ESCAPER_PROPS:
                continue
            names.update(e.get("value", "") for e in prop.iter("element"))
            names.update((prop.get("value") or "").split(","))
    return {n.strip().lower() for n in names if n.strip()}


def php_version_id(test_version):
    m = re.match(r"(\d+)\.(\d+)", test_version or "8.3")
    return int(m.group(1)) * 10000 + int(m.group(2)) * 100


@step
def s_phpstan(ctx):
    paths = ctx.php_paths()
    if not paths:
        return skipped("no PHP files")
    cfg = php_settings(ctx)
    levels = cfg.get("phpstan_levels", [6])
    if cfg.get("composer_install") and (ctx.src / "composer.json").exists() and not (ctx.src / "vendor").is_dir():
        # Third-party classes for PHPStan to resolve. No scripts or plugins run;
        # vendor/ is scanned for symbols, never analysed or executed.
        run(["composer", "install", "--no-scripts", "--no-plugins", "--no-interaction", "--no-progress",
             "--ignore-platform-reqs", "--no-dev"], cwd=ctx.src, log=ctx.raw / "composer-install.log")
        ctx.installed.add(ctx.src / "vendor")

    def neon_list(items):
        return "".join(f"\n        - {json.dumps(str(i))}" for i in items) or " []"

    excludes = [f"*/{d}/*" for d in sorted(ctx.prod_exclude)]
    # Symbols the code calls but doesn't define: plugin APIs every WordPress
    # site here leans on (ACF, Gravity Forms, WP-CLI), and any related repo a
    # target names (a child theme's parent, a plugin it calls into). Scanned
    # for definitions only, never analysed.
    # Only files that exist (here and for bootstrapFiles below): an older commit
    # (a trend snapshot) may predate a configured stub or bootstrap.
    scan_files = [ctx.src / p for p in cfg.get("phpstan_scan_files", []) if (ctx.src / p).exists()]
    if cfg.get("standard", "wordpress") == "wordpress":
        scan_files += [VENDOR / "php-stubs" / f for f in WP_PLUGIN_STUBS]
    scan_dirs = [ctx.src / "vendor"] if (ctx.src / "vendor").is_dir() else []
    scan_dirs += [(ROOT / workspace_root() / r).resolve() for r in cfg.get("phpstan_scan_repos", [])]
    # Analyse as the PHP that runs it; test_version is the floor PHPCompatibility
    # checks, and a floor below the syntax the code uses would fail to parse.
    phpstan_php = cfg.get("phpstan_php_version") or cfg.get("test_version")
    neon = ctx.work / "phpstan.neon"
    neon.write_text(
        "includes:\n"
        f"    - {php_base(cfg, 'phpstan_base', PHPSTAN_BASE)}\n"
        "parameters:\n"
        f"    phpVersion: {php_version_id(phpstan_php)}\n"
        f"    tmpDir: {ctx.work / 'phpstan-tmp'}\n"
        f"    paths:{neon_list(ctx.src / p for p in paths)}\n"
        f"    excludePaths:\n        analyse:{neon_list(excludes)}\n"
        f"    scanDirectories:{neon_list(scan_dirs)}\n"
        f"    bootstrapFiles:{neon_list(ctx.src / p for p in cfg.get('phpstan_bootstrap', []) if (ctx.src / p).exists())}\n"
        f"    scanFiles:{neon_list(scan_files)}\n"
    )
    sloc = ctx.results["size"]["prod"]["sloc_by_language"].get("php", 0)
    by_level = {}
    detail = None
    for level in levels:
        out_file = ctx.raw / f"phpstan-level{level}.json"
        _, out, _ = run([VENDOR / "bin" / "phpstan", "analyse", "-c", neon, f"--level={level}",
                         "--error-format=json", "--no-progress", "--memory-limit=2G"],
                        log=ctx.raw / f"phpstan-level{level}.log")
        out_file.write_text(out)
        data = json.loads(out[out.index("{"):])
        n = data["totals"]["file_errors"]
        unresolved = sum(1 for f in data["files"].values() for m in f["messages"]
                         if m.get("identifier") in UNRESOLVED_IDS)
        by_level[str(level)] = {"errors": n, "per_kloc": per_kloc(n, sloc),
                                "unresolved_symbols": unresolved,
                                "errors_excl_unresolved": n - unresolved,
                                "per_kloc_excl_unresolved": per_kloc(n - unresolved, sloc),
                                "general_errors": data["totals"]["errors"]}
        if detail is None:
            ids, by_file = Counter(), Counter()
            for path, f in data["files"].items():
                by_file[ctx.rel(path)] = f["errors"]
                for m in f["messages"]:
                    ids[m.get("identifier", "unknown")] += 1
            detail = {"level": level,
                      "top_identifiers": [{"identifier": i, "count": c} for i, c in ids.most_common(10)],
                      "top_files": [{"file": f, "errors": c} for f, c in by_file.most_common(8)],
                      "general_errors": data.get("errors", [])[:5]}
    clean = [int(l) for l, v in by_level.items() if v["errors"] == 0 and v["general_errors"] == 0]
    return {
        "tool": f"PHPStan with {base_label(php_base(cfg, 'phpstan_base', PHPSTAN_BASE))} (WordPress extension)",
        "paths": paths,
        "by_level": by_level,
        "highest_clean_level_checked": max(clean) if clean else None,
        "php_version_analysed": phpstan_php,
        "note": ("Errors about a class, function or constant PHPStan can't find usually point at a dependency or "
                 "generated file the audit can't see, not a defect, so the error counts and the grade leave them out."),
        "baseline_level_detail": detail,
    }


PHP_NAMESPACE_RE = re.compile(r"^\s*namespace\s+([\w\\]+)\s*[;{]", re.M)
PHP_TYPE_RE = re.compile(r"^\s*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)", re.M)


ISSUE_LOCATIONS_MAX = 12


def issue_locations(issue):
    """Where a viewer finding's code is (schema 5+): file, first and last line, what it is, and for a link the
    file it reaches. Capped: a cycle through a large group of files can have dozens of links."""
    return [{"file": loc["path"], "line": loc["startLine"], "end": loc["endLine"], "label": loc["label"],
             **({"to": loc["to"]} if loc.get("to") else {})} for loc in issue["locations"][:ISSUE_LOCATIONS_MAX]]


def class_end(functions, file, name):
    """The last line of a class's methods (lizard's rows, "Class::method" with line and end): where the
    class body ends, as far as code goes. None when no method of it was found in that file."""
    short = name.rsplit("\\", 1)[-1]
    ends = [f["end"] for f in functions if f["file"] == file and f.get("end") and f["function"].startswith(short + "::")]
    return max(ends) if ends else None


def php_type_files(ctx, files):
    """{fully qualified name: (file, line)} of every class, interface, trait and
    enum declared in `files`. phpmetrics names a class but not its file. A file
    with several namespace blocks gives each type the namespace declared above it."""
    found = {}
    for f in files:
        try:
            text = f.read_text(errors="replace")
        except OSError:
            continue
        namespaces = [(m.start(), m.group(1)) for m in PHP_NAMESPACE_RE.finditer(text)]
        for m in PHP_TYPE_RE.finditer(text):
            ns = next((n for at, n in reversed(namespaces) if at < m.start()), "")
            name = f"{ns}\\{m.group(1)}" if ns else m.group(1)
            found.setdefault(name, (ctx.rel(f), text.count("\n", 0, m.start(1)) + 1))
    return found


COHESION_SCANNER = ROOT / "lib" / "cohesion_scan.php"


def class_cohesion(ctx, files):
    """{class: {lcom, methods, static_methods, groups, markup_lines}} from lib/cohesion_scan.php, which counts
    method groups the way phpmetrics does but also through self::/static:: calls and callbacks. {} without php."""
    if not files or not shutil.which("php"):
        return {}
    code, out, err = run(["php", "-d", "error_reporting=0", "-d", "memory_limit=1G", COHESION_SCANNER, *files],
                         cwd=ctx.src, log=ctx.raw / "cohesion.log")
    try:
        return json.loads(out).get("classes") or {}
    except json.JSONDecodeError:
        return {}


@step
def s_phpmetrics(ctx):
    paths = ctx.php_paths()
    if not paths:
        return skipped("no PHP files")
    exclude = ",".join(sorted(ctx.prod_exclude | {"tests", "test"}))
    # One run per path: given several, phpmetrics can silently report nothing
    # for all of them when one (e.g. a dir of block render.php templates) has
    # no classes.
    classes = []
    for i, p in enumerate(paths):
        report = ctx.raw / f"phpmetrics-{i}.json"
        run([VENDOR / "bin" / "phpmetrics", f"--report-json={report}", f"--exclude={exclude}", ctx.src / p],
            log=ctx.raw / f"phpmetrics-{i}.log")
        data = json.loads(report.read_text()) if report.exists() else {}
        classes += [v for v in data.values() if isinstance(v, dict) and v.get("_type") == "Hal\\Metric\\ClassMetric"]
    if not classes:
        return skipped("phpmetrics found no classes (procedural code); see complexity step")
    where = php_type_files(ctx, ctx.of(ctx.prod_files, PHP_EXT))
    # phpmetrics' LCOM sees only $this-> uses, so a static class reads as one group per method: recount.
    cohesion = class_cohesion(ctx, sorted({str(ctx.src / where[c["name"]][0]) for c in classes if c["name"] in where}))

    def lcom(c):
        return cohesion[c["name"]]["lcom"] if c["name"] in cohesion else c.get("lcom")

    mi = [c["mi"] for c in classes if c.get("mi") is not None]
    eff = [c.get("efferentCoupling") or 0 for c in classes]
    lowest = sorted(classes, key=lambda c: c.get("mi") or 0)[:8]
    functions = getattr(ctx, "functions", None) or []

    def located(c):
        file, line = where.get(c["name"]) or (None, None)
        end = class_end(functions, file, c["name"]) if file else None
        return {"file": file, "line": line, **({"end": end} if end and line and end > line else {})}

    def figures(c):
        mine = cohesion.get(c["name"]) or {}
        return {"mi": round(c["mi"], 1), "wmc": c.get("wmc"), "loc": c.get("loc"), "lloc": c.get("lloc"),
                "cloc": c.get("cloc"), "methods": c.get("nbMethods"), "ccn_method_max": c.get("ccnMethodMax"),
                "efferent": c.get("efferentCoupling"),
                # Groups of methods sharing no field or call: 1 is one job, 2+ is several.
                "lcom": lcom(c), "lcom_source": "scan" if mine else "phpmetrics",
                **({"lcom_phpmetrics": c.get("lcom"), "lcom_groups": mine.get("groups"),
                    "static_methods": mine.get("static_methods"), "markup_lines": mine.get("markup_lines")} if mine else {})}

    return {
        "tool": "phpmetrics (maintainability index, coupling; classes only); method groups recounted by "
                "lib/cohesion_scan.php to follow self::/static:: calls",
        "classes": len(classes),
        "mi_mean": round(statistics.mean(mi), 1) if mi else None,
        "mi_min": round(min(mi), 1) if mi else None,
        "classes_mi_lt_65": sum(m < 65 for m in mi),
        "classes_mi_65_85": sum(65 <= m < 85 for m in mi),
        "classes_mi_ge_85": sum(m >= 85 for m in mi),
        "wmc_mean": round(statistics.mean(c.get("wmc") or 0 for c in classes), 1),
        "wmc_max": max(c.get("wmc") or 0 for c in classes),
        "efferent_coupling_mean": round(statistics.mean(eff), 1),
        "efferent_coupling_max": max(eff),
        "lcom_mean": round(statistics.mean(lcom(c) or 0 for c in classes), 2),
        "lcom_recounted": sum(c["name"] in cohesion for c in classes),
        "lowest_mi": [{"class": c["name"], **located(c), **figures(c)} for c in lowest],
        "note": "MI < 65 is phpmetrics' 'hard to maintain' band; 65-85 moderate; >= 85 good.",
    }


WP_PLUGIN_STUBS = ["acf-pro-stubs/acf-pro-stubs.php", "gravity-forms-stubs/gravity-forms-stubs.php",
                   "wp-cli-stubs/wp-cli-stubs.php", "wp-cli-stubs/wp-cli-commands-stubs.php"]
UNRESOLVED_IDS = {"class.notFound", "function.notFound", "constant.notFound", "interface.notFound",
                  "trait.notFound", "class.noParent"}


# ─── architecture (application-viewer) ──────────────────────────────────────

APPLICATION_VIEWER = Path(os.environ.get("APPLICATION_VIEWER", ROOT / "tools" / "application-viewer"))
VIEWER_CLI = APPLICATION_VIEWER / "dist" / "cli" / "main.js"
VIEWER_CONFIGS = ROOT / "config" / "architecture"
VIEWER_CONFIG_NAME = "application-viewer.config.json"
VIEWER_REPORT_NAME = "application-viewer-report.html"
VIEWER_EXTS = "{php,js,jsx,ts,tsx,mjs,cjs}"
# One bar for every repo (the viewer's own defaults, written out so a viewer
# upgrade can't move them silently). A target's config can't change them.
VIEWER_THRESHOLDS = {"cyclomaticComplexity": 10, "functionLines": 60, "classLines": 500, "fanOut": 20, "crap": 30}
# Most actionable first; complexity is lizard's job in this audit, so last.
VIEWER_KIND_ORDER = ["cycle", "boundary-violation", "unmatched-endpoint", "dead-code", "test-only", "change-risk", "complexity-hotspot"]
# Class-level coupling, written out like the thresholds; the first two match the change-coupling smell.
VIEWER_COUPLING = {"minTogether": 4, "minShare": 0.75, "stableMaxShare": 0.25, "stableMinChanges": 4}
VIEWER_HISTORY_NAME = "application-viewer-history.json"
TOP_COUPLING = 15


def node_major():
    try:
        _, out, _ = run(["node", "--version"])
        return int(out.strip().lstrip("v").split(".")[0])
    except (OSError, ValueError):
        return None


def viewer_config(ctx):
    """The viewer config for this target and where it came from.

    The project's shape (modules, entry points, composition root, layer rules,
    containers) comes from config/architecture/<target>.json, like php.prefixes
    does for PHPCS. The files measured are targets.json's paths unless that
    config sets its own `include`. Either way the audit sets output, thresholds
    and coverage, and drops the same excluded dirs and third-party files the
    other steps leave out.
    """
    own = VIEWER_CONFIGS / f"{ctx.name}.json"
    excludes = [f"**/{d}/**" for d in sorted(ctx.prod_exclude)] + sorted(ctx.rel(f) for f in ctx.third_party)
    include = []
    for p in ctx.cfg["paths"]:
        p = p.rstrip("/")
        if p in ("", "."):
            include.append(f"**/*.{VIEWER_EXTS}")
        elif (ctx.src / p).is_file():
            include.append(p)
        else:
            include.append(f"{p}/**/*.{VIEWER_EXTS}")
    if own.exists():
        cfg = json.loads(own.read_text())
        cfg.pop("subapps", None)  # the audit's own (lib/subapps.py), not a viewer setting
        cfg.setdefault("include", include)
        source = str(own.relative_to(ROOT))
    else:
        cfg = {"include": include}
        source = "targets.json paths (no config/architecture file: module grouping and dead code are untuned)"
    cfg["exclude"] = list(dict.fromkeys([*cfg.get("exclude", []), *excludes]))
    cfg.update(output=VIEWER_REPORT_NAME, thresholds=VIEWER_THRESHOLDS, coverage=ctx.coverage["copied"],
               coupling=VIEWER_COUPLING)
    return cfg, source


def stage_coverage(repo, src, configured, history):
    """Copy the target's coverage files (targets.json `coverage`, paths relative to its repo) from the live repo into
    the audit's export, where the viewer reads them. They are usually git-ignored, so the export doesn't have them.

    A history snapshot audits a past commit, which today's coverage doesn't describe: nothing is copied. A path that
    leaves the repo, or isn't a file there, is missing, never read. Returns {configured, copied, missing, history}."""
    staged = {"configured": list(configured), "copied": [], "missing": [], "history": bool(history)}
    if history:
        return staged
    root = Path(repo).resolve()
    for rel in configured:
        live = (root / rel).resolve()
        if not live.is_relative_to(root) or not live.is_file():
            staged["missing"].append(rel)
            continue
        dest = Path(src) / live.relative_to(root)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(live, dest)
        staged["copied"].append(str(live.relative_to(root)))
    return staged


def set_commit_times(repo, sha, src):
    """Give each exported file the time it last changed in git at `sha`. A checkout stamps every file with the time
    of the run, which the viewer would read as "edited after the coverage was recorded" for every file it covers."""
    code, out, _ = run(["git", "-C", repo, "log", "--format=%x00%ct", "--name-only", "--no-renames", sha])
    if code:
        return
    seen = set()
    for chunk in out.split("\0")[1:]:
        stamp, _, names = chunk.partition("\n")
        when = int(stamp.strip())
        for name in names.splitlines():
            if not name or name in seen:
                continue
            seen.add(name)  # git log is newest first: the first time a path appears is its last change
            path = Path(src) / name
            if path.is_file() and not path.is_symlink():
                os.utime(path, (when, when))


def coverage_status(staged, viewer):
    """What the audit's coverage was: the staging result plus the viewer's summary (None when the viewer didn't run).

    state: not-configured | snapshot | missing (no configured file found) | not-read (found, but the viewer didn't
    run) | unusable (read, but nothing in it matched this repo's code) | used."""
    warnings = [f"{rel}: not found in the repo" for rel in staged["missing"]]
    if viewer is not None:
        warnings += [f"{d['path']}: {d['message']}" for d in viewer.get("coverageDiagnostics", [])]
    sources = [{"path": c["path"], "generated_at": c["generatedAt"]} for c in (viewer or {}).get("coverage", [])]
    if not staged["configured"]:
        state = "not-configured"
    elif staged["history"]:
        state = "snapshot"
    elif not staged["copied"]:
        state = "missing"
    elif viewer is None:
        state = "not-read"
    else:
        state = "used" if sources else "unusable"
    change_risk = viewer["issueCounts"].get("change-risk", 0) if state == "used" else None
    return {"state": state, "sources": sources, "warnings": warnings, "change_risk": change_risk}


def coverage_sentence(status):
    """The coverage status in one sentence, for the tests facts and the markdown report."""
    state, warnings = status["state"], status["warnings"]
    extra = f" ({len(warnings)} warning{'s' * (len(warnings) != 1)}: {'; '.join(warnings)})" if warnings else ""
    if state == "used":
        files = ", ".join(f"{s['path']}, generated {s['generated_at'][:10]}" for s in status["sources"])
        return f"used: {files}; {status['change_risk']} change-risk (CRAP) findings{extra}"
    return {
        "not-configured": "not measured: no coverage file configured for this target (targets.json `coverage`)",
        "snapshot": "not measured: past-commit snapshot, which today's coverage doesn't describe",
        "missing": "not measured: the configured coverage file was not found",
        "not-read": "not measured: coverage was found, but the architecture step didn't run to read it",
        "unusable": "not measured: the coverage file had nothing for this repo's code",
    }[state] + extra


def change_history(ctx) -> dict | None:
    """The commit history the viewer's class-level coupling counts: the smells step's window and files, filtered by
    the same rule (smells.filter_commits), with every path as it is today so a renamed file keeps its history.
    None when the target isn't in git.

    git log lists newest first, so a rename is seen before the older commits that used the old name: from then on
    the old name maps to today's. A file deleted since maps to nothing today and drops out with the other files
    outside the production set."""
    import smells  # local module
    if not ctx.is_git:
        return None
    prod = {ctx.rel(f) for f in ctx.of(ctx.prod_files, LIZARD_EXT)}
    since = (ctx.as_of - dt.timedelta(days=WINDOW_DAYS)).isoformat()
    until = ctx.as_of.isoformat()
    log = git(ctx, "log", ctx.sha, "--no-merges", f"--since={since}", f"--until={until}T23:59:59",
              "-M", "--name-status", "--format=format:@@%H")
    today_of: dict[str, str] = {}
    shas, commits = [], []
    for chunk in log.split("@@")[1:]:
        lines = chunk.split("\n")
        files = set()
        for line in lines[1:]:
            parts = line.split("\t")
            if len(parts) < 2:
                continue
            path = parts[-1]
            today = today_of.get(path, path)
            if parts[0].startswith("R") and len(parts) == 3:
                today_of[parts[1]] = today
            if today in prod:
                files.add(today)
        shas.append(lines[0].strip())
        commits.append(sorted(files))
    conf_path = ROOT / "config" / "smells.json"
    hub_share = (json.loads(conf_path.read_text()) if conf_path.exists() else {}).get("hub_share", smells.HUB_SHARE)
    filtered = smells.filter_commits(commits, hub_share)
    hubs = filtered["hubs"]
    kept = [{"sha": sha, "files": [f for f in files if f not in hubs]}
            for sha, files in zip(shas, commits)
            if len(files) <= smells.COUPLING_MAX_FILES and any(f not in hubs for f in files)]
    return {
        "schemaVersion": 1,
        "window": {"since": since, "until": until},
        "commits": kept,
        "skipped": {"sweeps": filtered["sweeps"], "hubFiles": sorted(hubs),
                    "maxFilesPerCommit": smells.COUPLING_MAX_FILES, "hubShare": hub_share},
    }


def acd_facts(data: dict) -> dict:
    """ACD keys for the architecture section of summary.json, from architecture.json's top level.

    ACD is Lakos's Average Component Dependency over the file graph: how many files each file reaches through
    dependencies, itself included, averaged over all files. Relative ACD is that as a share of the file count,
    which is what compares across apps of different size.
    """
    m = data.get("dependencyMetrics")
    if m is None:
        return {"not_measured": {"acd": "application-viewer too old: no dependencyMetrics"}}
    if not m.get("fileCount") or m.get("acd") is None:
        return {"not_measured": {"acd": "no code files in the dependency graph"}}
    return {"acd": round(m["acd"], 2), "acd_relative_pct": round(100 * m["relativeAcd"], 1), "acd_files": m["fileCount"]}


def coupling_facts(data: dict) -> dict:
    """The coupling keys for summary.json's architecture section, from architecture.json's `coupling`.

    Each class pair is scored on its links in code and on how often it changed with the other in the history window:
    hidden (changes together, no link: an unwritten rule they share), confirmed (changes together, linked) and stable
    (linked, rarely changes together). Names are the classes' qualified names, or the file for code in no class."""
    c = data.get("coupling")
    if c is None:
        return {"not_measured": {"coupling": "application-viewer too old: no coupling"}}
    if "notMeasured" in c:
        return {"not_measured": {"coupling": c["notMeasured"]}}
    named = c["unitNames"]

    def name(unit_id: str) -> str:
        return named.get(unit_id, {}).get("name", unit_id)

    def file(unit_id: str) -> str:
        return named.get(unit_id, {}).get("file", "")

    pairs = c["pairs"]
    top = [p for k in ("hidden", "confirmed") for p in pairs if p["category"] == k][:TOP_COUPLING]
    stable = [p for p in pairs if p["category"] == "stable"][:TOP_COUPLING]
    return {
        "hidden": c["counts"]["hidden"], "confirmed": c["counts"]["confirmed"], "stable": c["counts"]["stable"],
        "commits": c["commitsCounted"], "units": c["unitsCounted"], "window": c["window"],
        "top_pairs": [{"a": name(p["pair"]["a"]), "b": name(p["pair"]["b"]),
                       "a_file": file(p["pair"]["a"]), "b_file": file(p["pair"]["b"]),
                       "category": p["category"], "together": p["together"], "share_pct": round(100 * p["share"], 1),
                       "tightest": p["tightest"], "links": p["links"]} for p in top + stable],
        "top_units": [{"unit": name(u["unitId"]), "file": file(u["unitId"]), "changes": u["changes"],
                       "change_partners": u["changePartners"], "code_partners": u["codePartners"]}
                      for u in c["units"][:TOP_COUPLING]],
        "shared_files": len(c["sharedFiles"]),
        "hub_files": c["skipped"]["hubFiles"],
        "thresholds": c["thresholds"],
    }


@step
def s_architecture(ctx):
    if not VIEWER_CLI.exists():
        return skipped(f"application-viewer not built at {APPLICATION_VIEWER}: run bin/setup "
                       "(or cd there and run npm ci && npm run build)")
    major = node_major()
    if major is None or major < 24:
        return skipped(f"application-viewer needs Node 24 or newer (found {major or 'no node'})")
    cfg, source = viewer_config(ctx)
    # The export in work/ is the audit's own copy, so writing here never touches the target.
    history = change_history(ctx)
    (ctx.src / VIEWER_HISTORY_NAME).unlink(missing_ok=True)
    if history is not None:
        (ctx.src / VIEWER_HISTORY_NAME).write_text(json.dumps(history))
        (ctx.raw / "change-history.json").write_text(json.dumps(history))
        cfg["history"] = VIEWER_HISTORY_NAME
    (ctx.src / VIEWER_CONFIG_NAME).write_text(json.dumps(cfg, indent=1))
    report = ctx.src / VIEWER_REPORT_NAME
    report.unlink(missing_ok=True)
    map_path = ctx.raw / "architecture-map.html"
    map_path.unlink(missing_ok=True)
    code, out, err = run(["node", VIEWER_CLI, "--json", ctx.src], log=ctx.raw / "architecture.log")
    try:
        data = json.loads(out)
    except ValueError:
        return {"status": "error", "reason": f"application-viewer exit {code}: {err.strip()[-300:]}"}
    (ctx.raw / "architecture.json").write_text(json.dumps(data, indent=1))
    if report.exists():
        shutil.move(report, map_path)

    counts, issues = data["issueCounts"], data["issues"]
    coverage = coverage_status(ctx.coverage, data)
    cycles = [i for i in issues if i["kind"] == "cycle"]
    rank = {k: n for n, k in enumerate(VIEWER_KIND_ORDER)}
    # Hidden coupling has its own table under "coupling"; listing it here too would push other findings off the list.
    ordered = sorted((i for i in issues if i["kind"] != "hidden-coupling"),
                     key=lambda i: rank.get(i["kind"], len(rank)))  # stable: keeps the viewer's order within a kind
    return {
        "tool": "application-viewer (tree-sitter code map: dependency cycles, layer rules, dead code, REST calls vs routes)",
        "config_source": source,
        "config_fingerprint": data.get("configFingerprint"),
        "cycles": counts.get("cycle", 0),
        "module_cycles": sum(1 for i in cycles if i.get("level") == "module"),
        "file_cycles": sum(1 for i in cycles if i.get("level") == "file"),
        "boundary_violations": counts.get("boundary-violation", 0),
        "rules": len(cfg.get("rules", [])),
        "dead_code": counts.get("dead-code", 0),
        # Code only tests use (the config's `tests` setting): shown, but not dead code, so not graded.
        "test_only": counts.get("test-only", 0),
        # entryPoints / compositionRoots names that match no code: they protect nothing, so their code may show as dead.
        "unmatched_names": [{"setting": u["setting"], "name": u["name"]} for u in data.get("unmatchedNames", [])],
        "unmatched_endpoints": counts.get("unmatched-endpoint", 0),
        "complexity_hotspots": counts.get("complexity-hotspot", 0),
        "warnings": data.get("diagnosticsCount", 0),
        # `message` stays as the viewer wrote it: Fix-first's cycle rule reads the loop from it.
        "top_issues": [{"kind": i["kind"], "message": i["message"], **({"level": i["level"]} if "level" in i else {}),
                        **({"side": i["side"]} if "side" in i else {}),
                        **({"locations": issue_locations(i)} if i.get("locations") else {})}
                       for i in ordered[:40]],
        "has_map": map_path.exists(),
        **({"structure": {"units": len(data["structure"]["units"]), "lines": data["structure"]["totalLines"]}}
           if data.get("structure") else {}),
        **acd_facts(data),
        "coupling": coupling_facts(data),
        "note": ("Boundary violations check only the layer rules in the target's own config, so they compare over time, "
                 "not across repos. Complexity hotspots are listed for the map; the audit's complexity numbers are lizard's."
                 + ("" if coverage["state"] == "used" else " No coverage, so no change-risk (CRAP) findings.")),
        "coverage": coverage,
    }


def workspace_root():
    return json.loads((ROOT / "targets.json").read_text())["workspace_root"]


SECURITY_RULES = ROOT / "config" / "security-rules.yml"
# Registry packs plus the audit's own rules (config/security-rules.yml): taint rules for
# request data reaching a dangerous operation, and weak crypto, predictable tokens and
# skipped certificate checks. Packs for files outside the production paths (CI workflows,
# Dockerfiles) are left out: run_semgrep only scans cfg["paths"], so they would find nothing.
SEMGREP_CONFIGS = ["p/php", "p/javascript", "p/typescript", "p/secrets",
                   "p/owasp-top-ten", "p/wordpress", SECURITY_RULES]
# Worst first, so the capped detail list keeps the findings that matter.
SEMGREP_SEVERITY_ORDER = {"ERROR": 0, "WARNING": 1, "INFO": 2}


def run_semgrep(ctx, configs, name):
    """Semgrep over the production paths (third-party code left out); returns its JSON."""
    env = {"REQUESTS_CA_BUNDLE": str(CA_BUNDLE), "SSL_CERT_FILE": str(CA_BUNDLE)} if CA_BUNDLE.exists() else {}
    args = [VENV_BIN / "semgrep", "scan", "--metrics=off", "--json", "--quiet", "--disable-version-check", "--no-git-ignore"]
    for c in configs:
        args += ["--config", c]
    for d in sorted(ctx.prod_exclude):
        args += ["--exclude", d]
    for f in ctx.third_party:
        args += ["--exclude", ctx.rel(f)]
    args += [p for p in ctx.cfg["paths"] if (ctx.src / p).exists()]
    _, out, _ = run(args, cwd=ctx.src, env=env, log=ctx.raw / f"{name}.log")
    (ctx.raw / f"{name}.json").write_text(out)
    if not out.strip():
        raise RuntimeError(f"semgrep wrote no output; see raw/{name}.log")
    return out


def semgrep_concern(result):
    """The OWASP category and CWE a semgrep rule's own metadata names (the newest OWASP edition), if any."""
    meta = result["extra"].get("metadata") or {}
    first = lambda v: (v[0] if isinstance(v, list) and v else v) or None  # noqa: E731
    owasp = meta.get("owasp")
    owasp = sorted(owasp, key=lambda s: str(s)[4:8], reverse=True) if isinstance(owasp, list) else owasp
    out = {"owasp": first(owasp), "cwe": first(meta.get("cwe"))}
    return {k: str(v) for k, v in out.items() if v}


def semgrep_tool_label(configs):
    """The rule sets as a report reads them: registry packs as given, a local rules file by name."""
    return "semgrep " + " ".join(Path(c).name if Path(c).is_absolute() else str(c) for c in configs)


def taint_rule_ids(path=SECURITY_RULES):
    """Rule ids in the audit's own rules file that trace data from a source (mode: taint)."""
    ids, current = set(), None
    try:
        for line in Path(path).read_text().splitlines():
            m = re.match(r"^-\s+id:\s*(\S+)", line)
            if m:
                current = m.group(1)
            elif current and re.match(r"^\s+mode:\s*taint\b", line):
                ids.add(current)
    except OSError:
        pass
    return ids


def semgrep_taint(check_id, taint_ids):
    """True when the rule traces request data to the line (the audit's taint rules, the registry's
    tainted-* rules), None when the JSON doesn't say: semgrep's output carries no rule mode."""
    name = check_id.split(".")[-1]
    return True if name in taint_ids or name.startswith("tainted-") else None


def semgrep_detail(results, limit=25):
    """The findings a report shows: worst severity first, then file and line, capped at limit."""
    taint_ids = taint_rule_ids()
    ordered = sorted(results, key=lambda r: (SEMGREP_SEVERITY_ORDER.get(r["extra"].get("severity"), 3),
                                             r["path"], r["start"]["line"]))
    return [{"rule": r["check_id"].split(".")[-1], "severity": r["extra"].get("severity"),
             "file": r["path"], "line": r["start"]["line"], "taint": semgrep_taint(r["check_id"], taint_ids),
             **semgrep_concern(r)} for r in ordered[:limit]]


@step
def s_semgrep(ctx):
    if not (VENV_BIN / "semgrep").exists():
        return skipped("semgrep not installed (bin/setup)")
    out = run_semgrep(ctx, SEMGREP_CONFIGS, "semgrep")
    data = json.loads(out)
    results = data.get("results", [])
    sev = Counter(r["extra"].get("severity", "?") for r in results)
    rules = Counter(r["check_id"] for r in results)
    return {
        "tool": semgrep_tool_label(SEMGREP_CONFIGS),
        "findings": len(results),
        "by_severity": dict(sev),
        "per_kloc": per_kloc(len(results), ctx.sloc()),
        "top_rules": [{"rule": r.split(".")[-1], "id": r, "count": c} for r, c in rules.most_common(10)],
        "findings_detail": semgrep_detail(results),
        "scan_errors": len(data.get("errors", [])),
    }


LOGGING_RULES = ROOT / "config" / "logging-rules.yml"
LOG_SITE_KINDS = {"error_log": "error_log / trigger_error / syslog", "logger": "logger object (PSR-3, Monolog, WooCommerce)",
                  "console": "console.*"}
LOG_FINDING_GROUPS = {
    "sensitive_data": ("sensitive-data-in-log", "sensitive-data-in-console"),
    "structure_dumps": ("structure-dump-in-log",),
    "debug_output": ("debug-output",),
    "errors_displayed": ("display-errors-on",),
    "swallowed_exceptions": ("swallowed-exception", "swallowed-exception-js"),
}


@step
def s_logging(ctx):
    """What the code logs, what it could leak, and whether errors are shown or dropped."""
    if not (VENV_BIN / "semgrep").exists():
        return skipped("semgrep not installed (bin/setup)")
    data = json.loads(run_semgrep(ctx, [LOGGING_RULES], "logging"))
    # Local rule ids come back prefixed with the config's path.
    rule = lambda r: r["check_id"].split(".logging.", 1)[-1].removeprefix("logging.")  # noqa: E731
    results = data.get("results", [])
    sites = Counter(rule(r).removeprefix("site.") for r in results if rule(r).startswith("site."))
    findings = [r for r in results if not rule(r).startswith("site.")]
    by_rule = Counter(rule(r) for r in findings)
    order = {"WARNING": 0, "ERROR": 0, "INFO": 1}
    findings.sort(key=lambda r: (order.get(r["extra"].get("severity"), 2), r["path"], r["start"]["line"]))
    warnings = sum(r["extra"].get("severity") in ("WARNING", "ERROR") for r in findings)
    return {
        "tool": "semgrep with config/logging-rules.yml (taint rules for sensitive data reaching a log)",
        "log_calls": {LOG_SITE_KINDS.get(k, k): n for k, n in sites.most_common()},
        "uses_logger": sites.get("logger", 0) > 0,
        "findings": len(findings),
        "warnings": warnings,
        **{g: sum(by_rule[x] for x in ids) for g, ids in LOG_FINDING_GROUPS.items()},
        "by_rule": dict(by_rule),
        "per_kloc": per_kloc(len(findings), ctx.sloc()),
        "detail": [{"rule": rule(r), "severity": r["extra"].get("severity"), "file": r["path"],
                    "line": r["start"]["line"]} for r in findings[:40]],
        "scan_errors": len(data.get("errors", [])),
        "note": ("Sensitive-data rules match names (password, token, card_number, $_POST …) flowing into a log "
                 "call, not values, so each hit is a lead to read. Swallowed exceptions are empty catch blocks."),
    }


@step
def s_secrets(ctx):
    if not shutil.which("gitleaks"):
        return skipped("gitleaks not installed (brew install gitleaks)")
    report = ctx.raw / "gitleaks.json"
    # Default rules plus allowlists for matches checked by hand (see the config),
    # and this machine's own allowlists when it has them.
    config = GITLEAKS_CONFIG
    if GITLEAKS_LOCAL.exists():
        config = ctx.work / "gitleaks.toml"
        config.write_text(GITLEAKS_CONFIG.read_text() + "\n" + GITLEAKS_LOCAL.read_text())
    common = ["--redact", "--no-banner", "--log-level=error", "--report-format=json",
              f"--config={config}"]
    if ctx.is_git:
        # A history snapshot: only the history that led to that commit, not later work.
        log_opts = f"--log-opts={ctx.sha}" if ctx.history else "--log-opts=--all"
        run(["gitleaks", "git", *common, f"--report-path={report}", log_opts, ctx.repo],
            log=ctx.raw / "gitleaks.log")
    else:
        run(["gitleaks", "dir", *common, f"--report-path={report}", ctx.src], log=ctx.raw / "gitleaks.log")
    findings = json.loads(report.read_text() or "[]") if report.exists() else []
    # Still present = the same rule fires in the same file of the audited tree,
    # not merely that the file still exists.
    head_files = set()
    if findings and ctx.is_git:
        head_report = ctx.raw / "gitleaks-tree.json"
        run(["gitleaks", "dir", *common, f"--report-path={head_report}", ctx.src], log=ctx.raw / "gitleaks-tree.log")
        tree = json.loads(head_report.read_text() or "[]") if head_report.exists() else []
        head_files = {(t["RuleID"], ctx.rel(t["File"])) for t in tree}
    rows = [{"rule": f["RuleID"], "file": f["File"] if ctx.is_git else ctx.rel(f["File"]),
             "commit": (f.get("Commit") or "worktree")[:8], "date": (f.get("Date") or "")[:10],
             "in_current_tree": (not ctx.is_git) or (f["RuleID"], f["File"]) in head_files} for f in findings]
    unique = {(r["rule"], r["file"]) for r in rows}
    return {
        "tool": (("gitleaks (history up to the snapshot commit; secret values redacted)" if ctx.history
                  else "gitleaks (all refs, full history; secret values redacted)") if ctx.is_git
                 else "gitleaks dir (working tree only, not in git; .env* files skipped; values redacted)")
                + "; known false positives allowlisted in config/gitleaks.toml (and gitleaks.local.toml)",
        "findings": len(rows),
        "unique_rule_file_pairs": len(unique),
        "in_current_tree": sum(r["in_current_tree"] for r in rows),
        "by_rule": dict(Counter(r["rule"] for r in rows)),
        "detail": rows[:25],
    }


@step
def s_webroot(ctx):
    """What a browser could request directly: CLI scripts, data and config files under the web root."""
    if not shutil.which("php"):
        return skipped("php not installed")
    from webroot import run_webroot  # local module
    return run_webroot(ctx)


SLIM_RULES = ROOT / "config" / "slim-rules.yml"


@step
def s_slim(ctx):
    """Slim 4 checks: error details, CORS, routes no login protects, middleware order, handler habits."""
    if not shutil.which("php"):
        return skipped("php not installed")
    from slim import run_slim, uses_slim  # local module
    semgrep_data = None
    if (VENV_BIN / "semgrep").exists() and uses_slim(ctx):
        semgrep_data = json.loads(run_semgrep(ctx, [SLIM_RULES], "slim-semgrep"))
    result = run_slim(ctx, semgrep_data)
    if result.get("status") != "skipped" and semgrep_data is None:
        result["note"] += " Semgrep rules not run (semgrep missing, or slim/slim not in composer.json)."
    return result


@step
def s_wpauth(ctx):
    """WordPress entry points: which admin-ajax actions, REST routes and admin-post handlers a check protects."""
    if not shutil.which("php"):
        return skipped("php not installed")
    from wpauth import run_wpauth  # local module
    return run_wpauth(ctx)


def composer_audit(ctx, d, tag, prod):
    """One `composer audit` of d's lock, all packages or production only (--no-dev)."""
    name = f"composer-audit{'-prod' if prod else ''}{tag}"
    _, out, _ = run(["composer", "audit", "--locked", *(["--no-dev"] if prod else []), "--format=json", "--no-interaction"],
                    cwd=d, log=ctx.raw / f"{name}.log")
    (ctx.raw / f"{name}.json").write_text(out)
    # A lock with no packages prints a notice instead of JSON.
    data = json.loads(out[out.index("{"):]) if "{" in out else {"advisories": {}, "abandoned": {}}
    adv = [a for items in (data.get("advisories") or {}).values() for a in items]
    return {
        "advisories": len(adv),
        "by_severity": dict(Counter((a.get("severity") or "unknown") for a in adv)),
        "packages": sorted((data.get("advisories") or {}).keys()),
        "abandoned": sorted((data.get("abandoned") or {}).keys()),
    }, adv


def composer_advisory(a, prod_ids):
    """One composer audit advisory as an advisory row; production is None when the --no-dev run failed."""
    ghsa = next((s.get("remoteId") for s in a.get("sources") or [] if str(s.get("remoteId", "")).startswith("GHSA-")), None)
    return {"ecosystem": "composer", "package": a.get("packageName"), "id": a.get("cve") or ghsa or a.get("advisoryId"),
            "title": a.get("title"), "severity": a.get("severity") or "unknown", "affected": a.get("affectedVersions"),
            "url": a.get("link"), "production": None if prod_ids is None else a.get("advisoryId") in prod_ids}


def npm_advisories(audit, prod_keys):
    """The advisories in an npm audit's vulnerabilities (only `via` objects; strings point at another package)."""
    rows = {}
    for v in (audit.get("vulnerabilities") or {}).values():
        for a in v.get("via") or []:
            if not isinstance(a, dict):
                continue
            url = a.get("url") or ""
            tail = url.rstrip("/").rsplit("/", 1)[-1]
            rows[(a.get("name"), a.get("source"))] = {
                "ecosystem": "npm", "package": a.get("name"), "id": tail if tail.startswith("GHSA-") else str(a.get("source")),
                "title": a.get("title"), "severity": a.get("severity") or "unknown", "affected": a.get("range"), "url": url or None,
                "production": None if prod_keys is None else (a.get("name"), a.get("source")) in prod_keys,
                "fix_available": bool(v.get("fixAvailable"))}
    return rows


def js_audit_runs(ctx, d, tag, runs):
    """Run each (label, cmd) JS audit in d; return the parsed JSON and the vulnerability counts per label."""
    parsed, counts = {}, {}
    for label, cmd in runs:
        _, out, _ = run(cmd, cwd=d, log=ctx.raw / f"{label}{tag}.log")
        (ctx.raw / f"{label}{tag}.json").write_text(out)
        try:
            parsed[label] = json.loads(out)
        except ValueError:
            counts[label] = {"status": "error", "reason": f"unparseable {cmd[0]} audit output"}
            continue
        v = parsed[label].get("metadata", {}).get("vulnerabilities", {})
        counts[label] = v or {"status": "error", "reason": f"no metadata in {cmd[0]} audit output"}
    return parsed, counts


def npm_audit(ctx, d, tag, advisories):
    """npm audit of a package-lock.json, all and production only; appends advisory rows to advisories."""
    base = ["npm", "audit", "--package-lock-only", "--json"]
    parsed, res = js_audit_runs(ctx, d, tag, (("npm_audit_all", base), ("npm_audit_prod", [*base, "--omit=dev"])))
    if "status" not in res["npm_audit_all"]:
        prod_keys = (set(npm_advisories(parsed["npm_audit_prod"], set())) if "status" not in res["npm_audit_prod"] else None)
        advisories += list(npm_advisories(parsed["npm_audit_all"], prod_keys).values())
    return res


def pnpm_advisory(a, prod_ids):
    """One pnpm audit advisory as an advisory row; production is None when the --prod run failed."""
    return {"ecosystem": "npm", "package": a.get("module_name"), "id": a.get("github_advisory_id") or str(a.get("id")),
            "title": a.get("title"), "severity": a.get("severity") or "unknown", "affected": a.get("vulnerable_versions"),
            "url": a.get("url"), "production": None if prod_ids is None else a.get("id") in prod_ids,
            "fix_available": a.get("patched_versions") not in (None, "", "<0.0.0")}


def pnpm_audit(ctx, d, tag, advisories):
    """pnpm audit of a pnpm-lock.yaml, stored under the npm_audit_* keys; appends advisory rows to advisories."""
    if not shutil.which("pnpm"):
        reason = "pnpm-lock.yaml only: pnpm is not installed"
        return {"npm_audit_all": skipped(reason), "npm_audit_prod": skipped(reason)}
    base = ["pnpm", "audit", "--json"]
    parsed, res = js_audit_runs(ctx, d, tag, (("npm_audit_all", base), ("npm_audit_prod", [*base, "--prod"])))
    # npm's counts carry a total; pnpm's don't.
    for label, counts in res.items():
        if "status" not in counts:
            res[label] = {**counts, "total": sum(counts.values())}
    if "status" not in res["npm_audit_all"]:
        prod_ids = ({a.get("id") for a in parsed["npm_audit_prod"].get("advisories", {}).values()}
                    if "status" not in res["npm_audit_prod"] else None)
        advisories += [pnpm_advisory(a, prod_ids) for a in parsed["npm_audit_all"].get("advisories", {}).values()]
    return res


def audit_lock_dir(ctx, d, tag):
    """composer/npm audit for one directory holding lockfiles; raw output suffixed with tag."""
    res, advisories = {}, []
    if (d / "composer.lock").exists() and (d / "composer.json").exists():
        res["composer_audit"], adv = composer_audit(ctx, d, tag, prod=False)
        # Production only, so the grade counts what ships, like npm_audit_prod.
        try:
            res["composer_audit_prod"], prod_adv = composer_audit(ctx, d, tag, prod=True)
            prod_ids = {a.get("advisoryId") for a in prod_adv}
        except ValueError:
            res["composer_audit_prod"] = {"status": "error", "reason": "unparseable composer audit output"}
            prod_ids = None
        advisories += [composer_advisory(a, prod_ids) for a in adv]
        _, out, _ = run(["composer", "outdated", "--locked", "--direct", "--format=json", "--no-interaction"],
                        cwd=d, log=ctx.raw / f"composer-outdated{tag}.log")
        (ctx.raw / f"composer-outdated{tag}.json").write_text(out)
        try:
            pkgs = json.loads(out[out.index("{"):]).get("locked", [])
            res["composer_outdated_direct"] = {
                "direct_packages_behind": len(pkgs),
                "major_behind": sorted(p["name"] for p in pkgs if p.get("latest-status") == "update-possible"),
            }
        except ValueError:
            res["composer_outdated_direct"] = {"status": "error", "reason": "unparseable output"}
    if (d / "package-lock.json").exists() and (d / "package.json").exists():
        res.update(npm_audit(ctx, d, tag, advisories))
    elif (d / "pnpm-lock.yaml").exists() and (d / "package.json").exists():
        res.update(pnpm_audit(ctx, d, tag, advisories))
    elif (d / "yarn.lock").exists() and (d / "package.json").exists():
        res["npm_audit_all"] = res["npm_audit_prod"] = skipped(
            "yarn.lock only: npm audit needs package-lock.json, and yarn can't be installed on this network")
    if advisories:
        res["advisories"] = advisories
    return res


SEVERITY_RANK = {"critical": 0, "high": 1, "moderate": 2, "medium": 2, "low": 3, "info": 4}

# A lockfile counts only beside its manifest; a stray lock (e.g. one kept as
# inventory data) describes some other project.
LOCKFILES = {"composer.lock": "composer.json", "package-lock.json": "package.json",
             "pnpm-lock.yaml": "package.json", "yarn.lock": "package.json"}


@step
def s_dependencies(ctx):
    # The root, plus any component inside a production path with its own
    # lockfile (a monorepo's plugins and theme each lock their own packages).
    dirs = {ctx.src}
    for p in ctx.cfg["paths"]:
        base = ctx.src / p
        if base.is_dir():
            for dirpath, dirnames, filenames in os.walk(base):
                dirnames[:] = [n for n in dirnames if n not in ctx.prod_exclude and not n.startswith(".")]
                if any(lock in filenames and manifest in filenames for lock, manifest in LOCKFILES.items()):
                    dirs.add(Path(dirpath))
    per_dir = {}
    for d in sorted(dirs):
        rel = ctx.rel(d)
        tag = "" if d == ctx.src else "-" + re.sub(r"[^A-Za-z0-9]+", "_", rel)
        found = audit_lock_dir(ctx, d, tag)
        if found:
            per_dir["." if d == ctx.src else rel] = found
    if not per_dir:
        return skipped("no composer.lock, package-lock.json, pnpm-lock.yaml or yarn.lock")

    res = {"lockfile_dirs": sorted(per_dir)}
    # Every advisory once, with the folder whose lockfile has it: production first, then by severity.
    advisories = [{"folder": folder, **a} for folder, v in per_dir.items() for a in v.pop("advisories", [])]
    if advisories:
        res["advisories"] = sorted(advisories, key=lambda a: (
            a["production"] is not True, SEVERITY_RANK.get(a["severity"], 9), a["ecosystem"], a["package"] or "", a["id"] or ""))
    comp = [v["composer_audit"] for v in per_dir.values() if "composer_audit" in v]
    if comp:
        sev = Counter()
        for c in comp:
            sev.update(c["by_severity"])
        res["composer_audit"] = {
            "advisories": sum(c["advisories"] for c in comp),
            "by_severity": dict(sev),
            "packages": sorted({p for c in comp for p in c["packages"]}),
            "abandoned": sorted({p for c in comp for p in c["abandoned"]}),
        }
    else:
        res["composer_audit"] = skipped("no composer.lock")
    prod = [v["composer_audit_prod"] for v in per_dir.values()
            if "composer_audit_prod" in v and "status" not in v["composer_audit_prod"]]
    if prod:
        sev = Counter()
        for c in prod:
            sev.update(c["by_severity"])
        res["composer_audit_prod"] = {
            "advisories": sum(c["advisories"] for c in prod),
            "by_severity": dict(sev),
            "packages": sorted({p for c in prod for p in c["packages"]}),
            "abandoned": sorted({p for c in prod for p in c["abandoned"]}),
        }
    else:
        reasons = [v["composer_audit_prod"]["reason"] for v in per_dir.values() if "composer_audit_prod" in v]
        res["composer_audit_prod"] = skipped(reasons[0] if reasons else "no composer.lock")
    outd = [v["composer_outdated_direct"] for v in per_dir.values()
            if "direct_packages_behind" in v.get("composer_outdated_direct", {})]
    if outd:
        res["composer_outdated_direct"] = {
            "direct_packages_behind": sum(o["direct_packages_behind"] for o in outd),
            "major_behind": sorted({n for o in outd for n in o["major_behind"]}),
        }
    for label in ("npm_audit_all", "npm_audit_prod"):
        ok = [v[label] for v in per_dir.values() if label in v and "status" not in v[label]]
        if ok:
            res[label] = {k: sum(x.get(k, 0) for x in ok) for k in ("info", "low", "moderate", "high", "critical", "total")}
        else:
            reasons = [v[label]["reason"] for v in per_dir.values() if label in v and "reason" in v[label]]
            res[label] = skipped(reasons[0] if reasons else "no package-lock.json")
    if len(per_dir) > 1:
        res["by_component"] = per_dir
    return res


# Libraries copied into a repo have no lockfile, so composer/npm audit can't
# see them. Fixed-in versions are from the projects' published advisories.
VENDORED_ADVISORIES = {
    "PHPMailer": [((5, 2, 18), "CVE-2016-10033 remote code execution"),
                  ((5, 2, 20), "CVE-2016-10045 remote code execution"),
                  ((5, 2, 27), "CVE-2018-19296 object injection"),
                  ((6, 1, 6), "CVE-2020-13625 output escaping"),
                  ((6, 5, 0), "CVE-2021-3603 / CVE-2021-34551")],
    "jQuery": [((1, 9, 0), "CVE-2012-6708 XSS"),
               ((3, 0, 0), "CVE-2015-9251 XSS"),
               ((3, 4, 0), "CVE-2019-11358 prototype pollution"),
               ((3, 5, 0), "CVE-2020-11022 / CVE-2020-11023 XSS")],
    "Braintree PHP SDK": [],
}


def version_tuple(v):
    return tuple(int(x) for x in re.findall(r"\d+", v)[:3])


def detect_vendored(path):
    """(library, version) if the file is a known library's version marker, else None."""
    name = path.name.lower()
    try:
        if name in ("class.phpmailer.php", "phpmailer.php"):
            m = re.search(r"""(?:\$Version|const VERSION)\s*=\s*['"]([\d.]+)""", path.read_text(errors="replace"))
            return ("PHPMailer", m.group(1)) if m else None
        if name == "version.php" and path.parent.name == "Braintree":
            t = path.read_text(errors="replace")
            parts = [re.search(rf"const {k}\s*=\s*(\d+)", t) for k in ("MAJOR", "MINOR", "TINY")]
            return ("Braintree PHP SDK", ".".join(m.group(1) for m in parts)) if all(parts) else None
        # jQuery core only (jquery.js, jquery-3.5.1.min.js); a plugin's banner
        # ("Countdown for jQuery v2.1.0") gives the plugin's version.
        if re.fullmatch(r"jquery(-\d[\d.]*)?(\.min)?\.js", name):
            m = re.search(r"(?<!for )\bjQuery (?:JavaScript Library )?v(\d+\.\d+\.\d+)", path.read_text(errors="replace")[:800])
            return ("jQuery", m.group(1)) if m else None
    except OSError:
        return None
    return None


@step
def s_vendored_libs(ctx):
    found = []
    for dirpath, dirnames, filenames in os.walk(ctx.src):
        dirnames[:] = [d for d in dirnames if d not in ("node_modules", ".git")]
        for f in filenames:
            hit = detect_vendored(Path(dirpath) / f)
            if hit:
                lib, ver = hit
                adv = [desc for fixed, desc in VENDORED_ADVISORIES[lib] if version_tuple(ver) < fixed]
                found.append({"library": lib, "version": ver, "file": ctx.rel(Path(dirpath) / f), "advisories": adv})
    return {
        "tool": "version markers in copied-in PHPMailer, Braintree PHP SDK and jQuery (whole tree, not just paths)",
        "libraries": found,
        "with_advisories": sum(1 for x in found if x["advisories"]),
    }


@step
def s_js_lint(ctx):
    js = ctx.of(ctx.prod_files, JS_EXT)
    if not js:
        return skipped("no JS/TS files")
    if not ESLINT.exists():
        return skipped("ESLint not installed: cd tools/js-lint && npm install --offline (the npm registry is blocked on this network)")
    report = ctx.raw / "eslint.json"
    _, out, _ = run([ESLINT, "-c", ESLINT_CONFIG, "--no-config-lookup", "--no-warn-ignored",
                     "--format", "json-with-metadata", *js], log=ctx.raw / "eslint.log")
    report.write_text(out)
    try:
        data = json.loads(out)
    except ValueError:
        return skipped("ESLint produced no JSON; see raw/eslint.log")
    meta = data.get("metadata", {}).get("rulesMeta", {})
    rules, types, parse_errors = Counter(), Counter(), 0
    for f in data["results"]:
        for m in f["messages"]:
            if not m.get("ruleId"):
                parse_errors += m.get("fatal", False)
                continue
            if m["ruleId"] not in meta:
                continue  # a disable comment naming a rule from a plugin the neutral set doesn't load
            rules[m["ruleId"]] += 1
            types[(meta.get(m["ruleId"]) or {}).get("type", "unknown")] += 1
    sloc = ctx.results["size"]["prod"]["sloc_by_language"].get("js/ts", 0)
    total = sum(rules.values())
    security = sum(n for r, n in rules.items() if r.startswith("security/"))
    return {
        "tool": "ESLint 9 with the audit's neutral rule set (tools/js-lint: eslint recommended, typescript-eslint, react, "
                "react-hooks, eslint-plugin-security; no style rules)",
        "files": len(js),
        "findings": total,
        "per_kloc": per_kloc(total, sloc) if sloc else None,
        # Correctness grades the findings that aren't security rules; Security grades those.
        "correctness_per_kloc": per_kloc(total - security, sloc) if sloc else None,
        "security_per_kloc": per_kloc(security, sloc) if sloc else None,
        "security_findings": security,
        "by_type": dict(types),
        "files_not_parsed": parse_errors,
        "top_rules": [{"rule": r, "count": n} for r, n in rules.most_common(12)],
    }


TSC = ROOT / "tools" / "js-lint" / "node_modules" / ".bin" / "tsc"
TS_EXT = {".ts", ".tsx"}
TSC_ERROR_RE = re.compile(r"^(.+?)\((\d+),(\d+)\): error TS(\d+): (.*)$")
# Errors that mean a module or its types couldn't be found, not a defect: the
# export has no node_modules unless the target's checkout does (see s_typecheck).
# Cannot find module / type definition file / declaration file / name 'process'
# (no @types/node) / namespace 'React' / jsx-runtime, and JSX without React types.
TSC_UNRESOLVED = {2307, 2688, 7016, 2580, 2591, 2503, 2875, 7026, 2792}
# Implicit any on a parameter or destructured binding: in a file with an
# unresolved import, usually a callback typed by the module tsc couldn't find.
TSC_CASCADE = {7006, 7031}


def _tsconfigs(ctx, ts_files):
    """tsconfig.json files in the export that sit above at least one production TS file."""
    found = []
    for dirpath, dirnames, filenames in os.walk(ctx.src):
        dirnames[:] = [d for d in dirnames if d not in ctx.exclude | {"node_modules", "vendor"} and not d.startswith(".")]
        if "tsconfig.json" in filenames:
            d = Path(dirpath)
            if any(d in f.parents for f in ts_files):
                found.append(d / "tsconfig.json")
    return sorted(found)


@step
def s_typecheck(ctx):
    ts = ctx.of(ctx.prod_files, TS_EXT)
    if not ts:
        return skipped("no TypeScript files")
    if not TSC.exists():
        return skipped("TypeScript not installed: cd tools/js-lint && npm install --offline")
    configs = _tsconfigs(ctx, ts)
    if not configs:
        return skipped("no tsconfig.json above the TypeScript files")
    # Types come from the target's own node_modules when its checkout has them:
    # linked into the export for this step only (read-only, removed after), so no
    # other step sees them. Without them, import errors are counted apart.
    linked = []
    for d in sorted({c.parent for c in configs}):
        mine, theirs = d / "node_modules", Path(ctx.repo) / d.relative_to(ctx.src) / "node_modules"
        if theirs.is_dir() and not mine.exists():
            mine.symlink_to(theirs.resolve(), target_is_directory=True)
            linked.append(mine)
    prod = {f.resolve() for f in ts}
    checked, errors, config_errors, used = set(), {}, [], set()
    try:
        for i, cfg_file in enumerate(configs):
            # The repo's own TypeScript when it's installed: its tsconfig is written for that version.
            own = cfg_file.parent / "node_modules" / ".bin" / "tsc"
            tsc = own if own.exists() else TSC
            used.add(f"tsc {tsc_version(tsc)}" + (" (the repo's own)" if tsc == own else ""))
            _, out, _ = run([tsc, "--noEmit", "--pretty", "false", "--listFiles", "--incremental", "false",
                             "-p", cfg_file], cwd=cfg_file.parent, log=ctx.raw / f"tsc-{i}.log")
            (ctx.raw / f"tsc-{i}.txt").write_text(out)
            for line in out.splitlines():
                m = TSC_ERROR_RE.match(line)
                if m:
                    path = (cfg_file.parent / m.group(1)).resolve()
                    if path in prod:
                        key = (ctx.rel(path), int(m.group(2)), int(m.group(3)), int(m.group(4)))
                        errors[key] = m.group(5)
                    elif path.name.startswith("tsconfig"):
                        config_errors.append(f"{ctx.rel(path)}:{m.group(2)} TS{m.group(4)} {m.group(5)}"[:300])
                elif line.startswith("error TS") or ": error TS" in line:
                    config_errors.append(line[:300])
                elif line.startswith("/") and Path(line).resolve() in prod:
                    checked.add(Path(line).resolve())
    finally:
        for link in linked:
            link.unlink()
    if not checked:
        return skipped("tsc checked none of the production TypeScript files; see raw/tsc-*.log")
    rows = [{"file": f, "line": l, "col": c, "code": code, "message": msg[:300]}
            for (f, l, c, code), msg in sorted(errors.items())]
    (ctx.raw / "tsc.json").write_text(json.dumps({"checked": sorted(ctx.rel(f) for f in checked), "errors": rows}, indent=1))
    unresolved_in = {r["file"] for r in rows if r["code"] in TSC_UNRESOLVED}
    real = [r for r in rows if r["code"] not in TSC_UNRESOLVED
            and not (r["code"] in TSC_CASCADE and r["file"] in unresolved_in)]
    sloc = sum(1 for f in checked for line in f.read_text(errors="replace").splitlines() if line.strip())
    codes, files = Counter(f"TS{r['code']}" for r in real), Counter(r["file"] for r in real)
    return {
        "tool": f"{', '.join(sorted(used))} with the repo's own tsconfig.json, --noEmit",
        "tsconfigs": [ctx.rel(c) for c in configs],
        "node_modules_linked": bool(linked),
        "files_checked": len(checked),
        "files_not_checked": len(prod - checked),
        "sloc": sloc,
        "errors": len(real),
        "per_kloc": per_kloc(len(real), sloc),
        "unresolved": len(rows) - len(real),
        "config_errors": config_errors[:10],
        "top_codes": [{"code": c, "count": n} for c, n in codes.most_common(10)],
        "top_files": [{"file": f, "errors": n} for f, n in files.most_common(8)],
        "note": "Errors in production .ts/.tsx files under the repo's own compiler settings (so a loose tsconfig "
                "reports less). Types come from the target checkout's node_modules, which can be ahead of or behind "
                "the audited commit. unresolved counts missing-module and missing-types errors, and implicit-any "
                "errors in files that have them; all left out of per_kloc.",
    }


def tsc_version(tsc=TSC):
    _, out, _ = run([tsc, "--version"])
    return out.strip().removeprefix("Version ")


@step
def s_tests(ctx):
    if not ctx.test_files:
        # No production code means nothing to test: a ratio of 0 would read as "no tests".
        return {"test_files": 0, "test_sloc": 0, "test_to_prod_sloc_ratio": 0.0 if ctx.sloc() else None,
                "note": "no test_paths configured or no test files found"}
    php_tests = [f for f in ctx.test_files if f.suffix == ".php" and f.stem.endswith("Test")]
    js_tests = [f for f in ctx.test_files if COLOCATED_TEST_RE.search(f.name)]
    php_cases = sum(len(re.findall(r"function\s+test\w*\s*\(|@test\b", f.read_text(errors="replace")))
                    for f in php_tests)
    js_cases = sum(len(re.findall(r"^\s*(it|test)(\.each\([^)]*\))?\s*\(", f.read_text(errors="replace"), re.M))
                   for f in js_tests)
    tsloc = ctx.sloc("tests")
    return {
        "php_test_files": len(php_tests),
        "php_test_cases_approx": php_cases,
        "js_test_files": len(js_tests),
        "js_test_cases_approx": js_cases,
        "test_sloc": tsloc,
        "test_to_prod_sloc_ratio": round(tsloc / ctx.sloc(), 2) if ctx.sloc() else None,
        "coverage": coverage_sentence(ctx.results.get("architecture", {}).get("coverage")
                                      or coverage_status(ctx.coverage, None)),
    }


def dropped_authors() -> set[str]:
    """People data/people.json marks "bot" or "excluded" (e.g. product managers): left out of git history figures."""
    people = json.loads(PEOPLE.read_text()) if PEOPLE.exists() else {}
    return {name for name, status in people.items() if status in DROPPED_STATUSES}


def git(ctx, *args):
    code, out, err = run(["git", "-C", ctx.repo, "-c", f"mailmap.file={MAILMAP}", *args])
    if code:
        raise RuntimeError(f"git {' '.join(args[:2])}: {err.strip()[:200]}")
    return out


@step
def s_git_health(ctx):
    if not ctx.is_git:
        return skipped("not a git repository: no history to measure")
    as_of = ctx.as_of.isoformat()
    since = (ctx.as_of - dt.timedelta(days=WINDOW_DAYS)).isoformat()
    # A history snapshot sees only commits up to its own date.
    until = [f"--until={as_of}T23:59:59"] if ctx.history else []
    fmt = "%x1e%H%x1f%aN%x1f%aI%x1f%P%x1f%s%x1f%b"
    dropped = dropped_authors()
    commits = []
    # Every origin branch, not just the audited one: sites that deploy main
    # from development do most of their work where main can't see it.
    history = ["--remotes=origin"] if git(ctx, "branch", "-r", "--list", "origin/*").strip() else [ctx.ref]
    for rec in git(ctx, "log", *history, *until, "--use-mailmap", f"--format={fmt}").split("\x1e")[1:]:
        h, author, date, parents, subject, body = (rec.split("\x1f") + [""] * 6)[:6]
        if author in dropped:
            continue
        commits.append({"sha": h, "author": author, "date": date[:10], "merge": len(parents.split()) > 1,
                        "subject": subject, "body": body.strip()})
    if not commits:
        return skipped("no commits on ref")
    recent = [c for c in commits if since <= c["date"] <= as_of]

    # Lines changed per non-merge commit and per file in the window.
    sizes, author_lines, file_changes = {}, Counter(), Counter()
    cur = None
    numstat = git(ctx, "log", *history, *until, "--use-mailmap", "--no-merges", f"--since={since}",
                  "--numstat", "--format=@@%H\x1f%aN")
    for line in numstat.splitlines():
        if line.startswith("@@"):
            cur, author = line[2:].split("\x1f")
            if author in dropped:
                cur = None
            else:
                sizes[cur] = 0
            continue
        parts = line.split("\t")
        if cur is None or len(parts) != 3:
            continue
        added, deleted, path = parts
        if "=>" in path:  # rename: "dir/{old => new}.php" or "old => new"
            path = re.sub(r"\{[^}]*=> ([^}]*)\}", r"\1", path)
            path = path.split(" => ")[-1]
            path = path.replace("//", "/")
        file_changes[path] += 1
        if added == "-" or NOISE_FILE_RE.search(path):
            continue
        n = int(added) + int(deleted)
        sizes[cur] += n
        author_lines[author] += n

    window_authors = Counter(c["author"] for c in recent)
    non_merge_recent = [c for c in recent if not c["merge"]]
    size_values = list(sizes.values())
    total_lines = sum(author_lines.values())
    bus, acc = 0, 0
    for _, n in author_lines.most_common():
        bus += 1
        acc += n
        if acc > total_lines / 2:
            break

    def share(pred, items):
        return pct(sum(1 for c in items if pred(c)), len(items))

    # Hotspots: change frequency (window) x complexity (sum of function CCN in file).
    file_ccn = Counter()
    for f in getattr(ctx, "functions", []):
        file_ccn[f["file"]] += f["ccn"]
    hotspots = sorted(
        ({"file": f, "changes": file_changes[f], "ccn_total": ccn, "score": file_changes[f] * ccn}
         for f, ccn in file_ccn.items() if file_changes.get(f)),
        key=lambda h: -h["score"])[:10]

    # How far pre-production branches run ahead of what is deployed.
    unreleased = {}
    # Today's branches say nothing about a past snapshot, so history leaves it out.
    for br in () if ctx.history else ("development", "develop", "stage", "staging"):
        if run(["git", "-C", ctx.repo, "rev-parse", "-q", "--verify", f"origin/{br}"])[0] == 0:
            ahead = int(git(ctx, "rev-list", "--count", "--no-merges", f"{ctx.ref}..origin/{br}").strip())
            last = git(ctx, "log", "-1", "--format=%cs", f"origin/{br}").strip()
            unreleased[br] = {"commits_not_in_audited_ref": ahead, "last_commit": last}
    audited_last = git(ctx, "log", "-1", "--format=%cs", ctx.ref).strip()

    return {
        "ref": ctx.ref,
        "history_scope": "all origin branches" if history != [ctx.ref] else "audited ref only",
        "audited_ref_last_commit": audited_last,
        "unreleased": unreleased,
        "window": f"{since}..{as_of if ctx.history else 'today'} ({WINDOW_DAYS} days)",
        "all_time": {
            "commits": len(commits),
            "first": commits[-1]["date"],
            "last": commits[0]["date"],
            "authors": dict(Counter(c["author"] for c in commits).most_common()),
        },
        "window_stats": {
            "commits": len(recent),
            "active_weeks": len({dt.date.fromisoformat(c["date"]).isocalendar()[:2] for c in recent}),
            "authors": dict(window_authors.most_common()),
            "top_author_commit_share_pct": pct(window_authors.most_common(1)[0][1], len(recent)) if recent else None,
            "lines_changed_by_author": dict(author_lines.most_common()),
            "bus_factor_lines": bus if total_lines else None,
            "merge_commit_pct": share(lambda c: c["merge"], recent),
            "commit_size_lines_median": statistics.median(size_values) if size_values else None,
            "commit_size_lines_p90": quantile(size_values, 0.9),
            "commits_over_400_lines_pct": pct(sum(v > 400 for v in size_values), len(size_values)),
            "subject_le_72_chars_pct": share(lambda c: len(c["subject"]) <= 72, non_merge_recent),
            "has_body_pct": share(lambda c: bool(c["body"]), non_merge_recent),
            "ticket_ref_pct": share(lambda c: bool(TICKET_RE.search(c["subject"] + " " + c["body"])), non_merge_recent),
            "conventional_prefix_pct": share(lambda c: bool(CONVENTIONAL_RE.match(c["subject"])), non_merge_recent),
            "fix_commit_pct": share(lambda c: bool(FIX_RE.search(c["subject"])), non_merge_recent),
            "revert_commit_pct": share(lambda c: bool(REVERT_RE.match(c["subject"])), non_merge_recent),
        },
        "hotspots": hotspots,
        "notes": ("Authors normalized via config/mailmap; " if MAILMAP.exists() else "No config/mailmap: authors not normalized; ") + "bots and people who aren't developers "
                 "(data/people.json) left out. Commit sizes exclude lockfiles, vendor/, build/, minified files. "
                 "Bus factor = fewest authors who together changed > 50% of lines in the window.",
    }


# ─── web: Lighthouse performance and accessibility of the live site ─────────
# Unlike every other step this measures what is deployed at the target's URLs
# today, not the audited commit. Lighthouse's performance score swings a few
# points between runs, so each page is loaded `runs` times and the run with
# the median performance score is kept (accessibility checks are
# deterministic, so they come from that same run).

LIGHTHOUSE = ROOT / "tools" / "lighthouse" / "node_modules" / ".bin" / "lighthouse"
LH_CATEGORIES = ["performance", "accessibility", "best-practices", "seo"]
LH_METRICS = {
    "first-contentful-paint": "fcp_ms", "largest-contentful-paint": "lcp_ms",
    "total-blocking-time": "tbt_ms", "cumulative-layout-shift": "cls",
    "speed-index": "speed_index_ms", "total-byte-weight": "bytes",
}
LH_DISPLAY_MODES = {"numeric", "binary", "metricSavings"}


def lighthouse_run(url, form_factor, out_path, log):
    cmd = [LIGHTHOUSE, url, "--output=json", f"--output-path={out_path}", "--quiet",
           f"--only-categories={','.join(LH_CATEGORIES)}",
           "--chrome-flags=--headless=new --no-first-run --disable-extensions"]
    if form_factor == "desktop":
        cmd.append("--preset=desktop")
    code, _, err = run(cmd, log=log)
    if code or not out_path.exists():
        raise RuntimeError(f"lighthouse exit {code}: {err.strip()[-300:]}")
    data = json.loads(out_path.read_text())
    if data.get("runtimeError"):
        raise RuntimeError(data["runtimeError"].get("message", "runtime error"))
    return data


def lighthouse_page(d, perf_scores):
    audits = d["audits"]
    score = lambda c: None if d["categories"][c]["score"] is None else round(100 * d["categories"][c]["score"])
    a11y_failed = []
    for ref in d["categories"]["accessibility"]["auditRefs"]:
        a = audits[ref["id"]]
        if ref["weight"] > 0 and a.get("score") == 0:
            items = (a.get("details") or {}).get("items") or []
            a11y_failed.append({
                "id": ref["id"], "title": a["title"], "weight": ref["weight"], "elements": len(items),
                "examples": [i.get("node", {}).get("selector") for i in items[:3] if i.get("node", {}).get("selector")],
            })
    a11y_failed.sort(key=lambda x: (-x["weight"], -x["elements"]))
    opportunities = []
    for ref in d["categories"]["performance"]["auditRefs"]:
        a = audits[ref["id"]]
        if ref.get("group") not in ("insights", "diagnostics") or a.get("scoreDisplayMode") not in LH_DISPLAY_MODES:
            continue
        if a.get("score") is None or a["score"] >= 0.9:
            continue
        savings = max((a.get("metricSavings") or {}).values(), default=0) or 0
        opportunities.append({"id": ref["id"], "title": a["title"], "detail": a.get("displayValue"), "savings_ms": savings})
    opportunities.sort(key=lambda x: -x["savings_ms"])
    return {
        "url": d["requestedUrl"],
        "final_url": d["finalDisplayedUrl"],
        "scores": {c: score(c) for c in LH_CATEGORIES},
        "performance_range": [min(perf_scores), max(perf_scores)] if perf_scores else None,
        "metrics": {k: round(audits[a]["numericValue"], 3 if k == "cls" else 0)
                    for a, k in LH_METRICS.items() if audits.get(a, {}).get("numericValue") is not None},
        "accessibility_failed": a11y_failed,
        "performance_opportunities": opportunities[:8],
    }


def web_urls(ctx):
    """(urls, measures) for the web and a11y steps: the live site's web.urls, else
    the audited commit started locally from web.serve (once, shared by both steps).
    Returns (None, reason) when there's nothing to test."""
    web = ctx.cfg.get("web") or {}
    if web.get("urls"):
        return web["urls"], "the live site at these URLs on the audit date, not the audited commit"
    if not web.get("serve"):
        return None, "no web.urls or web.serve in targets.json for this target"
    if ctx.local_error:
        return None, ctx.local_error
    if not ctx.local_app:
        from serve import LocalApp  # local module
        app = LocalApp(web["serve"], ctx.src, ctx.work, ctx.raw, ctx.repo.name)
        print(f"   starting {app.describe} at {app.base} …", flush=True)
        try:
            app.start()
        except Exception as exc:  # noqa: BLE001 - report it once, for both steps
            app.stop()
            ctx.local_error = f"web.serve couldn't start the app: {exc}"
            return None, ctx.local_error
        ctx.local_app = app
    return ctx.local_app.urls, (f"the audited commit run locally with {ctx.local_app.describe}; "
                                "not the live site, so compare local scores only with other local scores")


def stop_local_app(ctx):
    if ctx.local_app:
        ctx.local_app.stop()
        ctx.local_app = None


def web_source(ctx):
    return "local" if ctx.local_app else "live"


@step
def s_web(ctx):
    web = ctx.cfg.get("web") or {}
    if not LIGHTHOUSE.exists():
        return skipped("Lighthouse not installed: cd tools/lighthouse && npm install")
    urls, measures = web_urls(ctx)
    if not urls:
        return skipped(measures) if not ctx.local_error else {"status": "error", "reason": measures}
    runs, form_factor = int(web.get("runs", 3)), web.get("form_factor", "mobile")
    pages, errors, version = [], [], ""
    for i, url in enumerate(urls):
        results = []
        for n in range(runs):
            try:
                results.append(lighthouse_run(url, form_factor, ctx.raw / f"lighthouse-{i}-{n}.json",
                                              ctx.raw / f"lighthouse-{i}-{n}.log"))
            except Exception as exc:  # noqa: BLE001 - one bad load shouldn't lose the others
                errors.append({"url": url, "reason": str(exc)[:300]})
        results = [r for r in results if r["categories"]["performance"]["score"] is not None]
        if not results:
            continue
        perf = sorted(round(100 * r["categories"]["performance"]["score"]) for r in results)
        median = sorted(results, key=lambda r: r["categories"]["performance"]["score"])[len(results) // 2]
        version = median.get("lighthouseVersion", version)
        pages.append(lighthouse_page(median, perf))
    if not pages:
        return {"status": "error", "reason": "; ".join(f"{e['url']}: {e['reason']}" for e in errors) or "no Lighthouse results"}

    def mean(key, sub="scores"):
        vals = [p[sub][key] for p in pages if p[sub].get(key) is not None]
        return round(statistics.mean(vals), 3 if key == "cls" else 0 if sub == "metrics" else 1) if vals else None

    failed_checks = {a["id"] for p in pages for a in p["accessibility_failed"]}
    return {
        "tool": f"Lighthouse {version}, {form_factor}, median of {runs} runs per page",
        "measures": measures,
        "source": web_source(ctx),
        "form_factor": form_factor,
        "pages": pages,
        "errors": errors,
        "performance": mean("performance"),
        "accessibility": mean("accessibility"),
        "best_practices": mean("best-practices"),
        "seo": mean("seo"),
        "lcp_ms": mean("lcp_ms", "metrics"),
        "tbt_ms": mean("tbt_ms", "metrics"),
        "cls": mean("cls", "metrics"),
        "accessibility_checks_failed": len(failed_checks),
    }


# ─── a11y: Playwright + axe crawl of the live site ──────────────────────────
# Lighthouse checks one page as loaded. This step samples pages per section
# from the sitemap and, on each, runs axe at desktop and phone width, opens
# menus and toggles and checks again, and tabs through with the keyboard.
# Read-only: the crawler aborts every non-GET request. See tools/a11y/crawl.mjs.

A11Y_DIR = ROOT / "tools" / "a11y"
A11Y_IMPACTS = ["critical", "serious", "moderate", "minor"]


@step
def s_a11y(ctx):
    web = ctx.cfg.get("web") or {}
    if not (A11Y_DIR / "node_modules" / "@axe-core" / "playwright").exists():
        return skipped("Playwright/axe not installed: cd tools/a11y && PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install")
    urls, measures = web_urls(ctx)
    if not urls:
        return skipped(measures) if not ctx.local_error else {"status": "error", "reason": measures}
    crawl = {"max_pages": 25, "per_section": 2, "toggles": 4, "keyboard_tabs": 40, "delay_ms": 500, **(web.get("crawl") or {})}
    cfg_path = ctx.raw / "a11y-config.json"
    cfg_path.write_text(json.dumps({"start_urls": urls, **crawl}))
    code, out, err = run(["node", A11Y_DIR / "crawl.mjs", cfg_path], cwd=A11Y_DIR, log=ctx.raw / "a11y.log")
    try:
        data = json.loads(out)
    except ValueError:
        return {"status": "error", "reason": f"crawler exit {code}: {err.strip()[-300:]}"}
    (ctx.raw / "a11y.json").write_text(json.dumps(data, indent=1))
    pages, issues = data["pages"], data["issues"]
    scanned = [p for p in pages if not p.get("error")]
    if not scanned:
        return {"status": "error", "reason": "no page loaded: " + "; ".join(p["error"] for p in pages)[:300]}

    rules = {}
    for i in issues:
        r = rules.setdefault(i["rule"], {"rule": i["rule"], "impact": i["impact"], "help": i["help"],
                                         "help_url": i.get("help_url"), "wcag": i.get("wcag", []),
                                         "kind": i["kind"], "issues": 0, "pages": set()})
        r["issues"] += 1
        r["pages"].update(i["pages"])
    rule_rows = sorted(({**r, "pages": len(r["pages"])} for r in rules.values()),
                       key=lambda r: (A11Y_IMPACTS.index(r["impact"]) if r["impact"] in A11Y_IMPACTS else 9, -r["pages"], -r["issues"]))
    by_impact = Counter(i["impact"] for i in issues)
    kb = [p["keyboard"] for p in scanned if p.get("keyboard")]
    return {
        "tool": f"Playwright + axe-core ({', '.join(crawl.get('axe_tags', ['WCAG 2.2 A/AA']))}), desktop and phone width, "
                f"menus/toggles opened, keyboard walk of {crawl['keyboard_tabs']} Tab stops",
        "measures": measures,
        "source": web_source(ctx),
        "page_source": data["page_source"],
        "sitemap_pages": data["candidates"],
        "pages_scanned": len(scanned),
        "pages_failed": [{"url": p["url"], "error": p["error"]} for p in pages if p.get("error")],
        "pages": [{"url": p["url"], "via": p["via"], "violations": p.get("violations"), "toggles_opened": p.get("toggles_opened", []),
                   "keyboard": p.get("keyboard")} for p in scanned],
        "issues_total": len(issues),
        "by_impact": {k: by_impact.get(k, 0) for k in A11Y_IMPACTS},
        "critical_serious": by_impact.get("critical", 0) + by_impact.get("serious", 0),
        "critical_serious_per_page": round((by_impact.get("critical", 0) + by_impact.get("serious", 0)) / len(scanned), 2),
        "pages_with_skip_link_pct": pct(sum(1 for k in kb if k.get("skip_link")), len(kb)),
        "keyboard_traps": sum(1 for i in issues if i["rule"] == "keyboard-trap"),
        "rules": rule_rows,
        "top_issues": [{k: i.get(k) for k in ("id", "rule", "impact", "help", "selector", "label", "html", "state", "help_url")}
                       | {"pages": len(i["pages"]), "example_page": i["pages"][0]} for i in issues[:60]],
    }


@step
def s_design(ctx):
    from design import run_design  # local module
    return run_design(ctx)


@step
def s_practices(ctx):
    from practices import run_practices  # local module
    result = run_practices(ctx)
    if not ctx.is_git:
        result["note"] += (" Not a git repository: the copy leaves out dotfiles, so .gitignore, hooks, "
                           ".editorconfig and .github/ read as missing.")
    return result


@step
def s_guidance(ctx):
    from guidance import run_guidance  # local package
    return run_guidance(ctx)


@step
def s_modules(ctx):
    from modules import run_modules  # local module
    return run_modules(ctx)


@step
def s_mmi_review(ctx):
    from mmi_review import run_mmi_review  # local module
    return run_mmi_review(ctx)


@step
def s_mmi(ctx):
    from mmi import run_mmi  # local module
    return run_mmi(ctx)


def skipped_in_history(name, ctx):
    """Live-site steps and the AI reviews are left out of trend snapshots; the code map and the MMI
    reviewer too, except for apps with an MMI description, whose trend needs them."""
    if name in HISTORY_MMI_STEPS:
        from mmi import mmi_description  # local module
        return mmi_description(ctx.name) is None
    return name in HISTORY_SKIP


@step
def s_subapps(ctx):
    from subapps import run_subapps, window_commits  # local module
    conf_path = ROOT / "config" / "smells.json"
    return run_subapps(ctx, smells_conf=json.loads(conf_path.read_text()) if conf_path.exists() else {},
                       commits=window_commits(ctx, git, WINDOW_DAYS))


@step
def s_architecture_review(ctx):
    from architecture_review import run_architecture_review  # local module
    return run_architecture_review(ctx)


@step
def s_narrative(ctx):
    from narrative import run_narrative  # local module
    return run_narrative(ctx)


STEP_FUNCS = {
    "size": s_size, "complexity": s_complexity, "duplication": s_duplication, "phpcs": s_phpcs,
    "smells": s_smells, "comments": s_comments, "phpstan": s_phpstan, "phpmetrics": s_phpmetrics, "architecture": s_architecture, "design": s_design, "semgrep": s_semgrep, "logging": s_logging, "secrets": s_secrets, "webroot": s_webroot, "slim": s_slim, "wpauth": s_wpauth,
    "dependencies": s_dependencies, "vendored_libs": s_vendored_libs, "js_lint": s_js_lint, "typecheck": s_typecheck, "tests": s_tests, "git_health": s_git_health,
    "web": s_web,
    "a11y": s_a11y,
    "practices": s_practices,
    "guidance": s_guidance,
    "modules": s_modules,
    "mmi_review": s_mmi_review,
    "subapps": s_subapps,
    "mmi": s_mmi,
    "architecture_review": s_architecture_review,
    "narrative": s_narrative,
}


# ─── tool versions ──────────────────────────────────────────────────────────

def tool_versions():
    def first_line(cmd):
        try:
            _, out, err = run(cmd)
            return (out or err).strip().splitlines()[0]
        except (OSError, IndexError):
            return "missing"
    # The default PHPCS base for this setup (a target can still name its own).
    php_defaults = json.loads((ROOT / "targets.json").read_text()).get("defaults", {}).get("php", {})
    phpcs_base = php_base(php_defaults, "phpcs_base", PHPCS_BASE)
    _, sha, _ = run(["git", "-C", phpcs_base.parent, "log", "-1", "--format=%h", "--", phpcs_base.name])
    return {
        "phpcs-base": base_label(phpcs_base) + (f" @ {sha.strip()}" if sha.strip() else ""),
        "phpcs": first_line([VENDOR / "bin" / "phpcs", "--version"]),
        "phpstan": first_line([VENDOR / "bin" / "phpstan", "--version"]),
        "phpmetrics": first_line([VENDOR / "bin" / "phpmetrics", "--version"]),
        "lizard": first_line([VENV_BIN / "lizard", "--version"]),
        "semgrep": first_line([VENV_BIN / "semgrep", "--version"]),
        "gitleaks": first_line(["gitleaks", "version"]),
        "php": first_line(["php", "-v"]),
        "lighthouse": first_line([LIGHTHOUSE, "--version"]) if LIGHTHOUSE.exists() else "missing",
        "application-viewer": viewer_version(),
    }


def viewer_version():
    """The viewer isn't published, so the last commit that changed it (and +dirty for local edits) is what pins it.

    It lives in tools/, so that's the last commit touching its folder, not this repo's HEAD.
    """
    if not VIEWER_CLI.exists():
        return "missing"
    version = json.loads((APPLICATION_VIEWER / "package.json").read_text()).get("version", "?")
    _, sha, _ = run(["git", "-C", APPLICATION_VIEWER, "log", "-1", "--format=%h", "--", "."])
    _, dirty, _ = run(["git", "-C", APPLICATION_VIEWER, "status", "--porcelain", "--", "src"])
    return f"{version} @ {sha.strip() or 'unknown'}{'+dirty' if dirty.strip() else ''}"


# ─── main ───────────────────────────────────────────────────────────────────

def load_target(name):
    conf = json.loads((ROOT / "targets.json").read_text())
    if name not in conf["targets"]:
        raise SystemExit(f"unknown target {name!r}; known: {', '.join(conf['targets'])}")
    cfg = deep_merge(conf["defaults"], conf["targets"][name])
    repo = (ROOT / conf["workspace_root"] / cfg["repo"]).resolve()
    return cfg, repo


REF_HELP = ("branch or commit to read instead of the target's usual one: TARGET=REF (repeatable), "
            "or just REF when one target is named")


def ref_overrides(values, names=None) -> dict:
    """--ref values as {target: ref}. A bare REF needs exactly one named target."""
    known = json.loads((ROOT / "targets.json").read_text())["targets"]
    out = {}
    for v in values or []:
        target, sep, ref = v.partition("=")
        if not sep:
            if not names or len(names) != 1:
                raise SystemExit(f"--ref {v}: name the target as TARGET={v}, or name exactly one target")
            target, ref = names[0], v
        if target not in known:
            raise SystemExit(f"--ref {v}: unknown target {target!r}")
        if names and target not in names:
            raise SystemExit(f"--ref {v}: {target} isn't one of the targets named")
        if not ref:
            raise SystemExit(f"--ref {v}: no ref given")
        out[target] = ref
    return out


def export_tree(repo, ref, dest):
    """Check out `ref` into `dest` without writing to `repo`.

    Not `git archive`: it honours export-ignore, which repos use to drop tests
    and tooling from their packages, so the audit would silently miss them.
    A shared clone borrows the target's objects read-only; its .git is removed
    afterwards so no tool mistakes the export for the target repo.
    """
    if dest.exists():
        shutil.rmtree(dest)
    code, _, err = run(["git", "-C", repo, "rev-parse", "--verify", f"{ref}^{{commit}}"])
    if code:
        raise SystemExit(f"{repo}: ref {ref!r} not found ({err.strip()})")
    for cmd in (["git", "clone", "--quiet", "--shared", "--no-checkout", repo, dest],
                ["git", "-C", dest, "-c", "advice.detachedHead=false", "checkout", "--quiet", ref]):
        code, _, err = run(cmd)
        if code:
            raise SystemExit(f"export failed: {' '.join(map(str, cmd[:3]))}: {err.strip()[:300]}")
    shutil.rmtree(dest / ".git")


WORKTREE = "working-tree"
KEEP_DOTFILES = {".eslintrc", ".eslintrc.js", ".eslintrc.json", ".prettierrc", ".prettierrc.js", ".editorconfig"}


def is_git_root(repo):
    code, out, _ = run(["git", "-C", repo, "rev-parse", "--show-toplevel"])
    return code == 0 and Path(out.strip()).resolve() == repo.resolve()


def copy_worktree(repo, dest, exclude):
    """For a target not in git: copy it, minus excluded dirs, dot dirs and local .env files."""
    if dest.exists():
        shutil.rmtree(dest)

    def ignore(_dir, names):
        return {n for n in names
                if n in exclude or n.startswith(".env") or (n.startswith(".") and n not in KEEP_DOTFILES)}
    shutil.copytree(repo, dest, ignore=ignore, symlinks=True)
    latest = max((f.stat().st_mtime for f in dest.rglob("*") if f.is_file()), default=0)
    return dt.date.fromtimestamp(latest).isoformat() if latest else ""


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("target")
    ap.add_argument("--ref", help="branch or commit to audit instead of the target's ref in targets.json")
    ap.add_argument("--fetch", action="store_true", help="git fetch the target's remote first")
    ap.add_argument("--only", help=f"comma-separated subset of: {','.join(STEPS)}")
    ap.add_argument("--history", action="store_true",
                    help="a trend snapshot of a past commit (use with --ref): written to reports/<target>/history/, "
                         "live-site and architecture steps left out, time windows end at the commit's date")
    args = ap.parse_args()

    cfg, repo = load_target(args.target)
    workdir = ROOT / "work" / args.target
    src = workdir / "src"
    if is_git_root(repo):
        ref = args.ref or cfg["ref"]
        if args.fetch:
            run(["git", "-C", repo, "fetch", "--quiet", "origin"])
        _, sha, _ = run(["git", "-C", repo, "rev-parse", ref])
        sha = sha.strip()
        if args.history:
            # A snapshot gets its own work dir, removed afterwards, so a regular
            # run of the same target (which re-exports work/<target>/) can't
            # swap the tree out from under it.
            workdir = ROOT / "work" / f"{args.target}@{sha[:8]}"
            src = workdir / "src"
        _, commit_date, _ = run(["git", "-C", repo, "log", "-1", "--format=%cs", sha])
        print(f"→ exporting {repo.name} @ {ref} ({sha[:8]})")
        export_tree(repo, sha, src)
        label = sha[:8]
    else:
        ref = sha = WORKTREE
        print(f"→ {repo.name} is not a git repository; copying its working tree")
        commit_date = copy_worktree(repo, src, set(cfg.get("exclude", [])))
        label = "worktree"

    if args.history:
        if label == "worktree":
            raise SystemExit("--history needs a git repository: a working tree has no past commits")
        out = ROOT / "reports" / args.target / "history" / f"{commit_date.strip()}-{label}"
    else:
        out = ROOT / "reports" / args.target / f"{dt.date.today().isoformat()}-{label}"
    if args.only and not out.exists() and not args.history:
        # Re-running some steps on another day: add them to that commit's latest report.
        same = sorted((ROOT / "reports" / args.target).glob(f"*-{label}"))
        if same:
            out = same[-1]
    ctx = Ctx(args.target, cfg, repo, sha, sha, src, out, workdir)
    if label != "worktree" and cfg.get("coverage") and not args.history:
        set_commit_times(repo, sha, src)  # so the viewer's stale-coverage check compares real edit times
    ctx.coverage = stage_coverage(repo, src, cfg.get("coverage", []), history=args.history)
    if args.history:
        ctx.history = True
        ctx.as_of = dt.date.fromisoformat(commit_date.strip())
    # --only re-runs some steps of an existing report; keep the rest of it.
    if args.only and (out / "summary.json").exists():
        ctx.results = json.loads((out / "summary.json").read_text())["results"]
    # --only wins; else a target's own "steps" (dormant repos run a subset).
    wanted = args.only.split(",") if args.only else cfg.get("steps", STEPS)
    if args.history:
        # The live site is today's, not the commit's; the architecture map and the AI review are slow and ungraded
        # (the map and the MMI reviewer still run for apps with an MMI description).
        wanted = [w for w in wanted if not skipped_in_history(w, ctx)]
    try:
        for name in STEPS:
            if name not in wanted and name != "size":
                continue
            print(f"→ {name} …", flush=True)
            ctx.results[name] = STEP_FUNCS[name](ctx)
            status = ctx.results[name]["status"]
            if status != "ok":
                print(f"   {status}: {ctx.results[name].get('reason', '')[:160]}")
            if name == "a11y":
                stop_local_app(ctx)  # web and a11y are done with it
    finally:
        stop_local_app(ctx)

    summary = {
        "target": args.target,
        "repo": str(repo.relative_to((ROOT / json.loads((ROOT / 'targets.json').read_text())['workspace_root']).resolve())),
        "tier": cfg.get("tier"),
        "ref": ref,
        "sha": sha,
        "commit_date": commit_date.strip(),
        "audited_on": dt.date.today().isoformat(),
        **({"history": True} if args.history else {}),
        "paths": cfg["paths"],
        "test_paths": cfg.get("test_paths", []),
        "exclude": sorted(ctx.prod_exclude),
        "tools": tool_versions(),
        "results": ctx.results,
    }
    (out / "summary.json").write_text(json.dumps(summary, indent=2, default=str))
    from report import render_markdown  # local module
    (out / "summary.md").write_text(render_markdown(summary))
    if args.history:
        shutil.rmtree(workdir, ignore_errors=True)
    print(f"✓ {out.relative_to(ROOT)}/summary.md")


if __name__ == "__main__":
    main()
