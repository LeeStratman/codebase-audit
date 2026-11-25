"""Plain-language review: the files the other steps flagged, reviewed with Lattice.

The other steps count problems; this one explains them. It ranks production
files by what the audit already measured (complexity, churn, PHPStan errors,
Semgrep findings, duplication), sends the top few to `claude -p` with the
Lattice `review` skill (which always applies `clean-code`, and adds security
and test checks when the files call for them), and keeps findings that point
at real lines in the reviewed files.

summary.json and summary.md are committed, so findings carry file:line
references and prose only: code is stripped from every text field. Claude's
full output goes to raw/, which is gitignored.

Advice, not a measurement: the result varies from run to run and is not graded.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from collections import defaultdict
from pathlib import Path

DEFAULTS = {
    "max_files": 10,
    "max_lines": 6000,      # total lines sent, across all files
    "max_file_lines": 2500,  # a bigger file is left out: too much for one review
    "budget_usd": 3.0,
    "timeout_s": 1200,
    "model": None,           # None: the Claude Code default
}

# Duplication alone mostly flags boilerplate (interfaces, block registration),
# so it counts for less; a likely security finding counts for more.
WEIGHTS = {"complexity": 1.0, "churn": 1.0, "phpstan": 1.0, "semgrep": 1.5, "duplication": 0.5}
MIN_LINES = 40  # shorter files rarely hold anything worth a reviewer's time

SEVERITIES = ["fix_soon", "worth_improving", "minor"]

SCHEMA = {
    "type": "object",
    "required": ["overview", "findings", "strengths"],
    "properties": {
        "overview": {"type": "string"},
        "strengths": {"type": "array", "items": {"type": "string"}},
        "findings": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["severity", "title", "file", "line_start", "line_end",
                             "problem", "why_it_matters", "suggested_fix", "principle"],
                "properties": {
                    "severity": {"type": "string", "enum": SEVERITIES},
                    "title": {"type": "string"},
                    "file": {"type": "string"},
                    "line_start": {"type": "integer"},
                    "line_end": {"type": "integer"},
                    "problem": {"type": "string"},
                    "why_it_matters": {"type": "string"},
                    "suggested_fix": {"type": "string"},
                    "principle": {"type": "string"},
                },
            },
        },
    },
}

PROMPT = """\
You are reviewing part of the codebase `{target}` for a code quality audit.
The audience is managers and developers who were not involved in writing it,
so explain each problem in plain language.

Use the `lattice:review` skill. The delta is the set of files below (a "set
of files" review, not a git diff). Load `clean-code` as always, and the other
atoms (secure-coding, test-quality, architecture) only where the review skill's
own rules say these files call for them. This is a read-only, unattended run:
- do not ask questions; where a finding is a judgment call, say so in its text
- skip the learning-harvest and health-log steps; write no files
- review only the files listed; read other files only to understand them

Automated tools already flagged these files. Use the numbers to decide where to
look, and explain what they mean in practice: don't just repeat them.

{files}

Rules for the JSON you return:
- `overview`: at most 5 sentences (under 120 words) on the overall state of
  this code and the one or two things that would help most.
- `strengths`: up to 3 short things this code does well.
- `findings`: at most 12, most important first. `file` is a path exactly as
  listed above; `line_start`/`line_end` are real lines in that file.
  `severity` is `fix_soon` (likely bugs, security exposure, data loss),
  `worth_improving` (makes change risky or slow) or `minor`.
  `principle` names the clean-code or review rule, e.g. "function focus".
  Keep each finding short: `problem` 2-3 sentences, `why_it_matters` and
  `suggested_fix` 1-2 sentences each. Lead with the consequence, not the code.
- Never quote code, in any field. Name functions or variables if you must,
  but describe what the code does in words. Your answer is committed to a
  shared repository; the source is not.
"""

# Any code that slips into prose: fenced blocks, and long inline spans.
FENCE_RE = re.compile(r"```.*?```", re.S)
LONG_INLINE_RE = re.compile(r"`[^`\n]{60,}`")


def lattice_version():
    """Installed Lattice plugin version, or None."""
    cache = Path.home() / ".claude" / "plugins" / "cache"
    found = sorted(cache.glob("*/lattice/*/skills/review/SKILL.md"), key=lambda p: p.stat().st_mtime)
    return found[-1].parents[2].name.split("-")[0] if found else None


def pick_files(results, src, settings):
    """Rank production files by the signals the audit already has.

    Each signal is scaled to 0-1 against its own maximum, so no one tool
    dominates, then weighted (WEIGHTS); a file flagged by several tools
    ranks highest.
    """
    signals = defaultdict(dict)  # file -> {signal: raw value}
    notes = defaultdict(list)    # file -> human-readable reasons

    for f in (results.get("complexity") or {}).get("worst", []):
        if f["ccn"] > 10 or f["nloc"] > 50:
            signals[f["file"]]["complexity"] = signals[f["file"]].get("complexity", 0) + f["ccn"]
            notes[f["file"]].append(f"`{f['function']}` (line {f['line']}): complexity {f['ccn']}, {f['nloc']} lines")

    for h in (results.get("git_health") or {}).get("hotspots", []):
        signals[h["file"]]["churn"] = h["score"]
        notes[h["file"]].append(f"churn hotspot: {h['changes']} changes in the window, total complexity {h['ccn_total']}")

    for t in ((results.get("phpstan") or {}).get("baseline_level_detail") or {}).get("top_files", []):
        signals[t["file"]]["phpstan"] = t["errors"]
        notes[t["file"]].append(f"PHPStan: {t['errors']} errors")

    sev_weight = {"ERROR": 3, "WARNING": 2}
    sem = defaultdict(lambda: [0, set()])
    for d in (results.get("semgrep") or {}).get("findings_detail", []):
        sem[d["file"]][0] += sev_weight.get(d.get("severity"), 1)
        sem[d["file"]][1].add(d["rule"])
    for file, (score, rules) in sem.items():
        signals[file]["semgrep"] = score
        notes[file].append(f"Semgrep: {', '.join(sorted(rules))}")

    for block in (results.get("duplication") or {}).get("largest", []):
        for loc in block.get("locations", []):
            signals[loc["file"]]["duplication"] = signals[loc["file"]].get("duplication", 0) + block["lines"]
            notes[loc["file"]].append(f"duplicated block, lines {loc['start']}-{loc['end']} ({block['copies']} copies)")

    maxima = defaultdict(float)
    for sig in signals.values():
        for k, v in sig.items():
            maxima[k] = max(maxima[k], v)
    ranked = sorted(signals, key=lambda f: -sum(WEIGHTS[k] * v / maxima[k] for k, v in signals[f].items() if maxima[k]))

    picked, total, left_out = [], 0, []
    for file in ranked:
        if len(picked) >= settings["max_files"]:
            break
        path = src / file
        if not path.is_file():
            continue
        lines = len(path.read_text(errors="replace").splitlines())
        if lines < MIN_LINES:
            continue
        if lines > settings["max_file_lines"] or total + lines > settings["max_lines"]:
            left_out.append({"file": file, "lines": lines})
            continue
        total += lines
        picked.append({"file": file, "lines": lines, "signals": sorted(signals[file]),
                       "notes": list(dict.fromkeys(notes[file]))[:6]})
    return picked, left_out


def clean_text(text):
    text = FENCE_RE.sub("[code removed]", text or "")
    return LONG_INLINE_RE.sub("[code removed]", text).strip()


def validate(raw, picked, src):
    """Keep findings that name a reviewed file and lines inside it; strip code."""
    lengths = {p["file"]: p["lines"] for p in picked}
    kept, dropped = [], []
    for f in raw.get("findings", []):
        n = lengths.get(f.get("file"))
        start, end = f.get("line_start") or 0, f.get("line_end") or 0
        if n is None or not (1 <= start <= n) or f.get("severity") not in SEVERITIES:
            dropped.append({"file": f.get("file"), "line_start": start, "title": f.get("title")})
            continue
        f = {k: clean_text(v) if isinstance(v, str) else v for k, v in f.items()}
        f["line_end"] = min(max(end, start), n)
        kept.append(f)
    kept.sort(key=lambda f: SEVERITIES.index(f["severity"]))
    return kept, dropped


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


def run_narrative(ctx):
    settings = {**DEFAULTS, **(ctx.cfg.get("narrative") or {})}
    if settings.get("enabled") is False:
        return {"status": "skipped", "reason": "turned off for this target (narrative.enabled: false)"}
    claude = shutil.which("claude")
    if not claude:
        return {"status": "skipped", "reason": "the claude CLI is not installed"}
    version = lattice_version()
    if not version:
        return {"status": "skipped", "reason": "the Lattice plugin is not installed for Claude Code"}

    picked, left_out = pick_files(ctx.results, ctx.src, settings)
    if not picked:
        return {"status": "skipped", "reason": "no production file was flagged by the other steps"}

    listing = "\n".join(
        f"- `{p['file']}` ({p['lines']} lines)\n" + "\n".join(f"  - {n}" for n in p["notes"])
        for p in picked)
    prompt = PROMPT.format(target=ctx.name, files=listing)
    (ctx.raw / "narrative-prompt.md").write_text(prompt)

    result = ask_claude(ctx, prompt, SCHEMA, settings, "narrative.jsonl", "Read,Grep,Glob,Skill")
    if "status" in result:
        return result
    envelope, raw, skills = result["envelope"], result["raw"], result["skills"]

    findings, dropped = validate(raw, picked, ctx.src)
    return {
        "tool": f"Lattice {version} review + clean-code skills via Claude Code (claude -p)",
        "model": ", ".join(envelope.get("modelUsage") or {}) or settings.get("model") or "Claude Code default",
        "skills_used": skills,
        "cost_usd": round(envelope.get("total_cost_usd") or 0, 2),
        "duration_s": round((envelope.get("duration_ms") or 0) / 1000),
        "overview": clean_text(raw.get("overview")),
        "strengths": [clean_text(s) for s in raw.get("strengths", [])][:3],
        "findings": findings,
        "by_severity": {s: sum(f["severity"] == s for f in findings) for s in SEVERITIES},
        "files_reviewed": [{k: p[k] for k in ("file", "lines", "signals")} for p in picked],
        "files_left_out": left_out,
        "findings_dropped": dropped,
        "note": "Advice from an AI review of the files the other steps flagged most, not a measurement: "
                "it varies from run to run and is not graded. Findings that did not point to real lines "
                "in a reviewed file were dropped.",
    }
