"""Running Claude Code headlessly (`claude -p`) for the audit steps that ask it for a review.

Shared by the narrative and MMI review steps: `ask_claude` runs `claude -p`
read-only in the export with a JSON schema and keeps its full output in raw/,
`parse_stream` reads that stream-json output, `lattice_version` finds the
installed Lattice plugin, and `clean_text` strips code from the prose Claude
returns, since that prose is committed and the source is not.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

# Any code that slips into prose: fenced blocks, and long inline spans.
FENCE_RE = re.compile(r"```.*?```", re.S)
LONG_INLINE_RE = re.compile(r"`[^`\n]{60,}`")


def lattice_version(skill="review"):
    """Version of a Lattice plugin Claude Code loads that has `skill`, or None: one installed from a
    marketplace (plugins/cache/<marketplace>/lattice/<version>/) or one synced from claude.ai
    (plugins/synced/<account>/<id>/, named by its manifest)."""
    plugins = Path.home() / ".claude" / "plugins"
    return _installed_version(plugins / "cache", skill) or _synced_version(plugins / "synced", skill)


def _installed_version(cache, skill):
    found = sorted(cache.glob(f"*/lattice/*/skills/{skill}/SKILL.md"), key=lambda p: p.stat().st_mtime)
    return found[-1].parents[2].name.split("-")[0] if found else None


def _synced_version(synced, skill):
    for skill_file in synced.glob(f"*/*/skills/{skill}/SKILL.md"):
        manifest = _manifest(skill_file.parents[2])
        if manifest.get("name") == "lattice":
            return manifest.get("version") or "synced"
    return None


def _manifest(root):
    """A plugin's manifest (.claude-plugin/plugin.json, else plugin.json), or {}."""
    for name in (".claude-plugin/plugin.json", "plugin.json"):
        try:
            return json.loads((root / name).read_text())
        except (OSError, ValueError):
            continue
    return {}


def clean_text(text):
    text = FENCE_RE.sub("[code removed]", text or "")
    return LONG_INLINE_RE.sub("[code removed]", text).strip()


def parse_stream(out):
    """(result envelope, skills Claude loaded) from claude -p stream-json output."""
    envelope, skills = None, []
    for line in out.splitlines():
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        if msg.get("type") == "result":
            envelope = msg
        for block in (msg.get("message") or {}).get("content") or []:
            if isinstance(block, dict) and block.get("type") == "tool_use" and block.get("name") == "Skill":
                skills.append((block.get("input") or {}).get("skill"))
    return envelope, list(dict.fromkeys(s for s in skills if s))


def ask_claude(ctx, prompt, schema, settings, raw_name, tools):
    """Run `claude -p` read-only in the export and return {envelope, raw, skills}, or a step error dict.

    stream-json: the last line is the result; the others show which skills ran.
    The full output goes to raw/<raw_name> (gitignored).
    """
    claude = shutil.which("claude")
    cmd = [claude, "-p", prompt, "--output-format", "stream-json", "--verbose", "--json-schema", json.dumps(schema),
           "--tools", tools, "--allowedTools", tools, "--permission-mode", "dontAsk",
           "--no-session-persistence", "--max-budget-usd", str(settings["budget_usd"])]
    if settings.get("model"):
        cmd += ["--model", settings["model"]]
    try:
        proc = subprocess.run(cmd, cwd=ctx.src, capture_output=True, timeout=settings["timeout_s"])
    except subprocess.TimeoutExpired:
        return {"status": "error", "reason": f"claude -p took longer than {settings['timeout_s']}s"}
    out = proc.stdout.decode("utf-8", "replace")
    (ctx.raw / raw_name).write_text(out)
    envelope, skills = parse_stream(out)
    if envelope is None:
        err = proc.stderr.decode("utf-8", "replace").strip()
        return {"status": "error", "reason": f"claude -p exit {proc.returncode}: {(err or out)[:300]}"}
    if envelope.get("is_error"):
        return {"status": "error", "reason": f"claude -p: {envelope.get('subtype')}: {str(envelope.get('result'))[:300]}"}
    raw = envelope.get("structured_output")
    if raw is None:
        try:
            raw = json.loads(envelope.get("result") or "")
        except json.JSONDecodeError:
            return {"status": "error", "reason": "claude -p returned no structured output"}
    return {"envelope": envelope, "raw": raw, "skills": skills}
