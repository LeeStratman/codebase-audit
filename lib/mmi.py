"""Modularity Maturity Index (Lilienthal): 0-10 from 25 criteria in three categories.

Only for apps whose intended shape is written down in the `mmi` section of
config/architecture/<target>.json (domain modules, layers, interfaces,
patterns). The code map (application-viewer) measures the code against that
description, lizard supplies the function-level numbers, and the mmi_review
step answers the five questions that need a reviewer. This module only judges:
it turns each raw value into a 0-10 score with the bands in config/mmi.json and
combines them by weight.

Missing structure is a finding, not an omission: an app with no domain modules
scores 0 on the criteria that measure them. A criterion that couldn't be
measured (a tool failed) has no value, and then the MMI has no total, so a
partial run is never passed off as a full one.

Reported, not graded.
"""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "config" / "mmi.json"
DESCRIPTIONS = ROOT / "config" / "architecture"
VERDICT_SCORES = {"no": 0, "partial": 5, "yes": 10}
TYPE_KINDS = {"class", "interface", "trait"}


def load_config(path: Path = CONFIG) -> dict:
    return json.loads(path.read_text())


def mmi_description(target: str) -> dict | None:
    """The app's `mmi` section, or None when it has none (then it gets no MMI)."""
    own = DESCRIPTIONS / f"{target}.json"
    return json.loads(own.read_text()).get("mmi") if own.exists() else None


def score(value: float, crit: dict) -> int:
    """0-10: how many of the ten bounds the value is past, in the criterion's good direction."""
    if crit["direction"] == "higher_better":
        return sum(value > bound for bound in crit["bands"])
    return sum(value < bound for bound in crit["bands"])


def pct(part: float, whole: float) -> float:
    return 100.0 * part / whole if whole else 0.0


def raw_values(structure: dict, functions: list[dict], limits: dict, description: dict) -> dict[str, tuple[float | None, str]]:
    """Each measured criterion's raw value and a plain reason. A None value scores 0 (missing structure)."""
    units = structure["units"]
    total = structure["totalLines"]
    b = structure["boundaries"]
    modules = [g for g in structure["domainModules"] if g["lines"] > 0]
    layers = [g for g in structure["layers"] if g["lines"] > 0]
    has_patterns = bool(structure["patterns"])
    out: dict[str, tuple[float | None, str]] = {}

    def allocation(groups, declared, what):
        if not declared:
            return None, f"no {what} declared: all code sits outside them"
        share = pct(sum(g["lines"] for g in groups), total)
        return share, f"{share:.1f}% of {total:,} lines are in a declared {what[:-1]}"

    def balance(groups, declared, what):
        if len(groups) < 2:
            return None, f"{'no' if not declared else 'fewer than two'} {what} with code: nothing to balance"
        biggest, smallest = max(g["lines"] for g in groups), min(g["lines"] for g in groups)
        ratio = biggest / smallest / len(groups)
        return ratio, f"largest {biggest:,} lines, smallest {smallest:,}, across {len(groups)} {what}"

    def violations(fact, needed, what, declared=True):
        if not needed:
            why = "declared" if not declared else "with code: no boundaries between them"
            return None, f"{'no' if not declared else 'fewer than two'} {what} {why}"
        # Few crossing references make the share jumpy (1 of 2 is 50%), so it is taken of at least the minimum.
        floor = limits.get("min_boundary_references", 0)
        share = pct(fact["violating"], max(fact["crossing"], floor))
        small = (f" ({pct(fact['violating'], fact['crossing']):.0f}%; graded as {share:.0f}%, of the minimum {floor}, "
                 f"since fewer references than that would make one stray read as all of them)") \
            if 0 < fact["violating"] and fact["crossing"] < floor else ""
        return share, f"{fact['violating']:,} of {fact['crossing']:,} references across {what} break the rules{small}"

    out["1.1.1"] = allocation(modules, structure["domainModules"], "domain modules")
    out["1.1.2"] = allocation(layers, structure["layers"], "layers")
    out["1.1.3"] = balance(modules, structure["domainModules"], "domain modules")
    out["1.1.4"] = balance(layers, structure["layers"], "layers")
    # Every domain module has an interface to respect (none declared means none to use);
    # a layer only when it declares one, since the layer order (2.1.1) covers the rest.
    checked_layers = [u for u in description.get("layers", []) if u.get("interface")]
    checked = " and ".join(w for w, on in (("domain modules", structure["domainModules"]),
                                            ("layers with an interface", checked_layers)) if on)
    out["1.2.1"] = violations(b["interface"], bool(checked), checked or "domain modules or layers with an interface", False)

    large = [u for u in units if u["kind"] in TYPE_KINDS and u["lines"] > limits["large_class_lines"]]
    share = pct(sum(u["lines"] for u in large), total)
    out["1.3.1"] = (share, f"{len(large)} classes over {limits['large_class_lines']} lines hold {share:.1f}% of the code")

    fn_lines = sum(f["nloc"] for f in functions)
    long_fns = [f for f in functions if f["nloc"] > limits["large_method_lines"]]
    share = pct(sum(f["nloc"] for f in long_fns), fn_lines)
    out["1.3.2"] = (share, f"{len(long_fns)} functions over {limits['large_method_lines']} lines hold {share:.1f}% of function code")

    big_packages = {g["name"] for g in structure["packages"] if g["units"] > limits["large_package_units"]}
    in_big = sum(u["package"] in big_packages for u in units)
    share = pct(in_big, len(units))
    out["1.3.3"] = (share, f"{len(big_packages)} packages over {limits['large_package_units']} classes hold {share:.1f}% of classes")

    complex_fns = sum(f["ccn"] > limits["high_ccn"] for f in functions)
    share = pct(complex_fns, len(functions))
    out["1.3.4"] = (share, f"{complex_fns} of {len(functions)} functions over complexity {limits['high_ccn']}")

    out["2.1.1"] = violations(b["layering"], len(layers) >= 2, "layers", bool(structure["layers"]))
    out["2.1.2"] = violations(b["domainLayering"], len(modules) >= 2, "domain modules", bool(structure["domainModules"]))

    file_groups = structure["cycles"]["file"]
    package_names = {g["name"] for g in structure["packages"]}
    package_groups = [[m for m in g["members"] if m in package_names] for g in structure["cycles"]["package"]]
    in_cycles = len({m for g in file_groups for m in g["members"]})
    out["2.2.1"] = (pct(in_cycles, structure["fileCount"]), f"{in_cycles} of {structure['fileCount']} files are in a cycle")
    pk_in = len({m for g in package_groups for m in g})
    out["2.2.2"] = (pct(pk_in, len(package_names)), f"{pk_in} of {len(package_names)} packages are in a cycle")
    biggest = max((len(g["members"]) for g in file_groups), default=0)
    out["2.2.3"] = (biggest, f"largest cycle: {biggest} files" if biggest else "no file cycles")
    biggest = max((len(g) for g in package_groups), default=0)
    out["2.2.4"] = (biggest, f"largest cycle: {biggest} packages" if biggest else "no package cycles")

    pattern_lines = sum(g["lines"] for g in structure["patterns"])
    out["3.1"] = (pct(pattern_lines, total), f"{pct(pattern_lines, total):.1f}% of lines are in a named pattern") if has_patterns \
        else (None, "no patterns declared: no code is allocated to one")
    out["3.2"] = violations(b["patterns"], len([g for g in structure["patterns"] if g["lines"] > 0]) >= 2, "patterns", has_patterns)
    return out


def combine(results: list[dict], cfg: dict) -> tuple[float | None, dict[str, float | None]]:
    """Weighted MMI and category scores, 0-10. Anything unmeasured makes its category and the total None."""
    defs = {c["id"]: c for c in cfg["criteria"]}
    weights = cfg["weights"]
    group_size: dict[str, int] = {}
    for c in cfg["criteria"]:
        key = c["subcategory"] or c["category"]
        group_size[key] = group_size.get(key, 0) + 1

    def weight(cid):
        c = defs[cid]
        key = c["subcategory"] or c["category"]
        return weights[key] / group_size[key]

    categories: dict[str, float | None] = {}
    for cat in ("modularity", "hierarchy", "patterns"):
        members = [r for r in results if defs[r["id"]]["category"] == cat]
        if any(r["score"] is None for r in members):
            categories[cat] = None
        else:
            categories[cat] = round(sum(weight(r["id"]) * r["score"] for r in members)
                                    / sum(weight(r["id"]) for r in members), 1)
    if any(r["score"] is None for r in results):
        return None, categories
    total = sum(weight(r["id"]) * r["score"] for r in results) / sum(weight(r["id"]) for r in results)
    return round(total, 1), categories


def lizard_rows(ctx) -> list[dict]:
    """The complexity step's functions, or its saved lizard output on an --only rerun."""
    rows = getattr(ctx, "functions", None)
    if rows:
        return rows
    cached = ctx.raw / "lizard.csv"
    if not cached.exists():
        return []
    return [{"nloc": int(r[0]), "ccn": int(r[1]), "file": ctx.rel(r[6])}
            for r in csv.reader(io.StringIO(cached.read_text())) if len(r) >= 11]


def run_mmi(ctx) -> dict:
    description = mmi_description(ctx.name)
    if description is None:
        return {"status": "skipped", "reason": f"not a described app: no mmi section in config/architecture/{ctx.name}.json"}
    cfg = load_config()
    limits = cfg["limits"]

    measured: dict[str, tuple[float | None, str]] = {}
    missing_reason = None
    arch = ctx.results.get("architecture") or {}
    facts_file = ctx.raw / "architecture.json"
    structure = json.loads(facts_file.read_text()).get("structure") if facts_file.exists() else None
    if arch.get("status") != "ok" or structure is None:
        missing_reason = f"code map unavailable: {arch.get('reason') or 'no structure facts (application-viewer too old?)'}"
    else:
        measured_paths = {u["path"] for u in structure["units"]}
        functions = [f for f in lizard_rows(ctx) if f["file"] in measured_paths]
        measured = raw_values(structure, functions, limits, description)

    review = ctx.results.get("mmi_review") or {}
    verdicts = {v["criterion"]: v for v in review.get("verdicts", [])} if review.get("status") == "ok" else {}
    review_missing = f"reviewer unavailable: {review.get('reason') or 'mmi_review did not run'}"

    results = []
    for c in cfg["criteria"]:
        base = {"id": c["id"], "title": c["title"], "source": c["source"], "unit": c["unit"]}
        if c["source"] == "judgment":
            v = verdicts.get(c["id"])
            results.append({**base, "value": v["answer"] if v else None,
                            "score": VERDICT_SCORES[v["answer"]] if v else None,
                            "reason": v["reason"] if v else review_missing,
                            **({"refs": v["refs"]} if v and v.get("refs") else {})})
        elif missing_reason:
            results.append({**base, "value": None, "score": None, "reason": missing_reason})
        else:
            value, reason = measured[c["id"]]
            results.append({**base, "value": None if value is None else round(value, 2),
                            "score": 0 if value is None else score(value, c), "reason": reason,
                            **({"missing_structure": True} if value is None else {})})

    total, categories = combine(results, cfg)
    incomplete = [r["id"] for r in results if r["score"] is None]
    worst = {k: v["worst"][:5] for k, v in structure["boundaries"].items()} if structure else {}
    return {
        "tool": "Modularity Maturity Index (Lilienthal): code map + lizard + reviewer rubric, bands in config/mmi.json",
        "mmi": total,
        "categories": categories,
        "criteria": results,
        "incomplete": incomplete,
        "limits": limits,
        "description_source": f"config/architecture/{ctx.name}.json",
        "description": {**{k: [u["name"] for u in description.get(k, [])] for k in ("domainModules", "layers", "patterns")},
                        "domain_layering": description.get("domainLayering") or description.get("layering") or "relaxed"},
        "worst_violations": worst,
        "note": "Reported, not graded. Missing structure scores 0; a criterion that couldn't be measured leaves the "
                "total blank rather than reweighting the rest. Judgment criteria come from an AI reviewer and can vary "
                "between runs.",
    }
