"""Deviant behaviour: code that breaks a convention the rest of the code keeps.

Rules in config/bugrisk-rules come in pairs: <name>.site (every instance) and
<name>.ok (instances that follow the convention), grouped by a key such as the
function called. If 23 of 26 places that call wp_remote_get() check its result,
the 3 that don't are probably bugs; a function nobody checks is no convention
and gives no leads. Groups pool every target, so a convention one repo uses
only twice still counts. AJAX handlers are joined in Python: each wp_ajax_
hook's callback is found and checked for a nonce verification in its body.

Read-only: semgrep runs on the production export with local rules only.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict

from audit import CA_BUNDLE, VENV_BIN
from contrib.db import ROOT
from risk.common import CFG, Target, lead, run

C = CFG["conventions"]
RULES = ROOT / "config" / "bugrisk-rules"
RULES_HASH = hashlib.sha1(b"".join(p.read_bytes() for p in sorted(RULES.glob("*.yml")))).hexdigest()[:10]
SIMPLE_RE = re.compile(r"^[A-Za-z_\\][A-Za-z0-9_\\]*$")
IGNORE_RE = re.compile(C.get("phpcall_ignore", "^$"), re.I)
WRITE_METHODS_RE = re.compile(r"POST|PUT|PATCH|DELETE|EDITABLE|CREATABLE|DELETABLE|ALLMETHODS", re.I)

TITLES = {
    "phpcall": "Result of {key}() used without a check",
    "rest": "REST route without a permission check",
    "ajax": "AJAX handler {key} doesn't verify a nonce",
    "jsonparse": "JSON.parse outside try/catch",
    "fetch": "fetch() response used without checking its status",
    "promise": "Promise chain with no rejection handler",
}
CONVENTION = {
    "phpcall": "the result is checked (falsy, empty, isset, is_*, comparison, instanceof, ternary, ??, ?:) or returned before use",
    "rest": "a permission_callback other than __return_true",
    "ajax": "check_ajax_referer, wp_verify_nonce or check_admin_referer in the handler",
    "jsonparse": "called inside try/catch",
    "fetch": "res.ok or res.status checked, or inside try/catch",
    "promise": "the chain ends in .catch() or passes a rejection handler",
}


def scan(t: Target) -> list[dict]:
    """Raw rule matches in the production export's code files."""
    ctx = t.ctx()
    prod = set(t.prod_code())
    if not prod:
        return []
    env = {"REQUESTS_CA_BUNDLE": str(CA_BUNDLE), "SSL_CERT_FILE": str(CA_BUNDLE)} if CA_BUNDLE.exists() else {}
    args = [VENV_BIN / "semgrep", "scan", "--metrics=off", "--json", "--quiet", "--disable-version-check",
            "--no-git-ignore", "--config", RULES, "--timeout", "20"]
    for d in sorted(ctx.prod_exclude):
        args += ["--exclude", d]
    args += [p for p in t.cfg["paths"] if (ctx.src / p).exists()]
    out = run(args, cwd=ctx.src, env=env)
    try:
        results = json.loads(out).get("results", [])
    except ValueError:
        return []
    found = []
    for r in results:
        path = r["path"]
        if path not in prod:
            continue
        found.append({"rule": r["check_id"].split(".")[-2] + "." + r["check_id"].split(".")[-1],
                      "path": path, "line": r["start"]["line"], "end": r["end"]["line"],
                      "msg": r["extra"]["message"]})
    return found


def call_key(msgs: set[str]) -> str | None:
    """One key per call site; the three phpcall patterns overlap on method calls."""
    for m in msgs:
        if "::" in m and not m.startswith("$"):
            return m.split("::")[0].lstrip("\\") + "::" + m.split("::")[-1]
    if any("->" in m or not SIMPLE_RE.match(m) for m in msgs):
        names = [m for m in msgs if SIMPLE_RE.match(m)]
        return "->" + names[0] if names else None
    name = next(iter(msgs))
    return name.lstrip("\\") if SIMPLE_RE.match(name) else None


def callback_name(cb: str) -> str | None:
    strings = re.findall(r"""['"]([A-Za-z_][A-Za-z0-9_]*)['"]""", cb)
    return strings[-1] if strings else None


def sites_for(t: Target, found: list[dict]):
    """(convention, key, path, line, ok) for one target's matches."""
    by_rule = defaultdict(list)
    for f in found:
        by_rule[f["rule"]].append(f)
    out = []
    # Generic pairs.
    for conv in ("phpcall", "rest", "jsonparse", "fetch", "promise"):
        sites, oks = defaultdict(set), set()
        for f in by_rule.get(f"{conv}.site", []):
            sites[(f["path"], f["line"])].add(f["msg"])
        for f in by_rule.get(f"{conv}.ok", []):
            oks.add((f["path"], f["line"]))
        for (path, line), msgs in sites.items():
            key = call_key(msgs) if conv == "phpcall" else next(iter(msgs))
            if key:
                out.append((conv, key, path, line, (path, line) in oks))
    # AJAX: hook -> handler body -> nonce check inside it.
    defs = defaultdict(list)
    for f in by_rule.get("ajax.def", []):
        defs[f["msg"]].append(f)
    guards = defaultdict(list)
    for f in by_rule.get("ajax.guard", []):
        guards[f["path"]].append(f["line"])
    seen = set()
    for h in by_rule.get("ajax.hook", []):
        name = callback_name(h["msg"])
        cands = defs.get(name or "", [])
        cands = [d for d in cands if d["path"] == h["path"]] or cands
        if len(cands) != 1:
            continue  # unknown or ambiguous handler
        d = cands[0]
        if (d["path"], d["line"]) in seen:
            continue
        seen.add((d["path"], d["line"]))
        ok = any(d["line"] <= g <= d["end"] for g in guards.get(d["path"], []))
        out.append(("ajax", "wp_ajax handler", d["path"], d["line"], ok))
    return out


def line_text(t: Target, path: str, line: int, span: int = 1) -> list[str]:
    try:
        lines = (t.ctx().src / path).read_text(errors="replace").splitlines()
    except OSError:
        return []
    return [l.rstrip() for l in lines[line - 1: line - 1 + span]]


def leads(targets: list[Target], scans: dict[str, list[dict]]) -> tuple[list[dict], dict]:
    groups = defaultdict(list)  # (conv, key) -> [(target, path, line, ok)]
    by_name = {t.name: t for t in targets}
    for t in targets:
        for conv, key, path, line, ok in sites_for(t, scans.get(t.name, [])):
            groups[(conv, key)].append((t.name, path, line, ok))
    out, stats = [], defaultdict(int)
    for (conv, key), sites in groups.items():
        n = len(sites)
        good = sum(1 for s in sites if s[3])
        share = good / n
        method = conv == "phpcall" and key.startswith("->")
        min_sites = C["method_min_sites"] if method else C["min_sites"]
        min_share = C["method_min_share"] if method else C["min_share"]
        if n < min_sites or share < min_share or good == n:
            continue
        if conv == "phpcall" and IGNORE_RE.match(key):
            continue  # can't fail: its result appears in conditions for other reasons
        stats["conventions with deviants"] += 1
        examples = [f"{s[0]}:{s[1]}:{s[2]}" for s in sites if s[3]][:3]
        for target, path, line, ok in sites:
            if ok:
                continue
            t = by_name[target]
            conf = "high" if share >= C["high_share"] and n >= C["high_sites"] else "medium"
            code = line_text(t, path, line, 6 if conv == "rest" else 1)
            if conv == "rest" and not WRITE_METHODS_RE.search(" ".join(code)):
                conf = "low"  # a read-only route may be public on purpose
            out.append(lead(target, f"convention:{conv}", conf, path, line,
                            TITLES[conv].format(key=key), {
                                "convention": CONVENTION[conv],
                                "key": key,
                                "kept": good, "sites": n, "share": round(share, 3),
                                "targets": len({s[0] for s in sites}),
                                "examples_kept": examples,
                                "code": code,
                            }, key=f"{conv}|{key}|{code[0].strip() if code else line}"))
    stats["leads"] = len(out)
    return out, dict(stats)


def run_all(targets: list[Target], cached, log=print) -> tuple[list[dict], dict]:
    scans = {}
    for t in targets:
        scans[t.name] = cached("conventions", t, RULES_HASH, lambda t=t: scan(t))
        log(f"    {t.name}: {len(scans[t.name])} rule matches")
    return leads(targets, scans)
