"""Architecture review: Lattice's architecture-compass on each app, explaining what the code map found.

The architecture, design and modules steps count structural problems. This step
asks `claude -p`, running the Lattice `architecture-compass` skill read-only and
unattended, what the architecture is, whether it has drifted from a sound design
or follows the wrong pattern for what the app does, which parts to leave alone,
and which two or three structural moves would help most. A repository with
sub-apps (config/architecture/<target>.json) gets one review per app plus one for
the shared platform, up to `max_apps`.

Advice, not a measurement: never graded, not run in history snapshots, and the
answer varies from run to run. Every claim must point at real lines, one of them
inside the scope it is about; prose only, code stripped. Claude's full output
goes to raw/, which is gitignored.
"""

from __future__ import annotations

import json
import re
import shutil
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Callable, Literal, NotRequired, TypedDict

from claude_cli import ask_claude, clean_text, lattice_version
from mmi import mmi_description
from mmi_review import describe, folder_tree
from subapps import assigner, description


# ─── contracts ──────────────────────────────────────────────────────────────

class Settings(TypedDict):
    enabled: bool
    max_apps: int        # the shared platform counts toward it
    budget_usd: float    # per scope
    timeout_s: int       # per scope
    model: str | None    # None: the Claude Code default


class Scope(TypedDict):
    name: str        # app name, the description's `rest` name, or "Whole repository"
    slug: str        # for raw/architecture-review-<slug>*
    paths: str       # what the scope covers, in words, for the prompt


InScope = Callable[[str], bool]          # repo-relative path → belongs to this scope
LineCount = Callable[[str], int | None]  # repo-relative path → line count, None if not a file in the export
Ref = str                                # "path:line" or "path:start-end", repo-relative


class Facts(TypedDict):
    code_map: dict              # raw/architecture.json as the architecture step wrote it
    design: dict | None         # ctx.results["design"]
    modules: dict | None        # ctx.results["modules"]
    team_context: str | None    # the app's written description, None when it has none
    tree: str                   # the production folder tree


class Claim(TypedDict):
    title: str
    explanation: str
    refs: list[Ref]


class Module(Claim):
    should_not_own: str


class Violation(Claim):
    why_it_matters: str
    measured_as: str | None


class Layer(TypedDict):
    name: str
    owns: str
    never_owns: str


class Folder(TypedDict):
    path: str
    role: str


class CurrentArchitecture(TypedDict):
    style: str
    verdict: Literal["drift", "mismatch", "unclear"]
    rationale: str
    modules: list[Module]
    violations: list[Violation]
    healthy: list[Claim]


class Direction(TypedDict):
    style: str
    rationale: str
    layers: list[Layer]
    dependency_rules: list[str]
    folders: list[Folder]


class FirstMove(Claim):
    why_first: str
    next_skill: Literal["refactor-safely", "design-blueprint"]
    depends_on: list[int]
    done_when: str


class CompassReview(TypedDict):
    overview: str
    current: CurrentArchitecture
    direction: Direction
    first_moves: list[FirstMove]


class Dropped(TypedDict):
    section: Literal["modules", "violations", "healthy", "first_moves"]
    title: str
    reason: Literal["no_valid_ref", "no_ref_in_scope"]


class Validated(TypedDict):
    review: CompassReview
    dropped: list[Dropped]


class Rejected(TypedDict):
    status: Literal["error"]
    reason: str


class ScopeReview(TypedDict):
    scope: str
    status: Literal["ok", "error"]
    reason: NotRequired[str]
    review: NotRequired[CompassReview]
    dropped: NotRequired[list[Dropped]]
    team_context: Literal["described", "inferred"]
    cost_usd: float
    duration_s: int
    skills_used: list[str]


class ScopePlan(TypedDict):
    kept: list[tuple[Scope, InScope]]
    left_out: list[str]          # scopes with code past max_apps
    no_code: list[str]           # scopes no production file falls in: not reviewed
    source: str                  # where the scopes came from


class ArchitectureReviewResult(TypedDict):
    status: Literal["ok", "error"]
    reason: NotRequired[str]     # when every scope failed
    tool: str
    model: str
    scope_source: str
    scopes: list[ScopeReview]
    left_out: list[str]
    no_code: list[str]
    cost_usd: float
    note: str


# ─── what Claude must return ────────────────────────────────────────────────

VERDICTS = ("drift", "mismatch", "unclear")
NEXT_SKILLS = ("refactor-safely", "design-blueprint")
MAX_FIRST_MOVES = 3
MAX_REFS = 4
CLAIM_SECTIONS = ("modules", "violations", "healthy")


def _strings(*names: str) -> dict:
    return {name: {"type": "string"} for name in names}


def _object(properties: dict) -> dict:
    return {"type": "object", "required": list(properties), "properties": properties}


def _list(items: dict, max_items: int) -> dict:
    return {"type": "array", "maxItems": max_items, "items": items}


def _claims(max_items: int, **extra: dict) -> dict:
    refs = _list({"type": "string"}, MAX_REFS)
    return _list(_object({**_strings("title", "explanation"), "refs": refs, **extra}), max_items)


REVIEW_SCHEMA = _object({
    "overview": {"type": "string"},
    "current": _object({
        **_strings("style", "rationale"),
        "verdict": {"type": "string", "enum": list(VERDICTS)},
        "modules": _claims(12, **_strings("should_not_own")),
        "violations": _claims(10, **_strings("why_it_matters"), measured_as={"type": ["string", "null"]}),
        "healthy": _claims(5),
    }),
    "direction": _object({
        **_strings("style", "rationale"),
        "layers": _list(_object(_strings("name", "owns", "never_owns")), 8),
        "dependency_rules": _list({"type": "string"}, 8),
        "folders": _list(_object(_strings("path", "role")), 15),
    }),
    "first_moves": _claims(MAX_FIRST_MOVES, **_strings("why_first", "done_when"),
                           next_skill={"type": "string", "enum": list(NEXT_SKILLS)},
                           depends_on=_list({"type": "integer"}, MAX_FIRST_MOVES)),
})


# ─── advice validator ───────────────────────────────────────────────────────

REF_RE = re.compile(r"^(?P<path>[^:]+):(?P<start>\d+)(?:-(?P<end>\d+))?$")


def validate(raw, in_scope: InScope, line_count: LineCount) -> Validated | Rejected:
    """Keep the claims that point at real lines with one inside the scope; strip code from every text field."""
    raw = conformed(raw, REVIEW_SCHEMA)
    missing = _missing_part(raw)
    if missing:
        return {"status": "error", "reason": f"the review has no {missing}"}
    current, dropped = dict(raw["current"]), []
    for section in CLAIM_SECTIONS:
        current[section], lost = _kept(raw["current"][section], section, in_scope, line_count)
        dropped += lost
    moves, lost = _kept_moves(raw["first_moves"], in_scope, line_count)
    dropped += lost
    if not moves:
        return {"status": "error", "reason": "no first move pointed at real code in this scope"}
    review = {"overview": raw["overview"], "current": current, "direction": raw["direction"], "first_moves": moves}
    return {"review": _cleaned(review), "dropped": _cleaned(dropped)}


def conformed(value, schema: dict):
    """`value` in the shape `schema` describes, whatever arrived: an object gets every property (a missing or
    mistyped string becomes "", a list []), a list keeps only items of its item type, and a string outside its
    enum becomes "". `claude -p` enforces the schema for structured output, not for its plain-text fallback."""
    kind = schema["type"]
    shape = SHAPES.get(kind, _shape_scalar) if isinstance(kind, str) else _shape_scalar
    return shape(value, schema)


def _shape_object(value, schema: dict) -> dict:
    value = value if isinstance(value, dict) else {}
    return {**value, **{key: conformed(value.get(key), sub) for key, sub in schema["properties"].items()}}


def _shape_array(value, schema: dict) -> list:
    items = value if isinstance(value, list) else []
    return [conformed(item, schema["items"]) for item in items if _is_type(item, schema["items"]["type"])]


def _shape_string(value, schema: dict) -> str:
    return value if isinstance(value, str) and value in schema.get("enum", [value]) else ""


def _shape_scalar(value, schema: dict):
    return value if _is_type(value, schema["type"]) else None


def _is_type(value, kind) -> bool:
    kinds = kind if isinstance(kind, list) else [kind]
    return any(JSON_TYPES[k](value) for k in kinds)


SHAPES = {"object": _shape_object, "array": _shape_array, "string": _shape_string}
JSON_TYPES = {"object": lambda v: isinstance(v, dict), "array": lambda v: isinstance(v, list),
              "string": lambda v: isinstance(v, str), "null": lambda v: v is None,
              "integer": lambda v: isinstance(v, int) and not isinstance(v, bool)}


def _missing_part(raw: dict) -> str | None:
    checks = (
        ("overview", raw["overview"].strip()),
        ("drift or mismatch verdict", raw["current"]["verdict"]),
        ("recommended direction", raw["direction"]["style"].strip()),
    )
    return next((name for name, present in checks if not present), None)


def _kept(claims: list[dict], section: str, in_scope: InScope, line_count: LineCount) -> tuple[list[dict], list[Dropped]]:
    kept, dropped = [], []
    for claim in claims:
        refs = list(dict.fromkeys(r.strip() for r in claim["refs"] if _points_at_code(r.strip(), line_count)))
        if any(in_scope(_ref_path(r)) for r in refs):
            kept.append({**claim, "refs": refs})
        else:
            reason = "no_ref_in_scope" if refs else "no_valid_ref"
            dropped.append({"section": section, "title": claim["title"], "reason": reason})
    return kept, dropped


def _points_at_code(ref: str, line_count: LineCount) -> bool:
    match = REF_RE.match(ref)
    if not match:
        return False
    lines = line_count(match["path"])
    start, end = int(match["start"]), int(match["end"] or match["start"])
    return lines is not None and 1 <= start <= end <= lines


def _ref_path(ref: str) -> str:
    return REF_RE.match(ref)["path"]


def _kept_moves(moves: list[dict], in_scope: InScope, line_count: LineCount) -> tuple[list[dict], list[Dropped]]:
    """Kept moves, at most three, with `depends_on` renumbered to the moves that are left."""
    numbered = [{**move, "_number": n} for n, move in enumerate(moves, 1)]
    kept, dropped = _kept(numbered, "first_moves", in_scope, line_count)
    kept = kept[:MAX_FIRST_MOVES]
    renumbered = {move["_number"]: n for n, move in enumerate(kept, 1)}
    return [_renumbered(move, n, renumbered) for n, move in enumerate(kept, 1)], dropped


def _renumbered(move: dict, number: int, renumbered: dict[int, int]) -> dict:
    earlier = [renumbered[d] for d in move["depends_on"] if renumbered.get(d, number) < number]
    return {**{k: v for k, v in move.items() if k != "_number"}, "depends_on": earlier}


def _cleaned(value):
    if isinstance(value, str):
        return clean_text(value)
    if isinstance(value, list):
        return [_cleaned(v) for v in value]
    if isinstance(value, dict):
        return {k: _cleaned(v) for k, v in value.items()}
    return value


# ─── evidence brief ─────────────────────────────────────────────────────────

# Most structural first; complexity hotspots last, as hints at classes doing too much.
ISSUE_KINDS = ("cycle", "boundary-violation", "hidden-coupling", "dead-code", "unmatched-endpoint", "complexity-hotspot")
MAX_PER_KIND = 12
MAX_MESSAGE = 220
MAX_FILES_PER_ROW = 8
DESIGN_ROWS = {
    "db_beside_requests_top": "database queries in the same file as request handling",
    "db_top": "database queries",
    "input_top": "raw request input",
    "http_top": "outside HTTP calls",
    "templates_with_logic_list": "templates with logic in them",
    "bootstrap_bloat": "bloated bootstrap files",
    "constructors_with_hooks_list": "constructors that register hooks",
    "custom_global_top": "custom globals",
    "big_files_list": "very large files",
}
MODULE_ROWS = {"worst_breaks": "references past a module's public surface"}
NO_TEAM_CONTEXT = ("None written down. Infer the team's intent from the code and its documents, "
                   "and say in the overview that it was inferred.")
NO_EVIDENCE = "- nothing: the tools found no structural problem in this scope"

PROMPT = """\
You are reviewing the architecture of `{scope}` in the codebase `{target}` for a
code quality audit. The audience is managers and developers who were not
involved in writing it, so explain each point in plain language.

Use the `lattice:architecture-compass` skill. This is a read-only, unattended
run, so follow it with these changes:
- the team has declined the interview: do not ask questions, and use the team
  context below as the only team input
- do the scan, current architecture, recommended direction, gap assessment and
  first moves without waiting for confirmation
- write no files (no insights document); return the JSON described below
- skip lattice-init, learning-harvest and any health log
- the scope is {paths}. Read other code only to understand this scope and its
  boundaries.

## Team context
{team_context}

## Folders
{tree}

## What the audit's tools already found in this scope
Use these to decide where to look, and explain what they mean in practice:
don't just repeat them.
{evidence}

## Rules for the JSON you return
- `overview`: at most 5 sentences (under 120 words): what this code is, the
  state of its architecture, and the one or two moves that would help most.
- `current.verdict`: `drift` (sound intent that decayed: restore it),
  `mismatch` (the wrong pattern for what the app does: replace it) or `unclear`.
- `current.violations`: most significant first. `measured_as` is the finding
  kind above that it explains (`cycle`, `dead-code`, ...), or null if the tools
  did not measure it.
- `current.healthy`: parts whose structure already fits the direction, which
  should be left alone, and why.
- `direction`: the simplest structure that fixes the main problems, with folder
  names that fit this codebase's language and framework.
- `first_moves`: at most 3, most important first, each one structural step (one
  layer introduced, one seam isolated, one dependency inverted). `next_skill` is
  `refactor-safely` when existing code moves, `design-blueprint` when new
  structure is needed. `depends_on` lists earlier move numbers, counting from 1.
- `refs`: up to 4 `path:line` or `path:start-end` references to real lines,
  paths relative to the repository root. At least one must be inside the scope,
  or the claim is dropped.
- Never quote code, in any field. Name classes or folders if you must, and
  describe what the code does in words. Your answer is kept in a shared report;
  the source is not.
"""


def brief(target: str, scope: Scope, in_scope: InScope, facts: Facts) -> str:
    """The prompt for one scope: the compass instructions plus what the other steps found there."""
    return PROMPT.format(target=target, scope=scope["name"], paths=scope["paths"],
                         team_context=facts["team_context"] or NO_TEAM_CONTEXT, tree=facts["tree"],
                         evidence=evidence_text(facts, in_scope))


def evidence_text(facts: Facts, in_scope: InScope) -> str:
    lines = [*_issue_lines(facts["code_map"], in_scope),
             *_row_lines(facts["design"], DESIGN_ROWS, in_scope),
             *_row_lines(facts["modules"], MODULE_ROWS, in_scope)]
    return "\n".join(lines) or NO_EVIDENCE


def _issue_lines(code_map: dict, in_scope: InScope) -> list[str]:
    lines = []
    for kind in ISSUE_KINDS:
        found = [(issue, where) for issue in code_map.get("issues", []) if issue["kind"] == kind
                 for where in [_where_in_scope(issue, in_scope)] if where]
        if found:
            lines.append(f"- {kind}: {len(found)} in this scope")
            lines += [f"  - {issue['message'][:MAX_MESSAGE]} ({where})" for issue, where in found[:MAX_PER_KIND]]
    return lines


def _where_in_scope(issue: dict, in_scope: InScope) -> str | None:
    """The issue's first location inside the scope, as path:line, or None when it has none there."""
    for loc in issue.get("locations") or []:
        if in_scope(loc["path"]):
            return f"{loc['path']}:{loc['startLine']}"
    # Code maps before schema 5 name elements only: "ts:path/to/file.ts#Symbol".
    element_ids = issue.get("elementIds") or [issue.get("elementId") or ""]
    return next((path for path in (e.partition(":")[2].partition("#")[0] for e in element_ids)
                 if path and in_scope(path)), None)


def _row_lines(result: dict | None, labels: dict[str, str], in_scope: InScope) -> list[str]:
    lines = []
    for key, label in labels.items():
        rows = [row for row in (result or {}).get(key) or [] if in_scope(row["file"])]
        if rows:
            lines.append(f"- {label}: " + ", ".join(_row_where(row) for row in rows[:MAX_FILES_PER_ROW]))
    return lines


def _row_where(row: dict) -> str:
    first = row.get("line") or (row["lines"][0] if isinstance(row.get("lines"), list) and row["lines"] else None)
    return f"{row['file']}:{first}" if first else row["file"]


# ─── review step ────────────────────────────────────────────────────────────

DEFAULTS: Settings = {"enabled": True, "max_apps": 4, "budget_usd": 2.0, "timeout_s": 900, "model": None}
SKILL = "architecture-compass"
TOOLS = "Read,Grep,Glob,Skill"
WHOLE_REPO = "Whole repository"
NOTE = ("Advice from an AI reviewer (Lattice architecture-compass), not a measurement: it varies between runs and "
        "is not graded. Claims that did not point at real lines inside the scope were dropped.")


@dataclass(frozen=True)
class Run:
    """What every scope's review shares within one audit run."""
    ctx: object
    facts: Facts
    settings: Settings
    line_count: LineCount


def run_architecture_review(ctx) -> ArchitectureReviewResult | dict:
    settings: Settings = {**DEFAULTS, **(ctx.cfg.get("architecture_review") or {})}
    reason = gate(ctx, settings)
    if reason:
        return {"status": "skipped", "reason": reason}
    plan = planned_scopes(description(ctx.name), [str(f.relative_to(ctx.src)) for f in ctx.prod_files],
                          settings["max_apps"])
    if not plan["kept"]:
        return {"status": "skipped", "reason": "no production code in any scope"}
    run = Run(ctx, gather_facts(ctx), settings, export_line_count(ctx.src))
    reviews = [review_scope(run, scope, in_scope) for scope, in_scope in plan["kept"]]
    return result(reviews, plan, settings)


def gate(ctx, settings: Settings) -> str | None:
    """Why the step can't run here, or None when it can."""
    if settings.get("enabled") is False:
        return "turned off for this target (architecture_review.enabled: false)"
    if not shutil.which("claude"):
        return "the claude CLI is not installed"
    if not lattice_version(SKILL):
        return f"the Lattice plugin with {SKILL} is not installed for Claude Code"
    if not (ctx.raw / "architecture.json").exists():
        return "no code map: the architecture step did not run"
    return None


def planned_scopes(desc: dict | None, prod_paths: list[str], max_apps: int) -> ScopePlan:
    """The scopes to review: those with production code in them, in order, up to max_apps."""
    found = scopes(desc)
    has_code = [any(in_scope(p) for p in prod_paths) for _, in_scope in found]
    with_code = [pair for pair, code in zip(found, has_code) if code]
    return {"kept": with_code[:max_apps], "left_out": [scope["name"] for scope, _ in with_code[max_apps:]],
            "no_code": [scope["name"] for (scope, _), code in zip(found, has_code) if not code],
            "source": desc["source"] if desc else WHOLE_REPO.lower()}


def scopes(desc: dict | None) -> list[tuple[Scope, InScope]]:
    """Each app, then the shared platform; the whole repository when there are no apps."""
    if desc is None:
        return [(_scope(WHOLE_REPO, "the whole repository"), lambda path: True)]
    app_of = assigner(desc)
    all_globs = ", ".join(f"`{g}`" for app in desc["apps"] for g in app["include"])
    found = [(_scope(app["name"], ", ".join(f"`{g}`" for g in app["include"])), _member(app_of, app["name"]))
             for app in desc["apps"]]
    # Say what to leave out as such: given in brackets, the apps' globs read as the scope itself.
    found.append((_scope(desc["rest"], f"every file that is not in an app; leave out {all_globs}, "
                                       "which are reviewed on their own"), _member(app_of, desc["rest"])))
    return found


def _scope(name: str, paths: str) -> Scope:
    return {"name": name, "slug": re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "scope", "paths": paths}


def _member(app_of: Callable[[str], str], name: str) -> InScope:
    return lambda path: app_of(path) == name


def gather_facts(ctx) -> Facts:
    mmi = mmi_description(ctx.name)
    return {"code_map": json.loads((ctx.raw / "architecture.json").read_text()),
            "design": ctx.results.get("design"), "modules": ctx.results.get("modules"),
            "team_context": describe(mmi) if mmi else None, "tree": folder_tree(ctx)}


def export_line_count(src: Path) -> LineCount:
    """Line counts of files in the export; None for anything else, including paths that lead outside it."""
    root = src.resolve()

    @lru_cache(maxsize=None)
    def line_count(path: str) -> int | None:
        f = (root / path).resolve()
        if not f.is_relative_to(root) or not f.is_file():
            return None
        with f.open(errors="replace") as lines:
            return sum(1 for _ in lines)
    return line_count


def review_scope(run: Run, scope: Scope, in_scope: InScope) -> ScopeReview:
    ctx, raw_name = run.ctx, f"architecture-review-{scope['slug']}"
    prompt = brief(ctx.name, scope, in_scope, run.facts)
    (ctx.raw / f"{raw_name}-prompt.md").write_text(prompt)
    answer = ask_claude(ctx, prompt, REVIEW_SCHEMA, run.settings, f"{raw_name}.jsonl", TOOLS)
    base = {"scope": scope["name"], "team_context": "described" if run.facts["team_context"] else "inferred",
            **_usage(answer)}
    if "status" in answer:
        return {**base, "status": "error", "reason": answer["reason"]}
    checked = validate(answer["raw"], in_scope, run.line_count)
    if "status" in checked:
        return {**base, "status": "error", "reason": checked["reason"]}
    return {**base, "status": "ok", **checked}


def _usage(answer: dict) -> dict:
    envelope = answer.get("envelope") or {}
    return {"cost_usd": round(envelope.get("total_cost_usd") or 0, 2),
            "duration_s": round((envelope.get("duration_ms") or 0) / 1000),
            "skills_used": answer.get("skills") or []}


def result(reviews: list[ScopeReview], plan: ScopePlan, settings: Settings) -> ArchitectureReviewResult:
    failed = [r for r in reviews if r["status"] == "error"]
    outcome = {"status": "error", "reason": f"every scope failed; first: {failed[0]['reason']}"} \
        if reviews and len(failed) == len(reviews) else {"status": "ok"}
    return {**outcome, "tool": f"Claude Code (claude -p) with the Lattice {SKILL} skill",
            "model": settings.get("model") or "Claude Code default", "scope_source": plan["source"],
            "scopes": reviews, "left_out": plan["left_out"], "no_code": plan["no_code"],
            "cost_usd": round(sum(r["cost_usd"] for r in reviews), 2),
            "note": NOTE}
