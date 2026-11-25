"""Delivery and engineering-practice checks for one exported target.

Reads files only: the CI configuration, manifests, lockfiles and dotfiles of
the audited ref. Nothing is run and no API is called, so what the CI service
does with them (branch permissions, required builds, run history) is out of
sight and said so.

CI scripts are classified by what their commands run, never by step names:
a step called "Build and Test" that only runs `npm run build` tests nothing.
`npm run x`, `composer x` and `make x` are followed into package.json,
composer.json and the Makefile beside them (tracking `cd`), a few levels deep;
a target that can't be followed (a Makefile included from vendor/) is judged
by its name, and the evidence says so.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from ruamel.yaml import YAML

# What a command does, judged from its text after scripts are followed.
KINDS = {
    "lint": re.compile(r"\b(phpcs|eslint|stylelint|parallel-lint|php -l|php-cs-fixer\b.*--dry-run|prettier\b.*--check"
                       r"|wp-scripts lint|markdownlint|biome (check|lint)|pint --test)\b"),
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
        m = re.match(r"^(?:npm|pnpm)\s+(?:run(?:-script)?\s+)?([\w:.-]+)|^yarn\s+(?:run\s+)?([\w:.-]+)", c)
        if m:
            name = m.group(1) or m.group(2)
            if name in ("test", "t") or name not in NPM_BUILTIN:
                name = "test" if name == "t" else name
                pkg = self._json(cwd, "package.json") or {}
                body = (pkg.get("scripts") or {}).get(name)
                if body:
                    for part in split_commands(body):
                        out += [(t, v or f"npm {name}") for t, v in self.expand(part, cwd, depth + 1)]
                else:
                    out.append((f"__unresolved__ {name}", f"npm {name}"))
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
    src = ctx.src
    resolver = Resolver(src)
    systems = []
    if (src / "bitbucket-pipelines.yml").is_file():
        systems.append(bitbucket(src, resolver))
    if (src / ".github" / "workflows").is_dir():
        systems.append(github(src, resolver))
    if (src / "netlify.toml").is_file():
        systems.append(netlify(src, resolver))
    for other in (".gitlab-ci.yml", "Jenkinsfile", ".circleci/config.yml", "azure-pipelines.yml", "amplify.yml", "buddy.yml"):
        if (src / other).exists():
            systems.append({"system": other, "file": other, "pipelines": [], "note": "present; this audit doesn't parse it"})

    pipes = [p for s in systems for p in s.get("pipelines", []) if "error" not in p]
    auto = [p for p in pipes if p.get("automatic")]
    on_change = [p for p in auto if p["kind"] in ("default", "pull-requests") or p.get("pull_requests")
                 or (p["kind"] == "github" and not p.get("pattern"))]
    checks_auto = sorted({c for p in auto for c in p["checks"]})
    checks_on_change = sorted({c for p in on_change for c in p["checks"]})

    def evidence_for(kind):
        for p in auto:
            for s in p["steps"]:
                if kind in s["evidence"]:
                    return f"{p['trigger']} → {s['name']}: {s['evidence'][kind]}"
        return None

    prod_branch = (ctx.cfg.get("production_ref") or ctx.cfg.get("ref") or "origin/main").removeprefix("origin/")
    prod = [p for p in auto if p["deploys"] and (p["kind"] in ("branches", "default", "github") and branch_matches(p["pattern"], prod_branch))]
    # Most specific match wins (Bitbucket runs the named branch's pipeline, not default).
    prod.sort(key=lambda p: (p["pattern"] is None, p["kind"] == "default"))
    prod_pipe = prod[0] if prod else None
    any_deploy = any(p["deploys"] for p in pipes)
    pr_checks = sorted({c for p in auto if p["kind"] == "pull-requests" or p.get("pull_requests") for c in p["checks"]})

    if prod_pipe is None:
        gate_ok, gate_ev = None, ("deploys, but not from the production branch " + prod_branch if any_deploy
                                  else "no deploy step found in CI")
    elif prod_pipe["deploy_gated"]:
        gate_ok, gate_ev = True, f"{prod_pipe['trigger']}: {', '.join(prod_pipe['checks'])} run before the deploy step"
    elif pr_checks:
        gate_ok, gate_ev = True, (f"{prod_pipe['trigger']} deploys without checks, but pull requests run "
                                  f"{', '.join(pr_checks)}. Only gated if Bitbucket's merge checks require a passing build, "
                                  "which this audit can't see.")
    else:
        gate_ok, gate_ev = False, f"{prod_pipe['trigger']} deploys with no lint, static analysis or tests before it"

    m = manifests(ctx)
    lock_missing, lock_present = [], []
    for f in m["composer.json"]:
        (lock_present if (f.parent / "composer.lock").is_file() else lock_missing).append(ctx.rel(f))
    for f in m["package.json"]:
        has = any((f.parent / n).is_file() for n in ("package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"))
        (lock_present if has else lock_missing).append(ctx.rel(f))

    committed_deps = []
    for f in m["composer.json"]:
        comp = load_json(f) or {}
        vdir = (comp.get("config") or {}).get("vendor-dir", "vendor")
        if (comp.get("require") or comp.get("require-dev")) and (f.parent / vdir).is_dir():
            committed_deps.append(ctx.rel(f.parent / vdir))
    for f in m["package.json"]:
        if (f.parent / "node_modules").is_dir():
            committed_deps.append(ctx.rel(f.parent / "node_modules"))

    php_pin, node_pin = [], []
    for f in m["composer.json"]:
        comp = load_json(f) or {}
        if (comp.get("require") or {}).get("php") or ((comp.get("config") or {}).get("platform") or {}).get("php"):
            php_pin.append(ctx.rel(f))
    for f in m["package.json"]:
        pkg = load_json(f) or {}
        if (pkg.get("engines") or {}).get("node") or (pkg.get("volta") or {}).get("node"):
            node_pin.append(ctx.rel(f))
    for name in (".nvmrc", ".node-version", ".tool-versions"):
        for d in {src} | {f.parent for f in m["package.json"]}:
            if (d / name).is_file():
                node_pin.append(ctx.rel(d / name))
    has_php = any(f.suffix == ".php" for f in ctx.prod_files)
    has_node = bool(m["package.json"])
    pin_parts = []
    if has_php:
        pin_parts.append(("PHP", php_pin))
    if has_node:
        pin_parts.append(("Node", node_pin))

    gi_text = "\n".join(p.read_text(errors="replace") for p in walk(src, ctx.exclude) if p.name == ".gitignore")
    env_files = sorted(ctx.rel(p) for p in walk(src, ctx.exclude)
                       if p.name.startswith(".env") and not ENV_EXAMPLE_RE.search(p.name)) if ctx.is_git else []
    env_ignored = bool(ENV_IGNORE_RE.search(gi_text))
    # Only a project that reads .env files needs them ignored: one with an
    # example file beside its code, or a dotenv library.
    env_examples = [p for p in walk(src, ctx.exclude) if p.name.startswith(".env") and ENV_EXAMPLE_RE.search(p.name)]
    dotenv_dep = any(re.search(r'"(vlucas/phpdotenv|symfony/dotenv|dotenv|dotenv-webpack|gatsby-plugin-env-variables)"',
                               f.read_text(errors="replace")) for f in m["composer.json"] + m["package.json"])
    uses_env = bool(env_files or env_examples or dotenv_dep)
    if env_files:
        env_ok, env_ev = False, "committed: " + ", ".join(env_files[:5])
    elif uses_env:
        env_ok = env_ignored
        env_ev = ".gitignore covers .env" if env_ignored else (
            "uses .env files, but .gitignore doesn't list .env" if gi_text else "uses .env files, but there's no .gitignore")
    else:
        env_ok, env_ev = None, "no .env files or dotenv library"

    readme = next((src / n for n in ("README.md", "README.markdown", "README.txt", "README", "readme.md", "Readme.md")
                   if (src / n).is_file()), None)
    readme_text = readme.read_text(errors="replace") if readme else ""
    readme_setup = bool(SETUP_RE.search(readme_text)) or bool(re.search(r"```(sh|bash|shell|console)?\s*\n.*\b(npm|composer|make|docker|wp|yarn) ", readme_text))

    def exists(*names):
        return [n for n in names if (src / n).exists()]

    hooks = exists(".husky", ".pre-commit-config.yaml", "lefthook.yml", "lefthook.yaml", "captainhook.json", "grumphp.yml", ".githooks")
    for f in m["package.json"]:
        pkg = load_json(f) or {}
        if pkg.get("husky") or pkg.get("lint-staged") or pkg.get("simple-git-hooks"):
            hooks.append(f"{ctx.rel(f)} (git hooks)")
    standards = exists("phpcs.xml", "phpcs.xml.dist", ".phpcs.xml", ".phpcs.xml.dist", "phpstan.neon", "phpstan.neon.dist",
                       "psalm.xml", "eslint.config.js", "eslint.config.mjs", ".eslintrc", ".eslintrc.js", ".eslintrc.json",
                       ".eslintrc.cjs", ".stylelintrc", ".stylelintrc.json", "tsconfig.json", ".prettierrc", "biome.json")
    for p in ctx.cfg.get("paths", []):
        d = src / p
        if d.is_dir():
            standards += [f"{p}/{n}" for n in ("phpcs.xml", "phpcs.xml.dist", "phpstan.neon", "phpstan.neon.dist",
                                               "eslint.config.js", "eslint.config.mjs", ".eslintrc.js", ".eslintrc.json")
                          if (d / n).is_file()]
    local_env = exists("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", ".wp-env.json",
                       ".lando.yml", ".ddev", "Makefile", ".devcontainer", "Vagrantfile")
    ai_context = exists("CLAUDE.md", "AGENTS.md", ".lattice", ".cursorrules", ".github/copilot-instructions.md")

    ci_ok = bool(pipes)
    checks = [
        check("ci_config", "Delivery", "CI configuration in the repository", ci_ok,
              ", ".join(f"{s['system']} ({s['file']})" for s in systems) or "none found",
              why="Without CI, every check depends on someone remembering to run it."),
        check("ci_lint", "Delivery", "CI runs a linter or coding standard", "lint" in checks_auto,
              evidence_for("lint") or "no phpcs, eslint, stylelint or similar in an automatic pipeline",
              why="Catches escaping, naming and standards issues before review."),
        check("ci_static", "Delivery", "CI runs static analysis", "static" in checks_auto,
              evidence_for("static") or "no phpstan, psalm or tsc in an automatic pipeline",
              why="Type errors and impossible conditions found without running the code."),
        check("ci_tests", "Delivery", "CI runs automated tests", "tests" in checks_auto,
              evidence_for("tests") or "no phpunit, jest, playwright or similar in an automatic pipeline",
              why="The only check that shows the code still does what it should."),
        check("ci_on_change", "Delivery", "Checks run on every push or pull request", bool(checks_on_change) if ci_ok else False,
              (", ".join(checks_on_change) + " on " + ", ".join(sorted({p['trigger'] for p in on_change if p['checks']})))
              if checks_on_change else "checks run only on deploy branches or by hand" if checks_auto else "no automatic checks",
              why="Problems found on the branch, before they reach a deploy branch, are cheapest to fix."),
        check("deploy_automated", "Delivery", f"Production ({prod_branch}) deploys from CI", True if prod_pipe else (None if not any_deploy else False),
              prod_pipe["trigger"] if prod_pipe else "no automated production deploy found (plugins and libraries usually have none)",
              graded=False, why="A scripted deploy is repeatable; a hand deploy depends on who does it."),
        check("deploy_gated", "Delivery", "Production deploy waits on checks", gate_ok, gate_ev,
              why="An ungated deploy ships whatever reached the branch, broken or not."),
        check("ci_security", "Delivery", "CI scans for secrets or vulnerable dependencies", any(p["security_scan"] for p in auto),
              evidence_for("security") or "no gitleaks, composer/npm audit or similar", graded=False,
              why="Leaked keys and known-vulnerable packages caught when they arrive."),
        check("lockfiles", "Reproducibility", "Every manifest has a lockfile", (not lock_missing) if (lock_missing or lock_present) else None,
              ("missing beside: " + ", ".join(lock_missing)) if lock_missing else (", ".join(lock_present) or "no composer.json or package.json"),
              why="Without one, each install can pull different versions than were tested."),
        check("runtime_pinned", "Reproducibility", "PHP / Node version declared", all(v for _, v in pin_parts) if pin_parts else None,
              "; ".join(f"{lang}: {', '.join(v) if v else 'not declared'}" for lang, v in pin_parts) or "no PHP or Node code",
              why="States which runtime the code was written and tested for."),
        check("deps_not_committed", "Reproducibility", "Dependencies installed at build, not committed", not committed_deps,
              ("committed: " + ", ".join(committed_deps)) if committed_deps else "no vendor/ or node_modules/ beside a manifest",
              why="Committed dependencies hide what version is really running and bloat every diff."),
        check("env_ignored", "Security", ".env files ignored and none committed", env_ok, env_ev,
              why="A committed .env is a leaked credential."),
        check("readme_setup", "Documentation", "README explains setup", bool(readme) and readme_setup,
              (f"{readme.name}: has setup/install instructions" if readme_setup else f"{readme.name}: no setup section or commands") if readme else "no README",
              why="A new developer should be able to run the project from the README alone."),
        check("standards_config", "Developer experience", "Coding standards defined in the repository", bool(standards),
              ", ".join(dict.fromkeys(standards)) or "no phpcs, phpstan, eslint or tsconfig file",
              why="Everyone's editor and CI hold the code to the same rules."),
        check("local_env", "Developer experience", "Scripted local environment", bool(local_env),
              ", ".join(local_env) or "no docker-compose, wp-env, Lando, DDEV or Makefile",
              why="Same stack for everyone; 'works on my machine' goes away."),
        check("git_hooks", "Developer experience", "Pre-commit hooks", bool(hooks), ", ".join(hooks) or "none",
              why="Fast checks before a commit leaves the laptop."),
        check("editorconfig", "Developer experience", ".editorconfig", (src / ".editorconfig").is_file(),
              ".editorconfig" if (src / ".editorconfig").is_file() else "none",
              why="Indentation and line endings agree across editors, so diffs show real changes."),
        check("ai_context", "Documentation", "AI assistant context (CLAUDE.md, AGENTS.md, .lattice/)", bool(ai_context),
              ", ".join(ai_context) or "none", graded=False,
              why="Gives coding assistants the project's conventions instead of guesses."),
        *logging_checks(ctx, m),
    ]

    graded = [c for c in checks if c["graded"] and c["ok"] is not None]
    passed = sum(1 for c in graded if c["ok"])
    hygiene = [c for c in graded if c["group"] != "Delivery"]
    return {
        "tool": "file checks only; nothing in the target is run",
        "ci": {
            "systems": systems,
            "production_branch": prod_branch,
            "checks_automatic": checks_auto,
            "checks_on_change": checks_on_change,
            "checks_on_pull_requests": pr_checks,
            "ci_check_count": len({"lint", "static", "tests"} & set(checks_auto)),
            "production_deploy": prod_pipe["trigger"] if prod_pipe else None,
            "production_deploy_gated": gate_ok,
        },
        "checks": checks,
        "passed": passed,
        "applicable": len(graded),
        "score_pct": round(100 * passed / len(graded), 1) if graded else None,
        "hygiene_pct": round(100 * sum(c["ok"] for c in hygiene) / len(hygiene), 1) if hygiene else None,
        "note": "Read from the audited ref's files. Branch permissions, required builds and pipeline run history "
                "live in Bitbucket and need its API, so they aren't checked.",
    }
