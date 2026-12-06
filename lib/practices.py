"""Delivery and engineering-practice checks for one exported target.

Reads files only: the CI configuration, manifests, lockfiles and dotfiles of
the audited ref. Nothing is run and no API is called, so what the CI service
does with them (branch permissions, required builds, run history) is out of
sight and said so.

CI scripts are classified by what their commands run, never by step names:
a step called "Build and Test" that only runs `npm run build` tests nothing.
`npm run x`, `composer x` and `make x` are followed into package.json,
composer.json and the Makefile beside them (tracking `cd`), a few levels deep,
and `turbo run x` into each workspace package's own `x` script;
a target that can't be followed (a Makefile included from vendor/) is judged
by its name, and the evidence says so.
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from ruamel.yaml import YAML

# What a command does, judged from its text after scripts are followed.
KINDS = {
    "lint": re.compile(r"\b(phpcs|eslint|oxlint|stylelint|parallel-lint|php -l|php-cs-fixer\b.*--dry-run"
                       r"|prettier\b.*--check|wp-scripts lint|markdownlint|biome (check|lint)|deno lint"
                       r"|pint --test)\b"),
    "static": re.compile(r"\b(phpstan|psalm|phan|tsc\b(?!.*--watch)|vue-tsc|flow check)\b"),
    "tests": re.compile(r"\b(phpunit|pest|jest|vitest|mocha|playwright test|cypress run|codecept|behat"
                        r"|wp-scripts test(-unit-js|-e2e)?|ava|karma start|node --test)\b"),
    "security": re.compile(r"(\b(gitleaks|trufflehog|snyk|semgrep|trivy|composer audit|npm audit|yarn audit|osv-scanner)\b"
                           r"|git-secrets-scan|security-scan)"),
}
DEPLOY_RE = re.compile(
    r"(pipe:\s*\S*(deploy|rsync|sftp|scp|ftp|ssh-run|aws-s3|aws-code|aws-elasticbeanstalk|azure|firebase|heroku|netlify)"
    r"|\b(rsync|scp|lftp|sftp)\b|\bgit push\b|\b(firebase|netlify|vercel|wrangler|surge) deploy\b|\bvercel --prod\b"
    r"|\baws s3 (sync|cp)\b|\bgatsby-plugin-s3 deploy\b|\bwp-?engine\b)", re.I)
# Fallback for a script target that can't be followed: its name.
NAME_HINTS = [("tests", re.compile(r"test|spec|e2e")), ("lint", re.compile(r"lint|\bcs\b|sniff|style")),
              ("static", re.compile(r"stan|analy[sz]|types?check|tsc"))]
COMPOSER_BUILTIN = {"install", "update", "require", "remove", "dump-autoload", "dumpautoload", "config", "global",
                    "self-update", "validate", "show", "outdated", "create-project", "diagnose", "clear-cache",
                    "check-platform-reqs", "run-script", "exec", "audit", "licenses", "depends", "why", "bump", "fund",
                    "archive", "status", "reinstall", "init", "search", "suggests", "prohibits", "why-not", "-v"}
NPM_BUILTIN = {"install", "ci", "i", "add", "audit", "cache", "config", "exec", "link", "pack", "publish", "rebuild",
               "uninstall", "update", "version", "prune", "dedupe", "set", "view", "ls", "outdated", "fund"}
MAX_DEPTH = 5
WRAPPER_RE = re.compile(r"^(?:(?:\$\([A-Z_]+\)|\$\{[A-Z_]+\}|[A-Z_][A-Z0-9_]*=\S*|sudo|exec|env)\s+)+")

# Any .gitignore line (not a `!` exception) whose pattern ends in .env, .env*, .env.local …
ENV_IGNORE_RE = re.compile(r"^[ \t]*[^!#\s][^\n]*\.env(\*|\.\*|\.local)?[ \t]*$|^[ \t]*/?\.env", re.M)
ENV_EXAMPLE_RE = re.compile(r"\.(example|dist|sample|template|defaults?|ci|test(ing)?)$|\.env\.[a-z]+\.example$", re.I)
SETUP_RE = re.compile(r"^#+.*\b(setup|set up|install|installation|getting started|local|develop(ment|ing)?|quick ?start|running|build)\b",
                      re.I | re.M)


def load_yaml(path):
    try:
        return YAML(typ="safe", pure=True).load(path.read_text(errors="replace"))
    except Exception as exc:  # noqa: BLE001 - a broken file is a finding, not a crash
        return {"__error__": f"{type(exc).__name__}: {str(exc)[:200]}"}


def load_json(path):
    try:
        return json.loads(path.read_text(errors="replace"))
    except (OSError, ValueError):
        return None


# ─── following scripts ──────────────────────────────────────────────────────

class Resolver:
    """Expands `npm run x`, `composer x` and `make x` into what they run."""

    def __init__(self, root: Path):
        self.root = root
        self._makefiles = {}
        self._workspaces = None

    def _json(self, d, name):
        p = self.root / d / name
        return load_json(p) if p.is_file() else None

    def _make_targets(self, d):
        if d in self._makefiles:
            return self._makefiles[d]
        targets = {}
        p = self.root / d / "Makefile"
        if p.is_file():
            cur = None
            for line in p.read_text(errors="replace").splitlines():
                m = re.match(r"^([A-Za-z0-9_.%/-]+(?:\s+[A-Za-z0-9_.%/-]+)*)\s*::?(?!=)\s*(.*)$", line)
                if m and not line.startswith("\t"):
                    names = m.group(1).split()
                    deps = [x for x in m.group(2).split("#")[0].split() if not x.startswith("|")]
                    cur = names
                    for n in names:
                        targets.setdefault(n, {"deps": [], "recipe": []})["deps"] += deps
                elif line.startswith("\t") and cur:
                    for n in cur:
                        targets[n]["recipe"].append(line.strip())
                elif line.strip() and not line.startswith("\t"):
                    cur = None
        self._makefiles[d] = targets
        return targets

    def expand(self, cmd, cwd, depth=0):
        """Return [(text, via)] for a command: itself plus whatever it runs."""
        out = [(cmd, None)]
        if depth >= MAX_DEPTH:
            return out
        # Wrappers that only choose where a command runs: `$(RUN) composer x`,
        # `${NODE} npm run y`, `CI=1 npm test`. (The full text is classified too,
        # so a `docker compose run … phpunit` line still counts.)
        c = WRAPPER_RE.sub("", cmd.strip())
        tasks = turbo_tasks(c)
        if tasks is not None:
            return out + self._expand_turbo(tasks, depth)
        m = re.match(r"^(npm|pnpm)\s+(?:run(?:-script)?\s+)?([\w:.-]+)|^(yarn)\s+(?:run\s+)?([\w:.-]+)", c)
        if m:
            runner, name = m.group(1) or m.group(3), m.group(2) or m.group(4)
            if name in ("test", "t") or name not in NPM_BUILTIN:
                name = "test" if name == "t" else name
                pkg = self._json(cwd, "package.json") or {}
                body = (pkg.get("scripts") or {}).get(name)
                if body:
                    for part in split_commands(body):
                        out += [(t, v or f"{runner} {name}") for t, v in self.expand(part, cwd, depth + 1)]
                else:
                    out.append((f"__unresolved__ {name}", f"{runner} {name}"))
            return out
        m = re.match(r"^(?:php\s+\S*composer(?:\.phar)?|composer)\s+(?:run(?:-script)?\s+)?([\w:.-]+)", c)
        if m and m.group(1) not in COMPOSER_BUILTIN:
            name = m.group(1)
            comp = self._json(cwd, "composer.json") or {}
            body = (comp.get("scripts") or {}).get(name)
            if body:
                for part in body if isinstance(body, list) else [body]:
                    part = str(part)
                    if part.startswith("@"):
                        part = "composer " + part[1:].replace("putenv", "").strip()
                    for p in split_commands(part):
                        out += [(t, v or f"composer {name}") for t, v in self.expand(p, cwd, depth + 1)]
            else:
                out.append((f"__unresolved__ {name}", f"composer {name}"))
            return out
        m = re.match(r"^(?:\$\(MAKE\)|make)\b(.*)$", c)
        if m:
            targets = self._make_targets(cwd)
            names = [a for a in m.group(1).split() if not a.startswith("-") and "=" not in a and not a.startswith('"')]
            for name in names or ["__default__"]:
                t = targets.get(name)
                if not t:
                    out.append((f"__unresolved__ {name}", f"make {name}"))
                    continue
                for dep in t["deps"]:
                    out += [(x, v or f"make {name}") for x, v in self.expand(f"make {dep}", cwd, depth + 1)]
                for r in t["recipe"]:
                    for p in split_commands(r.lstrip("@-+")):
                        out += [(x, v or f"make {name}") for x, v in self.expand(p, cwd, depth + 1)]
            return out
        return out

    def _expand_turbo(self, tasks, depth):
        """`turbo run x` runs each workspace package's own `x` script: follow every one."""
        out = []
        if self._workspaces is None:
            self._workspaces = workspace_dirs(self.root)
        for task in tasks:
            dirs = [d for d in self._workspaces
                    if task in ((self._json(d, "package.json") or {}).get("scripts") or {})]
            if not dirs:
                out.append((f"__unresolved__ {task}", f"turbo {task}"))
            for d in dirs:
                # The `npm run x` below is this resolver's own doing, not the
                # pipeline's: the step ran `turbo run x`, so that is what the
                # evidence says. A script that runs a further script of its own
                # keeps its own label.
                for text, via in self.expand(f"npm run {task}", d, depth + 1):
                    out.append((text, f"turbo {task}" if via in (None, f"npm {task}") else via))
        return out


TURBO_RE = re.compile(r"^(?:npx\s+|pnpm\s+(?:exec\s+)?|yarn\s+)?turbo\s+(.*)$")
# Turbo flags that take their value as the next word (`--filter web`), so it isn't read as a task.
TURBO_VALUE_FLAGS = {"--filter", "-F", "--concurrency", "--cache-dir", "--graph", "--log-order", "--output-logs",
                     "--env-mode", "--cache", "--profile", "--summarize", "--ui"}


def turbo_tasks(cmd):
    """Task names of a `turbo [run] a b --filter=x` command, or None when it isn't turbo."""
    m = TURBO_RE.match(cmd)
    if not m:
        return None
    args = m.group(1).split()
    if args and args[0] == "run":
        args = args[1:]
    tasks, skip = [], False
    for a in args:
        if skip:
            skip = False
        elif a.startswith("-"):
            skip = a in TURBO_VALUE_FLAGS
        elif re.fullmatch(r"[\w:.-]+", a):
            tasks.append(a)
    return tasks


def workspace_dirs(root: Path):
    """Workspace package folders (relative, posix) from pnpm-workspace.yaml or package.json `workspaces`."""
    pnpm, pkg = root / "pnpm-workspace.yaml", root / "package.json"
    if pnpm.is_file():
        doc = load_yaml(pnpm)
        patterns = (doc.get("packages") or []) if isinstance(doc, dict) else []
    else:
        ws = (load_json(pkg) or {}).get("workspaces") if pkg.is_file() else None
        patterns = ws.get("packages", []) if isinstance(ws, dict) else (ws or [])
    dirs = set()
    for pat in patterns:
        if not isinstance(pat, str) or pat.startswith("!"):
            continue
        for d in root.glob(pat.strip().rstrip("/")):
            if (d / "package.json").is_file() and "node_modules" not in d.parts:
                dirs.add(d.relative_to(root).as_posix())
    return sorted(dirs)


def split_commands(text):
    return [p.strip() for p in re.split(r"&&|\|\||;|\n", str(text)) if p.strip()]


def classify(items):
    """{kind: evidence} for the expanded commands of one step."""
    found = {}
    for text, via in items:
        low = text.lower()
        if low.startswith("__unresolved__"):
            name = low.split(None, 1)[1]
            for kind, rx in NAME_HINTS:
                if rx.search(name):
                    found.setdefault(kind, f"{via} (not followed: judged by its name)")
            continue
        for kind, rx in KINDS.items():
            if rx.search(low):
                found.setdefault(kind, f"{text.strip()[:90]}" + (f"  ← {via}" if via else ""))
    return found


# ─── CI configurations ──────────────────────────────────────────────────────

def step_scripts(step):
    """Script lines of a Bitbucket step, pipes rendered as `pipe: name`."""
    lines = []
    for key in ("script", "after-script"):
        for item in step.get(key) or []:
            if isinstance(item, dict) and "pipe" in item:
                lines.append(f"pipe: {item['pipe']}")
            elif isinstance(item, str):
                lines.append(item)
    return lines


def walk_bitbucket(seq):
    """Flatten a pipeline's list into stages: each stage a list of steps run together."""
    stages = []
    for item in seq or []:
        if not isinstance(item, dict):
            continue
        if "step" in item:
            stages.append([item["step"] or {}])
        elif "parallel" in item:
            par = item["parallel"]
            par = par.get("steps", []) if isinstance(par, dict) else par
            stages.append([p.get("step") or {} for p in par or [] if isinstance(p, dict)])
        elif "stage" in item:
            st = item["stage"] or {}
            stages.append([p.get("step") or {} for p in st.get("steps", []) if isinstance(p, dict)])
    return stages


def analyse_steps(stages, resolver, root_dir=""):
    """Classify each stage's steps; a deploy is gated when checks ran in an earlier stage."""
    out, checks_before = [], set()
    gated, deploys = None, []
    for i, stage in enumerate(stages):
        stage_checks, stage_deploy = set(), False
        for st in stage:
            cwd, items = root_dir, []
            for line in step_scripts(st):
                for part in split_commands(line):
                    m = re.match(r"^cd\s+(\S+)$", part)
                    if m:
                        cwd = str(Path(cwd, m.group(1)).as_posix()).replace("/./", "/")
                        cwd = normpath(cwd)
                        continue
                    items += resolver.expand(part, cwd)
            found = classify(items)
            is_deploy = bool(st.get("deployment")) or any(DEPLOY_RE.search(t) for t, _ in items if not t.startswith("__"))
            out.append({"stage": i + 1, "name": st.get("name") or "(unnamed step)",
                        "checks": sorted(k for k in found if k != "security"),
                        "security_scan": "security" in found, "deploys": is_deploy,
                        "deployment": st.get("deployment"), "evidence": found,
                        "manual": st.get("trigger") == "manual"})
            stage_checks |= {k for k in found if k in ("lint", "static", "tests")}
            stage_deploy |= is_deploy
        if stage_deploy:
            deploys.append(i)
            if gated is None:
                gated = bool(checks_before)
        checks_before |= stage_checks
    return out, (gated if deploys else None)


def normpath(p):
    parts = []
    for seg in p.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            if parts:
                parts.pop()
            continue
        parts.append(seg)
    return "/".join(parts)


def bitbucket(src, resolver):
    path = src / "bitbucket-pipelines.yml"
    doc = load_yaml(path)
    if not isinstance(doc, dict):
        return {"file": path.name, "error": "not a YAML mapping"}
    if "__error__" in doc:
        return {"file": path.name, "error": doc["__error__"]}
    pipelines = []
    for kind, block in (doc.get("pipelines") or {}).items():
        if kind == "default":
            entries = [("every push", None, block)]
        elif isinstance(block, dict):
            entries = [(f"{kind}: {pat}", pat, seq) for pat, seq in block.items()]
        else:
            continue
        for label, pattern, seq in entries:
            if isinstance(seq, dict):  # custom pipelines may carry variables + steps
                seq = seq.get("steps", [])
            steps, gated = analyse_steps(walk_bitbucket(seq), resolver)
            pipelines.append({
                "trigger": label, "kind": kind, "pattern": pattern,
                "automatic": kind in ("default", "branches", "pull-requests", "tags"),
                "checks": sorted({c for s in steps for c in s["checks"]}),
                "security_scan": any(s["security_scan"] for s in steps),
                "deploys": any(s["deploys"] for s in steps), "deploy_gated": gated,
                "steps": steps,
            })
    return {"system": "Bitbucket Pipelines", "file": path.name, "pipelines": pipelines}


def github(src, resolver):
    pipelines = []
    for wf in sorted((src / ".github" / "workflows").glob("*.y*ml")):
        doc = load_yaml(wf)
        if not isinstance(doc, dict) or "__error__" in doc:
            pipelines.append({"trigger": wf.name, "error": (doc or {}).get("__error__", "not a mapping")})
            continue
        on = doc.get("on", doc.get(True))  # YAML 1.1 reads a bare `on:` as true
        events = list(on) if isinstance(on, (dict, list)) else [on]
        branches = []
        if isinstance(on, dict):
            for ev in ("push", "pull_request"):
                branches += ((on.get(ev) or {}) if isinstance(on.get(ev), dict) else {}).get("branches", []) or []
        stages = []
        for job in (doc.get("jobs") or {}).values():
            if not isinstance(job, dict):
                continue
            lines = [s.get("run") or (f"pipe: {s['uses']}" if s.get("uses") else "") for s in job.get("steps") or []]
            stages.append([{"name": job.get("name"), "script": [l for l in lines if l],
                            "deployment": job.get("environment")}])
        steps, gated = analyse_steps(stages, resolver)
        pipelines.append({
            "trigger": f"{wf.name}: {', '.join(map(str, events))}", "kind": "github",
            "pattern": ",".join(branches) or None,
            "automatic": any(e in ("push", "pull_request", "pull_request_target") for e in events),
            "pull_requests": "pull_request" in events,
            "checks": sorted({c for s in steps for c in s["checks"]}),
            "security_scan": any(s["security_scan"] for s in steps),
            "deploys": any(s["deploys"] for s in steps), "deploy_gated": gated, "steps": steps,
        })
    return {"system": "GitHub Actions", "file": ".github/workflows/", "pipelines": pipelines}


def netlify(src, resolver):
    text = (src / "netlify.toml").read_text(errors="replace")
    m = re.search(r'^\s*command\s*=\s*"(.*)"', text, re.M)
    cmd = m.group(1) if m else ""
    base = re.search(r'^\s*base\s*=\s*"(.*)"', text, re.M)
    cwd = normpath(base.group(1)) if base else ""
    items = [x for p in split_commands(cmd) for x in resolver.expand(p, cwd)]
    found = classify(items)
    checks = sorted(k for k in found if k != "security")
    step = {"stage": 1, "name": "Netlify build", "checks": checks, "security_scan": "security" in found,
            "deploys": True, "evidence": found, "manual": False}
    return {"system": "Netlify", "file": "netlify.toml", "pipelines": [{
        "trigger": "every push (Netlify build)", "kind": "default", "pattern": None, "automatic": True,
        "checks": checks, "security_scan": "security" in found, "deploys": True,
        # Netlify publishes only if the build command exits 0, so checks in it gate the deploy.
        "deploy_gated": bool(checks), "steps": [step]}]}


def branch_matches(pattern, branch):
    if pattern is None:
        return True
    rx = "^" + re.escape(pattern).replace(r"\*\*", ".*").replace(r"\*", "[^/]*").replace(r"\{", "(").replace(r"\}", ")").replace(",", "|") + "$"
    return bool(re.match(rx, branch))


# ─── checklist ──────────────────────────────────────────────────────────────

def manifests(ctx):
    """composer.json / package.json in the team's own code (production paths and the root)."""
    found = {"composer.json": [], "package.json": []}
    candidates = [ctx.src / n for n in found] + [f for f in ctx.prod_files if f.name in found]
    for f in sorted(set(candidates)):
        if f.is_file() and "vendor" not in f.parts and "node_modules" not in f.parts:
            found[f.name].append(f)
    return found


def walk(root, exclude):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in exclude and d not in ("vendor", "node_modules", ".git")]
        for f in filenames:
            yield Path(dirpath) / f


def check(id_, group, label, ok, evidence, graded=True, why=""):
    return {"id": id_, "group": group, "label": label, "ok": ok, "evidence": evidence, "graded": graded, "why": why}


# Error tracking / APM: a dependency, or the SDK being started in code.
TRACKER_DEP_RE = re.compile(r"^(sentry/|@sentry/|bugsnag/|@bugsnag/|rollbar/|rollbar$|honeybadger|@honeybadger-io/|newrelic|@newrelic/"
                            r"|dd-trace|datadog/|@datadog/|airbrake|@airbrake/|raygun|elastic/apm|elastic-apm|@elastic/apm|logrocket"
                            r"|highlight\.run|@highlight-run/)", re.I)
TRACKER_CODE_RE = re.compile(r"\\?Sentry\\init\s*\(|Sentry\.init\s*\(|\bBugsnag(\\Client::make|\.start)\b|\bRollbar::init\b"
                             r"|\bnewrelic_(notice_error|set_appname)\b|\bdd_trace\b|\bHoneybadger\\")
TRACKER_PLUGIN_DIRS = {"wp-sentry-integration", "wp-sentry", "bugsnag", "rollbar", "wp-rollbar", "honeybadger-application-monitoring"}
LOGGER_DEP_RE = re.compile(r"^(monolog/monolog|psr/log|winston|pino|bunyan|loglevel)$", re.I)
# Config that shows PHP errors to visitors.
DISPLAY_CONFIG_RE = re.compile(r"^(wp-config.*\.php|\.htaccess|\.user\.ini|php\.ini)$", re.I)
DISPLAY_SKIP_RE = re.compile(r"sample|example|local|dev|test|dist", re.I)
DISPLAY_ON_RES = [
    re.compile(r"""define\(\s*['"]WP_DEBUG_DISPLAY['"]\s*,\s*true""", re.I),
    re.compile(r"""ini_set\(\s*['"]display_errors['"]\s*,\s*['"]?(1|on|true)\b""", re.I),
    re.compile(r"^\s*php_(flag|value)\s+display_errors\s+(on|1)\b", re.I | re.M),
    re.compile(r"^\s*display_errors\s*=\s*(on|1|true)\b", re.I | re.M),
]
WP_DEBUG_ON_RE = re.compile(r"""define\(\s*['"]WP_DEBUG['"]\s*,\s*true""", re.I)
WP_DEBUG_DISPLAY_OFF_RE = re.compile(r"""define\(\s*['"]WP_DEBUG_DISPLAY['"]\s*,\s*false""", re.I)


def logging_checks(ctx, m):
    """Error tracking, logging through a logger, and errors kept off the page."""
    src = ctx.src
    deps = {}
    for f in m["composer.json"]:
        deps.update({k: ctx.rel(f) for k in ((load_json(f) or {}).get("require") or {})})
    for f in m["package.json"]:
        deps.update({k: ctx.rel(f) for k in ((load_json(f) or {}).get("dependencies") or {})})
    trackers = [f"{k} ({v})" for k, v in deps.items() if TRACKER_DEP_RE.search(k)]
    trackers += [f"plugin {ctx.rel(p)}" for p in walk(src, ctx.exclude) if p.name == "readme.txt" and p.parent.name in TRACKER_PLUGIN_DIRS]
    if not trackers:
        for f in ctx.prod_files:
            if f.suffix not in (".php", ".js", ".ts", ".mjs", ".jsx", ".tsx"):
                continue
            try:
                text = f.read_text(errors="replace") if f.stat().st_size < 300_000 else ""
            except OSError:
                continue
            if text:
                hit = TRACKER_CODE_RE.search(text)
                if hit:
                    trackers.append(f"{hit.group(0).strip('( ')} in {ctx.rel(f)}")
                    break

    lg = ctx.results.get("logging") or {}
    log_calls = lg.get("log_calls") or {}
    logger_deps = [k for k in deps if LOGGER_DEP_RE.search(k)]
    if lg.get("status") == "ok" and not log_calls and not logger_deps:
        logger_ok, logger_ev = None, "no log calls"
    elif lg.get("uses_logger") or logger_deps:
        logger_ok = True
        logger_ev = "; ".join(filter(None, [", ".join(logger_deps),
                                            ", ".join(f"{k}: {n}" for k, n in log_calls.items())]))
    elif lg.get("status") == "ok":
        logger_ok, logger_ev = False, "only " + ", ".join(f"{k}: {n}" for k, n in log_calls.items())
    else:
        logger_ok, logger_ev = None, "logging step didn't run"

    configs = [p for p in walk(src, ctx.exclude) if DISPLAY_CONFIG_RE.match(p.name) and not DISPLAY_SKIP_RE.search(p.name)]
    shown = []
    for p in configs:
        try:
            text = p.read_text(errors="replace")
        except OSError:
            continue
        if any(r.search(text) for r in DISPLAY_ON_RES) or (WP_DEBUG_ON_RE.search(text) and not WP_DEBUG_DISPLAY_OFF_RE.search(text)):
            shown.append(ctx.rel(p))
    in_code = lg.get("errors_displayed") or 0
    if shown or in_code:
        display_ok = False
        display_ev = "; ".join(filter(None, [("on in " + ", ".join(shown)) if shown else "",
                                             f"{in_code} place(s) in code (see Logging)" if in_code else ""]))
    elif configs:
        display_ok, display_ev = True, "off or unset in " + ", ".join(ctx.rel(p) for p in configs[:4])
    else:
        display_ok, display_ev = None, "no wp-config, .htaccess or php.ini in the repository, and no code turns it on"

    return [
        check("errors_hidden", "Security", "PHP errors not shown to visitors", display_ok, display_ev,
              why="Error text on the page gives away file paths, queries and sometimes data."),
        check("error_tracking", "Monitoring", "Errors reported to an error-tracking service", bool(trackers),
              ", ".join(trackers[:4]) or "no Sentry, Bugsnag, Rollbar, New Relic or similar in dependencies or code "
              "(a host-level agent, e.g. New Relic on WP Engine, isn't visible from the repository)",
              graded=False, why="Someone hears about a production error without having to go looking in a log file."),
        check("structured_logging", "Monitoring", "Logs through a logger with levels, not bare error_log", logger_ok, logger_ev,
              graded=False, why="Levels and one place to configure them make logs searchable and keep debug noise out of production."),
    ]


def run_practices(ctx):
    """The delivery and engineering-practice checklist for one exported target."""
    ci = Pipelines(ci_systems(ctx.src), production_branch(ctx.cfg))
    m = manifests(ctx)
    files = list(walk(ctx.src, ctx.exclude))
    checks = [
        *delivery_checks(ci),
        lockfile_check(ctx, m),
        runtime_check(ctx, m),
        committed_deps_check(ctx, m),
        env_check(ctx, m, files),
        readme_check(ctx.src),
        *developer_checks(ctx, m),
        *logging_checks(ctx, m),
    ]
    return practices_result(ci, checks)


# ─── CI pipelines ───────────────────────────────────────────────────────────

OTHER_CI_FILES = (".gitlab-ci.yml", "Jenkinsfile", ".circleci/config.yml", "azure-pipelines.yml", "amplify.yml", "buddy.yml")


def ci_systems(src):
    """Each CI system configured in the repository, with its pipelines where this audit can parse them."""
    resolver = Resolver(src)
    systems = []
    if (src / "bitbucket-pipelines.yml").is_file():
        systems.append(bitbucket(src, resolver))
    if (src / ".github" / "workflows").is_dir():
        systems.append(github(src, resolver))
    if (src / "netlify.toml").is_file():
        systems.append(netlify(src, resolver))
    systems += [{"system": other, "file": other, "pipelines": [], "note": "present; this audit doesn't parse it"}
                for other in OTHER_CI_FILES if (src / other).exists()]
    return systems


def production_branch(cfg):
    return (cfg.get("production_ref") or cfg.get("ref") or "origin/main").removeprefix("origin/")


def runs_on_change(pipeline):
    """Runs on every push or pull request, not only on named deploy branches."""
    return (pipeline["kind"] in ("default", "pull-requests") or pipeline.get("pull_requests")
            or (pipeline["kind"] == "github" and not pipeline.get("pattern")))


@dataclass
class Pipelines:
    """The parsed pipelines of every CI system, and what they say about checks and the production deploy."""
    systems: list
    production_branch: str

    @cached_property
    def parsed(self):
        return [p for s in self.systems for p in s.get("pipelines", []) if "error" not in p]

    @cached_property
    def automatic(self):
        return [p for p in self.parsed if p.get("automatic")]

    @cached_property
    def on_change(self):
        return [p for p in self.automatic if runs_on_change(p)]

    @cached_property
    def checks_automatic(self):
        return sorted({c for p in self.automatic for c in p["checks"]})

    @cached_property
    def checks_on_change(self):
        return sorted({c for p in self.on_change for c in p["checks"]})

    @cached_property
    def checks_on_pull_requests(self):
        return sorted({c for p in self.automatic if p["kind"] == "pull-requests" or p.get("pull_requests")
                       for c in p["checks"]})

    @cached_property
    def any_deploy(self):
        return any(p["deploys"] for p in self.parsed)

    @cached_property
    def production(self):
        """The automatic pipeline that deploys the production branch, or None."""
        candidates = [p for p in self.automatic if p["deploys"] and p["kind"] in ("branches", "default", "github")
                      and branch_matches(p["pattern"], self.production_branch)]
        # Most specific match wins (Bitbucket runs the named branch's pipeline, not default).
        candidates.sort(key=lambda p: (p["pattern"] is None, p["kind"] == "default"))
        return candidates[0] if candidates else None

    def evidence_for(self, kind):
        """The first automatic step found running `kind`, as "trigger → step: command"."""
        for p in self.automatic:
            for s in p["steps"]:
                if kind in s["evidence"]:
                    return f"{p['trigger']} → {s['name']}: {s['evidence'][kind]}"
        return None

    @cached_property
    def gate(self):
        """(ok, evidence): whether the production deploy waits on checks."""
        prod = self.production
        if prod is None:
            return None, ("deploys, but not from the production branch " + self.production_branch if self.any_deploy
                          else "no deploy step found in CI")
        if prod["deploy_gated"]:
            return True, f"{prod['trigger']}: {', '.join(prod['checks'])} run before the deploy step"
        if self.checks_on_pull_requests:
            return True, (f"{prod['trigger']} deploys without checks, but pull requests run "
                          f"{', '.join(self.checks_on_pull_requests)}. Only gated if Bitbucket's merge checks require "
                          "a passing build, which this audit can't see.")
        return False, f"{prod['trigger']} deploys with no lint, static analysis or tests before it"


# (kind, label, evidence when missing, why) for the checks CI should run on its own.
CI_CHECK_KINDS = [
    ("lint", "CI runs a linter or coding standard", "no phpcs, eslint, oxlint, stylelint or similar in an automatic pipeline",
     "Catches escaping, naming and standards issues before review."),
    ("static", "CI runs static analysis", "no phpstan, psalm or tsc in an automatic pipeline",
     "Type errors and impossible conditions found without running the code."),
    ("tests", "CI runs automated tests", "no phpunit, jest, playwright or similar in an automatic pipeline",
     "The only check that shows the code still does what it should."),
]


def delivery_checks(ci):
    prod = ci.production
    gate_ok, gate_ev = ci.gate
    return [
        check("ci_config", "Delivery", "CI configuration in the repository", bool(ci.parsed),
              ", ".join(f"{s['system']} ({s['file']})" for s in ci.systems) or "none found",
              why="Without CI, every check depends on someone remembering to run it."),
        *[check(f"ci_{kind}", "Delivery", label, kind in ci.checks_automatic, ci.evidence_for(kind) or missing, why=why)
          for kind, label, missing, why in CI_CHECK_KINDS],
        check("ci_on_change", "Delivery", "Checks run on every push or pull request", bool(ci.checks_on_change),
              on_change_evidence(ci),
              why="Problems found on the branch, before they reach a deploy branch, are cheapest to fix."),
        check("deploy_automated", "Delivery", f"Production ({ci.production_branch}) deploys from CI",
              True if prod else (False if ci.any_deploy else None),
              prod["trigger"] if prod else "no automated production deploy found (plugins and libraries usually have none)",
              graded=False, why="A scripted deploy is repeatable; a hand deploy depends on who does it."),
        check("deploy_gated", "Delivery", "Production deploy waits on checks", gate_ok, gate_ev,
              why="An ungated deploy ships whatever reached the branch, broken or not."),
        check("ci_security", "Delivery", "CI scans for secrets or vulnerable dependencies",
              any(p["security_scan"] for p in ci.automatic),
              ci.evidence_for("security") or "no gitleaks, composer/npm audit or similar", graded=False,
              why="Leaked keys and known-vulnerable packages caught when they arrive."),
    ]


def on_change_evidence(ci):
    if ci.checks_on_change:
        triggers = sorted({p["trigger"] for p in ci.on_change if p["checks"]})
        return ", ".join(ci.checks_on_change) + " on " + ", ".join(triggers)
    return "checks run only on deploy branches or by hand" if ci.checks_automatic else "no automatic checks"


# ─── reproducibility ────────────────────────────────────────────────────────

NPM_LOCKFILES = ("package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json")
NODE_VERSION_FILES = (".nvmrc", ".node-version", ".tool-versions")


def lockfile_check(ctx, m):
    present, missing, in_workspace = [], [], []
    # A workspace package (pnpm/yarn/npm workspaces) is locked by the root's lockfile, not one of its own.
    root_lock = next((n for n in NPM_LOCKFILES if (ctx.src / n).is_file()), None)
    workspaces = set(workspace_dirs(ctx.src)) if root_lock else set()
    for f in m["composer.json"]:
        (present if (f.parent / "composer.lock").is_file() else missing).append(ctx.rel(f))
    for f in m["package.json"]:
        if any((f.parent / n).is_file() for n in NPM_LOCKFILES):
            present.append(ctx.rel(f))
        elif Path(ctx.rel(f.parent)).as_posix() in workspaces:
            in_workspace.append(ctx.rel(f))
        else:
            missing.append(ctx.rel(f))
    if missing:
        evidence = "missing beside: " + ", ".join(missing)
    else:
        evidence = ", ".join(present) or "no composer.json or package.json"
        if in_workspace:
            evidence += f"; {len(in_workspace)} workspace package{'s' * (len(in_workspace) != 1)} locked by the root {root_lock}"
    present += in_workspace
    return check("lockfiles", "Reproducibility", "Every manifest has a lockfile",
                 (not missing) if (missing or present) else None, evidence,
                 why="Without one, each install can pull different versions than were tested.")


def runtime_check(ctx, m):
    langs = []
    if any(f.suffix == ".php" for f in ctx.prod_files):
        langs.append(("PHP", php_pins(ctx, m)))
    if m["package.json"]:
        langs.append(("Node", node_pins(ctx, m)))
    return check("runtime_pinned", "Reproducibility", "PHP / Node version declared",
                 all(pins for _, pins in langs) if langs else None,
                 "; ".join(f"{lang}: {', '.join(pins) if pins else 'not declared'}" for lang, pins in langs)
                 or "no PHP or Node code",
                 why="States which runtime the code was written and tested for.")


def php_pins(ctx, m):
    """composer.json files that require a PHP version or set the platform's."""
    pins = []
    for f in m["composer.json"]:
        comp = load_json(f) or {}
        if (comp.get("require") or {}).get("php") or ((comp.get("config") or {}).get("platform") or {}).get("php"):
            pins.append(ctx.rel(f))
    return pins


def node_pins(ctx, m):
    """package.json engines or volta entries, then version files at the root or beside a package.json."""
    pins = []
    for f in m["package.json"]:
        pkg = load_json(f) or {}
        if (pkg.get("engines") or {}).get("node") or (pkg.get("volta") or {}).get("node"):
            pins.append(ctx.rel(f))
    for name in NODE_VERSION_FILES:
        for d in {ctx.src} | {f.parent for f in m["package.json"]}:
            if (d / name).is_file():
                pins.append(ctx.rel(d / name))
    return pins


def committed_deps_check(ctx, m):
    def committed_dir(d):
        # A folder the audit installed itself (vendor/ for PHPStan) was never in the repository.
        return d.is_dir() and d not in ctx.installed

    committed = []
    for f in m["composer.json"]:
        comp = load_json(f) or {}
        vendor = (comp.get("config") or {}).get("vendor-dir", "vendor")
        if (comp.get("require") or comp.get("require-dev")) and committed_dir(f.parent / vendor):
            committed.append(ctx.rel(f.parent / vendor))
    for f in m["package.json"]:
        if committed_dir(f.parent / "node_modules"):
            committed.append(ctx.rel(f.parent / "node_modules"))
    return check("deps_not_committed", "Reproducibility", "Dependencies installed at build, not committed", not committed,
                 ("committed: " + ", ".join(committed)) if committed else "no vendor/ or node_modules/ beside a manifest",
                 why="Committed dependencies hide what version is really running and bloat every diff.")


# ─── .env files ─────────────────────────────────────────────────────────────

DOTENV_DEP_RE = re.compile(r'"(vlucas/phpdotenv|symfony/dotenv|dotenv|dotenv-webpack|gatsby-plugin-env-variables)"')


def env_check(ctx, m, files):
    gitignore = "\n".join(p.read_text(errors="replace") for p in files if p.name == ".gitignore")
    # Without git the copy leaves .env files out, so none can be seen as committed.
    committed = sorted(ctx.rel(p) for p in files
                       if p.name.startswith(".env") and not ENV_EXAMPLE_RE.search(p.name)) if ctx.is_git else []
    ignored = bool(ENV_IGNORE_RE.search(gitignore))
    if committed:
        ok, evidence = False, "committed: " + ", ".join(committed[:5])
    elif reads_env_files(m, files):
        ok = ignored
        evidence = ".gitignore covers .env" if ignored else (
            "uses .env files, but .gitignore doesn't list .env" if gitignore else "uses .env files, but there's no .gitignore")
    else:
        ok, evidence = None, "no .env files or dotenv library"
    return check("env_ignored", "Security", ".env files ignored and none committed", ok, evidence,
                 why="A committed .env is a leaked credential.")


def reads_env_files(m, files):
    """Only a project that reads .env files needs them ignored: one with an
    example file beside its code, or a dotenv library."""
    has_example = any(p.name.startswith(".env") and ENV_EXAMPLE_RE.search(p.name) for p in files)
    return has_example or any(DOTENV_DEP_RE.search(f.read_text(errors="replace"))
                              for f in m["composer.json"] + m["package.json"])


# ─── documentation and developer experience ─────────────────────────────────

README_NAMES = ("README.md", "README.markdown", "README.txt", "README", "readme.md", "Readme.md")
SETUP_COMMAND_RE = re.compile(r"```(sh|bash|shell|console)?\s*\n.*\b(npm|composer|make|docker|wp|yarn) ")
HOOK_FILES = (".husky", ".pre-commit-config.yaml", "lefthook.yml", "lefthook.yaml", "captainhook.json", "grumphp.yml",
              ".githooks")
STANDARDS_FILES = ("phpcs.xml", "phpcs.xml.dist", ".phpcs.xml", ".phpcs.xml.dist", "phpstan.neon", "phpstan.neon.dist",
                   "psalm.xml", "eslint.config.js", "eslint.config.mjs", ".eslintrc", ".eslintrc.js", ".eslintrc.json",
                   ".eslintrc.cjs", ".oxlintrc.json", ".stylelintrc", ".stylelintrc.json", "tsconfig.json",
                   ".prettierrc", "biome.json")
# Looked for inside each production path too (a plugin with its own phpcs.xml).
PATH_STANDARDS_FILES = ("phpcs.xml", "phpcs.xml.dist", "phpstan.neon", "phpstan.neon.dist",
                        "eslint.config.js", "eslint.config.mjs", ".eslintrc.js", ".eslintrc.json",
                        ".oxlintrc.json")
LOCAL_ENV_FILES = ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", ".wp-env.json",
                   ".lando.yml", ".ddev", "Makefile", ".devcontainer", "Vagrantfile")
# Compose variants at the root: docker-compose.dev.yml, compose.test.yaml, docker-compose.override.yml …
COMPOSE_VARIANT_RE = re.compile(r"^(docker-)?compose\.[\w.-]+\.ya?ml$", re.I)


def present(src, names):
    return [n for n in names if (src / n).exists()]


def local_env_files(src):
    found = present(src, LOCAL_ENV_FILES)
    return found + sorted(f.name for f in src.iterdir() if f.is_file() and COMPOSE_VARIANT_RE.match(f.name))


def readme_check(src):
    readme = next((src / n for n in README_NAMES if (src / n).is_file()), None)
    text = readme.read_text(errors="replace") if readme else ""
    has_setup = bool(SETUP_RE.search(text)) or bool(SETUP_COMMAND_RE.search(text))
    if not readme:
        evidence = "no README"
    elif has_setup:
        evidence = f"{readme.name}: has setup/install instructions"
    else:
        evidence = f"{readme.name}: no setup section or commands"
    return check("readme_setup", "Documentation", "README explains setup", bool(readme) and has_setup, evidence,
                 why="A new developer should be able to run the project from the README alone.")


def developer_checks(ctx, m):
    src = ctx.src
    standards, local_env, hooks = standards_files(ctx), local_env_files(src), git_hooks(ctx, m)
    has_editorconfig = (src / ".editorconfig").is_file()
    return [
        check("standards_config", "Developer experience", "Coding standards defined in the repository", bool(standards),
              ", ".join(dict.fromkeys(standards)) or "no phpcs, phpstan, eslint or tsconfig file",
              why="Everyone's editor and CI hold the code to the same rules."),
        check("local_env", "Developer experience", "Scripted local environment", bool(local_env),
              ", ".join(local_env) or "no docker-compose, wp-env, Lando, DDEV or Makefile",
              why="Same stack for everyone; 'works on my machine' goes away."),
        check("git_hooks", "Developer experience", "Pre-commit hooks", bool(hooks), ", ".join(hooks) or "none",
              why="Fast checks before a commit leaves the laptop."),
        check("editorconfig", "Developer experience", ".editorconfig", has_editorconfig,
              ".editorconfig" if has_editorconfig else "none",
              why="Indentation and line endings agree across editors, so diffs show real changes."),
    ]


def standards_files(ctx):
    """Standards config at the root, then inside each production path (may repeat; callers dedupe)."""
    found = present(ctx.src, STANDARDS_FILES)
    for p in ctx.cfg.get("paths", []):
        d = ctx.src / p
        if d.is_dir():
            found += [f"{p}/{n}" for n in PATH_STANDARDS_FILES if (d / n).is_file()]
    return found


def git_hooks(ctx, m):
    hooks = present(ctx.src, HOOK_FILES)
    for f in m["package.json"]:
        pkg = load_json(f) or {}
        if pkg.get("husky") or pkg.get("lint-staged") or pkg.get("simple-git-hooks"):
            hooks.append(f"{ctx.rel(f)} (git hooks)")
    return hooks


# ─── result ─────────────────────────────────────────────────────────────────

def practices_result(ci, checks):
    graded = [c for c in checks if c["graded"] and c["ok"] is not None]
    passed = sum(1 for c in graded if c["ok"])
    hygiene = [c for c in graded if c["group"] != "Delivery"]
    return {
        "tool": "file checks only; nothing in the target is run",
        "ci": {
            "systems": ci.systems,
            "production_branch": ci.production_branch,
            "checks_automatic": ci.checks_automatic,
            "checks_on_change": ci.checks_on_change,
            "checks_on_pull_requests": ci.checks_on_pull_requests,
            "ci_check_count": len({"lint", "static", "tests"} & set(ci.checks_automatic)),
            "production_deploy": ci.production["trigger"] if ci.production else None,
            "production_deploy_gated": ci.gate[0],
        },
        "checks": checks,
        "passed": passed,
        "applicable": len(graded),
        "score_pct": round(100 * passed / len(graded), 1) if graded else None,
        "hygiene_pct": round(100 * sum(c["ok"] for c in hygiene) / len(hygiene), 1) if hygiene else None,
        "note": "Read from the audited ref's files. Branch permissions, required builds and pipeline run history "
                "live in Bitbucket and need its API, so they aren't checked.",
    }
