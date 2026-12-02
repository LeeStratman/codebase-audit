"""Whether a repository documents itself: the README and the usual meta files.

LICENSE and SECURITY only count for targets marked "public": true in
targets.json, and CHANGELOG only for code released as versions (tags, a
composer/package version, a WordPress.org Stable tag): an internal site needs
neither. Issue templates are shown, never counted.
"""

from __future__ import annotations

import re
from typing import TypedDict

from guidance import Check, RepoFacts, share
from practices import README_NAMES, SETUP_COMMAND_RE, SETUP_RE, check


class DocsAssessment(TypedDict):
    checks: list[Check]
    docs_pct: float | None


PURPOSE_HEAD_RE = re.compile(r"^#+\s*(about|overview|introduction|purpose|description|summary).*$", re.I | re.M)
TEST_HEAD_RE = re.compile(r"^#+.*\btest(s|ing)?\b.*$", re.I | re.M)
TEST_CMD_RE = re.compile(r"\b(phpunit|pest|jest|vitest|mocha|playwright test|cypress|codecept|pytest|npm (run )?test"
                         r"|composer (run )?test|make test)\b")
MIN_PURPOSE_WORDS = 6
BITBUCKET_TEMPLATE = "This README would normally document whatever steps are necessary"
RUN_HEAD_RE = re.compile(SETUP_RE.pattern + r".*$", re.I | re.M)

# Where each file may live, case-insensitively. Dotted folders vanish from a non-git copy.
CONTRIBUTING = (".", "docs", ".github")
CODEOWNERS = (".", "docs", ".github", ".bitbucket", ".gitlab")
SECURITY = (".", "docs", ".github")
PR_TEMPLATE_RE = re.compile(r"^((\.github|\.bitbucket|\.gitlab|docs)/)?pull_request_template(\.md|\.txt|/.+)$"
                            r"|^\.gitlab/merge_request_templates/.+", re.I)
ISSUE_TEMPLATE_RE = re.compile(r"^(\.github/)?(issue_template(\.md|/.+))$|^\.gitlab/issue_templates/.+", re.I)
LICENSE_RE = re.compile(r"^(licen[cs]e|copying)(\.md|\.txt)?$", re.I)
CHANGELOG_RE = re.compile(r"^(changelog|changes|history|releases?)(\.md|\.txt|\.rst)?$", re.I)


def assess_docs(facts: RepoFacts) -> DocsAssessment:
    rel = facts["rel"]
    paths = [rel(f) for f in facts["files"]]
    readme = next((facts["root"] / n for n in README_NAMES if (facts["root"] / n).is_file()), None)
    text = readme.read_text(errors="replace") if readme else ""
    checks = [
        *readme_checks(readme.name if readme else None, text),
        located("contributing", "CONTRIBUTING guide", in_dirs(paths, r"contributing(\.md|\.rst|\.txt)?", CONTRIBUTING), facts,
                why="How to branch, review and release, written down once instead of told to each new person."),
        located("codeowners", "CODEOWNERS", in_dirs(paths, "codeowners", CODEOWNERS), facts,
                why="Each folder has a named reviewer, and the pull request asks them automatically."),
        located("pr_template", "Pull request template", [p for p in paths if PR_TEMPLATE_RE.match(p)], facts,
                why="Every pull request says what changed, how it was tested and what to check (Bitbucket's default "
                    "description is a repository setting and isn't visible here)."),
        public_only("license", "LICENSE", [p for p in paths if "/" not in p and LICENSE_RE.match(p)], facts,
                    why="Without one, nobody outside the organisation may legally use or change the code."),
        public_only("security_policy", "SECURITY policy", in_dirs(paths, r"security(\.md|\.txt)?", SECURITY), facts,
                    why="Tells someone who finds a vulnerability how to report it privately."),
        changelog_check(paths, text, facts),
        located("issue_templates", "Issue templates", [p for p in paths if ISSUE_TEMPLATE_RE.match(p)], facts, graded=False,
                why="Bug reports arrive with steps, versions and expected behaviour. Shown for information; the issue "
                    "tracker may be Jira instead."),
    ]
    return {"checks": checks, "docs_pct": share(checks)}


def readme_checks(name: str | None, text: str) -> list[Check]:
    if not name or BITBUCKET_TEMPLATE in text:
        evidence = f"{name}: still Bitbucket's README template" if name else "no README"
        return [check(id_, "Documentation", label, False, evidence, why=why) for id_, label, why in README_TOPICS]
    purpose = purpose_of(text)
    run = filled_section(text, RUN_HEAD_RE) or SETUP_COMMAND_RE.search(text)
    test = filled_section(text, TEST_HEAD_RE) or TEST_CMD_RE.search(text)
    evidence = [
        f'{name}: "{purpose}"' if purpose else f"{name}: no opening description",
        f'{name}: "{snippet(run)}"' if run else f"{name}: no setup section or commands",
        f'{name}: "{snippet(test)}"' if test else f"{name}: no testing section or test command",
    ]
    return [check(id_, "Documentation", label, bool(hit), ev, why=why)
            for (id_, label, why), hit, ev in zip(README_TOPICS, (purpose, run, test), evidence)]


def snippet(m) -> str:
    return " ".join(m.group(0).replace("```", " ").replace("#", " ").split())[:60]


README_TOPICS = [
    ("readme_purpose", "README says what the project is", "The first thing anyone, or any assistant, reads should say what this code is for."),
    ("readme_run", "README explains how to run it", "A new developer should be able to run the project from the README alone."),
    ("readme_test", "README explains how to test it", "Knowing how to run the tests is what makes a first change safe."),
]


def purpose_of(text: str) -> str | None:
    """An About/Overview section, or a first paragraph of real prose before the second heading."""
    body = re.split(r"^#{2,}\s", re.sub(r"```.*?```", " ", text, flags=re.S), maxsplit=1, flags=re.M)[0]
    for para in re.split(r"\n\s*\n", body):
        line = " ".join(para.split())
        if line.startswith(("#", "[!", "![", "<", "|", "-", "*", ">")):
            continue
        if len(re.findall(r"[A-Za-z]{2,}", line)) >= MIN_PURPOSE_WORDS:
            return line[:80] + ("…" if len(line) > 80 else "")
    head = filled_section(text, PURPOSE_HEAD_RE)
    return head.group(0).lstrip("# ").strip() if head else None


def filled_section(text: str, head_re):
    """The first heading matching head_re with something under it: an empty "## Installation" doesn't count."""
    for m in head_re.finditer(text):
        body = re.split(r"^#+\s", text[m.end():], maxsplit=1, flags=re.M)[0]
        if "```" in body or len(re.findall(r"[A-Za-z]{2,}", body)) >= 5:
            return m
    return None


def in_dirs(paths: list[str], name_re: str, dirs) -> list[str]:
    rx = re.compile(rf"^{name_re}$", re.I)
    return [p for p in paths if rx.match(p.rsplit("/", 1)[-1]) and (p.rsplit("/", 1)[0] if "/" in p else ".") in dirs]


def located(id_, label, found, facts: RepoFacts, why, graded=True) -> Check:
    if found:
        ok, evidence = True, ", ".join(found[:3])
    elif facts["dotfiles_visible"]:
        ok, evidence = False, "none"
    else:
        ok, evidence = None, "none outside dotted folders; .github/ and .bitbucket/ aren't visible in a non-git copy"
    return check(id_, "Documentation", label, ok, evidence, graded=graded, why=why)


def public_only(id_, label, found, facts: RepoFacts, why) -> Check:
    if facts["public"]:
        return located(id_, label, found, facts, why)
    evidence = (", ".join(found[:3]) + " (internal repository: not counted)") if found else \
        'internal repository (set "public": true in targets.json to count it)'
    return check(id_, "Documentation", label, None, evidence, why=why)


def changelog_check(paths, readme_text, facts: RepoFacts) -> Check:
    found = [p for p in paths if "/" not in p and CHANGELOG_RE.match(p)]
    wp = "readme.txt" in paths and "== changelog ==" in (facts["root"] / "readme.txt").read_text(errors="replace").lower()
    found += ["readme.txt == Changelog =="] if wp else []
    found += ["README changelog section"] if re.search(r"^#+\s*(changelog|release notes)", readme_text, re.I | re.M) else []
    why = "Says what changed in each version, so whoever upgrades knows what to check."
    if not facts["release_signals"]:
        return check("changelog", "Documentation", "CHANGELOG", None,
                     (", ".join(found) + " (not released as versions: not counted)") if found else "not released as versions (no tags or package version)",
                     why=why)
    return check("changelog", "Documentation", "CHANGELOG", bool(found),
                 (", ".join(found) if found else "none") + f"; released: {', '.join(facts['release_signals'])}", why=why)
