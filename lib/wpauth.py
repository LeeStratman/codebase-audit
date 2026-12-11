"""The wpauth step: which WordPress entry points a login or a nonce protects.

Runs when the target registers any admin-ajax action, REST route or admin-post
handler. One source: lib/wpauth_scan.php (PHP tokenizer, nothing is run), which
lists

- add_action('wp_ajax_<action>', …) and its wp_ajax_nopriv_ twin, the second
  reachable by anyone, logged in or not;
- add_action('admin_post_<name>', …) and admin_post_nopriv_<name>;
- register_rest_route(…) with the permission_callback and methods it declares,

and, for each hook, the authorization calls the handler makes: a nonce check
(check_ajax_referer, check_admin_referer, wp_verify_nonce), a capability check
(current_user_can and friends) or a login check (is_user_logged_in).

A check one function deeper counts too: if the handler calls a helper of the
target's own and that helper does the checking, the handler reads as checked and
`via` names the helper. One hop only, so a helper that delegates further still
reads as unchecked. Nothing follows whether the helper runs before the work or on
every path through the handler, and a function called for another reason that
happens to check a capability will satisfy the hop, so this trades false alarms
for quiet misses in both directions.

A nonce check answers "did this request come from our form"; a capability check
answers "is this user allowed to do it". They are different questions, and most
entry points need both, so a handler with only one of them is reported at low
severity rather than treated as done.

Read from code, so each finding is a lead to check: a handler that calls a
helper which does the checking reads here as unchecked, a REST route whose
arguments are built in a variable can't be read at all, and protection added by
a plugin or the web server isn't visible. Counts of what could not be resolved
are reported beside the findings, so a clean run is not confused with an
unchecked one.
"""

from __future__ import annotations

import json
import re
import subprocess
from collections import Counter
from pathlib import Path

from concerns import tag
from design import reason_near

SCANNER = Path(__file__).resolve().parent / "wpauth_scan.php"

PUBLIC_CALLBACKS = {"__return_true"}
SEVERITY = {"high": 0, "medium": 1, "low": 2}
DETAIL_ROWS = 80
ENTRY_ROWS = 200

WHY = {
    "rest_route_public": "permission_callback is __return_true, so the route answers anyone on the internet. "
                         "If it only reads public data that is the right choice; if it writes, or reads anything "
                         "private, it is an open endpoint.",
    "rest_route_no_permission_callback": "No permission_callback, so WordPress allows the request and logs a "
                                         "_doing_it_wrong notice. Declare one even for public routes, so the "
                                         "intent is written down.",
    "rest_route_multi_config": "Several method configurations in one register_rest_route call; this step reads the "
                               "first. Check the others for a permission_callback by hand.",
    "ajax_nopriv_unchecked": "A wp_ajax_nopriv_ action with no nonce check and no capability or login check in its "
                             "handler: anyone who knows the action name can call it, signed in or not.",
    "ajax_without_nonce_or_capability": "A wp_ajax_ action whose handler checks neither a nonce nor a capability. "
                                        "Any logged-in user, at any role, can call it, and another site can make "
                                        "their browser call it.",
    "admin_post_without_nonce": "An admin-post handler with no nonce check: another site can make a logged-in "
                                "user's browser submit this form.",
    "handler_nonce_only": "Checks a nonce but no capability: it confirms the request came from one of our forms, "
                          "not that this user is allowed to do it. A subscriber can post a valid nonce.",
    "handler_capability_only": "Checks a capability but no nonce: it confirms the user is allowed, not that they "
                               "meant to. Another site can make their browser send the request.",
}


def run_scanner(ctx, php):
    proc = subprocess.run(["php", "-d", "error_reporting=0", "-d", "memory_limit=1G", str(SCANNER), str(ctx.src), *php],
                          cwd=ctx.src, capture_output=True)
    try:
        return json.loads(proc.stdout.decode("utf-8", "replace"))
    except json.JSONDecodeError as exc:
        raise RuntimeError((proc.stderr.decode("utf-8", "replace").strip() or "wpauth scanner wrote no JSON")[:300]) from exc


def hook_label(h):
    return f"{h['hook']} → {h['callback']}"


def classify_hook(h):
    """(kind, severity) for one hook, or None when nothing is wrong or nothing could be read."""
    checks = h.get("checks")
    if checks is None:
        return None
    nonce = checks["nonce"]
    authz = checks["capability"] or checks["logged_in"]
    if h["nopriv"]:
        # Meant to be reachable without logging in, so a capability check is not expected;
        # with neither a nonce nor any check at all it is simply open.
        return ("ajax_nopriv_unchecked", "high") if not nonce and not authz else None
    if h["family"] == "admin_post":
        if not nonce:
            return ("admin_post_without_nonce", "medium")
        return ("handler_nonce_only", "low") if not authz else None
    if not nonce and not authz:
        return ("ajax_without_nonce_or_capability", "medium")
    if nonce and not checks["capability"]:
        return ("handler_nonce_only", "low")
    if checks["capability"] and not nonce:
        return ("handler_capability_only", "low")
    return None


def classify_route(r):
    """(kind, severity) for one REST route, or None."""
    if not r["args_resolved"]:
        return None
    perm = r["permission_callback"]
    if perm is None:
        return ("rest_route_no_permission_callback", "high")
    if perm in PUBLIC_CALLBACKS:
        return ("rest_route_public", "high")
    return None


READ_METHODS = {"GET", "HEAD", "READABLE"}
# The findings whose claim is "anyone can read or change data": whether the handler writes decides it.
OPEN_KINDS = {"rest_route_public", "rest_route_no_permission_callback", "ajax_nopriv_unchecked"}


def open_claim(methods, writes, route):
    """Whether "anyone can change data" holds: confirmed when the callback writes, weakened when a
    read-only route or handler makes no write this scanner can see, unchecked when it can't tell."""
    if writes is None:
        return {"state": "unchecked", "note": "the callback could not be followed to a body"}
    if writes:
        return {"state": "confirmed", "note": "writes: " + ", ".join(writes[:4])}
    # 'GET', ['GET', 'HEAD'], WP_REST_Server::READABLE: the method names, without a class prefix.
    words = set(re.findall(r"[A-Z]+", re.sub(r"[\w\\]+::", "", methods or "GET").upper()))
    if route and not words <= READ_METHODS:
        return {"state": "unchecked", "note": f"accepts {methods}, though no write was found one helper deep"}
    return {"state": "weakened", "note": ("GET only; " if route else "") + "no write in the callback or one helper deep"}


def run_wpauth(ctx):
    php = [ctx.rel(f) for f in ctx.prod_files if f.suffix == ".php"]
    if not php:
        return {"status": "skipped", "reason": "no PHP files"}
    scan = run_scanner(ctx, php)
    hooks, routes = scan["hooks"], scan["rest"]
    if not hooks and not routes:
        return {"status": "skipped",
                "reason": "no WordPress entry points (no wp_ajax_/admin_post_ actions, no register_rest_route)"}

    findings = []
    for h in hooks:
        what = classify_hook(h)
        if what:
            kind, sev = what
            findings.append({"kind": kind, "severity": sev, "file": h["file"], "line": h["line"],
                             "entry": hook_label(h), "why": WHY[kind],
                             **({"claim": open_claim(None, h.get("writes"), False)} if kind in OPEN_KINDS else {})})
    for r in routes:
        what = classify_route(r)
        if what:
            kind, sev = what
            findings.append({"kind": kind, "severity": sev, "file": r["file"], "line": r["line"],
                             "entry": f"{r['methods'] or 'any'} {r['namespace']}{r['route']}", "why": WHY[kind],
                             **({"claim": open_claim(r["methods"], r.get("writes"), True)} if kind in OPEN_KINDS else {})})
        if r["configs"] > 1:
            findings.append({"kind": "rest_route_multi_config", "severity": "low", "file": r["file"], "line": r["line"],
                             "entry": f"{r['namespace']}{r['route']} ({r['configs']} configurations)",
                             "why": WHY["rest_route_multi_config"]})

    findings.sort(key=lambda x: (SEVERITY[x["severity"]], x["kind"], x["file"], x.get("line") or 0))
    texts = {}
    for x in findings:
        if x["file"] not in texts:
            try:
                texts[x["file"]] = (ctx.src / x["file"]).read_text(errors="replace")
            except OSError:
                texts[x["file"]] = ""
        x["reason"] = reason_near(texts[x["file"]], x["line"]) if x.get("line") else ""
    sev = Counter(x["severity"] for x in findings)
    unresolved = [h for h in hooks if h.get("checks") is None]
    via_helper = [h for h in hooks if h.get("via")]
    unreadable = [r for r in routes if not r["args_resolved"]]
    nopriv = [h for h in hooks if h["nopriv"]]

    return {
        "tool": "a PHP tokenizer (lib/wpauth_scan.php) over wp_ajax_/admin_post_ actions and register_rest_route calls",
        "entry_points": len(hooks) + len(routes),
        "ajax_actions": sum(1 for h in hooks if h["family"] == "wp_ajax"),
        "ajax_nopriv_actions": len(nopriv),
        "admin_post_actions": sum(1 for h in hooks if h["family"] == "admin_post"),
        "rest_routes": len(routes),
        "rest_routes_public": sum(1 for r in routes if (r["permission_callback"] or "") in PUBLIC_CALLBACKS),
        "rest_routes_without_callback": sum(1 for r in routes if r["args_resolved"] and r["permission_callback"] is None),
        "handlers_unresolved": len(unresolved),
        "handlers_checked_via_helper": len(via_helper),
        "rest_routes_unreadable": len(unreadable),
        "entries": [{"entry": hook_label(h), "kind": h["hook"], "checks": h.get("checks"),
                     "via": h.get("via"), "file": h["file"], "line": h["line"]} for h in hooks[:ENTRY_ROWS]]
                   + [{"entry": f"{r['methods'] or 'any'} {r['namespace']}{r['route']}", "kind": "rest_route",
                       "checks": {"permission_callback": r["permission_callback"]},
                       "file": r["file"], "line": r["line"]} for r in routes[:ENTRY_ROWS]],
        "by_severity": {k: sev.get(k, 0) for k in SEVERITY},
        "by_kind": dict(Counter(x["kind"] for x in findings)),
        "detail": tag(findings[:DETAIL_ROWS]),
        "scan_errors": len(scan["errors"]),
        "note": ("A nonce check and a capability check answer different questions, so a handler with only one of "
                 "them is reported at low severity. A check in a helper the handler calls counts, one function "
                 "deep, and the entry says which helper; whether that helper runs before the work, or on every "
                 "path, isn't followed, and a helper that delegates the check further still reads as unchecked. "
                 "Protection added by another plugin or by the web server isn't visible either, so each finding "
                 f"is a lead to confirm. {len(via_helper)} handler{'s' if len(via_helper) != 1 else ''} "
                 f"{'were' if len(via_helper) != 1 else 'was'} satisfied by a helper. {len(unresolved)} handler"
                 f"{'s' if len(unresolved) != 1 else ''} could not be resolved to a body and {len(unreadable)} REST "
                 f"route{'s' if len(unreadable) != 1 else ''} had arguments this step could not read; "
                 "neither is counted as a finding, so a low count is not the same as a clean result."),
    }
