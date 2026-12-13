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


VERDICT_WORDS = {"drift": "has drifted from a sound design (restore it)",
                 "mismatch": "uses the wrong pattern for what it does (replace it)",
                 "unclear": "has no clear pattern yet"}


def _architecture_review(ar):
    """The architecture review: one part per app (or the whole repository), then how it was made."""
    md = ["\n## Architecture review\n"]
    if ar is None:
        return ""  # older reports, and history snapshots, never ran it
    if _status(ar):
        return "\n".join([*md, _status(ar)])
    many = len(ar["scopes"]) > 1
    for scope in ar["scopes"]:
        md += _scope_review(scope, many)
    md.append(_review_footer(ar))
    return "\n".join(md)


def _scope_review(scope, many):
    md = [f"\n### {scope['scope']}\n"] if many else []
    if scope["status"] != "ok":
        return [*md, f"_error: {scope.get('reason', '')}_\n"]
    rv, cur = scope["review"], scope["review"]["current"]
    md += [rv["overview"] + "\n", f"**Now:** {_sentence(cur['style'])} It {VERDICT_WORDS[cur['verdict']]}. {cur['rationale']}\n"]
    md += _claim_list("Parts and what they own", cur["modules"], lambda m: f"*Should not own:* {m['should_not_own']}")
    md += _claim_list("Problems", cur["violations"], lambda v: f"*Why it matters:* {v['why_it_matters']}"
                      + (f" *Explains:* {v['measured_as']}." if v.get("measured_as") else ""))
    md += _claim_list("Leave alone", cur["healthy"])
    md += _direction(rv["direction"])
    md += _first_moves(rv["first_moves"])
    if scope.get("dropped"):
        md.append(f"_{len(scope['dropped'])} claims dropped: they did not point at real lines in this part._\n")
    return md


def _sentence(text):
    """`text` ending in exactly one full stop."""
    return text.rstrip().rstrip(".") + "."


def _refs(refs):
    return ", ".join(f"`{r}`" for r in refs)


def _claim_list(title, claims, more=lambda c: ""):
    if not claims:
        return []
    return [f"\n**{title}**\n", *(f"- **{c['title']}** ({_refs(c['refs'])}). {c['explanation']} {more(c)}".rstrip()
                                  for c in claims), ""]


def _direction(d):
    md = [f"\n**Recommended direction:** {_sentence(d['style'])} {d['rationale']}\n"]
    md += [f"- {layer['name']}: owns {layer['owns']}; never {layer['never_owns']}" for layer in d["layers"]]
    md += [f"- Rule: {rule}" for rule in d["dependency_rules"]]
    if d["folders"]:
        md.append("- Folders: " + "; ".join(f"`{f['path']}` ({f['role']})" for f in d["folders"]))
    return [*md, ""]


def _first_moves(moves):
    md = ["\n**First moves**\n"]
    for n, m in enumerate(moves, 1):
        after = f" After move {', '.join(map(str, m['depends_on']))}." if m["depends_on"] else ""
        skill = f" *Next:* `/lattice:{m['next_skill']}`." if m["next_skill"] else ""
        md.append(f"{n}. **{m['title']}** ({_refs(m['refs'])}). {m['explanation']} *Why first:* {m['why_first']} "
                  f"*Done when:* {m['done_when']}{skill}{after}")
    return [*md, ""]


def _review_footer(ar):
    inferred = [s["scope"] for s in ar["scopes"] if s["team_context"] == "inferred"]
    whole = ar["scope_source"] == "whole repository"
    parts = ["Reviewed as one whole repository" if whole else f"Apps from {ar['scope_source']}",
             *([f"left out (over max_apps): {', '.join(ar['left_out'])}"] if ar["left_out"] else []),
             *([f"not reviewed, no production code: {', '.join(ar['no_code'])}"] if ar.get("no_code") else []),
             *([f"team intent inferred, not described, for: {', '.join(inferred)}"] if inferred else []),
             f"{ar['tool']}, {ar['model']}, ${ar['cost_usd']}", ar["note"]]
    return "\n_" + " ".join(_sentence(p[:1].upper() + p[1:]) for p in parts) + "_\n"


def _architecture_review_section(r):
    return [_architecture_review(r.get("architecture_review"))]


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
        + f". Database queries in {d['db_files']} files ({d['db_files_pct']}%)"
        + (f", {d['db_beside_requests']} of them beside request handling" if d.get("db_beside_requests") is not None else "")
        + f", raw request input in "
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
    if d.get("db_sql_suppressions"):
        out.append("\n### Prepared-SQL checks switched off\n\n" + _table(
            ["Where", "Reason the code gives"],
            [(f"`{x['file']}:{x['line']}`", (x["reason"] or "none given").replace("|", "\\|")) for x in d["db_sql_suppressions"]]))
    if d.get("structure_rules"):
        out.append("\n### The project's own structure rules\n\n" + "".join(f"- `{f}`\n" for f in d["structure_rules"]))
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


WPAUTH_KINDS = {
    "rest_route_public": "REST routes open to anyone", "rest_route_no_permission_callback": "REST routes with no permission_callback",
    "rest_route_multi_config": "REST calls with configurations not read", "ajax_nopriv_unchecked": "public AJAX actions with no check",
    "ajax_without_nonce_or_capability": "AJAX actions with neither nonce nor capability",
    "admin_post_without_nonce": "admin-post handlers with no nonce", "handler_nonce_only": "handlers checking a nonce but no capability",
    "handler_capability_only": "handlers checking a capability but no nonce",
}


def _wpauth(wa):
    """WordPress entry points (lib/wpauth.py); nothing for targets that register none."""
    if not wa or wa.get("status") == "skipped":
        return ""
    head = "\n### WordPress entry points\n"
    if _status(wa):
        return head + _status(wa)
    sev = wa["by_severity"]
    kinds = ", ".join(f"{n} {WPAUTH_KINDS.get(k, k)}" for k, n in sorted(wa["by_kind"].items(), key=lambda kv: -kv[1]))
    loc = lambda x: f"`{x['file']}" + (f":{x['line']}`" if x.get("line") else "`")  # noqa: E731
    rows = [(x["severity"], WPAUTH_KINDS.get(x["kind"], x["kind"]), label(x.get("concern")), f"`{x['entry']}`", loc(x),
             x["why"].replace("|", "\\|")) for x in wa["detail"] if x["severity"] != "low"]
    low = sev["low"]
    unread = wa["handlers_unresolved"] + wa["rest_routes_unreadable"]
    via = wa.get("handlers_checked_via_helper") or 0
    return (head + f"{wa['entry_points']} entry points: {wa['ajax_actions']} AJAX action"
            f"{'s' if wa['ajax_actions'] != 1 else ''} ({wa['ajax_nopriv_actions']} reachable without logging in), "
            f"{wa['admin_post_actions']} admin-post, {wa['rest_routes']} REST route"
            f"{'s' if wa['rest_routes'] != 1 else ''} ({wa['rest_routes_public']} open to anyone, "
            f"{wa['rest_routes_without_callback']} with no permission_callback). "
            f"**{sev['high']} high, {sev['medium']} medium**, {low} low: {kinds or 'nothing found'}.\n\n"
            + (_table(["Severity", "What", "Concern", "Entry point", "Where", "Why"], rows) if rows else "")
            + (f"\n{low} low-severity finding{'s' if low != 1 else ''} are listed in summary.json.\n" if low else "")
            + (f"\n{unread} entry point{'s' if unread != 1 else ''} could not be read and {'are' if unread != 1 else 'is'} "
               "not counted above.\n" if unread else "")
            + (f"\n{via} handler{'s' if via != 1 else ''} {'rely' if via != 1 else 'relies'} on a check in a helper "
               "one function deep; the entries in summary.json name it.\n" if via else "")
            + f"\n_{wa['note']}_\n")


def _semgrep_table(detail):
    """Semgrep findings; a Concern column (the rule's OWASP and CWE) once a run has recorded them."""
    tagged = any(f.get("owasp") or f.get("cwe") for f in detail)
    concern = lambda f: " · ".join(x for x in (f.get("owasp"), (f.get("cwe") or "").split(":")[0]) if x) or "—"  # noqa: E731
    return _table(["Rule", "Severity"] + (["Concern"] if tagged else []) + ["Location"],
                  [(f"`{f['rule']}`", f["severity"], *([concern(f)] if tagged else []), f"`{f['file']}:{f['line']}`") for f in detail])


def render_markdown(s):
    """The audit summary as markdown: header and scorecard, then one section per step."""
    tag_summary(s)
    r = s["results"]
    md = _header(s) + _scorecard(r)
    for section in RESULT_SECTIONS:
        md += section(r)
    md += ["\n## Tool versions\n\n", _table(["Tool", "Version"], list(s["tools"].items()))]
    return "\n".join(md)


def _codes(items):
    return ", ".join(f"`{x}`" for x in items)


def _ran(step):
    return (step or {}).get("status") == "ok"


def _status_of(step, missing=None):
    """A step's status word for a scorecard cell, or `missing` when it has none."""
    return (step or {}).get("status") or missing


def _section(heading, step, body):
    """A section's heading, then why the step didn't run or, when it did, the parts body(step) returns."""
    status = _status(step)
    return [heading, status] if status else [heading, *body(step)]


def _header(s):
    if s["ref"] == "working-tree":
        audited = f"- **Audited:** working tree, not in git (newest file {s['commit_date']}), run {s['audited_on']}  "
    else:
        audited = f"- **Audited:** `{s['ref']}` @ `{s['sha'][:8]}` (committed {s['commit_date']}), run {s['audited_on']}  "
    return [f"# Code quality audit: {s['target']}\n",
            f"- **Repo:** `{s['repo']}`  ",
            audited,
            f"- **Production paths:** {_codes(s['paths'])}; **tests:** {_codes(s['test_paths']) or '—'}  ",
            f"- **Excluded dirs:** {', '.join(s['exclude'])}\n"]


# ---------------------------------------------------------------------------
# Scorecard: one headline number per step


def _scorecard(r):
    return ["## Scorecard\n",
            _table(["Metric", "Value"], _code_rows(r) + _security_rows(r) + _team_rows(r))]


def _code_rows(r):
    size, cx, dup = r.get("size", {}), r.get("complexity", {}), r.get("duplication", {})
    cs, pm, arch = r.get("phpcs", {}), r.get("phpmetrics", {}), r.get("architecture", {})
    return [
        ("Production SLOC (non-blank)", size.get("prod", {}).get("sloc_total")),
        ("Functions / mean CCN / max CCN",
         f"{cx.get('functions')} / {cx.get('ccn_mean')} / {cx.get('ccn_max')}" if _ran(cx) else _status_of(cx)),
        ("Functions with CCN > 10", f"{cx.get('functions_ccn_gt_10')} ({cx.get('pct_ccn_gt_10')}%)" if _ran(cx) else "—"),
        ("Duplicated code that does work / lizard rate", f"{dup.get('substantive_duplicate_pct')}% / {dup.get('duplicate_rate_pct')}%"
         if _ran(dup) else _status_of(dup)),
        ("PHPCS errors per KLOC, excluding formatting / all",
         f"{cs.get('non_formatting_errors_per_kloc')} / {cs.get('errors_per_kloc')}" if _ran(cs) else _status_of(cs)),
        ("PHPCS warnings per KLOC", cs.get("warnings_per_kloc") if _ran(cs) else "—"),
        *_phpstan_rows(r.get("phpstan", {})),
        ("Maintainability index (mean / classes < 65)",
         f"{pm.get('mi_mean')} / {pm.get('classes_mi_lt_65')} of {pm.get('classes')}" if _ran(pm) else _status_of(pm)),
        ("Cycles / boundary breaks / dead code (application-viewer)",
         f"{arch.get('cycles')} / {arch.get('boundary_violations')} / {arch.get('dead_code')}" if _ran(arch)
         else _status_of(arch, "—")),
        ("ACD / relative ACD (application-viewer)", _acd(arch)),
    ]


def _phpstan_rows(st):
    """Errors at the baseline level (unresolved symbols counted apart), and the highest clean level."""
    level = (st.get("baseline_level_detail") or {}).get("level")
    base = (st.get("by_level") or {}).get(str(level), {})
    errors = (f"{base.get('errors_excl_unresolved', base.get('errors'))} "
              f"({base.get('per_kloc_excl_unresolved', base.get('per_kloc'))}/KLOC); "
              f"{base.get('unresolved_symbols', 0)} unresolved")
    return [(f"PHPStan errors at level {level} (excl. unresolved symbols)", errors if _ran(st) else _status_of(st)),
            ("PHPStan highest clean level checked", st.get("highest_clean_level_checked"))]


def _security_rows(r):
    sg, sec, lg, wr = r.get("semgrep", {}), r.get("secrets", {}), r.get("logging"), r.get("webroot")
    wa = r.get("wpauth")
    return [
        ("Semgrep findings", sg.get("findings") if _ran(sg) else _status_of(sg)),
        ("Logging: sensitive data / debug output / errors shown / empty catch",
         f"{lg.get('sensitive_data')} / {lg.get('debug_output')} / {lg.get('errors_displayed')} / "
         f"{lg.get('swallowed_exceptions')}" if _ran(lg) else _status_of(lg, "not run")),
        ("Reachable in the web root: high / medium",
         f"{wr['by_severity']['high']} / {wr['by_severity']['medium']}" if _ran(wr) else _status_of(wr, "not run")),
        ("Gitleaks findings (history)", sec.get("findings") if _ran(sec) else _status_of(sec)),
        ("WordPress entry points unprotected: high / medium",
         f"{wa['by_severity']['high']} / {wa['by_severity']['medium']}" if _ran(wa) else _status_of(wa, "not run")),
    ]


def _team_rows(r):
    window = r.get("git_health", {}).get("window_stats", {})
    return [
        ("Test : prod SLOC", r.get("tests", {}).get("test_to_prod_sloc_ratio")),
        ("Commits / authors (12 mo)",
         f"{window.get('commits')} / {len(window.get('authors', {}))}" if window else "—"),
        ("Bus factor (12 mo lines)", window.get("bus_factor_lines")),
    ]


# ---------------------------------------------------------------------------
# Code sections


def _narrative_section(r):
    return [_narrative(r.get("narrative"))]


def _size(r):
    size = r.get("size", {})
    if not size:
        return ["\n## Size\n"]
    md = ["\n## Size\n",
          _table(["", "SLOC", "Files"], _size_rows(size, "prod") + _size_rows(size, "tests")),
          f"\n_{size.get('note', '')}_\n"]
    third_party = size.get("auto_excluded_third_party") or {}
    if third_party.get("files"):
        more = "…" if third_party["files"] > len(third_party["list"]) else ""
        md.append(f"\nLeft out as third-party or compiled ({third_party['files']} files, {third_party['sloc']} lines: "
                  f"license banner, source map, or minified): {_codes(third_party['list'])}{more}\n")
    return md


def _size_rows(size, part):
    counts = size[part]
    return [(f"{part} {lang}", n, counts["files_by_language"].get(lang)) for lang, n in counts["sloc_by_language"].items()]


def _complexity(r):
    return _section("\n## Complexity\n", r.get("complexity", {}), lambda cx: [
        _table(["Language", "Functions", "Mean CCN", "Max CCN"],
               [(k, v["functions"], v["ccn_mean"], v["ccn_max"]) for k, v in cx["by_language"].items()])
        + f"\nMedian {cx['ccn_median']}, p90 {cx['ccn_p90']}. "
          f"{cx['functions_ccn_gt_20']} functions over CCN 20; {cx['functions_nloc_gt_50']} over 50 NLOC; "
          f"{cx['functions_params_gt_5']} with more than 5 parameters.\n\n**Most complex functions**\n\n"
        + _table(["CCN", "NLOC", "Function", "Location"],
                 [(w["ccn"], w["nloc"], f"`{w['function']}`", f"`{w['file']}:{w['line']}`") for w in cx["worst"]])])


def _duplication(r):
    return _section("\n## Duplication\n", r.get("duplication", {}), lambda dup: [
        f"**{dup.get('substantive_duplicate_pct')}%** of code lines are in a duplicated block that does work "
        f"({dup['blocks_excluding_imports_and_headers']} of {dup['blocks']} blocks; imports, file headers and "
        f"registration skeletons left out). Lizard's own rate, boilerplate included: {dup['duplicate_rate_pct']}%.\n\n"
        + _table(["Lines", "Copies", "Locations"],
                 [(b["lines"], b["copies"], "<br>".join(f"`{loc['file']}:{loc['start']}`" for loc in b["locations"]))
                  for b in dup["largest"]])
        + f"\n_{dup['note']}_\n"])


SMELL_LABELS = {"long_function": "Long functions", "long_parameter_list": "Long parameter lists",
                "large_class": "Large classes", "data_clump": "Data clumps",
                "mysterious_name": "Mysterious names", "change_coupling": "Change coupling"}


def _smells(r):
    sm = r.get("smells")
    if not sm:
        return []
    return _section("\n## Code smells\n", sm, lambda sm: [
        f"**{sm['total']}** smells, {sm['per_kloc']} per 1,000 lines; "
        f"{sm['functions_with_smell_pct']}% of functions have one (heuristics: a prompt to look, not a defect).\n\n"
        + _table(["Smell", "Count", "Counted when"],
                 [(SMELL_LABELS[k], v, sm["thresholds"].get(k, "")) for k, v in sm["counts"].items()])
        + "".join(f"\n- {k.replace('_', ' ').capitalize()}: not measured ({v})" for k, v in sm.get("not_measured", {}).items())
        + "".join(f"\n- Accepted data clump, not counted: `{', '.join(c['params'])}` ({c['reason']})"
                  for c in sm["top"].get("accepted_data_clump", []))
        + "\n"])


def _comments(r):
    cm = r.get("comments")
    if not cm:
        return []
    return _section("\n## Comments\n", cm, lambda cm: [
        _comment_counts(cm), *_marker_ages(cm["markers"], cm["marker_ages"]), *_comment_tops(cm["top"])])


def _comment_counts(cm):
    co, dm, mk = cm["commented_out"], cm["doc_mismatches"], cm["markers"]
    kinds = ", ".join(f"{n} {k}" for k, n in mk["by_kind"].items() if n)
    return (f"**{co['lines']}** lines of commented-out code in {co['blocks']} blocks ({co['per_kloc']} per 1,000 lines); "
            f"**{dm['functions']}** functions whose doc comment doesn't match their parameters; "
            f"**{mk['total']}** TODO/FIXME/HACK markers{f' ({kinds})' if kinds else ''}. For context: not graded.\n")


def _marker_ages(markers, ages):
    if ages.get("status") == "skipped":
        return [f"Marker ages: not measured ({ages['reason']}).\n"]
    if not markers["total"]:
        return []
    return [f"Marker ages: median {ages['median_days']} days; {ages['under_1_year']} under a year, "
            f"{ages['years_1_to_3']} 1–3 years, {ages['over_3_years']} over 3 years"
            + (f", {ages['unknown']} undated" if ages["unknown"] else "") + ".\n"]


DOC_MISMATCH_PROBLEMS = {"renamed": "renamed", "documented_not_in_signature": "documents a missing parameter",
                         "undocumented_parameter": "leaves a parameter out"}


def _comment_tops(top):
    md = []
    if top["commented_out"]:
        md.append("**Largest commented-out blocks**\n\n" + _table(
            ["Location", "Lines"], [(f"`{b['file']}:{b['line']}–{b['end_line']}`", b["lines"]) for b in top["commented_out"][:10]]))
    if top["markers"]:
        md.append("**Oldest markers**\n\n" + _table(
            ["Location", "Kind", "Written", "Age (days)"],
            [(f"`{m['file']}:{m['line']}`", m["kind"], m["date"] or "unknown", m["age_days"]) for m in top["markers"][:10]]))
    if top["doc_mismatches"]:
        md.append("**Doc comments that don't match their function**\n\n" + _table(
            ["Location", "Function", "Documented", "Actual", "Problem"],
            [(f"`{d['file']}:{d['line']}`", f"`{d['function']}`", ", ".join(d["documented"]),
              ", ".join("{…}" if a == "*" else a for a in d["actual"]) or "(none)",
              "; ".join(DOC_MISMATCH_PROBLEMS[p] for p in d["problems"]))
             for d in top["doc_mismatches"][:10]]))
    return md


def _phpcs(r):
    return _section("\n## PHPCS (shared ruleset)\n", r.get("phpcs", {}), lambda cs: [
        f"{cs['errors']} errors, {cs['warnings']} warnings in {cs['files']} files "
        f"({cs['files_with_errors']} files with errors); {cs['auto_fixable']} auto-fixable by phpcbf.\n\n"
        + _table(["Category", "Errors", "Warnings"],
                 sorted(((k, v["errors"], v["warnings"]) for k, v in cs["by_category"].items()), key=lambda x: -x[1] - x[2]))
        + "\n**Top sniffs**\n\n"
        + _table(["Sniff", "Type", "Count"], [(f"`{t['sniff']}`", t["type"], t["count"]) for t in cs["top_sniffs"]])])


def _phpstan(r):
    return _section("\n## PHPStan\n", r.get("phpstan", {}), _phpstan_body)


def _phpstan_body(st):
    detail = st["baseline_level_detail"]
    md = [_table(["Level", "Errors", "Per KLOC", "Unresolved symbols", "Per KLOC excl. unresolved", "Config errors"],
                 [(level, v["errors"], v["per_kloc"], v.get("unresolved_symbols"), v.get("per_kloc_excl_unresolved"),
                   v["general_errors"]) for level, v in st["by_level"].items()]),
          f"\nAnalysed as PHP {st.get('php_version_analysed')}. _{st.get('note', '')}_\n",
          f"\n**Level {detail['level']}: top error identifiers**\n\n",
          _table(["Identifier", "Count"], [(f"`{i['identifier']}`", i["count"]) for i in detail["top_identifiers"]])]
    if detail.get("general_errors"):
        md.append("\nConfig/general errors: " + "; ".join(f"`{e[:160]}`" for e in detail["general_errors"]) + "\n")
    return md


def _phpmetrics(r):
    return _section("\n## Maintainability (phpmetrics)\n", r.get("phpmetrics", {}), lambda pm: [
        f"{pm['classes']} classes. MI mean **{pm['mi_mean']}** (min {pm['mi_min']}): "
        f"{pm['classes_mi_ge_85']} good, {pm['classes_mi_65_85']} moderate, {pm['classes_mi_lt_65']} hard to maintain. "
        f"WMC mean {pm['wmc_mean']} (max {pm['wmc_max']}); efferent coupling mean {pm['efferent_coupling_mean']} "
        f"(max {pm['efferent_coupling_max']}); LCOM mean {pm['lcom_mean']}.\n\n**Lowest maintainability index**\n\n"
        + _table(["Class", "MI", "WMC", "LOC", "Efferent"],
                 [(f"`{c['class']}`", c["mi"], c["wmc"], c["loc"], c["efferent"]) for c in pm["lowest_mi"]])
        + f"\n_{pm['note']}_\n"])


def _architecture(r):
    return _section("\n## Architecture (application-viewer)\n", r.get("architecture", {}), lambda arch: [
        f"{arch['cycles']} circular dependencies ({arch['module_cycles']} between modules, {arch['file_cycles']} between files); "
        f"{arch['boundary_violations']} breaks of {arch['rules']} layer rules; {arch['dead_code']} dead-code findings; "
        f"{arch['unmatched_endpoints']} unmatched REST endpoints; {arch['complexity_hotspots']} complexity hotspots; "
        f"{arch['warnings']} warnings. Config: {arch['config_source']}.\n\n"
        + (f"Average component dependency (ACD): each file reaches {arch['acd']} files on average, itself included; "
           f"relative ACD {arch['acd_relative_pct']}% of {arch['acd_files']} files.\n\n" if "acd" in arch else "")
        + _table(["Kind", "Finding"], [(i["kind"], i["message"].replace("|", "\\|")) for i in arch["top_issues"]])
        + ("\nThe clickable map is `raw/architecture-map.html` (open it from the dashboard).\n" if arch.get("has_map") else "")
        + f"\n_{arch['note']}_\n"])


def _mmi_section(r):
    return [_mmi(r.get("mmi"))]


EVIDENCE_WORDS = {
    "declaration": "declared", "manifest": "package manifest", "namespace": "namespace", "folder": "folder",
}


def _module_evidence(e):
    """Where the module's boundary came from, in the reader's words."""
    if e["from"] == "manifest":
        kinds = {"composer-psr4": "composer psr-4", "composer-psr0": "composer psr-0",
                 "package-workspace": "workspace", "package-manifest": "package"}
        return f"{kinds.get(e['kind'], e['kind'])} `{e['prefix']}`"
    if e["from"] == "namespace":
        return f"namespace `{e['prefix']}`"
    if e["from"] == "declaration":
        return "declared"
    return "folder"


def _modules(m):
    """Detected modules and how well each one's boundary holds. Runs on every repository."""
    if not m:
        return ""
    head = "\n## Modules and encapsulation\n"
    status = _status(m)
    if status:
        return head + status
    out10 = lambda v: "\u2014" if v is None else f"{v}/10"
    rules = m["rules"]
    total = out10(m["grade"]) if m["grade"] is not None else f"incomplete ({', '.join(m['incomplete'])} not measured)"
    t = m["totals"]
    out = [head,
           f"**{total}** over {m['modules']} modules: public interface {out10(rules['interface'])}, "
           f"implementation hidden {out10(rules['hidden'])}, stays out of other modules {out10(rules['contained'])}. "
           f"{t['lines']:,} lines of code units, {t['unassignedLines']:,} of them in no module.\n\n"]
    rows = []
    for mod in m["weakest"]:
        by = {r["id"]: r for r in mod["rules"]}
        rows.append((f"`{mod['name']}`", _module_evidence(mod["evidence"]), mod["units"], f"{mod['lines']:,}",
                     out10(mod["grade"]), *(out10(by[rid]["score"]) for rid in ("interface", "hidden", "contained"))))
    out.append("### Weakest boundaries\n\n" + _table(
        ["Module", "Boundary from", "Units", "Lines", "Grade", "Interface", "Hidden", "Contained"], rows))
    worst = [r for mod in m["weakest"] for r in mod["rules"] if r["score"] is not None and r["score"] <= 5]
    if worst:
        out.append("\n### Why\n\n" + _table(
            ["Module", "Rule", "Value", "Score", "Why"],
            [(f"`{mod['name']}`", r["title"], "\u2014" if r["value"] is None else f"{r['value']}{'%' if '%' in r['unit'] else ''}",
              r["score"], r["reason"].replace("|", "\\|"))
             for mod in m["weakest"] for r in mod["rules"] if r["score"] is not None and r["score"] <= 5]))
    if m["worst_breaks"]:
        out.append("\n### References that reached past a surface\n\n" + _table(
            ["From", "Into", "How", "Where"],
            [(f"`{b['from']}`", f"`{b['to']}`", b["kind"], f"`{b['file']}`:{b['line']}") for b in m["worst_breaks"]]))
    if m["disagreements"]:
        out.append("\n### Where the code disagrees with the boundary\n\n"
                   + "".join(f"- {d['note']}\n" for d in m["disagreements"]))
    out.append(f"\n_{m['note']}_\n")
    return "".join(out)


def _modules_section(r):
    return [_modules(r.get("modules"))]


def _design_section(r):
    return [_design(r.get("design"))]


# ---------------------------------------------------------------------------
# Security sections


def _semgrep(r):
    return _section("\n## Security\n\n### Semgrep\n", r.get("semgrep", {}), lambda sg: [
        f"{sg['findings']} findings ({', '.join(f'{k}: {v}' for k, v in sg['by_severity'].items()) or 'none'}); "
        f"{sg['scan_errors']} scan errors. Rules: {sg['tool']}.\n\n"
        + _semgrep_table(sg["findings_detail"])])


def _logging(r):
    return _section("\n### Logging and error handling\n", r.get("logging"), lambda lg: [
        f"Log calls: {', '.join(f'{k} {n}' for k, n in lg['log_calls'].items()) or 'none'}. "
        f"{lg['findings']} findings: {lg['sensitive_data']} sensitive data reaching a log, "
        f"{lg['structure_dumps']} whole arrays/objects logged, {lg['debug_output']} debug output to the page, "
        f"{lg['errors_displayed']} turning on error display, {lg['swallowed_exceptions']} empty catch blocks.\n\n"
        + _table(["Rule", "Severity", "Location"],
                 [(f"`{f['rule']}`", f["severity"], f"`{f['file']}:{f['line']}`") for f in lg["detail"]])
        + f"\n_{lg['note']}_\n"])


def _secrets(r):
    return _section("\n### Secrets in history (gitleaks)\n", r.get("secrets", {}), lambda sec: [
        f"{sec['findings']} findings ({sec['unique_rule_file_pairs']} unique rule/file pairs; "
        f"{sec['in_current_tree']} in files still present). Values are redacted.\n\n"
        + _table(["Rule", "File", "Commit", "Date", "Still present"],
                 [(x["rule"], f"`{x['file']}`", x["commit"], x["date"], x["in_current_tree"]) for x in sec["detail"]])])


def _webroot_section(r):
    return [_webroot(r.get("webroot"))]


def _slim_section(r):
    return [_slim(r.get("slim"))]


def _wpauth_section(r):
    return [_wpauth(r.get("wpauth"))]


def _dependencies(r):
    return _section("\n### Dependencies\n", r.get("dependencies", {}), lambda dep: [
        *(["- Lockfiles audited in: " + _codes(dep["lockfile_dirs"]) + "\n"] if dep.get("lockfile_dirs") else []),
        *_composer_lines(dep),
        *_npm_lines(dep),
        *([_advisories(dep["advisories"])] if dep.get("advisories") else []),
    ])


def _composer_lines(dep):
    ca = dep.get("composer_audit", {})
    if ca.get("status") == "skipped":
        md = [f"- composer audit: _{ca['reason']}_\n"]
    else:
        md = [f"- composer audit: **{ca.get('advisories')}** advisories "
              f"{ca.get('by_severity') or ''} {('in ' + ', '.join(ca['packages'])) if ca.get('packages') else ''}"
              f"{'; abandoned: ' + ', '.join(ca['abandoned']) if ca.get('abandoned') else ''}\n"]
    prod = dep.get("composer_audit_prod")
    if prod:
        md.append("- composer audit (production): " + (
            f"_{prod['reason']}_" if "status" in prod else
            f"**{prod.get('advisories')}** advisories {prod.get('by_severity') or ''}"
            f"{(' in ' + ', '.join(prod['packages'])) if prod.get('packages') else ''}") + "\n")
    outdated = dep.get("composer_outdated_direct")
    if outdated:
        md.append(f"- composer outdated (direct): {outdated.get('direct_packages_behind')} behind; "
                  f"major version behind: {', '.join(outdated.get('major_behind') or []) or 'none'}\n")
    return md


def _npm_lines(dep):
    md = []
    for key in ("npm_audit_all", "npm_audit_prod"):
        audit = dep.get(key)
        if audit:
            md.append(f"- {key.replace('_', ' ')}: " + (
                f"_{audit['status']}: {audit['reason']}_" if "status" in audit else
                ", ".join(f"{k} {audit.get(k, 0)}" for k in ("critical", "high", "moderate", "low", "total"))) + "\n")
    if dep.get("npm_audit"):
        md.append(f"- npm audit: _{dep['npm_audit']['reason']}_\n")
    return md


def _vendored_libs(r):
    vl = r.get("vendored_libs")
    if not vl:
        return []
    return _section("\n### Copied-in libraries (no lockfile)\n", vl, lambda vl: [
        _table(["Library", "Version", "File", "Known advisories (fixed in a later version)"],
               [(x["library"], x["version"], f"`{x['file']}`", "; ".join(x["advisories"]) or "none known")
                for x in vl["libraries"]])])


# ---------------------------------------------------------------------------
# Tests, history, live site and practices


def _js_lint(r):
    return _section("\n## JS lint\n", r.get("js_lint"), lambda jl: [
        f"{jl['findings']} findings in {jl['files']} files ({jl['per_kloc']} per kloc; "
        f"{jl['files_not_parsed']} files not parsed). {jl['tool']}\n\n"
        + _table(["Rule", "Findings"], [(f"`{x['rule']}`", x["count"]) for x in jl["top_rules"]])])


def _typecheck(r):
    return _section("\n## TypeScript type check\n", r.get("typecheck"), lambda t: [
        f"{t['errors']} type errors in {t['files_checked']} files ({t['per_kloc']} per kloc; "
        f"{t['unresolved']} unresolved modules or types, not counted). {t['tool']}\n\n",
        "".join(f"- tsconfig: {e}\n" for e in t["config_errors"]) + ("\n" if t["config_errors"] else ""),
        _table(["File", "Errors"], [(f"`{f['file']}`", f["errors"]) for f in t["top_files"]]),
        "\n",
        _table(["Error", "Count"], [(x["code"], x["count"]) for x in t["top_codes"]])])


def _tests(r):
    tests = r.get("tests", {})
    if not tests:
        return ["\n## Tests\n"]
    return ["\n## Tests\n", _table(["", "Value"], [(k.replace("_", " "), v) for k, v in tests.items() if k != "status"])]


def _commit_health(r):
    return _section("\n## Commit health\n", r.get("git_health", {}), _commit_health_body)


def _commit_health_body(g):
    a = g["all_time"]
    md = [f"All time: {a['commits']} commits, {a['first']} → {a['last']}; authors: "
          + ", ".join(f"{k} {v}" for k, v in a["authors"].items()) + f".\n\nWindow {g['window']}:\n\n",
          _table(["Metric", "Value"], _window_rows(g["window_stats"]))]
    if g.get("unreleased"):
        md += [f"\n**Not yet in the audited branch** (last commit there {g.get('audited_ref_last_commit')}):\n\n",
               _table(["Branch", "Non-merge commits ahead", "Last commit"],
                      [(b, v["commits_not_in_audited_ref"], v["last_commit"]) for b, v in g["unreleased"].items()])]
    return md + [
        f"\n_History scope: {g.get('history_scope', 'audited ref only')}._\n",
        "\n**Hotspots** (changes in window × total function CCN in file)\n\n",
        _table(["File", "Changes", "CCN total", "Score"],
               [(f"`{h['file']}`", h["changes"], h["ccn_total"], h["score"]) for h in g["hotspots"]]),
        f"\n_{g['notes']}_\n",
    ]


def _window_rows(w):
    return [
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
    ]


def _site_label(result):
    """Results from web.serve say so in the heading: their scores don't compare with a live site's."""
    return "Local build" if (result or {}).get("source") == "local" else "Live site"


def _web(r):
    return _section(f"\n## {_site_label(r.get('web'))}: performance and accessibility\n", r.get("web"), _web_body)


def _web_body(web):
    md = [f"{web['tool']}; measures {web['measures']}.\n\n",
          _table(["Page", "Performance (range)", "Accessibility", "Best practices", "SEO", "LCP s", "TBT ms", "CLS"],
                 [_web_scores(p) for p in web["pages"]])]
    for p in web["pages"]:
        md += [f"\n**{p['url']}: accessibility checks failed**\n\n",
               _table(["Check", "Elements", "Example"],
                      [(a["title"], a["elements"], f"`{a['examples'][0]}`" if a["examples"] else "")
                       for a in p["accessibility_failed"]]),
               f"\n**{p['url']}: performance opportunities**\n\n",
               _table(["Opportunity", "Estimate"], [(o["title"], o["detail"] or "") for o in p["performance_opportunities"]])]
    if web.get("errors"):
        md.append("\nFailed runs: " + "; ".join(f"{e['url']}: {e['reason']}" for e in web["errors"]) + "\n")
    return md


def _web_scores(p):
    scores, metrics = p["scores"], p["metrics"]
    return (p["url"], f"{scores['performance']} ({'–'.join(map(str, p['performance_range'] or []))})",
            scores["accessibility"], scores["best-practices"], scores["seo"],
            round(metrics.get("lcp_ms", 0) / 1000, 1), metrics.get("tbt_ms"), metrics.get("cls"))


def _a11y(r):
    return _section(f"\n## {_site_label(r.get('a11y'))}: accessibility crawl\n", r.get("a11y"), lambda ax: [
        _a11y_summary(ax),
        _table(["Issue", "Impact", "Distinct", "Pages"], [(x["help"], x["impact"], x["issues"], x["pages"]) for x in ax["rules"]]),
        "\n**Worst issues**\n\n",
        _table(["Issue", "Impact", "Element", "Seen", "Pages"],
               [(i["help"], i["impact"], f"`{i['selector']}`", f"{i['state'] or 'keyboard walk'}: {i['example_page']}", i["pages"])
                for i in ax["top_issues"][:25]]),
    ])


def _a11y_summary(ax):
    bi = ax["by_impact"]
    return (f"{ax['tool']}; measures {ax['measures']}. {ax['pages_scanned']} pages from the {ax['page_source']} "
            f"({ax['sitemap_pages']} listed). Issues: {ax['issues_total']} (critical {bi['critical']}, serious {bi['serious']}, "
            f"moderate {bi['moderate']}, minor {bi['minor']}); skip link on {ax['pages_with_skip_link_pct']}% of pages; "
            f"keyboard traps {ax['keyboard_traps']}.\n\n")


def _practices(r):
    return _section("\n## Delivery and practices\n", r.get("practices"), lambda pr: [
        _ci_summary(pr),
        _table(["Pipeline", "Checks", "Deploys"],
               [_pipeline_row(p) for system in pr["ci"]["systems"] for p in system.get("pipelines", [])]),
        "\n",
        _table(["Group", "Practice", "", "Evidence"],
               [(k["group"], k["label"] + ("" if k["graded"] else " (not graded)"),
                 {True: "yes", False: "**no**", None: "n/a"}[k["ok"]], k["evidence"].replace("|", "\\|"))
                for k in pr["checks"]]),
        f"\n_{pr['note']}_\n",
    ])


def _guidance(r):
    return _section("\n## AI steering and docs\n", r.get("guidance"), lambda g: [
        f"AI steering: {_pct(g['ai_pct'])} of checks pass. Docs: {_pct(g['docs_pct'])} of the checks that apply. "
        "Not part of the report card.\n\n",
        _table(["Kind", "Path", "Scope", "Detail"],
               [(i["kind"].replace("_", " "), f"`{i['path']}`", i["scope"], i["detail"].replace("|", "\\|"))
                for i in g["inventory"]]),
        "\n",
        _table(["Group", "Check", "", "Evidence"],
               [(k["group"], k["label"] + ("" if k["graded"] else " (not counted)"),
                 {True: "yes", False: "**no**", None: "n/a"}[k["ok"]], k["evidence"].replace("|", "\\|"))
                for k in g["checks"]]),
        f"\n_{g['note']}_\n",
    ])


def _pct(v):
    return "—" if v is None else f"{v:g}%"


def _ci_summary(pr):
    c = pr["ci"]
    if c["production_deploy"] is None:
        deploy = "no automated deploy."
    else:
        deploy = f"deployed by `{c['production_deploy']}`, " + ("after checks." if c["production_deploy_gated"] else "with no checks first.")
    return (f"CI runs {c['ci_check_count']} of 3 checks (lint, static analysis, tests) automatically"
            f"{': ' + ', '.join(c['checks_automatic']) if c['checks_automatic'] else ''}. "
            f"Production branch `{c['production_branch']}`: {deploy} Checklist: {pr['passed']} of {pr['applicable']}.\n\n")


def _pipeline_row(p):
    if p.get("deploys"):
        deploys = "after checks" if p.get("deploy_gated") else "no checks first"
    else:
        deploys = "—"
    return (f"`{p['trigger']}`" + ("" if p.get("automatic") else " (by hand)"), ", ".join(p.get("checks", [])) or "none", deploys)


# Report order, after the header and scorecard.
RESULT_SECTIONS = [
    _narrative_section, _architecture_review_section, _size, _complexity, _duplication, _smells, _comments, _phpcs, _phpstan, _phpmetrics,
    _architecture, _modules_section, _mmi_section, _design_section,
    _semgrep, _logging, _secrets, _webroot_section, _slim_section, _wpauth_section, _dependencies, _vendored_libs,
    _js_lint, _typecheck, _tests, _commit_health, _web, _a11y, _practices, _guidance,
]
