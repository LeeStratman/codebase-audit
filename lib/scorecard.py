#!/usr/bin/env python3
"""Collect each target's latest summary.json into reports/SCORECARD.md."""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPORTS = ROOT / "reports"


def current_tiers() -> dict[str, str]:
    """Each target's tier as targets.json says now, overriding the one stored in old
    runs, so retagging a target (e.g. "archived": no longer in production) needs no re-audit."""
    conf = json.loads((ROOT / "targets.json").read_text())
    return {n: t["tier"] for n, t in conf["targets"].items() if t.get("tier")}


TIER_ORDER = ["pilot", "team", "maintenance", "dormant", "org-solo", "archived"]


def latest(target_dir):
    # Run dirs are "<date>-<sha>"; on the same day the sha says nothing about
    # order, so the most recently written summary wins.
    runs = sorted((d for d in target_dir.iterdir() if (d / "summary.json").exists()),
                  key=lambda d: (d.name[:10], (d / "summary.json").stat().st_mtime))
    return json.loads((runs[-1] / "summary.json").read_text()) if runs else None


def get(d, *keys):
    for k in keys:
        if not isinstance(d, dict) or d.get("status") not in (None, "ok"):
            return None
        d = d.get(k)
    return d


def fmt(v, suffix=""):
    return "—" if v is None else f"{v}{suffix}"


def row(s):
    r = s["results"]
    st = r.get("phpstan", {})
    lvl6 = get(st, "by_level", "6")
    sec = r.get("secrets", {})
    dep = r.get("dependencies", {})
    npm = dep.get("npm_audit_prod") if isinstance(dep.get("npm_audit_prod"), dict) else None
    w = get(r.get("git_health", {}), "window_stats") or {}
    when = "worktree" if s["ref"] == "working-tree" else s["commit_date"]
    return [
        f"`{s['target']}`",
        s.get("tier") or "",
        when,
        fmt(get(r.get("size", {}), "prod", "sloc_total")),
        fmt(get(r.get("complexity", {}), "ccn_mean")),
        fmt(get(r.get("complexity", {}), "pct_ccn_gt_10"), "%"),
        fmt(next((v for v in (get(r.get("duplication", {}), k) for k in ("substantive_duplicate_pct", "duplicate_rate_pct"))
                  if v is not None), None), "%"),
        fmt(get(r.get("phpcs", {}), "non_formatting_errors_per_kloc")),
        fmt(get(r.get("phpcs", {}), "errors_per_kloc")),
        fmt(lvl6.get("per_kloc_excl_unresolved", lvl6.get("per_kloc")) if lvl6 else None),
        fmt(get(r.get("phpmetrics", {}), "mi_mean")),
        fmt(get(r.get("architecture", {}), "cycles")),
        fmt(get(r.get("architecture", {}), "acd_relative_pct"), "%"),
        # No layer rules means nothing was checked, not a clean result.
        fmt(get(r.get("architecture", {}), "boundary_violations") if get(r.get("architecture", {}), "rules") else None),
        fmt(get(r.get("modules", {}), "grade")),
        fmt(get(r.get("modules", {}), "modules")),
        fmt(get(r.get("semgrep", {}), "findings")),
        fmt(get(r.get("logging", {}), "warnings")),
        fmt(get(sec, "findings")) + (f" ({sec.get('in_current_tree')} present)" if get(sec, "findings") else ""),
        fmt(get(r.get("webroot", {}), "by_severity", "high")),
        # No WordPress entry points means the step was skipped, not that none is exposed.
        fmt(get(r.get("wpauth", {}), "by_severity", "high") if get(r.get("wpauth", {}), "entry_points") else None),
        "—" if not npm or "status" in npm else f"{npm.get('critical', 0)}/{npm.get('high', 0)}",
        fmt(get(r.get("vendored_libs", {}), "with_advisories")),
        fmt(get(r.get("tests", {}), "test_to_prod_sloc_ratio")),
        fmt(w.get("commits")),
        fmt(w.get("bus_factor_lines")),
        fmt(max((v["commits_not_in_audited_ref"] for v in (get(r.get("git_health", {}), "unreleased") or {}).values()), default=None)),
        fmt(get(r.get("web", {}), "performance")) + (" (local)" if get(r.get("web", {}), "source") == "local" else ""),
        fmt(get(r.get("web", {}), "accessibility")) + (" (local)" if get(r.get("web", {}), "source") == "local" else ""),
        fmt(get(r.get("a11y", {}), "critical_serious")),
    ]


def main():
    tiers = current_tiers()
    summaries = [s for d in sorted(REPORTS.iterdir()) if d.is_dir() and (s := latest(d))]
    for s in summaries:
        s["tier"] = tiers.get(s["target"], s.get("tier"))
    headers = ["Target", "Tier", "Code as of", "SLOC", "Mean CCN", "CCN>10", "Dup", "PHPCS err/KLOC (excl. formatting)", "PHPCS err/KLOC (all)",
               "PHPStan L6/KLOC (excl. unresolved)", "MI", "Cycles", "Relative ACD", "Boundary breaks", "Encapsulation /10", "Modules", "Semgrep", "Log/debug risks", "Secrets", "Web-reachable (high)", "WP entry points (high)", "npm prod crit/high", "Copied libs w/ advisories",
               "Test:prod", "Commits 12mo", "Bus factor", "Unreleased commits",
               "Lighthouse perf", "Lighthouse a11y", "a11y crawl crit+serious"]
    lines = ["# Code quality scorecard\n",
             "Latest run per target. Per-KLOC figures use non-blank lines of the language measured. "
             "`—` means the check doesn't apply (no PHP, no lockfile, not in git) or was skipped; "
             "each target's summary.md says which.\n",
             "| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    order = {t: i for i, t in enumerate(TIER_ORDER)}
    summaries.sort(key=lambda s: (order.get(s.get("tier"), len(order)), s["target"]))
    lines += ["| " + " | ".join(row(s)) + " |" for s in summaries]
    (REPORTS / "SCORECARD.md").write_text("\n".join(lines) + "\n")
    print(f"✓ reports/SCORECARD.md ({len(summaries)} targets)")


if __name__ == "__main__":
    main()
