"""Read Jira issues into the store through a local Jira client (GET requests only).

config/contributors.local.json names the projects and the client (jira.client_lib).

Only derived facts about descriptions are kept (word count, whether there are
acceptance criteria), not the description text.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import time

from contrib.db import CONFIG, get_sync, set_sync

TOOLS_LIB = os.path.expanduser(CONFIG["jira"].get("client_lib") or "")
FIELDS = ["issuetype", "summary", "status", "priority", "labels", "created", "resolutiondate", "updated",
          "assignee", "reporter", "parent", "description", *filter(None, [CONFIG["jira"].get("story_points_field")])]
AC_RE = re.compile(r"acceptance criteria|\bgiven\b.{0,200}\bwhen\b.{0,200}\bthen\b|\bAC\s*:", re.I | re.S)


def adf_text(node) -> str:
    """Plain text of an Atlassian Document Format tree (or a plain string)."""
    if node is None:
        return ""
    if isinstance(node, str):
        return node
    parts = []
    if isinstance(node, dict):
        if node.get("type") == "text":
            parts.append(node.get("text", ""))
        for child in node.get("content", []) or []:
            parts.append(adf_text(child))
        if node.get("type") in ("paragraph", "heading", "listItem", "taskItem"):
            parts.append("\n")
    elif isinstance(node, list):
        parts.extend(adf_text(n) for n in node)
    return " ".join(p for p in parts if p)


def has_task_list(node) -> bool:
    if isinstance(node, dict):
        return node.get("type") == "taskList" or any(has_task_list(c) for c in node.get("content", []) or [])
    return isinstance(node, list) and any(has_task_list(c) for c in node)


def person(user):
    if not user:
        return None, None
    return user.get("displayName"), (user.get("emailAddress") or "").lower() or None


def extract(con, full: bool = False, log=print) -> int:
    if not CONFIG["jira"]["projects"] or not TOOLS_LIB:
        log("  Jira not configured (jira.projects and jira.client_lib in config/contributors.local.json): skipped")
        return 0
    sys.path.insert(0, TOOLS_LIB)
    import atlassian_common as ac  # noqa: E402  (the user's own Jira library)

    api = ac.make_api(ac.load_credentials())
    projects = ", ".join(CONFIG["jira"]["projects"])
    since = None if full else get_sync(con, "jira_updated_since")
    jql = f"project in ({projects})"
    if since:
        jql += f' AND updated >= "{since}"'
    started = dt.datetime.now() - dt.timedelta(hours=1)
    log(f"  Jira: {jql}")
    total, token = 0, None
    while True:
        params = {"jql": jql + " ORDER BY updated ASC", "fields": ",".join(FIELDS), "maxResults": PAGE_SIZE}
        if token:
            params["nextPageToken"] = token
        page = fetch_page(api, params)
        issues = page.get("issues", [])
        store(con, issues)
        total += len(issues)
        # Checkpoint: results are oldest-updated first, so a rerun resumes here.
        if issues:
            last = issues[-1]["fields"].get("updated") or ""
            set_sync(con, "jira_updated_since", last[:16].replace("T", " "))
        con.commit()
        if total and total % 2000 < PAGE_SIZE:
            log(f"    {total} issues")
        token = page.get("nextPageToken")
        if not token or page.get("isLast"):
            break
    set_sync(con, "jira_updated_since", started.strftime("%Y-%m-%d %H:%M"))
    return total


PAGE_SIZE = 50


def fetch_page(api, params, attempts=4):
    for attempt in range(attempts):
        try:
            return api("/rest/api/3/search/jql", **params)
        except (TimeoutError, OSError):
            if attempt == attempts - 1:
                raise
            time.sleep(5 * (attempt + 1))


def store(con, issues):
    sp_field = CONFIG["jira"].get("story_points_field")
    for issue in issues:
        f = issue["fields"]
        desc = f.get("description")
        text = adf_text(desc)
        assignee, assignee_email = person(f.get("assignee"))
        reporter, reporter_email = person(f.get("reporter"))
        con.execute("INSERT OR REPLACE INTO issues VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
            issue["key"], issue["key"].split("-")[0], f["issuetype"]["name"], f.get("summary") or "",
            f["status"]["name"], f["status"]["statusCategory"]["key"], (f.get("priority") or {}).get("name"),
            json.dumps(f.get("labels") or []), (f.get("created") or "")[:10], (f.get("resolutiondate") or "")[:10] or None,
            (f.get("updated") or "")[:10], assignee, assignee_email, reporter, reporter_email,
            f.get(sp_field), (f.get("parent") or {}).get("key"),
            len(text.split()), int(bool(AC_RE.search(text)) or has_task_list(desc)),
        ))
