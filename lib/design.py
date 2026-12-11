"""How the PHP code is organised, WordPress-aware: where data access, request
input and outside calls live, and whether templates and bootstrap files stay
thin.

These are the signals a code map and phpmetrics miss in theme and procedural
plugin code, which has few classes and so little to measure by coupling or
cohesion. Every check reads production PHP files with regular expressions
(comments stripped first); nothing is run. Output names files and counts,
never source text, except the reason a comment gives for switching a
database sniff off.
"""

from __future__ import annotations

import re
from collections import Counter

# Template files: WordPress's template hierarchy, template parts and views.
TEMPLATE_NAME_RE = re.compile(
    r"^(index|single|singular|page|archive|category|tag|taxonomy|author|date|search|404|front-page|home|header|footer"
    r"|sidebar|comments|attachment|embed|privacy-policy)(-[\w-]+)?\.php$")
TEMPLATE_DIRS = {"template-parts", "templates", "views", "partials", "parts", "template", "view"}
TEMPLATE_HEADER_RE = re.compile(r"Template Name\s*:", re.I)

DB_RE = re.compile(r"\$wpdb\s*->\s*(get_\w+|query|insert|update|delete|replace|prepare)\b|\bmysqli_query\b|\bnew\s+PDO\b|->\s*exec\s*\(")
INPUT_RE = re.compile(r"\$_(GET|POST|REQUEST|COOKIE)\b")
# Request handling: raw input, a REST route or the request a route hands its callback.
REQUEST_RE = re.compile(r"\$_(GET|POST|REQUEST|COOKIE|FILES)\b|\bregister_rest_route\s*\(|\bWP_REST_Request\b")
# A switched-off check, read from the raw text: the comment carries it.
PHPCS_OFF_RE = re.compile(r"phpcs:(?:ignore|disable)\b([^\n]*)")
SNIFF_RE = re.compile(r"\b([A-Z][\w]*(?:\.[A-Z][\w]*)+)")
NOSEMGREP_RE = re.compile(r"nosemgrep\b(?::\s*([\w.,\s-]+?))?(?:\s+--\s+(.*))?$")
EXCEPTION_ROWS = 400
COMMENT_LINE_RE = re.compile(r"^\s*(//|\*|/\*|#)")
# Rules the project enforces on its own structure: architecture tests and dependency-rule configs.
RULE_TEST_RE = re.compile(r"(^|/)(Architecture|Arch)/|(Architecture|Layering|Layer|Dependency|DependencyRules|Placement"
                          r"|Boundar(y|ies))\w*Test\.php$", re.I)
RULE_CONFIGS = ("deptrac.yaml", "deptrac.yml", "depfile.yaml", "phparkitect.php", ".dependency-cruiser.js",
                ".dependency-cruiser.cjs", ".dependency-cruiser.json")
HTTP_RE = re.compile(r"\b(wp_remote_(get|post|request|head)|wp_safe_remote_\w+|curl_exec|file_get_contents\s*\(\s*['\"]https?:)")
FUNC_DEF_RE = re.compile(r"^\s*function\s+&?\s*\w+\s*\(", re.M)
CLASS_RE = re.compile(r"^\s*(?:abstract\s+|final\s+|readonly\s+)*class\s+(\w+)", re.M)
CTOR_RE = re.compile(r"function\s+__construct\s*\([^)]*\)\s*(?::\s*\w+\s*)?\{")
HOOK_RE = re.compile(r"\badd_(action|filter|shortcode)\s*\(")
GLOBAL_RE = re.compile(r"^\s*global\s+([^;]+);", re.M)
REQUIRE_RE = re.compile(r"^\s*(require|include)(_once)?\b", re.M)
# A template that keeps what it fetched: the "can't be cached" part of the claim is then weaker.
CACHE_RE = re.compile(r"\b(get_transient|set_transient|wp_cache_get|wp_cache_set|get_site_transient)\s*\(")
# WordPress core globals a theme or plugin is expected to read.
WP_GLOBALS = {"wpdb", "post", "wp_query", "wp", "pagenow", "wp_rewrite", "wp_roles", "current_user", "wp_version",
              "typenow", "taxnow", "wp_scripts", "wp_styles", "wp_filesystem", "menu", "submenu", "wp_admin_bar",
              "wp_locale", "wp_embed", "allowedposttags", "allowedtags", "more", "page", "pages", "multipage",
              "numpages", "authordata", "id", "comment", "wp_customize", "_wp_additional_image_sizes", "content_width",
              "wp_meta_boxes", "hook_suffix", "plugin_page", "wp_registered_sidebars", "wp_object_cache", "blog_id",
              "wp_the_query", "withcomments", "wp_settings_fields", "wp_settings_sections", "self", "parent_file",
              "submenu_file", "title", "wp_list_table", "wp_post_types", "wp_taxonomies", "is_iphone", "is_IE"}

COMMENT_RE = re.compile(r"/\*.*?\*/|(?<![:\"'])//[^\n]*|^\s*#(?!\[)[^\n]*", re.S | re.M)
BOOTSTRAP_LINES = 500
BOOTSTRAP_FUNCS = 20
BIG_FILE = 1000
# Downloaded installers, samples and generated test data: big, but not code anyone maintains.
NOT_OURS_RE = re.compile(r"^(composer-setup|wp-config(-sample)?)\.php$|test-?data|fixture|sample|seed", re.I)


def strip_comments(text):
    """The text without comments, each one kept as its newlines so line numbers still match the file."""
    return COMMENT_RE.sub(lambda m: "\n" * m.group(0).count("\n"), text)


# Lines kept per file and finding: enough to open the first few in a viewer.
LINES_PER_FILE = 3


def line_at(text, pos):
    """The 1-based line of character `pos`."""
    return text.count("\n", 0, pos) + 1


def lines_of(pattern, text):
    """The first few lines `pattern` matches on, each once."""
    out = []
    for m in pattern.finditer(text):
        # Patterns anchored with ^\s* can start on a blank line above: count from the match's first word.
        line = line_at(text, m.start() + len(m.group(0)) - len(m.group(0).lstrip()))
        if line not in out:
            out.append(line)
            if len(out) == LINES_PER_FILE:
                break
    return out


def is_template(rel, text):
    parts = rel.split("/")
    return (bool(TEMPLATE_NAME_RE.match(parts[-1])) or bool(TEMPLATE_DIRS & set(parts[:-1]))
            or bool(TEMPLATE_HEADER_RE.search(text[:2000])))


def is_bootstrap(rel, raw):
    """A theme's functions.php, or a plugin's main file (it carries the Plugin Name header)."""
    name = rel.split("/")[-1]
    return name == "functions.php" or bool(re.search(r"^\s*\*?\s*Plugin Name\s*:", raw[:3000], re.M))


def body_after(text, start):
    """Text of the {...} block whose opening brace ends at `start`."""
    depth, i = 1, start
    while i < len(text) and depth:
        c = text[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        i += 1
    return text[start:i]


def reason_near(raw, line):
    """The reason the code gives at `line` (1-based): a comment trailing that line, else the
    comment lines just above it. "" when there is none."""
    lines = raw.splitlines()
    if not 0 < line <= len(lines):
        return ""
    here = lines[line - 1]
    trail = re.search(r"(?<![:\"'])(//|#)\s*(.+)$", here)
    if trail and "phpcs:" not in trail.group(2) and "nosemgrep" not in trail.group(2):
        return trail.group(2).strip()[:240]
    above, j = [], line - 2
    while j >= 0 and COMMENT_LINE_RE.match(lines[j]) and len(above) < 6:
        if "phpcs:" not in lines[j] and "nosemgrep" not in lines[j]:
            above.insert(0, re.sub(r"^\s*(//+|/\*+|\*+/?|#)\s?", "", lines[j]).rstrip("*/ ").strip())
        j -= 1
    return " ".join(a for a in above if a and not a.startswith("@"))[:240]


def check_exceptions(rel, raw):
    """Each check the code switches off (phpcs:ignore/disable, nosemgrep) with the reason it
    gives: the text after `--` on that line, else the comment beside or above it."""
    found = []
    for i, line in enumerate(raw.splitlines()):
        m = PHPCS_OFF_RE.search(line)
        if m:
            named, _, why = m.group(1).partition(" -- ")
            checks = sorted(set(SNIFF_RE.findall(named))) or ["*"]
            found.append({"file": rel, "line": i + 1, "tool": "phpcs", "checks": checks,
                          "reason": why.strip()[:240] or reason_near(raw, i + 1)})
            continue
        m = NOSEMGREP_RE.search(line)
        if m:
            checks = [c.strip() for c in (m.group(1) or "").split(",") if c.strip()] or ["*"]
            found.append({"file": rel, "line": i + 1, "tool": "semgrep", "checks": checks,
                          "reason": (m.group(2) or "").strip()[:240] or reason_near(raw, i + 1)})
    return found


def db_sql_suppressions(exceptions):
    """The prepared-SQL checks switched off, in the shape report.py and older dashboards read."""
    return [{"file": x["file"], "line": x["line"], "reason": x["reason"],
             "sniffs": sorted({c.split(".")[2] for c in x["checks"] if c.startswith("WordPress.DB.")})}
            for x in exceptions if x["tool"] == "phpcs" and any(c.startswith("WordPress.DB.PreparedSQL") for c in x["checks"])]


def rule_files(ctx):
    """The project's own structure rules: architecture tests and dependency-rule configs."""
    tests = sorted(ctx.rel(f) for f in ctx.test_files if f.suffix == ".php" and RULE_TEST_RE.search(ctx.rel(f))
                   and not f.name.endswith("TestCase.php"))
    configs = [name for name in RULE_CONFIGS if (ctx.src / name).exists()]
    return configs + tests


# Written guidance a project keeps on its own structure and conventions.
RULE_DOC_NAMES = ("CONTRIBUTING.md", "CONTRIBUTING", "ARCHITECTURE.md", ".github/CONTRIBUTING.md", "docs/CONTRIBUTING.md")
RULE_DOC_RE = re.compile(r"^docs/(.*/)?(architecture|contributing|conventions|coding[-_]standards?|adr)[^/]*(\.md)?$|"
                         r"^docs/(.*/)?(adr|decisions)/[^/]+\.md$", re.I)


def rule_docs(ctx):
    """The project's written guidance on structure: CONTRIBUTING, ARCHITECTURE and docs/ pages on
    architecture, conventions or decisions. Named only: prose isn't read for what it covers."""
    found = [n for n in RULE_DOC_NAMES if (ctx.src / n).is_file()]
    docs = ctx.src / "docs"
    if docs.is_dir():
        found += sorted(r for r in (str(f.relative_to(ctx.src)) for f in docs.rglob("*") if f.is_file())
                        if RULE_DOC_RE.search(r) and r not in found)[:20]
    return found


def writes_var(text, name):
    """Whether the code assigns to $name (or an element of it) anywhere in the file."""
    return bool(re.search(rf"\${re.escape(name)}\b(\s*\[[^\]]*\])*\s*(=(?!=)|\.=|\+=|-=|\*=|\+\+|--)", text)
                or re.search(rf"\$GLOBALS\s*\[\s*['\"]{re.escape(name)}['\"]\s*\](\s*\[[^\]]*\])*\s*=(?!=)", text))


def top(counter, n=8, where=None):
    """The files with the most hits, each with the first lines they are on when `where` has them."""
    return [{"file": f, "count": c, **({"lines": where[f]} if where and f in where else {})}
            for f, c in counter.most_common(n)]


def run_design(ctx):
    php = [f for f in ctx.prod_files if f.suffix == ".php"]
    if not php:
        return {"status": "skipped", "reason": "no PHP files"}
    # Template and bootstrap checks only mean something in WordPress code: a
    # Slim app's index.php is a front controller, not a theme template.
    texts = {}
    for f in php:
        try:
            texts[f] = f.read_text(errors="replace")
        except OSError:
            pass
    wp_files = sum(1 for t in texts.values() if HOOK_RE.search(t) or "get_header(" in t or "get_template_part(" in t)
    is_wp = wp_files >= max(2, 0.1 * len(texts)) or any("wp-content" in ctx.rel(f) for f in texts)
    db, inp, http, db_requests = Counter(), Counter(), Counter(), Counter()
    at = {"db": {}, "input": {}, "http": {}, "global": {}}  # kind -> file -> first lines
    exceptions = []
    global_files = {}  # name -> {"writers": set, "readers": set}
    tmpl_logic, bootstraps, big, ctor_hooks, globals_ = [], [], [], [], Counter()
    templates = 0
    for f, raw in texts.items():
        rel = ctx.rel(f)
        text = strip_comments(raw)
        lines = sum(1 for line in text.splitlines() if line.strip())
        n_db, n_in, n_http = len(DB_RE.findall(text)), len(INPUT_RE.findall(text)), len(HTTP_RE.findall(text))
        if n_db:
            db[rel] = n_db
            at["db"][rel] = lines_of(DB_RE, text)
            if REQUEST_RE.search(text) or (is_wp and is_template(rel, raw) and not CLASS_RE.search(text)):
                db_requests[rel] = n_db
        exceptions += check_exceptions(rel, raw)
        if n_in:
            inp[rel] = n_in
            at["input"][rel] = lines_of(INPUT_RE, text)
        if n_http:
            http[rel] = n_http
            at["http"][rel] = lines_of(HTTP_RE, text)
        funcs = len(FUNC_DEF_RE.findall(text))
        has_class = bool(CLASS_RE.search(text))
        if is_wp and is_template(rel, raw) and not has_class:
            templates += 1
            what = [w for w, n in (("database queries", n_db), ("request input", n_in), ("HTTP calls", n_http),
                                   ("function definitions", funcs)) if n]
            if n_db or n_http or funcs >= 2:
                first = lines_of(DB_RE, text) or lines_of(HTTP_RE, text) or lines_of(FUNC_DEF_RE, text)
                tmpl_logic.append({"file": rel, "lines": lines, "has": what, "cached": bool(CACHE_RE.search(text)),
                                   **({"line": first[0]} if first else {})})
        if is_wp and is_bootstrap(rel, raw) and (lines > BOOTSTRAP_LINES or funcs > BOOTSTRAP_FUNCS):
            bootstraps.append({"file": rel, "lines": lines, "functions": funcs,
                               "requires": len(REQUIRE_RE.findall(text))})
        if lines > BIG_FILE and not NOT_OURS_RE.search(rel.split("/")[-1]):
            big.append({"file": rel, "lines": lines})
        for m in CTOR_RE.finditer(text):
            body = body_after(text, m.end())
            hooks = len(HOOK_RE.findall(body))
            if hooks:
                cls = CLASS_RE.findall(text[:m.start()])
                ctor_hooks.append({"file": rel, "class": cls[-1] if cls else "?", "hooks": hooks,
                                   "line": line_at(text, m.start()), "end": line_at(text, m.end() + len(body) - 1)})
        for m in GLOBAL_RE.finditer(text):
            at["global"].setdefault(rel, [])
            if len(at["global"][rel]) < LINES_PER_FILE:
                at["global"][rel].append(line_at(text, m.start() + len(m.group(0)) - len(m.group(0).lstrip())))
            for name in re.findall(r"\$(\w+)", m.group(1)):
                if name not in WP_GLOBALS:
                    globals_[rel] += 1
                    g = global_files.setdefault(name, {"writers": set(), "readers": set()})
                    g["writers" if writes_var(text, name) else "readers"].add(rel)

    tmpl_logic.sort(key=lambda t: (-("database queries" in t["has"]), -("HTTP calls" in t["has"]), -t["lines"]))
    big.sort(key=lambda b: -b["lines"])
    ctor_hooks.sort(key=lambda c: -c["hooks"])
    files = len(php)
    exceptions.sort(key=lambda x: (x["file"], x["line"]))
    db_off = [x for x in exceptions if x["tool"] == "phpcs" and any(c.startswith("WordPress.DB.") for c in x["checks"])]
    sql_off = db_sql_suppressions(exceptions)
    return {
        "tool": "regex scan of production PHP, comments stripped (WordPress-aware: templates, functions.php, hooks)",
        "php_files": files,
        "wordpress": is_wp,
        "templates": templates if is_wp else None,
        "db_files": len(db), "db_files_pct": round(100 * len(db) / files, 1),
        "db_in_templates": sum(1 for t in tmpl_logic if "database queries" in t["has"]),
        "db_top": top(db, where=at["db"]),
        # Queries in a file that also handles a request (raw input, a REST route, a template): the spread that matters.
        "db_beside_requests": len(db_requests), "db_beside_requests_top": top(db_requests, where=at["db"]),
        # Prepared-SQL sniffs switched off, each with the reason the code gives, for a reader to challenge.
        "db_sql_suppressions": sql_off,
        "db_other_suppressions": len(db_off) - len(sql_off),
        # Every check the code switches off, with its stated reason, for the rules to show and a reader to challenge.
        "exceptions": exceptions[:EXCEPTION_ROWS], "exceptions_total": len(exceptions),
        "structure_rules": rule_files(ctx),
        "rule_docs": rule_docs(ctx),
        "input_files": len(inp), "input_files_pct": round(100 * len(inp) / files, 1), "input_top": top(inp, where=at["input"]),
        "http_files": len(http), "http_top": top(http, where=at["http"]),
        "templates_with_logic": len(tmpl_logic), "templates_with_logic_list": tmpl_logic[:10],
        "bootstrap_bloat": bootstraps,
        "big_files": len(big), "big_files_list": big[:10],
        "constructors_with_hooks": len(ctor_hooks), "constructors_with_hooks_list": ctor_hooks[:10],
        "custom_global_files": len(globals_), "custom_global_top": top(globals_, where=at["global"]),
        # Who writes each custom global: one writing file is a config value, several are shared mutable state.
        "custom_globals": sorted(({"name": n, "writers": len(g["writers"]), "readers": len(g["readers"])}
                                  for n, g in global_files.items()), key=lambda g: (-g["writers"], g["name"]))[:20],
        "note": (f"Templates are WordPress template-hierarchy files, template parts and views (without classes). "
                 f"A bootstrap file is functions.php or a plugin's main file; flagged over {BOOTSTRAP_LINES} lines or "
                 f"{BOOTSTRAP_FUNCS} functions. Globals exclude WordPress's own ($wpdb, $post, $wp_query …)."),
    }
