"""The security concern each webroot and Slim finding kind belongs to.

A finding's `kind` says what was found ("cli_script"); its concern names the class
of vulnerability ("Broken access control"), with the OWASP Top 10 (2025) category
and the closest CWE, so a reader can look it up and rank it against other reports.
Kinds that are about maintainability rather than security have no concern.

`tag()` runs when a step builds its findings and again when a report is read, so
reports written before this module existed get the names too.
"""

from __future__ import annotations

OWASP = {
    "A01": "Broken Access Control", "A02": "Security Misconfiguration", "A03": "Software Supply Chain Failures",
    "A04": "Cryptographic Failures", "A05": "Injection", "A06": "Insecure Design", "A07": "Authentication Failures",
    "A08": "Software or Data Integrity Failures", "A09": "Security Logging and Alerting Failures",
    "A10": "Mishandling of Exceptional Conditions",
}
OWASP_YEAR = "2025"

# kind: (concern name, OWASP category, CWE)
CONCERNS = {
    # webroot
    "cli_script": ("Broken access control", "A01", "CWE-284"),
    "runs_on_load": ("Broken access control", "A01", "CWE-284"),
    "no_direct_access_guard": ("Broken access control", "A01", "CWE-284"),
    "sensitive_file": ("Sensitive file exposure", "A01", "CWE-538"),
    "config_file": ("Information exposure", "A01", "CWE-552"),
    "data_file": ("Information exposure", "A01", "CWE-552"),
    "template_partial": ("Information exposure", "A01", "CWE-200"),
    "vendor_dir": ("Security misconfiguration", "A02", "CWE-552"),
    "manifest": ("Version disclosure", "A02", "CWE-200"),
    "example_config": ("Information exposure", "A02", "CWE-200"),
    # slim
    "app_without_auth": ("Missing authentication", "A01", "CWE-306"),
    "route_without_auth": ("Missing authentication", "A01", "CWE-306"),
    "inline_auth_only": ("Fragile access control", "A01", "CWE-284"),
    "cors_origin_reflected": ("Permissive CORS policy", "A01", "CWE-942"),
    "cors_any_origin": ("Permissive CORS policy", "A01", "CWE-942"),
    "error_details_shown": ("Error details exposed", "A02", "CWE-209"),
    "json_entities_decoded": ("Cross-site scripting", "A05", "CWE-79"),
    "json_without_content_type": ("Cross-site scripting (content sniffing)", "A05", "CWE-79"),
    "superglobal_in_handler": ("Input validation bypass", "A05", "CWE-20"),
    "no_error_middleware": ("Unhandled exceptions", "A10", "CWE-755"),
    "middleware_after_error": ("Unhandled exceptions", "A10", "CWE-755"),
    "exit_in_handler": ("Skipped error handling", "A10", "CWE-705"),
    # session_start_in_handler, fat_route_closure: maintainability, no security concern
    # wpauth
    "rest_route_public": ("Missing authorization", "A01", "CWE-306"),
    "rest_route_no_permission_callback": ("Missing authorization", "A01", "CWE-862"),
    "rest_route_multi_config": ("Unread route configuration", "A01", "CWE-862"),
    "ajax_nopriv_unchecked": ("Missing authentication", "A01", "CWE-306"),
    "ajax_without_nonce_or_capability": ("Missing authorization", "A01", "CWE-862"),
    "admin_post_without_nonce": ("Cross-site request forgery", "A01", "CWE-352"),
    "handler_nonce_only": ("Missing authorization", "A01", "CWE-862"),
    "handler_capability_only": ("Cross-site request forgery", "A01", "CWE-352"),
}


def concern(kind):
    """{name, owasp, owasp_name, cwe} for a finding kind, or None."""
    c = CONCERNS.get(kind)
    if not c:
        return None
    name, cat, cwe = c
    return {"name": name, "owasp": f"{cat}:{OWASP_YEAR}", "owasp_name": OWASP[cat], "cwe": cwe}


def tag(findings):
    """Add `concern` to each finding that has one (in place); returns the list."""
    for f in findings or []:
        c = concern(f.get("kind"))
        if c:
            f["concern"] = c
    return findings


def label(c):
    """One line for a table cell: 'Broken access control (OWASP A01:2025, CWE-284)'."""
    return f"{c['name']} (OWASP {c['owasp']}, {c['cwe']})" if c else "—"


def tag_summary(summary):
    """Tag the webroot, Slim and WordPress-entry-point findings of a whole summary.json (in place)."""
    results = summary.get("results") or {}
    for step in ("webroot", "slim", "wpauth"):
        r = results.get(step)
        if isinstance(r, dict):
            tag(r.get("detail"))
    return summary
