"""The webroot step: what a browser could request directly from the audited tree.

Code-level scanners (semgrep, PHPCS) judge what a file does, not where it sits.
This step finds the folder a web server would serve and lists what in it can be
requested by URL when it shouldn't be:

- command-line scripts (cron jobs, scripts/, anything reading $argv) that run on
  request with no php_sapi_name() check: anyone with the URL can trigger them;
- other PHP that runs code when requested but takes no request input, so it was
  probably meant to be included, not visited (WordPress files without the
  ABSPATH guard count here at low severity: they usually just fatal);
- data, config, backup and key files, and committed vendor/ or node_modules/.

It reads only what's committed (`git ls-tree` of the audited commit), so a
vendor/ the audit installed itself never counts. A folder whose .htaccess denies
all requests is treated as protected. Server config (vhost, nginx) isn't in the
repo, so a finding is a lead to check against the server, not proof.
"""

from __future__ import annotations

import json
import re
import subprocess
from collections import Counter
from pathlib import Path

from concerns import tag
from design import reason_near

SCANNER = Path(__file__).resolve().parent / "webroot_scan.php"

# Folder names that are a document root by convention (Slim, Laravel, Symfony, plain hosting).
PUBLIC_DIRS = ("public", "public_html", "htdocs", "httpdocs", "web", "www", "webroot")
CLI_DIRS = {"cron", "crons", "cronjobs", "cli", "scripts", "script", "bin", "jobs", "tasks", "workers",
            "console", "commands", "migrations"}
CLI_NAME_RE = re.compile(r"cron|(^|[-_.])cli([-_.]|$)", re.I)
TEMPLATE_DIRS = {"template-parts", "templates", "partials", "views", "parts", "layouts"}
EXAMPLE_RE = re.compile(r"\.(dist|example|sample|template|tpl)$", re.I)
# Files that only make sense at the top of a document root.
ROOT_SIGNS = {"index.php", "index.html", "index.htm", "robots.txt", "favicon.ico", "favicon.png", ".htaccess"}
ENTRY_NAMES = {"index.php", "slim.php", "app.php", "router.php", "wp-login.php"}
SKIP_DIRS = {".git", "wordpress", "wp-admin", "wp-includes"}
PACKAGE_DIRS = ("vendor", "node_modules")

# Files that should never be served, whatever folder they're in.
HIGH_EXT = {".env", ".pem", ".key", ".p12", ".pfx", ".sql", ".sqlite", ".sqlite3", ".db", ".bak", ".old",
            ".orig", ".swp", ".log", ".dump"}
HIGH_NAME_RE = re.compile(r"(^|/)\.env(\..+)?$|(^|/)(id_rsa|id_ed25519)$|~$|(^|/)\.htpasswd$|(^|/)auth\.json$")
# Config-like data, a finding anywhere; other data only in folders named for it.
CONFIG_EXT = {".ini", ".yml", ".yaml", ".conf", ".neon", ".toml"}
DATA_EXT = {".json", ".csv", ".xml", ".txt", ".tsv", ".xls", ".xlsx"}
DATA_DIRS = {"data", "export", "exports", "backup", "backups", "dump", "dumps", "logs", "log", "private",
             "config", "credentials", "secrets", "tmp", "uploads-private"}
# WordPress reads these from the browser side or publishes them anyway.
PUBLIC_DATA_NAMES = {"block.json", "theme.json", "manifest.json", "site.webmanifest", "robots.txt", "humans.txt", "ads.txt"}
# Reveal package versions to anyone looking for a known-vulnerable one.
MANIFEST_NAMES = {"composer.json", "composer.lock", "package.json", "package-lock.json", "yarn.lock",
                  "pnpm-lock.yaml", "phpunit.xml", "phpunit.xml.dist", "phpcs.xml", "phpstan.neon"}

DENY_RE = re.compile(r"^\s*(deny\s+from\s+all|require\s+all\s+denied)\s*$", re.I | re.M)
REWRITE_TARGET_RE = re.compile(r"^\s*RewriteRule\s+\S+\s+([\w./-]+\.php)\b", re.I | re.M)
FILES_BLOCK_RE = re.compile(r"<Files(Match)?\b.*?</Files(Match)?>", re.I | re.S)
WP_HINT_RE = re.compile(r"\badd_(action|filter)\s*\(|\bget_header\s*\(|\bget_template_part\s*\(|Plugin Name:|Theme Name:")

SEVERITY = {"high": 0, "medium": 1, "low": 2}
DETAIL_ROWS = 60


def committed_files(ctx):
    """Every file in the audited tree as a repo-relative path, from git when the target is a repo."""
    if ctx.is_git:
        out = subprocess.run(["git", "-C", str(ctx.repo), "ls-tree", "-r", "--name-only", "-z", ctx.sha],
                             capture_output=True, check=True).stdout.decode("utf-8", "replace")
        return [p for p in out.split("\0") if p]
    return sorted(str(p.relative_to(ctx.src)) for p in ctx.src.rglob("*") if p.is_file())


def under(path, root):
    return root in (".", "") or path == root or path.startswith(root.rstrip("/") + "/")


def looks_wordpress(ctx, files):
    if any("wp-content/" in f for f in files):
        return True
    php = [f for f in files if f.endswith(".php") and any(under(f, p) for p in ctx.cfg["paths"])][:400]
    hits = 0
    for f in php:
        try:
            if WP_HINT_RE.search((ctx.src / f).read_text(errors="replace")[:20000]):
                hits += 1
        except OSError:
            pass
    return hits >= max(2, 0.1 * len(php))


def web_roots(ctx, files):
    """(roots, how they were found, wordpress?) — roots are repo-relative folders a server would serve."""
    wp = looks_wordpress(ctx, files)
    conf = ctx.cfg.get("web_root")
    if conf is not None:
        return list(conf if isinstance(conf, list) else [conf]), "targets.json web_root", wp
    if wp:
        # Plugins and themes live under wp-content, which the site serves as is (a plugin's own public/ included).
        return list(ctx.cfg["paths"]), "WordPress plugin or theme (served under wp-content)", wp
    top_dirs = {f.split("/", 1)[0] for f in files if "/" in f}
    public = [d for d in PUBLIC_DIRS if d in top_dirs]
    if public:
        return public, "conventional public folder", wp
    root_signs = sorted(ROOT_SIGNS & {f.lower() for f in files if "/" not in f})
    if root_signs:
        return ["."], f"served from the repository root ({', '.join(root_signs)} at the top)", wp
    return [], None, wp


def htaccess_rules(ctx, files):
    """Folders an .htaccess denies outright, and the PHP files .htaccess rewrites send requests to."""
    denied, targets = set(), set()
    for f in files:
        if not f.endswith(".htaccess"):
            continue
        folder = f.rsplit("/", 1)[0] if "/" in f else "."
        try:
            text = (ctx.src / f).read_text(errors="replace")
        except OSError:
            continue
        # A deny inside <Files …> covers only those files (often just .htaccess itself).
        if DENY_RE.search(FILES_BLOCK_RE.sub("", text)):
            denied.add(folder)
        for t in REWRITE_TARGET_RE.findall(text):
            targets.add(t.lstrip("/") if t.startswith("/") else (t if folder == "." else f"{folder}/{t}"))
    return denied, targets


def protected(path, denied):
    return any(under(path, d) for d in denied)


def scan_php(ctx, paths):
    """Run the token scanner over PHP files in batches; returns {path: facts}, {path: error}."""
    facts, errors = {}, {}
    for i in range(0, len(paths), 200):
        batch = paths[i:i + 200]
        proc = subprocess.run(["php", "-d", "error_reporting=0", str(SCANNER), *batch], cwd=ctx.src,
                              capture_output=True)
        try:
            out = json.loads(proc.stdout.decode("utf-8", "replace"))
        except json.JSONDecodeError:
            errors.update({p: (proc.stderr.decode("utf-8", "replace").strip() or "scanner failed")[:200] for p in batch})
            continue
        facts.update(out.get("files") or {})
        errors.update(out.get("errors") or {})
    return facts, errors


def cli_like(path, fact):
    parts = path.split("/")
    return bool(CLI_DIRS & set(p.lower() for p in parts[:-1])) or bool(CLI_NAME_RE.search(parts[-1])) or fact["uses_argv"]


def classify_php(path, fact, wp, entries):
    """A finding for one PHP file, or None when requesting it is harmless or intended."""
    if not fact["runs_on_load"] or fact["guard"]:
        return None
    where = f"runs from line {fact['first_line']}: {fact['first_statement']}"
    if cli_like(path, fact):
        return {"kind": "cli_script", "severity": "high", "file": path, "line": fact["first_line"],
                "why": f"Command-line script with no php_sapi_name() check; a request runs it ({where})."}
    if path in entries or path.rsplit("/", 1)[-1] in ENTRY_NAMES:
        return None
    if fact["reads_request"]:
        return None  # a page or endpoint: meant to be visited
    if fact.get("template") or TEMPLATE_DIRS & {p.lower() for p in path.split("/")[:-1]}:
        return {"kind": "template_partial", "severity": "low", "file": path, "line": fact["first_line"],
                "why": f"Template partial that prints on its own when requested; usually harmless, but it can show "
                       f"errors or half a page ({where})."}
    if wp:
        return {"kind": "no_direct_access_guard", "severity": "low", "file": path, "line": fact["first_line"],
                "why": f"No ABSPATH check, so a direct request runs it outside WordPress ({where})."}
    return {"kind": "runs_on_load", "severity": "medium", "file": path, "line": fact["first_line"],
            "why": f"Runs code when requested but reads no request input, so it was probably meant to be "
                   f"included or run another way ({where})."}


def classify_other(path):
    name = path.rsplit("/", 1)[-1]
    lower = name.lower()
    ext = ("." + lower.rsplit(".", 1)[-1]) if "." in lower else ""
    folders = {p.lower() for p in path.split("/")[:-1]}
    # .env.dist, config.ini.example: the shape of the config without its values.
    inner = "." + lower.split(".")[-2] if lower.count(".") >= 2 else ""
    if EXAMPLE_RE.search(lower) and (lower.startswith(".env") or inner in CONFIG_EXT | HIGH_EXT | {".json"}):
        return {"kind": "example_config", "severity": "low", "file": path,
                "why": "Example config: no secrets, but it names the settings and services the app uses."}
    if ext in HIGH_EXT or HIGH_NAME_RE.search(path):
        return {"kind": "sensitive_file", "severity": "high", "file": path,
                "why": "Key, database, log, backup or environment file a browser can download."}
    if lower in MANIFEST_NAMES:
        return {"kind": "manifest", "severity": "low", "file": path,
                "why": "Lists package versions, which helps someone looking for a known-vulnerable one."}
    if ext in CONFIG_EXT:
        return {"kind": "config_file", "severity": "medium", "file": path, "why": "Configuration a browser can download."}
    if ext in DATA_EXT and folders & DATA_DIRS and lower not in PUBLIC_DATA_NAMES:
        return {"kind": "data_file", "severity": "medium", "file": path,
                "why": "Data file in a data, export or config folder a browser can download."}
    return None


def served_claim(found_by):
    """Whether "a browser can request it" rests on a known web root or a guessed one."""
    if found_by and (found_by.startswith("targets.json") or found_by.startswith("WordPress")):
        return {"state": "confirmed", "note": f"web root from {found_by}"}
    return {"state": "unchecked",
            "note": f"web root guessed ({found_by}); the server's own config isn't in the repository"}


def run_webroot(ctx):
    files = committed_files(ctx)
    roots, found_by, wp = web_roots(ctx, files)
    if not roots:
        return {"status": "skipped", "reason": "no web root: no public/ folder, WordPress code, or index/robots.txt/favicon/.htaccess at the top"}
    exclude = ctx.prod_exclude - set(PACKAGE_DIRS)
    def keep(f):
        parts = f.split("/")
        return not (set(parts[:-1]) & (SKIP_DIRS | exclude))
    served = [f for f in files if any(under(f, r) for r in roots) and keep(f)]
    denied, entries = htaccess_rules(ctx, served)
    reachable = [f for f in served if not protected(f, denied)]

    def package_dir(f):
        """The first vendor/ or node_modules/ folder on f's path, or None."""
        parts = f.split("/")
        for i, p in enumerate(parts[:-1]):
            if p in PACKAGE_DIRS:
                return "/".join(parts[:i + 1])
        return None
    # Only PHP packages: a theme's assets/vendor/ of jQuery plugins is meant to be served.
    findings = [{"kind": "vendor_dir", "severity": "medium", "file": d + "/",
                 "why": "Committed PHP packages under the web root: their test and example scripts can be requested directly."}
                for d in sorted({package_dir(f) for f in reachable if f.endswith(".php")} - {None})]
    in_vendor = lambda f: package_dir(f) is not None  # noqa: E731
    php = [f for f in reachable if f.endswith(".php") and not in_vendor(f)]
    facts, errors = scan_php(ctx, php)
    for f in php:
        if f in facts:
            hit = classify_php(f, facts[f], wp, entries)
            if hit:
                findings.append(hit)
    for f in reachable:
        if not f.endswith(".php") and not in_vendor(f):
            hit = classify_other(f)
            if hit:
                findings.append(hit)
    findings.sort(key=lambda x: (SEVERITY[x["severity"]], x["kind"], x["file"]))
    for x in findings:
        x["claim"] = served_claim(found_by)
        x["reason"] = ""
        if x.get("line") and x["file"].endswith(".php"):
            try:
                x["reason"] = reason_near((ctx.src / x["file"]).read_text(errors="replace"), x["line"])
            except OSError:
                pass

    sev = Counter(x["severity"] for x in findings)
    guards = Counter(facts[f]["guard"] or "none" for f in php if f in facts and facts[f]["runs_on_load"])
    return {
        "tool": "local scan: PHP tokenizer (lib/webroot_scan.php) and file names, over the committed tree",
        "web_roots": roots,
        "found_by": found_by,
        "wordpress": wp,
        "files_served": len(served),
        "files_protected_by_htaccess": len(served) - len(reachable),
        "denied_folders": sorted(denied),
        "php_files": len(php),
        "php_running_on_load": sum(1 for f in php if facts.get(f, {}).get("runs_on_load")),
        "guards": dict(guards),
        "exposed": sev.get("high", 0) + sev.get("medium", 0),
        "by_severity": {k: sev.get(k, 0) for k in SEVERITY},
        "by_kind": dict(Counter(x["kind"] for x in findings)),
        "detail": tag(findings[:DETAIL_ROWS]),
        "scan_errors": len(errors),
        "note": ("Read from the repository only, so the server's own config (vhost, nginx rules) may block "
                 "a folder listed here. A folder counts as protected only when its .htaccess denies every request."),
    }
