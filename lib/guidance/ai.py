"""What a repository gives AI coding assistants, and whether its instructions hold up.

Instruction files are CLAUDE.md and AGENTS.md at any depth (with CLAUDE.md's
`@path` imports followed) plus editor rule files (Cursor, Copilot, Windsurf,
Cline). Their text is checked for build, test and convention coverage, and every
repository path and npm/composer/make command it names is looked up: advice that
points at a renamed folder or a deleted script steers an assistant wrong.
"""

from __future__ import annotations

import json
import re
from fnmatch import fnmatch
from pathlib import Path
from typing import TypedDict

from guidance import Check, InventoryItem, RepoFacts, share
from practices import COMPOSER_BUILTIN, NPM_BUILTIN, check


class AiAssessment(TypedDict):
    inventory: list[InventoryItem]
    checks: list[Check]
    ai_pct: float | None


INSTRUCTION_NAMES = {"CLAUDE.md", "AGENTS.md", "CLAUDE.local.md"}
EDITOR_RULE_NAMES = {".cursorrules", ".windsurfrules", ".clinerules", "copilot-instructions.md"}
MCP_FILES = {".mcp.json": "mcpServers", ".cursor/mcp.json": "mcpServers", ".vscode/mcp.json": "servers"}

FENCE_RE = re.compile(r"```[^\n]*\n(.*?)```", re.S)
INLINE_RE = re.compile(r"`([^`\n]+)`")
LINK_RE = re.compile(r"\]\(([^)\s]+)\)")
IMPORT_RE = re.compile(r"(?:^|\s)@([\w./-]+\.\w+)")
HEADING_RE = re.compile(r"^#{1,6}\s+(.+)$", re.M)
FRONTMATTER_RE = re.compile(r"\A---\s*\n(.*?)\n---", re.S)

BUILD_HEAD_RE = re.compile(r"\b(build|setup|set up|install|getting started|develop(ment|ing)?|local|running|run|commands?"
                           r"|quick ?start|workflow)\b", re.I)
BUILD_CMD_RE = re.compile(r"\b(npm (ci|install|i|start|run (build|dev|start|watch))|pnpm (install|build|dev)|yarn( install| build| dev)?"
                          r"|composer install|make (?!test)\w+|docker[ -]compose up|wp-env start|lando start|ddev start|bin/setup)\b")
TEST_HEAD_RE = re.compile(r"\btest(s|ing)?\b", re.I)
TEST_CMD_RE = re.compile(r"\b(phpunit|pest|jest|vitest|mocha|playwright test|cypress|codecept|pytest|npm (run )?test"
                         r"|composer (run )?test|make test|wp-env run tests)\b")
CONVENTION_HEAD_RE = re.compile(r"\b(conventions?|style|standards?|guidelines?|architecture|structure|layout|patterns?|rules?"
                                r"|principles?|naming|do not|don't|avoid|gotchas?|code quality)\b", re.I)

NPM_CMD_RE = re.compile(r"\b(?:npm|pnpm)\s+(?:run(?:-script)?\s+)?([\w:.-]+)|\byarn\s+(?:run\s+)?([\w:.-]+)")
COMPOSER_CMD_RE = re.compile(r"\bcomposer\s+(?:run(?:-script)?\s+)?([\w:.-]+)")
MAKE_CMD_RE = re.compile(r"(?:^|[\s;&|(])make\s+([A-Za-z][\w.-]*)", re.M)
YARN_BUILTIN = {"install", "add", "remove", "upgrade", "dlx", "why", "workspace", "workspaces", "set", "init", "global",
                "info", "cache", "config", "link", "up"}
PATH_EXT_RE = re.compile(r"\.(php|js|jsx|ts|tsx|mjs|cjs|json|md|ya?ml|neon|xml|css|scss|py|sh|txt|html|lock|dist|toml|ini|env)$")
NOT_PATH_RE = re.compile(r"^(https?:|mailto:|~|\$|/|-|@|#)|[*<>{}?=\s]|::")
# Folders that are local, installed or generated, never committed: mentioning them isn't a stale reference.
LOCAL_DIRS = {".lattice", ".git", ".env", ".idea", ".vscode", ".cache", "node_modules", "vendor", "build", "dist"}
# Substantive: enough prose to steer by, organised into sections. /init-style stubs fall under.
MIN_WORDS, MIN_SECTIONS = 150, 2


def assess_ai(facts: RepoFacts) -> AiAssessment:
    rel = facts["rel"]
    files = [(f, rel(f)) for f in facts["files"]]
    inventory: list[InventoryItem] = []
    sources: list[tuple[str, str]] = []  # (relative path, text) of every instruction and editor rule file

    for f, r in files:
        kind = instruction_kind(r)
        if kind:
            text = read(f)
            inventory.append(item(kind, r, scope_of(r), summary_of(text)))
            sources.append((r, text))
            if f.name in ("CLAUDE.md", "CLAUDE.local.md"):
                for r2, text2 in imported(f, text, facts):
                    if all(r2 != i["path"] for i in inventory):
                        inventory.append(item("instructions", r2, scope_of(r), f"imported by {r}; {summary_of(text2)}"))
                    sources.append((r2, text2))
    inventory += claude_items(files)
    inventory += settings_items(files)
    inventory += mcp_items(files)
    inventory += [item("lattice_standard", r, "root", summary_of(read(f)) or f.name)
                  for f, r in files if re.match(r"\.lattice/(standards|learnings)/", r) and f.suffix in (".md", ".yaml", ".yml")]

    checks = [instructions_check(inventory, facts), *coverage_checks(sources), *reference_checks(sources, facts),
              substantive_check(sources), project_config_check(inventory, facts), guardrails_check(inventory, files, facts)]
    return {"inventory": inventory, "checks": checks, "ai_pct": share(checks)}


# ─── finding things ─────────────────────────────────────────────────────────

def instruction_kind(r: str):
    name = r.rsplit("/", 1)[-1]
    if name in INSTRUCTION_NAMES:
        return "instructions"
    if name in EDITOR_RULE_NAMES or r.startswith(".cursor/rules/") or re.match(r"(.*/)?\.github/instructions/.+\.instructions\.md$", r):
        return "editor_rules"
    return None


def scope_of(r: str) -> str:
    parent = r.rsplit("/", 1)[0] if "/" in r else ""
    parent = re.sub(r"(^|/)(\.claude|\.github|\.cursor/rules|\.github/instructions)$", "", parent)
    return parent or "root"


def item(kind, path, scope, detail) -> InventoryItem:
    return {"kind": kind, "path": path, "scope": scope, "detail": detail[:160]}


def read(f: Path) -> str:
    try:
        return f.read_text(errors="replace") if f.stat().st_size < 500_000 else ""
    except OSError:
        return ""


def frontmatter(text: str) -> dict[str, str]:
    m = FRONTMATTER_RE.match(text)
    if not m:
        return {}
    pairs = (line.split(":", 1) for line in m.group(1).splitlines() if ":" in line and not line.startswith(" "))
    return {k.strip(): v.strip().strip("'\"") for k, v in pairs}


def summary_of(text: str) -> str:
    """Words and section headings, or a front-matter description."""
    meta = frontmatter(text)
    if meta.get("description"):
        return meta["description"]
    heads = [h.strip() for h in HEADING_RE.findall(text)][:6]
    words = len(prose(text).split())
    return f"{words} words" + (f"; {', '.join(heads)}" if heads else "")


def imported(f: Path, text: str, facts: RepoFacts) -> list[tuple[str, str]]:
    """Files a CLAUDE.md pulls in with `@path`, one level deep."""
    out = []
    for target in IMPORT_RE.findall(text):
        p = (f.parent / target).resolve()
        if p.is_file() and facts["root"].resolve() in p.parents:
            out.append((facts["rel"](p), read(p)))
    return out


def claude_items(files) -> list[InventoryItem]:
    """Skills, slash commands and subagents in any .claude/ folder."""
    out = []
    for f, r in files:
        m = re.match(r"(?:(.*)/)?\.claude/(skills|commands|agents)/(.+)$", r)
        if not m or f.suffix != ".md":
            continue
        scope, area, rest = m.group(1) or "root", m.group(2), m.group(3)
        meta = frontmatter(read(f))
        if area == "skills" and f.name == "SKILL.md":
            out.append(item("skill", r, scope, f"{meta.get('name') or f.parent.name}: {meta.get('description', '')}".rstrip(": ")))
        elif area == "commands":
            out.append(item("command", r, scope, f"/{rest[:-3].replace('/', ':')}: {meta.get('description', '')}".rstrip(": ")))
        elif area == "agents":
            out.append(item("subagent", r, scope, f"{meta.get('name') or f.stem}: {meta.get('description', '')}".rstrip(": ")))
    return out


def settings_items(files) -> list[InventoryItem]:
    """Permission rules and hooks from committed Claude Code settings."""
    out = []
    for f, r in files:
        m = re.match(r"(?:(.*)/)?\.claude/settings(\.local)?\.json$", r)
        if not m:
            continue
        data = load(f)
        scope = m.group(1) or "root"
        perms = data.get("permissions") or {}
        counts = [f"{k} {len(perms[k])}" for k in ("allow", "ask", "deny") if perms.get(k)]
        if counts or perms.get("defaultMode"):
            mode = f"; mode {perms['defaultMode']}" if perms.get("defaultMode") else ""
            out.append(item("permissions", r, scope, ", ".join(counts) + mode))
        for event, groups in (data.get("hooks") or {}).items():
            groups = groups if isinstance(groups, list) else []
            matchers = sorted({g.get("matcher") for g in groups if isinstance(g, dict) and g.get("matcher")})
            n = sum(len(g.get("hooks") or []) for g in groups if isinstance(g, dict))
            out.append(item("hook", r, scope, f"{event}: {n} hook{'s' if n != 1 else ''}" + (f" ({', '.join(matchers)})" if matchers else "")))
    return out


def mcp_items(files) -> list[InventoryItem]:
    out = []
    for f, r in files:
        key = MCP_FILES.get(r)
        if not key:
            continue
        for name, server in (load(f).get(key) or {}).items():
            how = server.get("url") or " ".join([server.get("command", ""), *server.get("args", [])[:2]]).strip() if isinstance(server, dict) else ""
            out.append(item("mcp_server", r, "root", f"{name}: {how}".rstrip(": ")))
    return out


def load(f: Path) -> dict:
    try:
        data = json.loads(read(f))
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


# ─── reading the instructions ───────────────────────────────────────────────

def prose(text: str) -> str:
    return FENCE_RE.sub(" ", FRONTMATTER_RE.sub(" ", text))


def code(text: str) -> str:
    return "\n".join(FENCE_RE.findall(text) + INLINE_RE.findall(FENCE_RE.sub(" ", text)))


def covered(sources, head_re, cmd_re):
    """The first heading or command that shows a topic is covered, with its file."""
    for r, text in sources:
        head = next((h for h in HEADING_RE.findall(text) if head_re.search(h)), None)
        if head:
            return f'{r}: "{head.strip()}"'
        cmd = cmd_re.search(code(text)) if cmd_re else None
        if cmd:
            return f"{r}: `{cmd.group(0)}`"
    return None


def coverage_checks(sources) -> list[Check]:
    topics = [
        ("ai_build", "Says how to install, build and run", BUILD_HEAD_RE, BUILD_CMD_RE,
         "An assistant that knows the setup commands runs the real ones instead of guessing."),
        ("ai_test", "Says how to run the tests", TEST_HEAD_RE, TEST_CMD_RE,
         "An assistant can only check its own change if it knows how to run the tests."),
        ("ai_conventions", "Covers conventions or architecture", CONVENTION_HEAD_RE, None,
         "Conventions and structure are what an assistant can't infer from one file, so they're worth writing down."),
    ]
    out = []
    for id_, label, head_re, cmd_re, why in topics:
        hit = covered(sources, head_re, cmd_re) if sources else None
        evidence = hit or ("no instruction file" if not sources else "no section or command found")
        out.append(check(id_, "AI steering", label, bool(hit), evidence, why=why))
    return out


def reference_checks(sources, facts: RepoFacts) -> list[Check]:
    if not sources:
        return [check("ai_paths_resolve", "AI steering", "Paths it mentions exist", None, "no instruction file",
                      why=PATHS_WHY),
                check("ai_commands_resolve", "AI steering", "Commands it mentions exist", None, "no instruction file",
                      why=COMMANDS_WHY)]
    known = known_paths(facts)
    ignored = gitignore_patterns(facts["root"])
    paths, missing = set(), []
    for r, text in sources:
        base = r.rsplit("/", 1)[0] if "/" in r else ""
        for token in path_tokens(text, known):
            if token in paths or token.split("/", 1)[0] in LOCAL_DIRS or is_ignored(token, ignored):
                continue
            paths.add(token)
            if not resolves(token, base, known):
                missing.append(f"{token} ({r})")
    cmds, undefined = set(), []
    for r, text in sources:
        for cmd in commands_in(code(text)):
            if cmd in cmds:
                continue
            cmds.add(cmd)
            if cmd not in facts["scripts"]:
                undefined.append(f"{cmd} ({r})")
    return [
        check("ai_paths_resolve", "AI steering", "Paths it mentions exist", (not missing) if paths else None,
              (f"{len(paths) - len(missing)} of {len(paths)} exist" + (f"; missing: {', '.join(missing[:6])}" if missing else ""))
              if paths else "no repository paths mentioned", why=PATHS_WHY),
        check("ai_commands_resolve", "AI steering", "Commands it mentions exist", (not undefined) if cmds else None,
              (f"{len(cmds) - len(undefined)} of {len(cmds)} defined" + (f"; not defined: {', '.join(undefined[:6])}" if undefined else ""))
              if cmds else "no npm, composer or make commands mentioned", why=COMMANDS_WHY),
    ]


PATHS_WHY = "Instructions that name a moved or deleted file send an assistant looking for code that isn't there."
COMMANDS_WHY = "A script the instructions name but package.json, composer.json or the Makefile no longer defines fails the first time an assistant runs it."


def known_paths(facts: RepoFacts) -> set[str]:
    rel = facts["rel"]
    out = set()
    for f in facts["files"]:
        r = rel(f)
        out.add(r)
        while "/" in r:
            r = r.rsplit("/", 1)[0]
            out.add(r)
    return out


def path_tokens(text: str, known: set[str]):
    """Inline-code spans and relative links that look like repository paths.

    A token needs a slash, then a file extension, a leading ./ or trailing /, or a
    first folder that exists: `monolog/monolog` (a package name) is skipped, while
    `lib/missing.py` is checked. Bare file names are skipped."""
    roots = {k.split("/", 1)[0] for k in known}
    candidates = INLINE_RE.findall(FENCE_RE.sub(" ", text)) + LINK_RE.findall(text)
    for raw in candidates:
        token = re.sub(r":\d+(-\d+)?$", "", raw.strip().lstrip("('\"").rstrip(".,;:()'\"")).split("#", 1)[0]
        if not token or NOT_PATH_RE.search(token) or token.startswith("../"):
            continue
        if "/" not in token:  # a bare options.php may be WordPress core's, not the repository's
            continue
        bare = token.removeprefix("./").rstrip("/")
        if PATH_EXT_RE.search(bare) or token.startswith("./") or token.endswith("/") or bare.split("/", 1)[0] in roots:
            yield bare


def resolves(token: str, base: str, known: set[str]) -> bool:
    if token in known or (base and f"{base}/{token}" in known):
        return True
    return any(k.endswith("/" + token) for k in known)


def gitignore_patterns(root: Path) -> list[tuple[str, bool]]:
    """Root .gitignore as (pattern, negated): a path it ignores can't be checked from the repository."""
    p = root / ".gitignore"
    out = []
    for line in (p.read_text(errors="replace").splitlines() if p.is_file() else []):
        line = line.strip()
        if line and not line.startswith("#"):
            neg = line.startswith("!")
            out.append((line.lstrip("!").strip("/"), neg))
    return out


def is_ignored(token: str, patterns) -> bool:
    parts = token.split("/")
    prefixes = ["/".join(parts[:i]) for i in range(1, len(parts) + 1)]
    ignored = False
    for pattern, neg in patterns:
        if any(fnmatch(p, pattern) or fnmatch(p.rsplit("/", 1)[-1], pattern) for p in prefixes):
            ignored = not neg
    return ignored


def commands_in(code_text: str):
    for m in NPM_CMD_RE.finditer(code_text):
        name = m.group(1) or m.group(2)
        if m.group(2) and name in YARN_BUILTIN:
            continue
        if name == "t":
            name = "test"
        if name not in NPM_BUILTIN and not name.startswith("-"):
            yield f"npm run {name}"
    for m in COMPOSER_CMD_RE.finditer(code_text):
        if m.group(1) not in COMPOSER_BUILTIN and not m.group(1).startswith("-"):
            yield f"composer {m.group(1)}"
    for m in MAKE_CMD_RE.finditer(code_text):
        yield f"make {m.group(1)}"


def substantive_check(sources) -> Check:
    words = sum(len(prose(t).split()) for _, t in sources)
    sections = sum(len(HEADING_RE.findall(t)) for _, t in sources)
    ok = bool(sources) and words >= MIN_WORDS and sections >= MIN_SECTIONS
    n = len(sources)
    evidence = f"{words} words in {sections} sections across {n} file{'s' if n != 1 else ''}" if sources else "no instruction file"
    return check("ai_substantive", "AI steering", "Substantive, not a stub", ok, evidence,
                 why=f"Under {MIN_WORDS} words or {MIN_SECTIONS} sections is usually a placeholder that tells an assistant nothing it couldn't read from the README.")


# ─── checks over the inventory ──────────────────────────────────────────────

def instructions_check(inventory, facts: RepoFacts) -> Check:
    root = [i["path"] for i in inventory if i["kind"] in ("instructions", "editor_rules") and i["scope"] == "root"
            and not i["detail"].startswith("imported by")]
    if root:
        ok, evidence = True, ", ".join(root)
    elif not facts["dotfiles_visible"]:
        ok, evidence = None, "no CLAUDE.md or AGENTS.md; .cursor/ and .github/ rules not visible in a non-git copy"
    else:
        nested = [i["path"] for i in inventory if i["kind"] == "instructions"]
        ok, evidence = False, ("only nested: " + ", ".join(nested[:4])) if nested else "no CLAUDE.md, AGENTS.md or editor rules"
    return check("ai_instructions", "AI steering", "Instructions for AI assistants at the root", ok, evidence,
                 why="CLAUDE.md or AGENTS.md is read at the start of every session; without it each one starts from guesses.")


def project_config_check(inventory, facts: RepoFacts) -> Check:
    kinds = {"skill": "skill", "command": "command", "subagent": "subagent", "mcp_server": "MCP server"}
    counts = [(n, label) for k, label in kinds.items() if (n := sum(1 for i in inventory if i["kind"] == k))]
    if counts:
        ok, evidence = True, ", ".join(f"{n} {label}{'s' if n != 1 else ''}" for n, label in counts)
    else:
        ok, evidence = (False, "none") if facts["dotfiles_visible"] else (None, ".claude/ not visible in a non-git copy")
    return check("ai_project_config", "AI steering", "Shared skills, commands, agents or MCP servers", ok, evidence,
                 graded=False, why="Repeatable tasks written down once, so every developer's assistant does them the same way.")


def guardrails_check(inventory, files, facts: RepoFacts) -> Check:
    found = [i for i in inventory if i["kind"] in ("permissions", "hook")]
    local = [r for _, r in files if r.endswith(".claude/settings.local.json")]
    if found:
        ok = True
        evidence = "; ".join(f"{i['path']}: {i['detail']}" for i in found[:4])
    else:
        ok, evidence = (False, "no permission rules or hooks") if facts["dotfiles_visible"] else (None, ".claude/ not visible in a non-git copy")
    if local:
        evidence += f"; {', '.join(local)} committed (personal settings, usually gitignored)"
    return check("ai_guardrails", "AI steering", "Shared permission rules or hooks", ok, evidence, graded=False,
                 why="Committed allow/deny rules and hooks keep every assistant inside the same limits, e.g. never touching production config.")
