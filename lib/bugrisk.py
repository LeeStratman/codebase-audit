#!/usr/bin/env python3
"""Likely bugs in production code. See README.md (Likely bugs in production).

  bin/bugrisk                         every detector, every target
  bin/bugrisk --targets example-app example-site
  bin/bugrisk --only clones,conventions

Detectors (each reads the commit a target's production branch points to):
  clones       a fix changed one copy of duplicated code and not the other;
               a line a fix removed still exists elsewhere
  conventions  code that breaks a convention the rest of the code keeps
               (results checked, nonces verified, JSON.parse guarded, ...)
  analysis     PHPStan / ESLint findings that are usually real bugs
  hotspots     which files the next fixes will most likely touch, with a
               backtest of how well that ranking predicted the last months

Needs `bin/contributors extract` and `analyze` first (fix commits and
production bugs come from data/contributors.db). Writes data/bugrisk.json
and data/bugrisk.md; both quote source and stay in data/ (gitignored).
Results are cached per production commit in data/bugrisk-cache/.
Leads are checked by hand: record each in data/bugrisk-triage.json as
"<id>": "bug" | "not_a_bug" | "fixed", and each detector's hit rate follows.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
import time
from collections import Counter, defaultdict

from audit import REF_HELP, ref_overrides
from contrib import db
from contrib.releases import production_ref
from risk import analysis, clones, conventions, hotspots
from risk.common import CFG, DATA, cached, load_triage, targets

DETECTORS = ["clones", "conventions", "analysis", "hotspots"]
RANK = {"high": 0, "medium": 1, "low": 2}


def detector_of(kind: str) -> str:
    return kind.split(":")[0]


def build(con, ts, only, log=print) -> dict:
    leads, sources, stats = [], {}, {}
    if "clones" in only:
        log("Clone divergence and fix propagation")
        for t in ts:
            t0 = time.time()
            r = clones.run_target(con, t, cached)
            leads += r["leads"]
            stats[f"clones:{t.name}"] = r["stats"]
            log(f"    {t.name}: {len(r['leads'])} leads ({time.time() - t0:.0f}s)")
    if "conventions" in only:
        log("Deviant behaviour (semgrep conventions)")
        found, st = conventions.run_all(ts, cached, log)
        leads += found
        stats["conventions"] = st
    if "analysis" in only:
        log("Correctness findings (PHPStan, ESLint)")
        for t in ts:
            r = analysis.run_target(t, cached, log)
            leads += r["leads"]
            sources[t.name] = r["source"]
            log(f"    {t.name}: {len(r['leads'])} findings kept ({', '.join(f'{k}: {v}' for k, v in r['source'].items()) or 'no PHP/JS output'})")
    risk = {"status": "skipped", "reason": "not run", "now": []}
    if "hotspots" in only:
        log("File risk")
        per_target = {t.name: hotspots.target_data(con, t, cached, log) for t in ts}
        risk = hotspots.model(per_target)
        if risk["status"] == "ok":
            b = risk["backtest"]
            log(f"    backtest: AUC {b['model']['auc']}, top 10% of files held "
                f"{b['model']['top10_captures']:.0%} of fixed files (churn alone {b['churn_only']['top10_captures']:.0%})")

    # Same lead from overlapping windows or repeated lines: keep the strongest.
    unique = {}
    for item in leads:
        old = unique.get(item["id"])
        if not old or RANK[item["confidence"]] < RANK[old["confidence"]]:
            unique[item["id"]] = item
    triage = load_triage()
    for item in unique.values():
        item["triage"] = triage.get(item["id"])
    leads = sorted(unique.values(), key=lambda l: (RANK[l["confidence"]], l["target"], l["kind"], l["path"], l["line"]))
    return summarize(ts, leads, risk, sources, stats)


def summarize(ts, leads, risk, sources, stats) -> dict:
    open_leads = [l for l in leads if l["triage"] not in ("not_a_bug", "fixed")]
    by_file = defaultdict(Counter)
    for l in open_leads:
        by_file[(l["target"], l["path"])][l["confidence"]] += 1
    targets_out = []
    for t in ts:
        kloc = (t.ctx().results.get("size", {}).get("prod", {}).get("sloc_total") or 0) / 1000
        mine = [l for l in open_leads if l["target"] == t.name]
        conf = Counter(l["confidence"] for l in mine)
        likely = conf["high"] + conf["medium"]
        targets_out.append({
            "target": t.name, "ref": t.ref, "sha": t.sha, "overridden": t.ref != production_ref(t.repo, t.cfg), "kloc": round(kloc, 1),
            "leads": dict(conf), "by_detector": dict(Counter(detector_of(l["kind"]) for l in mine)),
            "likely_per_kloc": round(likely / kloc, 2) if kloc else None,
            "analysis_source": sources.get(t.name),
        })
    precision = {}
    for det in sorted({detector_of(l["kind"]) for l in leads}):
        judged = Counter(l["triage"] for l in leads if detector_of(l["kind"]) == det and l["triage"])
        real = judged["bug"] + judged["fixed"]
        precision[det] = {"checked": sum(judged.values()), "real": real, "not_a_bug": judged["not_a_bug"],
                          "precision": round(real / (real + judged["not_a_bug"]), 2) if real + judged["not_a_bug"] else None}
    top = risk.get("now", [])
    for r in top:
        c = by_file.get((r["target"], r["path"]), Counter())
        r["leads"] = dict(c)
    per_target_top = {t.name: [r for r in top if r["target"] == t.name][:CFG["hotspots"]["top_per_target"]] for t in ts}
    return {
        "generated": dt.datetime.now().isoformat(timespec="seconds"),
        "config": CFG,
        "targets": targets_out,
        "precision": precision,
        "leads": leads,
        "hotspots": {k: v for k, v in risk.items() if k != "now"} | {
            "top": top[:CFG["hotspots"]["top_overall"]], "by_target": per_target_top},
        "stats": stats,
    }


# ---- markdown -------------------------------------------------------------------

def md(out: dict) -> str:
    L = ["# Likely bugs in production", "",
         f"Generated {out['generated']} by `bin/bugrisk`. Leads are *likely* bugs: check each, then record it in "
         "`data/bugrisk-triage.json` as `\"<id>\": \"bug\" | \"not_a_bug\" | \"fixed\"`.", ""]
    leads = [l for l in out["leads"] if l["triage"] not in ("not_a_bug", "fixed")]
    conf = Counter(l["confidence"] for l in leads)
    moved = [t for t in out["targets"] if t.get("overridden")]
    if moved:
        L += ["Not at production: " + ", ".join(f"{t['target']} at `{t['ref']}` ({t['sha'][:8]})" for t in moved)
              + " (`--ref`).", ""]
    L += [f"**{len(leads)} open leads**: {conf['high']} high, {conf['medium']} medium, {conf['low']} low confidence.", ""]

    h = out["hotspots"]
    if h.get("status") == "ok":
        b = h["backtest"]
        L += ["## Does the file-risk ranking predict fixes?", "",
              f"Production was snapshotted every {CFG['hotspots']['horizon_months']} months. Fitted on the snapshots from "
              f"{', '.join(x[1:] for x in b['train_snapshots'])} ago; tested on {', '.join(x[1:] for x in b['test_snapshots'])} ago, "
              f"against which files a fix touched in the {CFG['hotspots']['horizon_months']} months after each "
              f"({b['test_fixed']} of {b['test_files']} file-snapshots).", "",
              "| Ranking | AUC | Top 10% of files hold | Top 20% hold |", "|---|---|---|---|"]
        for name, label in (("model", "Risk model"), ("past_fixes_only", "Past fixes only"),
                            ("churn_only", "Churn only"), ("size_only", "Size only")):
            e = b[name]
            L.append(f"| {label} | {e['auc']} | {e['top10_captures']:.0%} of fixed files | {e['top20_captures']:.0%} |")
        L += ["", verdict(b), "", "AUC 0.5 is chance, 1.0 perfect. Signal weights (standardised; bigger means more predictive, "
              "negative means protective): " + ", ".join(f"{k} {v:+}" for k, v in
                                                          sorted(h["weights_standardized"].items(), key=lambda kv: -abs(kv[1]))), ""]

    if any(p["checked"] for p in out["precision"].values()):
        L += ["## Detector hit rate (from triage)", "", "| Detector | Checked | Real | Not a bug | Precision |", "|---|---|---|---|---|"]
        for det, p in out["precision"].items():
            L.append(f"| {det} | {p['checked']} | {p['real']} | {p['not_a_bug']} | {p['precision'] if p['precision'] is not None else '–'} |")
        L.append("")

    L += ["## By repository", "", "| Repository | kloc | High | Medium | Low | Likely per kloc | Clones | Conventions | Analysis |",
          "|---|---|---|---|---|---|---|---|---|"]
    for t in sorted(out["targets"], key=lambda t: -(t["leads"].get("high", 0) * 100 + t["leads"].get("medium", 0))):
        d = t["by_detector"]
        L.append(f"| {t['target']} | {t['kloc']} | {t['leads'].get('high', 0)} | {t['leads'].get('medium', 0)} | "
                 f"{t['leads'].get('low', 0)} | {t['likely_per_kloc'] if t['likely_per_kloc'] is not None else '–'} | "
                 f"{d.get('clone-divergence', 0) + d.get('fix-propagation', 0)} | "
                 f"{sum(v for k, v in d.items() if k.startswith('convention'))} | {d.get('analysis', 0)} |")
    L.append("")

    L += ["## High-confidence leads", ""]
    for l in [l for l in leads if l["confidence"] == "high"]:
        L += lead_md(l)
    if h.get("status") == "ok":
        L += ["## Riskiest files now", "", "| Repository | File | Risk | Churn 12m | Fixes 24m | Complexity | Open leads |",
              "|---|---|---|---|---|---|---|"]
        for r in h["top"][:25]:
            L.append(f"| {r['target']} | `{r['path']}` | {r['risk']:.0%} | {r['churn_12m']} | {r['fixes_24m']} | "
                     f"{r['ccn_sum']} | {sum(r['leads'].values()) or ''} |")
        L.append("")
    L += ["## Medium-confidence leads", ""]
    for l in [l for l in leads if l["confidence"] == "medium"][:150]:
        L += lead_md(l, brief=True)
    rest = sum(1 for l in leads if l["confidence"] == "medium") - 150
    if rest > 0:
        L += [f"…and {rest} more in `data/bugrisk.json`.", ""]
    return "\n".join(L) + "\n"


def verdict(b: dict) -> str:
    """Plain words on whether the model earns its place over one simple signal."""
    best = max(("churn_only", "past_fixes_only", "size_only"), key=lambda k: b[k]["auc"] or 0)
    names = {"churn_only": "churn", "past_fixes_only": "past fixes", "size_only": "size"}
    few = f" Only {b['test_fixed']} fixed files to test against, so read this loosely." if b["test_fixed"] < 50 else ""
    if (b["model"]["auc"] or 0) > (b[best]["auc"] or 0) + 0.02:
        return f"**The combined model beats every single signal** (best alone: {names[best]}).{few}"
    return (f"**The combined model doesn't beat {names[best]} alone**, so ranking files by {names[best]} is as good "
            f"and simpler to explain.{few}")


def lead_md(l: dict, brief: bool = False) -> list[str]:
    e = l["evidence"]
    out = [f"- **{l['title']}** — `{l['target']}` `{l['path']}:{l['line']}` · {l['kind']} · id `{l['id']}`"]
    if l["kind"] in ("clone-divergence", "fix-propagation"):
        f = e["fix"]
        bugs = "; ".join(f"{b['key']} {b['summary']}" for b in f.get("bugs", []))
        out.append(f"  - Fix `{f['sha'][:8]}` {f['date']}: {f['subject'][:100]}" + (f" ({bugs[:140]})" if bugs else ""))
        if not brief:
            if l["kind"] == "clone-divergence":
                out.append(f"  - Fixed copy `{e['fixed_copy']['path']}:{e['fixed_copy']['start']}`; lines the fix wrote there:")
                out += [f"    - `{x['code'].strip()[:160]}`" for x in e["fix_lines"][:4]]
            else:
                out.append("  - Lines the fix removed, still here:")
                out += [f"    - `{x.strip()[:160]}`" for x in e["removed_by_fix"][:4]]
                if e["fix_replaced_with"]:
                    out.append("  - The fix replaced them with:")
                    out += [f"    - `{x.strip()[:160]}`" for x in e["fix_replaced_with"][:4] if x.strip()]
    elif l["kind"].startswith("convention"):
        out.append(f"  - Convention: {e['convention']}. Kept at {e['kept']} of {e['sites']} sites in {e['targets']} repositories.")
        if e["code"]:
            out.append(f"  - `{e['code'][0].strip()[:160]}`")
    else:
        if e.get("code"):
            out.append(f"  - `{e['code'].strip()[:160]}`")
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", nargs="?", default="run", choices=["run"])
    p.add_argument("--targets", nargs="*", help="limit to these targets")
    p.add_argument("--only", help=f"comma-separated subset of: {','.join(DETECTORS)}")
    p.add_argument("--ref", action="append", metavar="[TARGET=]REF", help=REF_HELP + "; other targets stay on production")
    args = p.parse_args()
    refs = ref_overrides(args.ref, args.targets)
    only = args.only.split(",") if args.only else DETECTORS
    con = db.connect()
    try:
        if not con.execute("SELECT count(*) FROM commits").fetchone()[0]:
            raise SystemExit("No history yet: run bin/contributors run first.")
        ts = targets(args.targets, refs)
        print(f"{len(ts)} targets at their production commit"
              + "".join(f"; {t.name} at {t.ref} ({t.sha[:8]})" for t in ts if t.name in refs))
        out = build(con, ts, only)
    finally:
        con.close()
    DATA.mkdir(exist_ok=True)
    (DATA / "bugrisk.json").write_text(json.dumps(out, indent=2, default=str))
    (DATA / "bugrisk.md").write_text(md(out))
    c = Counter(l["confidence"] for l in out["leads"] if l["triage"] not in ("not_a_bug", "fixed"))
    print(f"✓ data/bugrisk.md, data/bugrisk.json: {c['high']} high, {c['medium']} medium, {c['low']} low-confidence leads")
    return 0


if __name__ == "__main__":
    sys.exit(main())
