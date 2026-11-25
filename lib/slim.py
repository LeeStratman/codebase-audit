"""The slim step: checks that only mean something in a Slim 4 app.

Runs when the target depends on slim/slim or creates a Slim app. Two sources:

- config/slim-rules.yml (semgrep, run by audit.py): error details shown to
  visitors, CORS that trusts the request's Origin, superglobals, exit/die and
  session_start() inside handlers, and html_entity_decode() over JSON;
- lib/slim_scan.php (PHP tokenizer): each app's bootstrap, its app-level
  middleware in the order Slim adds it (following requires across files), every
  route with the middleware on it and its groups, and JSON written to a response
  body without a Content-Type.

From those it reports which routes no login protects. A route counts as
protected when middleware named like an auth check sits on it, its group or the
app (the target's `slim.auth_middleware` list replaces the name heuristic), when
the bootstrap runs login code (SAML, auth, login, SSO, JWT) before the app, or,
at low severity, when its controller method turns the request away itself
(a 401/403, "invalid session"). It's read
from code, so a login enforced by the web server isn't seen: each finding is a
lead to check, not proof.
"""

from __future__ import annotations

import json
import re
import subprocess
from collections import Counter
from pathlib import Path

from concerns import tag

SCANNER = Path(__file__).resolve().parent / "slim_scan.php"
RULES = Path(__file__).resolve().parent.parent / "config" / "slim-rules.yml"

AUTH_NAME_RE = re.compile(
    r"auth|login|jwt|sso|saml|oauth|guard|permission|acl|role|protect|firewall"
    r"|(validate|require|check|verify|ensure)\w*session|session\w*(check|guard|valid|required)", re.I)
# Paths that are public by design: webhooks, the login flow itself, health checks.
PUBLIC_PATH_RE = re.compile(r"webhook|login|logout|sso|saml|acs|callback|health|ping|status", re.I)
# A handler that refuses the request itself: an inline login check instead of middleware.
INLINE_AUTH_RE = re.compile(r"withStatus\(\s*40[13]\b|unauthori[sz]ed|invalid[\s_-]+session|not\s+logged\s+in|forbidden", re.I)
UNSAFE = {"POST", "PUT", "PATCH", "DELETE", "ANY"}
FAT_CLOSURE_LINES = 15
SEVERITY = {"high": 0, "medium": 1, "low": 2}
DETAIL_ROWS = 80

RULE_KINDS = {
    "error-details-shown": ("error_details_shown", "high"),
    "cors-origin-from-variable": ("cors_origin_reflected", "high"),
    "cors-any-origin": ("cors_any_origin", "low"),
    "superglobal-in-handler": ("superglobal_in_handler", "medium"),
    "exit-in-handler": ("exit_in_handler", "medium"),
    "session-start-in-handler": ("session_start_in_handler", "low"),
    "json-entities-decoded": ("json_entities_decoded", "medium"),
}
WHY = {
    "error_details_shown": "Error details (exception, stack trace, file paths) go to the visitor. Read the flag from the environment; false in production.",
    "cors_origin_reflected": "Access-Control-Allow-Origin is copied from a variable (Slim's skeleton echoes the request's Origin, with credentials): any site can make signed-in requests.",
    "cors_any_origin": "Any website can read these responses: fine for public data, wrong behind a login.",
    "superglobal_in_handler": "Reads $_GET/$_POST/$_COOKIE/$_FILES inside a handler, bypassing the PSR-7 request that middleware and validation see.",
    "exit_in_handler": "exit/die inside a handler skips the rest of the middleware, the error handler and the response emitter.",
    "session_start_in_handler": "Starts the session inside a handler; start it once in a middleware.",
    "json_entities_decoded": "html_entity_decode(json_encode(...)) puts raw <, > and & back into the output; served as text/html it can run as script.",
}


def uses_slim(ctx):
    for f in ctx.src.rglob("composer.json"):
        if "vendor" in f.parts or "node_modules" in f.parts:
            continue
        try:
            req = json.loads(f.read_text(errors="replace")).get("require", {})
        except (OSError, ValueError, AttributeError):
            continue
        if "slim/slim" in req:
            return True
    return False


def run_scanner(ctx, php):
    proc = subprocess.run(["php", "-d", "error_reporting=0", "-d", "memory_limit=1G", str(SCANNER), str(ctx.src), *php],
                          cwd=ctx.src, capture_output=True)
    try:
        return json.loads(proc.stdout.decode("utf-8", "replace"))
    except json.JSONDecodeError as exc:
        raise RuntimeError((proc.stderr.decode("utf-8", "replace").strip() or "slim scanner wrote no JSON")[:300]) from exc


def is_auth(name, configured):
    if configured:
        return any(name == c or name.split(":")[0] == c for c in configured)
    return bool(AUTH_NAME_RE.search(name))


def handler_refuses(ctx, handler, cache):
    """Whether the controller method a route points at turns a request away itself (401/403, "invalid session")."""
    cls, _, method = handler.partition(":")
    if not re.fullmatch(r"\w+", cls):
        return False
    method = method or "__invoke"
    if cls not in cache:
        cache[cls] = None
        pat = re.compile(rf"\bclass\s+{cls}\b")
        for f in ctx.prod_files:
            if f.suffix == ".php":
                try:
                    text = f.read_text(errors="replace")
                except OSError:
                    continue
                if pat.search(text):
                    cache[cls] = text
                    break
    text = cache[cls]
    if not text:
        return False
    m = re.search(rf"function\s+{re.escape(method)}\s*\(", text)
    if not m:
        return False
    nxt = re.search(r"\n\s*(public|private|protected)?\s*(static\s+)?function\s", text[m.end():])
    body = text[m.end(): m.end() + nxt.start()] if nxt else text[m.end():]
    return bool(INLINE_AUTH_RE.search(body))


def route_auth(route, app, configured, app_auth):
    for name in route["route_middleware"]:
        if is_auth(name, configured):
            return f"route: {name}"
    for name in route["group_middleware"]:
        if is_auth(name, configured):
            return f"group: {name}"
    if app_auth:
        return f"app: {app_auth}"
    if app.get("gate"):
        return f"bootstrap: {app['gate']['name']}"
    return None


def run_slim(ctx, semgrep_data):
    php = [ctx.rel(f) for f in ctx.prod_files if f.suffix == ".php"]
    if not php:
        return {"status": "skipped", "reason": "no PHP files"}
    scan = run_scanner(ctx, php)
    if not scan["apps"] and not uses_slim(ctx):
        return {"status": "skipped", "reason": "not a Slim app (no slim/slim in composer.json, no AppFactory::create)"}
    configured = (ctx.cfg.get("slim") or {}).get("auth_middleware") or []
    public_re = re.compile((ctx.cfg.get("slim") or {}).get("public_paths") or PUBLIC_PATH_RE.pattern, re.I)
    findings = []

    rule = lambda r: r["check_id"].rsplit(".", 1)[-1]  # noqa: E731
    sg_results = semgrep_data.get("results", []) if semgrep_data else []
    for r in sg_results:
        kind, sev = RULE_KINDS.get(rule(r), (rule(r), "low"))
        findings.append({"kind": kind, "severity": sev, "file": r["path"], "line": r["start"]["line"], "why": WHY.get(kind, "")})

    apps, routes_out, cache = [], [], {}
    for app in scan["apps"]:
        mw = app["middleware"]
        app_auth = next((n for m in mw if m["kind"] == "custom" for n in m["names"] if is_auth(n, configured)), None)
        err = [i for i, m in enumerate(mw) if m["kind"] == "error"]
        if not err:
            findings.append({"kind": "no_error_middleware", "severity": "medium", "file": app["bootstrap"], "line": app["line"],
                             "why": "No addErrorMiddleware(): exceptions fall through to PHP's own handling (a blank page or a raw error)."})
        else:
            for m in mw[err[-1] + 1:]:
                if m["kind"] != "error":
                    findings.append({"kind": "middleware_after_error", "severity": "medium", "file": m["file"], "line": m["line"],
                                     "why": f"{', '.join(m['names'])} is added after the error middleware, so Slim runs it outside it: "
                                            "exceptions it throws skip the error handler. Add the error middleware last."})
        rows = []
        for r in app["routes"]:
            auth = route_auth(r, app, configured, app_auth)
            if not auth and re.fullmatch(r"\w+(:\w+)?", r["handler"] or "") and handler_refuses(ctx, r["handler"], cache):
                auth = "handler: refuses the request itself"
            rows.append({**r, "auth": auth, "app": app["bootstrap"]})
            if r["closure_lines"] and r["closure_lines"] > FAT_CLOSURE_LINES:
                findings.append({"kind": "fat_route_closure", "severity": "low", "file": r["file"], "line": r["line"],
                                 "why": f"{r['closure_lines']}-line closure in the routes file for {' '.join(r['methods'])} {r['path']}: move it to a controller."})
        unprotected = [x for x in rows if not x["auth"] and not public_re.search(x["path"])]
        any_auth = any(x["auth"] for x in rows)
        if rows and not any_auth:
            findings.append({"kind": "app_without_auth", "severity": "high", "file": app["bootstrap"], "line": app["line"],
                             "why": (f"None of its {len(rows)} routes has" if len(rows) > 1 else "Its one route has no")
                                    + (" auth middleware, and the bootstrap runs no login code. If the server doesn't require "
                                       f"a login for this path, anyone can call {'them' if len(rows) > 1 else 'it'}.")})
        else:
            for x in unprotected:
                unsafe = bool(set(x["methods"]) & UNSAFE)
                findings.append({"kind": "route_without_auth", "severity": "medium" if unsafe else "low", "file": x["file"], "line": x["line"],
                                 "why": f"{' '.join(x['methods'])} {x['path']} has no auth middleware while other routes in the app do."})
        for x in rows:
            if x["auth"] and x["auth"].startswith("handler:"):
                findings.append({"kind": "inline_auth_only", "severity": "low", "file": x["file"], "line": x["line"],
                                 "why": f"{' '.join(x['methods'])} {x['path']} relies on a check inside {x['handler']}, not middleware: easy to leave out of the next route."})
        routes_out.extend(rows)
        apps.append({"bootstrap": app["bootstrap"], "line": app["line"], "gate": app["gate"],
                     "middleware": [{"kind": m["kind"], "names": m["names"], "file": m["file"], "line": m["line"],
                                     **({"args": m["args"]} if m.get("args") else {})} for m in mw],
                     "routes": len(rows), "routes_protected": sum(1 for x in rows if x["auth"]),
                     "auth": app_auth or (app["gate"] or {}).get("name")})

    writes = scan["json_writes"]
    bare = [w for w in writes if not w["content_type"]]
    for w in bare:
        findings.append({"kind": "json_without_content_type", "severity": "low", "file": w["file"], "line": w["line"],
                         "why": f"JSON written in {w['function'] or 'top-level code'} with no Content-Type set there: it goes out as text/html unless something later adds it."})

    findings.sort(key=lambda x: (SEVERITY[x["severity"]], x["kind"], x["file"], x.get("line") or 0))
    sev = Counter(x["severity"] for x in findings)
    return {
        "tool": "semgrep with config/slim-rules.yml, and a PHP tokenizer (lib/slim_scan.php) for apps, middleware order and routes",
        "apps": apps,
        "routes_total": len(routes_out),
        "routes_unprotected": sum(1 for x in routes_out if not x["auth"]),
        "routes_unprotected_unsafe": sum(1 for x in routes_out if not x["auth"] and set(x["methods"]) & UNSAFE),
        "routes": [{k: x[k] for k in ("app", "methods", "path", "handler", "auth", "file", "line")} for x in routes_out[:200]],
        "unreached_routes": len(scan["unreached_routes"]),
        "json_writes": len(writes),
        "json_writes_without_content_type": len(bare),
        "auth_names": configured or "heuristic",
        "by_severity": {k: sev.get(k, 0) for k in SEVERITY},
        "by_kind": dict(Counter(x["kind"] for x in findings)),
        "detail": tag(findings[:DETAIL_ROWS]),
        "scan_errors": len(scan["errors"]) + len(semgrep_data.get("errors", []) if semgrep_data else []),
        "note": ("A route counts as protected when auth-named middleware sits on it, its group or the app, or the bootstrap "
                 "runs login code before the app. Login enforced by the web server (Apache, a proxy) isn't visible here, so "
                 "check high findings against the server. Set slim.auth_middleware in targets.json to name the auth "
                 "middleware exactly, and slim.public_paths (a regex) for routes meant to be public."),
    }
