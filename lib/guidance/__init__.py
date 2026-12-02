"""How a repository steers AI coding assistants, and how complete its own docs are.

Reads files only, like practices: CLAUDE.md / AGENTS.md and the rest of the AI
guidance (.claude/ skills, commands, agents, settings, MCP servers, editor
rules, .lattice/), then the README and the usual meta files (CONTRIBUTING,
CODEOWNERS, PR template, LICENSE, CHANGELOG, SECURITY). Heuristics: a passing
check says the topic is there and its references resolve, not that the advice
is right. Not part of the report card; ai_pct and docs_pct are shown beside it.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Callable, Literal, TypedDict

from practices import NPM_BUILTIN, Resolver, load_json, manifests, walk


class RepoFacts(TypedDict):
    files: list[Path]                 # checkout files minus vendor/, node_modules/, .git/, target excludes
    rel: Callable[[Path], str]
    root: Path
    scripts: dict[str, str]           # runnable command -> where defined, e.g. {"npm run test": "package.json"}
    release_signals: list[str]        # evidence; [] = not a released package
    public: bool                      # targets.json "public": true
    dotfiles_visible: bool            # False for a non-git copy, which leaves dotfiles out


class Check(TypedDict):              # practices.check()'s shape
    id: str
    group: Literal["AI steering", "Documentation"]
    label: str
    ok: bool | None
    evidence: str
    graded: bool                      # counts toward ai_pct / docs_pct
    why: str


InventoryKind = Literal["instructions", "skill", "command", "subagent", "hook", "permissions",
                        "mcp_server", "editor_rules", "lattice_standard"]


class InventoryItem(TypedDict):
    kind: InventoryKind
    path: str
    scope: str                        # "root" or the subfolder a nested file governs
    detail: str


class GuidanceResult(TypedDict):
    tool: str
    inventory: list[InventoryItem]
    checks: list[Check]
    ai_pct: float | None
    docs_pct: float | None
    note: str


def share(checks: list[Check]) -> float | None:
    """Percent of the graded checks that apply which pass."""
    counted = [c for c in checks if c["graded"] and c["ok"] is not None]
    return round(100 * sum(1 for c in counted if c["ok"]) / len(counted), 1) if counted else None


def gather_facts(ctx) -> RepoFacts:
    files = list(walk(ctx.src, ctx.exclude))
    return {
        "files": files,
        "rel": ctx.rel,
        "root": ctx.src,
        "scripts": runnable_scripts(ctx),
        "release_signals": release_signals(ctx),
        "public": bool(ctx.cfg.get("public")),
        "dotfiles_visible": ctx.is_git,
    }


def runnable_scripts(ctx) -> dict[str, str]:
    """npm and composer scripts and Makefile targets at the root and beside each manifest."""
    m = manifests(ctx)
    found = {}
    for f in m["package.json"]:
        for name in ((load_json(f) or {}).get("scripts") or {}):
            found[f"npm run {name}"] = ctx.rel(f)
    for f in m["composer.json"]:
        for name in ((load_json(f) or {}).get("scripts") or {}):
            found[f"composer {name}"] = ctx.rel(f)
    resolver = Resolver(ctx.src)
    dirs = {"."} | {ctx.rel(f.parent) for f in m["package.json"] + m["composer.json"]}
    for d in sorted(dirs):
        for name in resolver._make_targets(d):  # noqa: SLF001 - the Makefile parser practices already uses
            found[f"make {name}"] = f"{d}/Makefile".removeprefix("./")
    return found


def release_signals(ctx) -> list[str]:
    """Evidence that the code is released as versions, so a changelog has something to describe."""
    signals = []
    comp = load_json(ctx.src / "composer.json") or {}
    if comp.get("version"):
        signals.append(f"composer.json version {comp['version']}")
    pkg = load_json(ctx.src / "package.json") or {}
    if pkg.get("version") and not pkg.get("private"):
        signals.append(f"package.json version {pkg['version']} (not private)")
    wp_readme = ctx.src / "readme.txt"
    if wp_readme.is_file() and re.search(r"^Stable tag:\s*\d", wp_readme.read_text(errors="replace"), re.M | re.I):
        signals.append("readme.txt Stable tag (WordPress.org plugin)")
    if ctx.is_git:
        res = subprocess.run(["git", "-C", str(ctx.repo), "tag", "--merged", ctx.sha], capture_output=True, text=True)
        tags = res.stdout.split() if res.returncode == 0 else []
        if tags:
            signals.append(f"{len(tags)} git tag{'s' if len(tags) != 1 else ''}")
    return signals


def run_guidance(ctx) -> GuidanceResult:
    from guidance.ai import assess_ai
    from guidance.docs import assess_docs

    facts = gather_facts(ctx)
    ai, docs = assess_ai(facts), assess_docs(facts)
    note = ("Read from the audited ref's files. Heuristics: a passing check means the topic is covered and its "
            "references resolve, not that the advice is right. Not part of the report card.")
    if not facts["dotfiles_visible"]:
        note += (" Not a git repository: the copy leaves out dotfiles, so .claude/, .github/, .cursor/ and "
                 ".mcp.json can't be seen and checks that need them read n/a.")
    return {
        "tool": "file checks only; nothing in the target is run",
        "inventory": ai["inventory"],
        "checks": ai["checks"] + docs["checks"],
        "ai_pct": ai["ai_pct"],
        "docs_pct": docs["docs_pct"],
        "note": note,
    }
