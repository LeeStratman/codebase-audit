"""The five MMI criteria that need a reviewer, answered by Claude against a fixed rubric.

Each question gets no, partial or yes (0, 5 or 10 in the MMI), a one-line
reason and file:line references. Claude reads the code read-only in the
export, guided by the app's written description and the code map's module
sizes. Prose only, code stripped, as in the narrative step; Claude's full
output goes to raw/mmi-review.jsonl.

Judgment, not measurement: verdicts can vary between runs.
"""

from __future__ import annotations

import json
import shutil

from mmi import mmi_description
from claude_cli import ask_claude, clean_text

DEFAULTS = {"budget_usd": 2.0, "timeout_s": 900, "model": None}
ANSWERS = ["no", "partial", "yes"]

RUBRIC = {
    "1.1.5": {
        "question": "Do the domain modules, technical layers, packages and classes have clear responsibilities?",
        "no": "Most units mix unrelated jobs; names don't say what a unit is for.",
        "partial": "The big units are clear, but several classes or packages do many unrelated things.",
        "yes": "Nearly every module, layer, package and class has one job its name states.",
    },
    "1.1.6": {
        "question": "Are the technical layers and domain modules visible in packages, namespaces or projects?",
        "no": "The folder and namespace structure doesn't show the layers or domain modules at all.",
        "partial": "Some layers or modules have their own folder or namespace; others are mixed together.",
        "yes": "Every layer and domain module maps to its own folder, namespace or project.",
    },
    "1.2.2": {
        "question": "Are the internal interfaces visible in packages, namespaces or projects?",
        "no": "Nothing marks which classes other modules are meant to use.",
        "partial": "Some modules have an obvious public entry point (an Api or Contracts folder, a facade); most don't.",
        "yes": "Each module's public interface sits in its own folder or namespace, apart from its internals.",
    },
    "3.3": {
        "question": "Are the patterns mapped explicitly, through class names, inheritance or annotations?",
        "no": "Classes playing the same role (controllers, services, repositories) aren't named or typed alike.",
        "partial": "Some roles are named or typed consistently; others are not.",
        "yes": "Every pattern is recognisable from a class's name, parent class or annotation.",
    },
    "3.4": {
        "question": "Is domain code kept apart from technical code (as in DDD, Quasar or Hexagonal architecture)?",
        "no": "Business rules are mixed into controllers, templates, database or HTTP code.",
        "partial": "There is a domain area, but it still reaches into database, HTTP or framework code.",
        "yes": "Domain code depends on no framework or infrastructure code; adapters sit around it.",
    },
}

SCHEMA = {
    "type": "object",
    "required": ["verdicts"],
    "properties": {
        "verdicts": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["criterion", "answer", "reason", "refs"],
                "properties": {
                    "criterion": {"type": "string", "enum": list(RUBRIC)},
                    "answer": {"type": "string", "enum": ANSWERS},
                    "reason": {"type": "string"},
                    "refs": {"type": "array", "items": {"type": "string"}},
                },
            },
        },
    },
}

PROMPT = """\
You are assessing the structure of the codebase `{target}` for the Modularity
Maturity Index. Answer five questions about the whole app's structure, each
with exactly one of: no, partial, yes, using the rubric below.

This is a read-only, unattended run: do not ask questions, write no files.
Read enough of the code to judge the whole app, not one corner of it: look at
the folder and namespace layout, then sample classes from each area.

## The intended shape, as the team wrote it down
{description}

## Measured by the code map
{facts}

## Folders (production code only)
{tree}

## Rubric
{rubric}

Rules for the JSON you return:
- `verdicts`: one per question, all five, criterion ids exactly as above.
- `reason`: one sentence (under 30 words) saying what decided the answer.
- `refs`: up to 3 `path:line` references that show it, paths relative to the repository root.
- Never quote code. Name classes or folders if you must; your answer is committed
  to a shared repository, the source is not.
"""


def describe(description: dict) -> str:
    lines = []
    domain = "Domain modules (independent peers: none should depend on another)" if description.get("domainLayering") == "peers" \
        else "Domain modules (top to bottom)"
    for key, label in (("domainModules", domain), ("layers", "Technical layers (top to bottom)"), ("patterns", "Patterns (top to bottom)")):
        units = description.get(key, [])
        if not units:
            lines.append(f"- {label}: none")
            continue
        lines.append(f"- {label}:")
        for u in units:
            where = ", ".join(u.get("include") or [f"{k}: {', '.join(v)}" for k, v in u.get("match", {}).items()])
            iface = f"; interface: {', '.join(u['interface'])}" if u.get("interface") else ""
            lines.append(f"  - {u['name']} ({where}{iface})")
    return "\n".join(lines)


def facts_text(structure: dict | None) -> str:
    if not structure:
        return "(code map unavailable)"
    biggest = sorted(structure["packages"], key=lambda g: -g["lines"])[:25]
    lines = [f"- {structure['totalLines']:,} lines in {len(structure['units'])} classes or class-free files"]
    lines += [f"- package `{g['name']}`: {g['lines']:,} lines, {g['units']} units" for g in biggest]
    for key, fact in structure["boundaries"].items():
        if fact["crossing"]:
            lines.append(f"- {key} boundary: {fact['violating']} of {fact['crossing']} references break it")
    return "\n".join(lines)


def folder_tree(ctx, depth: int = 3, limit: int = 120) -> str:
    dirs = sorted({str(p.parent.relative_to(ctx.src)) for p in ctx.prod_files
                   if len(p.parent.relative_to(ctx.src).parts) <= depth})
    shown = dirs[:limit]
    return "\n".join(f"- {d}/" for d in shown) + (f"\n- … {len(dirs) - limit} more" if len(dirs) > limit else "")


def rubric_text() -> str:
    return "\n\n".join(f"### {cid}: {r['question']}\n- no: {r['no']}\n- partial: {r['partial']}\n- yes: {r['yes']}"
                       for cid, r in RUBRIC.items())


def valid_refs(refs: list[str], src) -> list[str]:
    """Keep `path:line` references to real lines in real files."""
    kept = []
    for ref in refs[:3]:
        path, _, line = ref.rpartition(":")
        f = src / path
        if path and line.isdigit() and f.is_file() and 1 <= int(line) <= sum(1 for _ in f.open(errors="replace")):
            kept.append(ref)
    return kept


def run_mmi_review(ctx) -> dict:
    description = mmi_description(ctx.name)
    if description is None:
        return {"status": "skipped", "reason": f"not a described app: no mmi section in config/architecture/{ctx.name}.json"}
    settings = {**DEFAULTS, **(ctx.cfg.get("mmi_review") or {})}
    if not shutil.which("claude"):
        return {"status": "skipped", "reason": "the claude CLI is not installed"}

    facts_file = ctx.raw / "architecture.json"
    structure = json.loads(facts_file.read_text()).get("structure") if facts_file.exists() else None
    prompt = PROMPT.format(target=ctx.name, description=describe(description), facts=facts_text(structure),
                           tree=folder_tree(ctx), rubric=rubric_text())
    (ctx.raw / "mmi-review-prompt.md").write_text(prompt)

    result = ask_claude(ctx, prompt, SCHEMA, settings, "mmi-review.jsonl", "Read,Grep,Glob")
    if "status" in result:
        return result
    envelope, raw = result["envelope"], result["raw"]
    by_id = {v.get("criterion"): v for v in raw.get("verdicts", []) if v.get("answer") in ANSWERS}
    missing = [cid for cid in RUBRIC if cid not in by_id]
    if missing:
        return {"status": "error", "reason": f"claude -p left out criteria {', '.join(missing)}"}
    verdicts = [{"criterion": cid, "answer": by_id[cid]["answer"], "reason": clean_text(by_id[cid].get("reason")),
                 "refs": valid_refs(by_id[cid].get("refs") or [], ctx.src)} for cid in RUBRIC]
    return {
        "tool": "Claude Code (claude -p) against the MMI reviewer rubric",
        "model": ", ".join(envelope.get("modelUsage") or {}) or settings.get("model") or "Claude Code default",
        "cost_usd": round(envelope.get("total_cost_usd") or 0, 2),
        "duration_s": round((envelope.get("duration_ms") or 0) / 1000),
        "verdicts": verdicts,
        "note": "Judgment from an AI reviewer against a fixed rubric; it can vary between runs.",
    }
