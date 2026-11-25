"""Render an audit summary.json as markdown."""

from __future__ import annotations

from concerns import label, tag_summary


def _table(headers, rows):
    if not rows:
        return "_none_\n"
    out = ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    out += ["| " + " | ".join("" if v is None else str(v) for v in r) + " |" for r in rows]
    return "\n".join(out) + "\n"


ADVISORY_ROWS = 50


def _advisories(adv):
    """Production advisories as a table (dev-only ones counted); all of them are in summary.json."""
    cell = lambda v: "" if v is None else str(v).replace("|", "\\|")
    prod = [a for a in adv if a["production"] is not False]
    folders = len({a["folder"] for a in adv}) > 1
    rows = [(f"`{a['package']}`" + (f" ({a['folder']})" if folders else ""), a["severity"],
             f"[{cell(a['id'])}]({a['url']})" if a.get("url") else cell(a["id"]), cell(a["title"]), f"`{cell(a['affected'])}`",
             a["ecosystem"] + ("" if a["production"] else " (not checked)"))
            for a in prod[:ADVISORY_ROWS]]
    out = "\n**Advisories in production packages**\n\n" + _table(["Package", "Severity", "Advisory", "Title", "Affected", "From"], rows)
    if len(prod) > ADVISORY_ROWS:
        out += f"\n_…and {len(prod) - ADVISORY_ROWS} more production advisories in summary.json._\n"
    dev = len(adv) - len(prod)
    if dev:
        out += f"\n{dev} more advisor{'y' if dev == 1 else 'ies'} in dev-only packages (listed in summary.json).\n"
    return out


def _status(section):
    if section is None:
        return "_not run_\n"
    if section.get("status") != "ok":
        return f"_{section.get('status')}: {section.get('reason', '')}_\n"
    return None


def _acd(arch):
    """The summary-table cell for ACD: both numbers, why they're missing, or the step's own status."""
    if arch.get("status") != "ok":
        return arch.get("status") or "—"
    if "acd" in arch:
        return f"{arch['acd']} / {arch['acd_relative_pct']}% of {arch['acd_files']} files"
    return (arch.get("not_measured") or {}).get("acd") or "—"


NARRATIVE_GROUPS = [("fix_soon", "Fix soon"), ("worth_improving", "Worth improving"), ("minor", "Minor")]


def _narrative(nv):
    """The plain-language review: prose first, then findings grouped by severity."""
    md = ["\n## Plain-language review\n"]
    if nv is None:
        return ""  # older reports, and history snapshots, never ran it
    if _status(nv):
        md.append(_status(nv))
        return "\n".join(md)
    md.append(nv["overview"] + "\n")
    if nv.get("strengths"):
        md.append("**Doing well:** " + " ".join(s.rstrip(".") + "." for s in nv["strengths"]) + "\n")
    for key, label in NARRATIVE_GROUPS:
        group = [f for f in nv["findings"] if f["severity"] == key]
        if not group:
            continue
        md.append(f"\n### {label}\n")
        for f in group:
            lines = f"{f['line_start']}" + (f"-{f['line_end']}" if f["line_end"] != f["line_start"] else "")
            md.append(f"- **{f['title']}** (`{f['file']}:{lines}`, {f['principle']}). {f['problem']} "
                      f"*Why it matters:* {f['why_it_matters']} *Fix:* {f['suggested_fix']}")
    md.append(f"\n_Reviewed {len(nv['files_reviewed'])} files the other steps flagged most: "
              + ", ".join(f"`{p['file']}`" for p in nv["files_reviewed"]) + ". "
              + ("Left out as too large: " + ", ".join(f"`{p['file']}`" for p in nv["files_left_out"]) + ". "
                 if nv.get("files_left_out") else "")
              + f"{nv['tool']}, {nv['model']}, ${nv['cost_usd']}"
              + (f"; skills loaded: {', '.join(nv['skills_used'])}" if nv.get("skills_used") else "")
              + (f"; {len(nv['findings_dropped'])} findings dropped" if nv.get("findings_dropped") else "")
              + f". {nv['note']}_\n")
    return "\n".join(md)


def _design(d):
    """The design step: where data access, input and outside calls live in the PHP code."""
    out = ["\n## Code organisation\n"]
    if _status(d):
        return out[0] + _status(d)
    wp = d.get("wordpress")
    files = lambda rows, unit: _table(["File", unit], [(f"`{f['file']}`", f["count"]) for f in rows])  # noqa: E731
    out.append(
        f"{d['php_files']} PHP files"
        + (f", {d['templates']} of them templates" if wp else " (not WordPress code: template and functions.php checks skipped)")
        + f". Database queries in {d['db_files']} files ({d['db_files_pct']}%), raw request input in "
        f"{d['input_files']} ({d['input_files_pct']}%), HTTP calls in {d['http_files']}."
        + (f" {d['templates_with_logic']} templates hold logic; {len(d['bootstrap_bloat'])} bootstrap files are over the limit." if wp else "")
        + f" {d['big_files']} files over 1,000 lines; {d['constructors_with_hooks']} constructors add hooks; "
        f"custom globals in {d['custom_global_files']} files.\n")
    if wp and d.get("templates_with_logic_list"):
        out.append("\n### Templates with logic\n\n" + _table(
            ["Template", "Lines", "Holds"], [(f"`{t['file']}`", t["lines"], ", ".join(t["has"])) for t in d["templates_with_logic_list"]]))
    if wp and d.get("bootstrap_bloat"):
        out.append("\n### Bootstrap files over the limit\n\n" + _table(
            ["File", "Lines", "Functions"], [(f"`{b['file']}`", b["lines"], b["functions"]) for b in d["bootstrap_bloat"]]))
    for title, key, unit in (("Database queries", "db_top", "Queries"), ("Request input", "input_top", "Reads"),
                             ("HTTP calls", "http_top", "Calls"), ("Custom globals", "custom_global_top", "Globals")):
        if d.get(key):
            out.append(f"\n### {title}\n\n" + files(d[key], unit))
    if d.get("big_files_list"):
        out.append("\n### Files over 1,000 lines\n\n" + _table(["File", "Lines"], [(f"`{b['file']}`", b["lines"]) for b in d["big_files_list"]]))
    if d.get("constructors_with_hooks_list"):
        out.append("\n### Constructors that add hooks\n\n" + _table(
            ["File", "Class", "Hooks"], [(f"`{c['file']}`", f"`{c['class']}`", c["hooks"]) for c in d["constructors_with_hooks_list"]]))
    out.append(f"\n_{d['note']}_\n")
    return "".join(out)


def _mmi(m):
    """The Modularity Maturity Index, for apps with an MMI description; nothing for the rest."""
    if not m or m.get("status") == "skipped":
        return ""
    head = "\n## Modularity Maturity Index\n"
    if m.get("status") not in (None, "ok"):
        return head + _status(m)
    cats = m["categories"]
    out10 = lambda v: "—" if v is None else f"{v}/10"
    total = out10(m["mmi"]) if m["mmi"] is not None else f"incomplete ({', '.join(m['incomplete'])} not measured)"
    def value(c):
        if c["value"] is None:
            return "none" if c.get("missing_structure") else "not measured"
        return f"{c['value']}%" if c["unit"] == "%" else str(c["value"])
    rows = [(c["id"], c["title"], value(c), "—" if c["score"] is None else c["score"],
             "reviewer" if c["source"] == "judgment" else "measured", c["reason"].replace("|", "\\|")) for c in m["criteria"]]
    return (head + f"MMI **{total}**: modularity {out10(cats['modularity'])}, hierarchy {out10(cats['hierarchy'])}, "
            f"pattern consistency {out10(cats['patterns'])}. Described in {m['description_source']}.\n\n"
            + _table(["", "Criterion", "Value", "Score", "From", "Why"], rows) + f"\n_{m['note']}_\n")


WEBROOT_KINDS = {
    "cli_script": "command-line scripts with no php_sapi_name() check", "sensitive_file": "key, log, backup or .env files",
    "vendor_dir": "committed package folders", "config_file": "config files", "data_file": "data files",
    "runs_on_load": "PHP that runs code but takes no input", "no_direct_access_guard": "WordPress files without an ABSPATH check",
    "template_partial": "template partials", "manifest": "package manifests", "example_config": "example configs",
}


def _webroot(wr):
    """What a browser could request directly from the web root (lib/webroot.py)."""
    head = "\n### Reachable from the web\n"
    if wr is None:
        return ""  # reports from before the step existed
    if _status(wr):
        return head + _status(wr)
    sev = wr["by_severity"]
    kinds = ", ".join(f"{n} {WEBROOT_KINDS.get(k, k)}" for k, n in sorted(wr["by_kind"].items(), key=lambda kv: -kv[1]))
    rows = [(x["severity"], WEBROOT_KINDS.get(x["kind"], x["kind"]), label(x.get("concern")),
             f"`{x['file']}" + (f":{x['line']}`" if x.get("line") else "`"),
             x["why"].replace("|", "\\|")) for x in wr["detail"] if x["severity"] != "low"]
    low = sev["low"]
    return (head + f"Web root: {', '.join(f'`{r}`' for r in wr['web_roots'])} ({wr['found_by']}). "
            f"{wr['files_served']} committed files are served from it"
            + (f", {wr['files_protected_by_htaccess']} of them behind an .htaccess that denies every request" if wr["files_protected_by_htaccess"] else "")
            + f"; {wr['php_running_on_load']} of {wr['php_files']} PHP files run code when requested. "
            f"**{sev['high']} high, {sev['medium']} medium**, {low} low: {kinds or 'nothing found'}.\n\n"
            + (_table(["Severity", "What", "Concern", "File", "Why"], rows) if rows else "")
            + (f"\n{low} low-severity finding{'s' if low != 1 else ''} (template partials, manifests, files without a "
               "direct-access guard) are listed in summary.json.\n" if low else "")
            + f"\n_{wr['note']}_\n")


SLIM_KINDS = {
    "error_details_shown": "error details shown", "cors_origin_reflected": "CORS origin from a variable",
    "app_without_auth": "apps with no login check", "route_without_auth": "routes without auth middleware",
    "middleware_after_error": "middleware outside the error handler", "no_error_middleware": "apps without error middleware",
    "superglobal_in_handler": "superglobals in handlers", "exit_in_handler": "exit/die in handlers",
    "json_entities_decoded": "html_entity_decode over JSON", "session_start_in_handler": "session_start in handlers",
    "json_without_content_type": "JSON without Content-Type", "inline_auth_only": "auth checked inside the handler",
    "fat_route_closure": "long route closures", "cors_any_origin": "CORS for any origin",
}


def _slim(sl):
    """Slim 4 checks (lib/slim.py); nothing for apps that aren't Slim."""
    if not sl or sl.get("status") == "skipped":
        return ""
    head = "\n### Slim\n"
    if _status(sl):
        return head + _status(sl)
    sev = sl["by_severity"]
    kinds = ", ".join(f"{n} {SLIM_KINDS.get(k, k)}" for k, n in sorted(sl["by_kind"].items(), key=lambda kv: -kv[1]))
    apps = _table(["App (bootstrap)", "Routes protected", "Auth", "App middleware, in the order added"],
                  [(f"`{a['bootstrap']}`", f"{a['routes_protected']} / {a['routes']}", f"`{a['auth']}`" if a["auth"] else "none",
                    " → ".join(", ".join(m["names"]) for m in a["middleware"]) or "—") for a in sl["apps"]])
    loc = lambda x: f"`{x['file']}" + (f":{x['line']}`" if x.get("line") else "`")  # noqa: E731
    rows = [(x["severity"], SLIM_KINDS.get(x["kind"], x["kind"]), label(x.get("concern")), loc(x), x["why"].replace("|", "\\|"))
            for x in sl["detail"] if x["severity"] != "low"]
    low = sev["low"]
    return (head + f"{len(sl['apps'])} Slim app{'s' if len(sl['apps']) != 1 else ''}, {sl['routes_total']} routes, "
            f"{sl['routes_unprotected']} with no auth found ({sl['routes_unprotected_unsafe']} of them POST/PUT/PATCH/DELETE). "
            f"**{sev['high']} high, {sev['medium']} medium**, {low} low: {kinds or 'nothing found'}.\n\n"
            + (apps + "\n" if sl["apps"] else "")
            + (_table(["Severity", "What", "Concern", "Where", "Why"], rows) if rows else "")
            + (f"\n{low} low-severity finding{'s' if low != 1 else ''} are listed in summary.json.\n" if low else "")
            + f"\n_{sl['note']}_\n")


def _semgrep_table(detail):
    """Semgrep findings; a Concern column (the rule's OWASP and CWE) once a run has recorded them."""
    tagged = any(f.get("owasp") or f.get("cwe") for f in detail)
    concern = lambda f: " · ".join(x for x in (f.get("owasp"), (f.get("cwe") or "").split(":")[0]) if x) or "—"  # noqa: E731
    return _table(["Rule", "Severity"] + (["Concern"] if tagged else []) + ["Location"],
                  [(f"`{f['rule']}`", f["severity"], *([concern(f)] if tagged else []), f"`{f['file']}:{f['line']}`") for f in detail])


def render_markdown(s):
    tag_summary(s)
    r = s["results"]
    md = [f"# Code quality audit: {s['target']}\n",
          f"- **Repo:** `{s['repo']}`  ",
          (f"- **Audited:** working tree, not in git (newest file {s['commit_date']}), run {s['audited_on']}  "
           if s["ref"] == "working-tree" else
           f"- **Audited:** `{s['ref']}` @ `{s['sha'][:8]}` (committed {s['commit_date']}), run {s['audited_on']}  "),
          f"- **Production paths:** {', '.join(f'`{p}`' for p in s['paths'])}; "
          f"**tests:** {', '.join(f'`{p}`' for p in s['test_paths']) or '—'}  ",
          f"- **Excluded dirs:** {', '.join(s['exclude'])}\n"]

    # Headline scorecard.
    size = r.get("size", {})
    cx = r.get("complexity", {})
    dup = r.get("duplication", {})
    cs = r.get("phpcs", {})
    st = r.get("phpstan", {})
    pm = r.get("phpmetrics", {})
    arch = r.get("architecture", {})
    sg = r.get("semgrep", {})
    sec = r.get("secrets", {})
    lg = r.get("logging")
    wr = r.get("webroot")
    tst = r.get("tests", {})
    gh = r.get("git_health", {}).get("window_stats", {})
    base_level = (st.get("baseline_level_detail") or {}).get("level")
    base = (st.get("by_level") or {}).get(str(base_level), {})
    md.append("## Scorecard\n")
    md.append(_table(["Metric", "Value"], [
        ("Production SLOC (non-blank)", size.get("prod", {}).get("sloc_total")),
        ("Functions / mean CCN / max CCN", f"{cx.get('functions')} / {cx.get('ccn_mean')} / {cx.get('ccn_max')}" if cx.get("status") == "ok" else cx.get("status")),
        ("Functions with CCN > 10", f"{cx.get('functions_ccn_gt_10')} ({cx.get('pct_ccn_gt_10')}%)" if cx.get("status") == "ok" else "—"),
        ("Duplicate rate (lizard)", f"{dup.get('duplicate_rate_pct')}%" if dup.get("status") == "ok" else dup.get("status")),
        ("PHPCS errors per KLOC, excluding formatting / all", f"{cs.get('non_formatting_errors_per_kloc')} / {cs.get('errors_per_kloc')}" if cs.get("status") == "ok" else cs.get("status")),
        ("PHPCS warnings per KLOC", cs.get("warnings_per_kloc") if cs.get("status") == "ok" else "—"),
        (f"PHPStan errors at level {base_level} (excl. unresolved symbols)", f"{base.get('errors_excl_unresolved', base.get('errors'))} ({base.get('per_kloc_excl_unresolved', base.get('per_kloc'))}/KLOC); {base.get('unresolved_symbols', 0)} unresolved" if st.get("status") == "ok" else st.get("status")),
        ("PHPStan highest clean level checked", st.get("highest_clean_level_checked")),
        ("Maintainability index (mean / classes < 65)", f"{pm.get('mi_mean')} / {pm.get('classes_mi_lt_65')} of {pm.get('classes')}" if pm.get("status") == "ok" else pm.get("status")),
        ("Cycles / boundary breaks / dead code (application-viewer)",
         f"{arch.get('cycles')} / {arch.get('boundary_violations')} / {arch.get('dead_code')}" if arch.get("status") == "ok" else arch.get("status") or "—"),
        ("ACD / relative ACD (application-viewer)", _acd(arch)),
        ("Semgrep findings", sg.get("findings") if sg.get("status") == "ok" else sg.get("status")),
        ("Logging: sensitive data / debug output / errors shown / empty catch",
         f"{lg.get('sensitive_data')} / {lg.get('debug_output')} / {lg.get('errors_displayed')} / {lg.get('swallowed_exceptions')}"
         if (lg or {}).get("status") == "ok" else (lg or {}).get("status") or "not run"),
        ("Reachable in the web root: high / medium",
         f"{wr['by_severity']['high']} / {wr['by_severity']['medium']}" if (wr or {}).get("status") == "ok"
         else (wr or {}).get("status") or "not run"),
        ("Gitleaks findings (history)", sec.get("findings") if sec.get("status") == "ok" else sec.get("status")),
        ("Test : prod SLOC", tst.get("test_to_prod_sloc_ratio")),
        ("Commits / authors (12 mo)", f"{gh.get('commits')} / {len(gh.get('authors', {}))}" if gh else "—"),
        ("Bus factor (12 mo lines)", gh.get("bus_factor_lines")),
    ]))

    md.append(_narrative(r.get("narrative")))

    md.append("\n## Size\n")
    if size:
        md.append(_table(["", "SLOC", "Files"], [
            (f"prod {lang}", n, size["prod"]["files_by_language"].get(lang)) for lang, n in size["prod"]["sloc_by_language"].items()
        ] + [
            (f"tests {lang}", n, size["tests"]["files_by_language"].get(lang)) for lang, n in size["tests"]["sloc_by_language"].items()
        ]))
        md.append(f"\n_{size.get('note', '')}_\n")
        tp = size.get("auto_excluded_third_party") or {}
        if tp.get("files"):
            md.append(f"\nLeft out as third-party or compiled ({tp['files']} files, {tp['sloc']} lines: "
                      "license banner, source map, or minified): "
                      + ", ".join(f"`{f}`" for f in tp["list"]) + ("…" if tp["files"] > len(tp["list"]) else "") + "\n")

    md.append("\n## Complexity\n")
    md.append(_status(cx) or (
        _table(["Language", "Functions", "Mean CCN", "Max CCN"],
               [(k, v["functions"], v["ccn_mean"], v["ccn_max"]) for k, v in cx["by_language"].items()])
        + f"\nMedian {cx['ccn_median']}, p90 {cx['ccn_p90']}. "
          f"{cx['functions_ccn_gt_20']} functions over CCN 20; {cx['functions_nloc_gt_50']} over 50 NLOC; "
          f"{cx['functions_params_gt_5']} with more than 5 parameters.\n\n**Most complex functions**\n\n"
        + _table(["CCN", "NLOC", "Function", "Location"],
                 [(w["ccn"], w["nloc"], f"`{w['function']}`", f"`{w['file']}:{w['line']}`") for w in cx["worst"]])))

    md.append("\n## Duplication\n")
    md.append(_status(dup) or (
        f"Lizard duplicate rate **{dup['duplicate_rate_pct']}%** across {dup['blocks']} blocks; "
        f"{dup['blocks_excluding_imports_and_headers']} remain after dropping import lists and file headers.\n\n"
        + _table(["Lines", "Copies", "Locations"],
                 [(b["lines"], b["copies"], "<br>".join(f"`{l['file']}:{l['start']}`" for l in b["locations"]))
                  for b in dup["largest"]])
        + f"\n_{dup['note']}_\n"))

    sm = r.get("smells")
    if sm:
        labels = {"long_function": "Long functions", "long_parameter_list": "Long parameter lists",
                  "large_class": "Large classes", "data_clump": "Data clumps",
                  "mysterious_name": "Mysterious names", "change_coupling": "Change coupling"}
        md.append("\n## Code smells\n")
        md.append(_status(sm) or (
            f"**{sm['total']}** smells, {sm['per_kloc']} per 1,000 lines; "
            f"{sm['functions_with_smell_pct']}% of functions have one (heuristics: a prompt to look, not a defect).\n\n"
            + _table(["Smell", "Count", "Counted when"],
                     [(labels[k], v, sm["thresholds"].get(k, "")) for k, v in sm["counts"].items()])
            + "".join(f"\n- {k.replace('_', ' ').capitalize()}: not measured ({v})" for k, v in sm.get("not_measured", {}).items())
            + "\n"))

    cm = r.get("comments")
    if cm:
        md.append("\n## Comments\n")
        if _status(cm):
            md.append(_status(cm))
        else:
            co, dm, mk, ages = cm["commented_out"], cm["doc_mismatches"], cm["markers"], cm["marker_ages"]
            kinds = ", ".join(f"{n} {k}" for k, n in mk["by_kind"].items() if n)
            md.append(
                f"**{co['lines']}** lines of commented-out code in {co['blocks']} blocks ({co['per_kloc']} per 1,000 lines); "
                f"**{dm['functions']}** functions whose doc comment doesn't match their parameters; "
                f"**{mk['total']}** TODO/FIXME/HACK markers{f' ({kinds})' if kinds else ''}. For context: not graded.\n")
            if ages.get("status") == "skipped":
                md.append(f"Marker ages: not measured ({ages['reason']}).\n")
            elif mk["total"]:
                md.append(
                    f"Marker ages: median {ages['median_days']} days; {ages['under_1_year']} under a year, "
                    f"{ages['years_1_to_3']} 1–3 years, {ages['over_3_years']} over 3 years"
                    + (f", {ages['unknown']} undated" if ages["unknown"] else "") + ".\n")
            top = cm["top"]
            if top["commented_out"]:
                md.append("**Largest commented-out blocks**\n\n" + _table(
                    ["Location", "Lines"], [(f"`{b['file']}:{b['line']}–{b['end_line']}`", b["lines"]) for b in top["commented_out"][:10]]))
            if top["markers"]:
                md.append("**Oldest markers**\n\n" + _table(
                    ["Location", "Kind", "Written", "Age (days)"],
                    [(f"`{m['file']}:{m['line']}`", m["kind"], m["date"] or "unknown", m["age_days"]) for m in top["markers"][:10]]))
            if top["doc_mismatches"]:
                problems = {"renamed": "renamed", "documented_not_in_signature": "documents a missing parameter",
                            "undocumented_parameter": "leaves a parameter out"}
                md.append("**Doc comments that don't match their function**\n\n" + _table(
                    ["Location", "Function", "Documented", "Actual", "Problem"],
                    [(f"`{d['file']}:{d['line']}`", f"`{d['function']}`", ", ".join(d["documented"]),
                      ", ".join("{…}" if a == "*" else a for a in d["actual"]) or "(none)", "; ".join(problems[p] for p in d["problems"]))
                     for d in top["doc_mismatches"][:10]]))

    md.append("\n## PHPCS (shared ruleset)\n")
    md.append(_status(cs) or (
        f"{cs['errors']} errors, {cs['warnings']} warnings in {cs['files']} files "
        f"({cs['files_with_errors']} files with errors); {cs['auto_fixable']} auto-fixable by phpcbf.\n\n"
        + _table(["Category", "Errors", "Warnings"],
                 sorted(((k, v["errors"], v["warnings"]) for k, v in cs["by_category"].items()), key=lambda x: -x[1] - x[2]))
        + "\n**Top sniffs**\n\n"
        + _table(["Sniff", "Type", "Count"], [(f"`{t['sniff']}`", t["type"], t["count"]) for t in cs["top_sniffs"]])))

    md.append("\n## PHPStan\n")
    if _status(st):
        md.append(_status(st))
    else:
        md.append(_table(["Level", "Errors", "Per KLOC", "Unresolved symbols", "Per KLOC excl. unresolved", "Config errors"],
                         [(l, v["errors"], v["per_kloc"], v.get("unresolved_symbols"), v.get("per_kloc_excl_unresolved"),
                           v["general_errors"]) for l, v in st["by_level"].items()]))
        md.append(f"\nAnalysed as PHP {st.get('php_version_analysed')}. _{st.get('note', '')}_\n")
        d = st["baseline_level_detail"]
        md.append(f"\n**Level {d['level']}: top error identifiers**\n\n")
        md.append(_table(["Identifier", "Count"], [(f"`{i['identifier']}`", i["count"]) for i in d["top_identifiers"]]))
        if d.get("general_errors"):
            md.append("\nConfig/general errors: " + "; ".join(f"`{e[:160]}`" for e in d["general_errors"]) + "\n")

    md.append("\n## Maintainability (phpmetrics)\n")
    md.append(_status(pm) or (
        f"{pm['classes']} classes. MI mean **{pm['mi_mean']}** (min {pm['mi_min']}): "
        f"{pm['classes_mi_ge_85']} good, {pm['classes_mi_65_85']} moderate, {pm['classes_mi_lt_65']} hard to maintain. "
        f"WMC mean {pm['wmc_mean']} (max {pm['wmc_max']}); efferent coupling mean {pm['efferent_coupling_mean']} "
        f"(max {pm['efferent_coupling_max']}); LCOM mean {pm['lcom_mean']}.\n\n**Lowest maintainability index**\n\n"
        + _table(["Class", "MI", "WMC", "LOC", "Efferent"],
                 [(f"`{c['class']}`", c["mi"], c["wmc"], c["loc"], c["efferent"]) for c in pm["lowest_mi"]])
        + f"\n_{pm['note']}_\n"))

    md.append("\n## Architecture (application-viewer)\n")
    md.append(_status(arch) or (
        f"{arch['cycles']} circular dependencies ({arch['module_cycles']} between modules, {arch['file_cycles']} between files); "
        f"{arch['boundary_violations']} breaks of {arch['rules']} layer rules; {arch['dead_code']} dead-code findings; "
        f"{arch['unmatched_endpoints']} unmatched REST endpoints; {arch['complexity_hotspots']} complexity hotspots; "
        f"{arch['warnings']} warnings. Config: {arch['config_source']}.\n\n"
        + (f"Average component dependency (ACD): each file reaches {arch['acd']} files on average, itself included; "
           f"relative ACD {arch['acd_relative_pct']}% of {arch['acd_files']} files.\n\n" if "acd" in arch else "")
        + _table(["Kind", "Finding"], [(i["kind"], i["message"].replace("|", "\\|")) for i in arch["top_issues"]])
        + (f"\nThe clickable map is `raw/architecture-map.html` (open it from the dashboard).\n" if arch.get("has_map") else "")
        + f"\n_{arch['note']}_\n"))

    md.append(_mmi(r.get("mmi")))
    md.append(_design(r.get("design")))

    md.append("\n## Security\n\n### Semgrep\n")
    md.append(_status(sg) or (
        f"{sg['findings']} findings ({', '.join(f'{k}: {v}' for k, v in sg['by_severity'].items()) or 'none'}); "
        f"{sg['scan_errors']} scan errors. Rules: {sg['tool']}.\n\n"
        + _semgrep_table(sg["findings_detail"])))
    md.append("\n### Logging and error handling\n")
    md.append(_status(lg) or (
        f"Log calls: {', '.join(f'{k} {n}' for k, n in lg['log_calls'].items()) or 'none'}. "
        f"{lg['findings']} findings: {lg['sensitive_data']} sensitive data reaching a log, "
        f"{lg['structure_dumps']} whole arrays/objects logged, {lg['debug_output']} debug output to the page, "
        f"{lg['errors_displayed']} turning on error display, {lg['swallowed_exceptions']} empty catch blocks.\n\n"
        + _table(["Rule", "Severity", "Location"],
                 [(f"`{f['rule']}`", f["severity"], f"`{f['file']}:{f['line']}`") for f in lg["detail"]])
        + f"\n_{lg['note']}_\n"))
    md.append("\n### Secrets in history (gitleaks)\n")
    md.append(_status(sec) or (
        f"{sec['findings']} findings ({sec['unique_rule_file_pairs']} unique rule/file pairs; "
        f"{sec['in_current_tree']} in files still present). Values are redacted.\n\n"
        + _table(["Rule", "File", "Commit", "Date", "Still present"],
                 [(r["rule"], f"`{r['file']}`", r["commit"], r["date"], r["in_current_tree"]) for r in sec["detail"]])))
    md.append(_webroot(wr))
    md.append(_slim(r.get("slim")))
    dep = r.get("dependencies", {})
    md.append("\n### Dependencies\n")
    if _status(dep):
        md.append(_status(dep))
    else:
        if dep.get("lockfile_dirs"):
            md.append("- Lockfiles audited in: " + ", ".join(f"`{d}`" for d in dep["lockfile_dirs"]) + "\n")
        ca = dep.get("composer_audit", {})
        if ca.get("status") == "skipped":
            md.append(f"- composer audit: _{ca['reason']}_\n")
        else:
            md.append(f"- composer audit: **{ca.get('advisories')}** advisories "
                      f"{ca.get('by_severity') or ''} {('in ' + ', '.join(ca['packages'])) if ca.get('packages') else ''}"
                      f"{'; abandoned: ' + ', '.join(ca['abandoned']) if ca.get('abandoned') else ''}\n")
        cp = dep.get("composer_audit_prod")
        if cp:
            md.append("- composer audit (production): " + (
                f"_{cp['reason']}_" if "status" in cp else
                f"**{cp.get('advisories')}** advisories {cp.get('by_severity') or ''}"
                f"{(' in ' + ', '.join(cp['packages'])) if cp.get('packages') else ''}") + "\n")
        co = dep.get("composer_outdated_direct")
        if co:
            md.append(f"- composer outdated (direct): {co.get('direct_packages_behind')} behind; "
                      f"major version behind: {', '.join(co.get('major_behind') or []) or 'none'}\n")
        for label in ("npm_audit_all", "npm_audit_prod"):
            v = dep.get(label)
            if v:
                md.append(f"- {label.replace('_', ' ')}: " + (
                    f"_{v['status']}: {v['reason']}_" if "status" in v else
                    ", ".join(f"{k} {v.get(k, 0)}" for k in ("critical", "high", "moderate", "low", "total"))) + "\n")
        if dep.get("npm_audit"):
            md.append(f"- npm audit: _{dep['npm_audit']['reason']}_\n")
        adv = dep.get("advisories") or []
        if adv:
            md.append(_advisories(adv))

    vl = r.get("vendored_libs")
    if vl:
        md.append("\n### Copied-in libraries (no lockfile)\n")
        md.append(_status(vl) or _table(["Library", "Version", "File", "Known advisories (fixed in a later version)"],
            [(x["library"], x["version"], f"`{x['file']}`", "; ".join(x["advisories"]) or "none known")
             for x in vl["libraries"]]))
    md.append("\n## JS lint\n")
    jl = r.get("js_lint")
    md.append(_status(jl) or (f"{jl['findings']} findings in {jl['files']} files ({jl['per_kloc']} per kloc; "
                              f"{jl['files_not_parsed']} files not parsed). {jl['tool']}\n\n"
                              + _table(["Rule", "Findings"], [(f"`{x['rule']}`", x["count"]) for x in jl["top_rules"]])))

    md.append("\n## Tests\n")
    if tst:
        md.append(_table(["", "Value"], [(k.replace("_", " "), v) for k, v in tst.items() if k != "status"]))

    g = r.get("git_health", {})
    md.append("\n## Commit health\n")
    if _status(g):
        md.append(_status(g))
    else:
        a = g["all_time"]
        md.append(f"All time: {a['commits']} commits, {a['first']} → {a['last']}; authors: "
                  + ", ".join(f"{k} {v}" for k, v in a["authors"].items()) + f".\n\nWindow {g['window']}:\n\n")
        w = g["window_stats"]
        md.append(_table(["Metric", "Value"], [
            ("Commits / active weeks", f"{w['commits']} / {w['active_weeks']}"),
            ("Authors (commits)", ", ".join(f"{k} {v}" for k, v in w["authors"].items())),
            ("Lines changed by author", ", ".join(f"{k} {v}" for k, v in w["lines_changed_by_author"].items())),
            ("Top author share of commits", f"{w['top_author_commit_share_pct']}%"),
            ("Bus factor (lines)", w["bus_factor_lines"]),
            ("Merge commits", f"{w['merge_commit_pct']}%"),
            ("Commit size median / p90 (lines)", f"{w['commit_size_lines_median']} / {w['commit_size_lines_p90']}"),
            ("Commits > 400 lines", f"{w['commits_over_400_lines_pct']}%"),
            ("Subject ≤ 72 chars", f"{w['subject_le_72_chars_pct']}%"),
            ("Has a body (the why)", f"{w['has_body_pct']}%"),
            ("References a ticket", f"{w['ticket_ref_pct']}%"),
            ("Conventional-commit prefix", f"{w['conventional_prefix_pct']}%"),
            ("Fix commits", f"{w['fix_commit_pct']}%"),
            ("Reverts", f"{w['revert_commit_pct']}%"),
        ]))
        if g.get("unreleased"):
            md.append(f"\n**Not yet in the audited branch** (last commit there {g.get('audited_ref_last_commit')}):\n\n")
            md.append(_table(["Branch", "Non-merge commits ahead", "Last commit"],
                             [(b, v["commits_not_in_audited_ref"], v["last_commit"]) for b, v in g["unreleased"].items()]))
        md.append(f"\n_History scope: {g.get('history_scope', 'audited ref only')}._\n")
        md.append("\n**Hotspots** (changes in window × total function CCN in file)\n\n")
        md.append(_table(["File", "Changes", "CCN total", "Score"],
                         [(f"`{h['file']}`", h["changes"], h["ccn_total"], h["score"]) for h in g["hotspots"]]))
        md.append(f"\n_{g['notes']}_\n")

    web = r.get("web")
    md.append("\n## Live site: performance and accessibility\n")
    if _status(web):
        md.append(_status(web))
    else:
        md.append(f"{web['tool']}; measures {web['measures']}.\n\n")
        md.append(_table(["Page", "Performance (range)", "Accessibility", "Best practices", "SEO", "LCP s", "TBT ms", "CLS"],
            [(p["url"], f"{p['scores']['performance']} ({'–'.join(map(str, p['performance_range'] or []))})",
              p["scores"]["accessibility"], p["scores"]["best-practices"], p["scores"]["seo"],
              round(p["metrics"].get("lcp_ms", 0) / 1000, 1), p["metrics"].get("tbt_ms"), p["metrics"].get("cls"))
             for p in web["pages"]]))
        for p in web["pages"]:
            md.append(f"\n**{p['url']}: accessibility checks failed**\n\n")
            md.append(_table(["Check", "Elements", "Example"],
                             [(a["title"], a["elements"], f"`{a['examples'][0]}`" if a["examples"] else "")
                              for a in p["accessibility_failed"]]))
            md.append(f"\n**{p['url']}: performance opportunities**\n\n")
            md.append(_table(["Opportunity", "Estimate"], [(o["title"], o["detail"] or "") for o in p["performance_opportunities"]]))
        if web.get("errors"):
            md.append("\nFailed runs: " + "; ".join(f"{e['url']}: {e['reason']}" for e in web["errors"]) + "\n")

    ax = r.get("a11y")
    md.append("\n## Live site: accessibility crawl\n")
    if _status(ax):
        md.append(_status(ax))
    else:
        bi = ax["by_impact"]
        md.append(f"{ax['tool']}; measures {ax['measures']}. {ax['pages_scanned']} pages from the {ax['page_source']} "
                  f"({ax['sitemap_pages']} listed). Issues: {ax['issues_total']} (critical {bi['critical']}, serious {bi['serious']}, "
                  f"moderate {bi['moderate']}, minor {bi['minor']}); skip link on {ax['pages_with_skip_link_pct']}% of pages; "
                  f"keyboard traps {ax['keyboard_traps']}.\n\n")
        md.append(_table(["Issue", "Impact", "Distinct", "Pages"], [(x["help"], x["impact"], x["issues"], x["pages"]) for x in ax["rules"]]))
        md.append("\n**Worst issues**\n\n")
        md.append(_table(["Issue", "Impact", "Element", "Seen", "Pages"],
                         [(i["help"], i["impact"], f"`{i['selector']}`", f"{i['state'] or 'keyboard walk'}: {i['example_page']}", i["pages"])
                          for i in ax["top_issues"][:25]]))

    pr = r.get("practices")
    md.append("\n## Delivery and practices\n")
    if _status(pr):
        md.append(_status(pr))
    else:
        c = pr["ci"]
        md.append(f"CI runs {c['ci_check_count']} of 3 checks (lint, static analysis, tests) automatically"
                  f"{': ' + ', '.join(c['checks_automatic']) if c['checks_automatic'] else ''}. "
                  f"Production branch `{c['production_branch']}`: "
                  + ("no automated deploy." if c["production_deploy"] is None else
                     f"deployed by `{c['production_deploy']}`, "
                     + ("after checks." if c["production_deploy_gated"] else "with no checks first."))
                  + f" Checklist: {pr['passed']} of {pr['applicable']}.\n\n")
        md.append(_table(["Pipeline", "Checks", "Deploys"],
                         [(f"`{p['trigger']}`" + ("" if p.get("automatic") else " (by hand)"), ", ".join(p.get("checks", [])) or "none",
                           ("after checks" if p.get("deploy_gated") else "no checks first") if p.get("deploys") else "—")
                          for sys_ in c["systems"] for p in sys_.get("pipelines", [])]))
        md.append("\n")
        md.append(_table(["Group", "Practice", "", "Evidence"],
                         [(k["group"], k["label"] + ("" if k["graded"] else " (not graded)"),
                           {True: "yes", False: "**no**", None: "n/a"}[k["ok"]], k["evidence"].replace("|", "\\|"))
                          for k in pr["checks"]]))
        md.append(f"\n_{pr['note']}_\n")

    md.append("\n## Tool versions\n\n")
    md.append(_table(["Tool", "Version"], list(s["tools"].items())))
    return "\n".join(md)
