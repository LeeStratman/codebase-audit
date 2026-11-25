"""SQLite store for the contributor pipeline (data/contributors.db)."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
DATA = ROOT / "data"
DB_PATH = DATA / "contributors.db"


def _merge(base: dict, over: dict) -> dict:
    out = dict(base)
    for k, v in over.items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


# Generic settings, with this machine's own (Jira projects, client) from the git-ignored local file on top.
CONFIG = json.loads((ROOT / "config" / "contributors.json").read_text())
_LOCAL = ROOT / "config" / "contributors.local.json"
if _LOCAL.exists():
    CONFIG = _merge(CONFIG, json.loads(_LOCAL.read_text()))

SCHEMA = """
CREATE TABLE IF NOT EXISTS commits (
  target TEXT, sha TEXT, author TEXT, email TEXT, date TEXT, merge INTEGER,
  subject TEXT, files INTEGER, added INTEGER, deleted INTEGER, bulk INTEGER,
  PRIMARY KEY (target, sha));
CREATE TABLE IF NOT EXISTS commit_files (target TEXT, sha TEXT, path TEXT, added INTEGER, deleted INTEGER);
CREATE TABLE IF NOT EXISTS coauthors (target TEXT, sha TEXT, name TEXT);
-- A merged feature branch, from its merge commit(s). One row per branch per target.
CREATE TABLE IF NOT EXISTS branches (
  target TEXT, branch TEXT, pr INTEGER, merge_sha TEXT, date TEXT, author TEXT, commits INTEGER,
  PRIMARY KEY (target, branch));
CREATE TABLE IF NOT EXISTS branch_commits (target TEXT, branch TEXT, sha TEXT);
CREATE TABLE IF NOT EXISTS commit_issues (target TEXT, sha TEXT, issue_key TEXT, source TEXT);
CREATE TABLE IF NOT EXISTS issues (
  key TEXT PRIMARY KEY, project TEXT, type TEXT, summary TEXT, status TEXT, status_category TEXT,
  priority TEXT, labels TEXT, created TEXT, resolved TEXT, updated TEXT,
  assignee TEXT, assignee_email TEXT, reporter TEXT, reporter_email TEXT,
  story_points REAL, parent TEXT, description_words INTEGER, has_acceptance_criteria INTEGER);
CREATE TABLE IF NOT EXISTS sync (name TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS bug_class (key TEXT PRIMARY KEY, class TEXT, reason TEXT, counted INTEGER);
CREATE TABLE IF NOT EXISTS szz (bug_key TEXT, target TEXT, fix_sha TEXT, intro_sha TEXT, path TEXT, lines INTEGER);
CREATE TABLE IF NOT EXISTS fix_suggestions (bug_key TEXT, target TEXT, sha TEXT, score REAL);
CREATE TABLE IF NOT EXISTS authorship (target TEXT, path TEXT, author TEXT, lines INTEGER);
CREATE TABLE IF NOT EXISTS quality_current (target TEXT, tool TEXT, rule TEXT, tier TEXT, path TEXT, line INTEGER, author TEXT, share REAL, points REAL);
CREATE TABLE IF NOT EXISTS quality_changes (target TEXT, change_id TEXT, author TEXT, date TEXT, label TEXT, files INTEGER, lines INTEGER, status TEXT, PRIMARY KEY (target, change_id));
CREATE TABLE IF NOT EXISTS releases (target TEXT, day TEXT, ref TEXT, points INTEGER, commits INTEGER, keys TEXT, branches TEXT);
CREATE TABLE IF NOT EXISTS release_commits (target TEXT, day TEXT, sha TEXT);
CREATE INDEX IF NOT EXISTS ix_rc ON release_commits (target, sha);
CREATE TABLE IF NOT EXISTS rework (target TEXT, sha TEXT, intro_sha TEXT, lines INTEGER);
CREATE TABLE IF NOT EXISTS rework_done (target TEXT, sha TEXT, PRIMARY KEY (target, sha));
CREATE TABLE IF NOT EXISTS quality_deleted (target TEXT, change_id TEXT, path TEXT, PRIMARY KEY (target, change_id, path));
CREATE TABLE IF NOT EXISTS grade_counts (target TEXT, author TEXT, measure TEXT, n REAL);
CREATE TABLE IF NOT EXISTS quality_delta (target TEXT, change_id TEXT, tool TEXT, rule TEXT, tier TEXT, path TEXT, before INTEGER, after INTEGER);
CREATE INDEX IF NOT EXISTS ix_ci_key ON commit_issues (issue_key);
CREATE INDEX IF NOT EXISTS ix_cf ON commit_files (target, sha);
CREATE INDEX IF NOT EXISTS ix_bc ON branch_commits (target, sha);
"""


def connect() -> sqlite3.Connection:
    DATA.mkdir(exist_ok=True)
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    return con


def get_sync(con, name, default=None):
    row = con.execute("SELECT value FROM sync WHERE name = ?", (name,)).fetchone()
    return row["value"] if row else default


def set_sync(con, name, value):
    con.execute("INSERT OR REPLACE INTO sync (name, value) VALUES (?, ?)", (name, value))
