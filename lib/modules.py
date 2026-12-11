"""Per-module encapsulation grades: does each module have a public interface, keep its
implementation hidden, and stay out of other modules?

The modules come from the architecture step, which reads them from what the code already
declares about itself — a composer autoload prefix, a package manifest, a folder — and never
from how well it clusters, so a boundary is never drawn to flatter the grades applied to it.
That makes this measurable on every repository, unlike the MMI, which needs the app's intended
shape written down first.

This module only judges: it turns each raw value into a 0-10 score with the bands in
config/modules.json and combines them by weight. A module nothing references has no boundary to
hold, so that rule is left unmeasured for it and the repository's figure is taken over the
modules where it could be measured — one quiet module does not blank a 29-module report.

Reported, not graded.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "modules.json"
# Enough to act on in the report; the whole list stays in raw/architecture.json.
WORST_BREAKS = 12
# How many references to one reached unit to show before moving on to the next, so the list
# names several units rather than repeating the most-reached one twelve times.
BREAKS_PER_UNIT = 3
TOP_MODULES = 15


def load_config(path: Path = CONFIG) -> dict:
    return json.loads(path.read_text())


def score(value: float, rule: dict) -> int:
    """0-10: how many of the ten bounds the value is past, in the rule's good direction."""
    if rule["direction"] == "higher_better":
        return sum(value > bound for bound in rule["bands"])
    return sum(value < bound for bound in rule["bands"])


def pct(part: float, whole: float) -> float:
    return 100.0 * part / whole if whole else 0.0


def share(part: int, crossing: int, limits: dict) -> tuple[float, str]:
    """A share of references, taken of at least the minimum so a small graph isn't all-or-nothing.
    The note gives the plain share too, so small modules read the same as large ones."""
    floor = limits.get("min_boundary_references", 0)
    value = pct(part, max(crossing, floor))
    note = (f" ({pct(part, crossing):.0f}%; graded as {value:.0f}%, as {part:,} of the minimum {floor}, since "
            f"fewer references than that would make one stray read as all of them)") if 0 < part and crossing < floor else ""
    return value, note


# Surface reasons a module chooses (an export, a declared interface), as against ones its language gives every unit
# (a public class at the module's root in PHP, which has no package-private visibility).
CHOSEN_SURFACE = {"declared-interface", "export"}


def nothing_internal(fact: dict) -> bool:
    """Every unit is reachable and nothing chose that: a flat PHP folder with no declared interface."""
    surface = fact["surface"]
    return surface["units"] == fact["units"] and not CHOSEN_SURFACE & set(surface["reasons"])


def surface_summary(reasons: dict) -> str:
    """Why the surface is the surface, in the reader's words rather than the tool's."""
    words = {
        "declared-interface": ("declared as its interface", "declared as its interface"),
        "public-type": ("type at its root", "types at its root"),
        "public-member": ("public member", "public members"), "export": ("exported", "exported"),
        "hook-callback": ("hook callback", "hook callbacks"), "route-handler": ("route handler", "route handlers"),
        "entry-file": ("entry file", "entry files"),
    }
    named = [f"{count} {words.get(reason, (reason, reason))[0 if count == 1 else 1]}"
             for reason, count in sorted(reasons.items())]
    return ", ".join(named) if named else "nothing"


def module_rules(fact: dict, limits: dict) -> dict[str, tuple[float | None, str]]:
    """One module's raw value and plain reason per rule. None means it could not be measured."""
    out: dict[str, tuple[float | None, str]] = {}
    surface, units = fact["surface"], fact["units"]

    if surface["units"] == 0:
        out["interface"] = (None, "nothing in it is callable from outside: no type at its root, nothing exported "
                                  "and no declared interface")
    elif nothing_internal(fact):
        out["interface"] = (None, f"all {units} units are public by default and nothing marks any of them internal, so "
                                  "this can't tell a narrow interface from none: put internals in a namespace below "
                                  "the module's root, or declare its interface (interface globs in "
                                  "config/architecture/<target>.json), to measure it")
    elif fact["contractsOnly"]:
        # A module of nothing but published contracts is all interface by construction. Measuring how much of it is
        # public would score a types package 0 for having nothing to hide, which is the opposite of the finding.
        contracts = fact["unitKinds"].get("interface", 0)
        out["interface"] = (None, f"all {contracts} of its units are published contracts: it is all interface, "
                                  "with no implementation to hide")
    else:
        value = pct(surface["units"], units)
        # A published type is as reachable as a published class, so it counts the same towards the grade; what it is
        # not is implementation anyone can call. Saying how much of a wide surface is types points at what to narrow.
        types = surface.get("unitKinds", {}).get("interface", 0)
        kinds = f", {types} of them types that publish no implementation" if types else ""
        out["interface"] = (value, f"{surface['units']} of {units} units are on its surface{kinds} "
                                   f"({surface_summary(surface['reasons'])})")

    inbound = fact["inbound"]["onSurface"] + fact["inbound"]["onInternals"]
    if nothing_internal(fact) and inbound:
        out["hidden"] = (None, f"{inbound:,} references in from outside, all to public units, since nothing in it is "
                               "internal: there is no implementation to hide yet")
    elif inbound == 0:
        out["hidden"] = (None, "nothing outside references it: no boundary to hold")
    else:
        value, note = share(fact["inbound"]["onInternals"], inbound, limits)
        out["hidden"] = (value, f"{fact['inbound']['onInternals']:,} of {inbound:,} references in from outside reach "
                                f"past its surface{note}")

    outbound = fact["outbound"]["onSurface"] + fact["outbound"]["onInternals"]
    if outbound == 0:
        out["contained"] = (None, "it references no other module: nothing to contain")
    else:
        value, note = share(fact["outbound"]["breaking"], outbound, limits)
        tangled = f"; in a cycle with {len(fact['cycleWith'])} other module{'s' if len(fact['cycleWith']) != 1 else ''}" \
            if fact["cycleWith"] else ""
        out["contained"] = (value, f"{fact['outbound']['breaking']:,} of {outbound:,} references out of it break "
                                   f"containment{note}{tangled}")
    return out


def graded_module(fact: dict, cfg: dict) -> dict:
    """One module with a score per rule and its own weighted grade."""
    rules = {r["id"]: r for r in cfg["rules"]}
    values = module_rules(fact, cfg["limits"])
    results = []
    for rule in cfg["rules"]:
        value, reason = values[rule["id"]]
        results.append({
            "id": rule["id"], "title": rule["title"], "unit": rule["unit"],
            "value": None if value is None else round(value, 2),
            "score": None if value is None else score(value, rule), "reason": reason,
        })
    return {
        "name": fact["name"], "evidence": fact["evidence"], "units": fact["units"], "lines": fact["lines"],
        "grade": weighted([r for r in results], cfg["weights"], rules),
        "rules": results,
    }


def weighted(results: list[dict], weights: dict, rules: dict) -> float | None:
    """The mean of the rules that could be measured, by weight; None when none could."""
    measured = [r for r in results if r["score"] is not None]
    if not measured:
        return None
    total = sum(weights[r["id"]] for r in measured)
    return round(sum(weights[r["id"]] * r["score"] for r in measured) / total, 1) if total else None


def rollup(modules: list[dict], cfg: dict) -> tuple[float | None, dict[str, float | None]]:
    """The repository's grade per rule and overall, weighting each module by its lines.

    Bigger modules carry more of the repository, so they count for more; a rule no module could
    be measured on has no figure rather than a made-up one.
    """
    per_rule: dict[str, float | None] = {}
    for rule in cfg["rules"]:
        rows = [(m["lines"], r["score"]) for m in modules for r in m["rules"]
                if r["id"] == rule["id"] and r["score"] is not None]
        lines = sum(lines for lines, _ in rows)
        per_rule[rule["id"]] = round(sum(lines * s for lines, s in rows) / lines, 1) if lines else None
    measured = {rid: value for rid, value in per_rule.items() if value is not None}
    if not measured:
        return None, per_rule
    total = sum(cfg["weights"][rid] for rid in measured)
    return round(sum(cfg["weights"][rid] * value for rid, value in measured.items()) / total, 1), per_rule


def worst_modules(modules: list[dict]) -> list[dict]:
    """Biggest first among the graded ones: a 60,000-line module's boundary matters most."""
    graded = [m for m in modules if m["grade"] is not None]
    return sorted(graded, key=lambda m: (m["grade"], -m["lines"]))[:TOP_MODULES]


def disagreement_lines(comparison: dict, by_id: dict[str, str]) -> list[dict]:
    """The clustering's objections to the boundaries, in the report's words."""
    out = []
    for found in comparison.get("disagreements", []):
        if found["kind"] == "should-merge":
            names = " and ".join(by_id.get(mid, mid) for mid in found["moduleIds"])
            out.append({"kind": "should-merge", "modules": [by_id.get(m, m) for m in found["moduleIds"]],
                        "note": f"{names} reference each other {found['edgesBetween']:,} times and the rest of the "
                                f"repository {found['edgesOutside']:,}: the code treats them as one module"})
        else:
            parts = [len(p) for p in found["parts"]]
            out.append({"kind": "should-split", "modules": [by_id.get(found["moduleId"], found["moduleId"])],
                        "note": f"{by_id.get(found['moduleId'], found['moduleId'])} holds {len(parts)} groups of "
                                f"{', '.join(str(p) for p in parts)} units with no references between them"})
    return out


def reached(target_id: str) -> dict:
    """The unit a break reaches, from its code-map id ("php:<file>#<Namespace>\\<Class>::<member>"):
    its short name, the member used if any, and the file it lives in."""
    path, _, symbol = (target_id.split(":", 1)[-1]).partition("#")
    unit, _, member = symbol.partition("::")
    return {"unit": unit.rsplit("\\", 1)[-1] or path.rsplit("/", 1)[-1], "member": member or None, "unit_file": path}


def worst_breaks(breaks: list[dict], by_id: dict[str, str]) -> list[dict]:
    """The references that reach past a surface, most-reached units first, a few per unit.
    Each names the unit it reaches and how often that unit is reached in all."""
    rows = []
    for b in breaks:
        loc = b["location"]
        rows.append({"from": by_id.get(b["fromModuleId"], "(outside any module)"),
                     "to": by_id.get(b["toModuleId"], b["toModuleId"]), "kind": b["kind"],
                     "file": loc["path"], "line": loc["startLine"], "end": loc.get("endLine", loc["startLine"]),
                     **reached(b.get("targetId", ""))})
    counts: dict[tuple, int] = {}
    for r in rows:
        counts[(r["unit_file"], r["unit"])] = counts.get((r["unit_file"], r["unit"]), 0) + 1
    picked, shown = [], {}
    for r in sorted(rows, key=lambda r: (-counts[(r["unit_file"], r["unit"])], r["unit"], r["file"], r["line"])):
        key = (r["unit_file"], r["unit"])
        if shown.get(key, 0) < BREAKS_PER_UNIT and len(picked) < WORST_BREAKS:
            shown[key] = shown.get(key, 0) + 1
            picked.append({**r, "unit_reached": counts[key]})
    return picked


def run_modules(ctx) -> dict:
    """Grade the modules the architecture step detected."""
    arch = ctx.results.get("architecture") or {}
    facts_file = ctx.raw / "architecture.json"
    data = json.loads(facts_file.read_text()) if facts_file.exists() else {}
    section = data.get("modules")
    if arch.get("status") != "ok" or section is None:
        return {"status": "skipped",
                "reason": f"code map unavailable: {arch.get('reason') or 'no modules section (application-viewer too old?)'}"}
    if "notMeasured" in section:
        return {"status": "skipped", "reason": section["notMeasured"]}

    cfg = load_config()
    modules = [graded_module(fact, cfg) for fact in section["modules"]]
    grade, per_rule = rollup(modules, cfg)
    by_id = {fact["moduleId"]: fact["name"] for fact in section["modules"]}
    incomplete = [rule["id"] for rule in cfg["rules"] if per_rule[rule["id"]] is None]
    return {
        "tool": "module detection and encapsulation grades (code map + bands in config/modules.json)",
        "grade": grade,
        "rules": per_rule,
        "modules": len(modules),
        "totals": section["totals"],
        "weakest": worst_modules(modules),
        "worst_breaks": worst_breaks(section["breaks"], by_id),
        # The code map lists at most this many breaks, so a unit's count is out of these, not every reference.
        "breaks_listed": len(section["breaks"]),
        "disagreements": disagreement_lines(section.get("comparison", {}), by_id),
        "incomplete": incomplete,
        "limits": cfg["limits"],
        "note": "Reported, not graded. A module is a folder the code names as one (a composer autoload prefix, a "
                "package manifest, a workspace), never a grouping found by clustering, so these grades are not "
                "measuring a boundary drawn to pass them. Where the clustering disagrees with a boundary, that is "
                "listed separately and left out of the grades. A rule a module could not be measured on (nothing "
                "references it, it references nothing) is left out of its grade rather than scored 0.",
    }
