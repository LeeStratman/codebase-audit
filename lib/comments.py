"""Comment hygiene: what the comments in a PHP or JS/TS file say about its upkeep.

Three findings, each a heuristic read from the file's text alone:

  commented_out    lines inside comments that read as code (end in ; or {,
                   assign a variable, call a method, open an if/foreach ...):
                   dead code kept "just in case", which version control
                   already keeps. Only comments on their own line count, and
                   doc comments (whose examples are meant to be code) are left
                   out. Lines that start "e.g.", "Example:", "Usage:" are
                   examples, not dead code.
  markers          TODO, FIXME and HACK notes (and PHPDoc's @todo). The audit
                   step dates each one from git; the age is the finding.
  doc_mismatches   a doc comment whose @param names don't match the function (doc_line: where the comment starts)
                   below it: a parameter documented that the function doesn't
                   have, one the function has that isn't documented, or a
                   different name in the same position. A doc comment with no
                   @param at all is a missing doc, not a misleading one, and is
                   ignored. A destructured JS parameter matches any name.

Nothing is graded: the counts are shown for context. Pure: scan() takes a
path and its text and does no I/O; lib/audit.py's comments step gathers the
files and dates the markers.
"""

from __future__ import annotations

import re
from pathlib import PurePosixPath

PHP_EXT = {".php"}
JS_EXT = {".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx"}
PREVIEW = 120

# Bare words in capitals only, so prose ("a todo list") isn't counted; PHPDoc's @todo in any case.
MARKER_RE = re.compile(r"(?<![\w-])(TODO|FIXME|HACK)\b|@(?i:todo)\b")
EXAMPLE_RE = re.compile(r"^(e\.?g\.?|eg|example|examples|usage|see|note|i\.?e\.?)\b", re.I)
LABEL_RE = re.compile(r"^[A-Z][\w ]{0,30}:\s")                 # "Public Accessor: ...", documentation
# A line ending in ; is a statement only with something code-like in it: prose
# ends clauses with semicolons too.
STATEMENT_RE = re.compile(r"[()$=\[\]]|->|::|^(break|continue|return|exit|die|echo|print|include|include_once|require|require_once)\b")
# A type written without braces ("@param Integer delta"). Primitives read as types in any case; class
# names only capitalized, since "event", "element" or "date" written lowercase is far likelier to be
# the parameter's own name ("@param event The click.").
TYPE_WORDS = {"string", "number", "boolean", "bool", "object", "array", "function", "int", "integer", "float",
              "mixed", "any", "null", "undefined"}
CLASS_TYPE_WORDS = {"Date", "Element", "HTMLElement", "Promise", "Event"}


def is_type_word(word: str) -> bool:
    return word.lower() in TYPE_WORDS or word in CLASS_TYPE_WORDS

# A comment line reads as code when it matches one of these (after trimming).
CODE_COMMON = [
    re.compile(r";\s*$"),                                    # statement end
    re.compile(r"[{(\[]\s*$"),                               # opens a block, call or array
    re.compile(r"^[})\]]+[;,)]*\s*$"),                       # closes one
    re.compile(r"^(if|for|foreach|while|switch|elseif|else\s+if|catch)\s*\("),
    re.compile(r"^(else|try|finally)\s*\{"),
    re.compile(r"^return\b.*;\s*$"),
]
CODE_PHP = [
    re.compile(r"^\$\w+(\s*(->|::|\[)[^=]*)?\s*([.+\-*/?]?=(?!=)|\+\+|--)"),   # $x = / $x->y = / $x++
    re.compile(r"^\$\w+(->|::)\w+\s*\("),                                # $obj->call(
    re.compile(r"^(echo|print|require|require_once|include|include_once|unset|die|exit)\s*[('\"$;]"),
    re.compile(r"^((public|private|protected|static|final|abstract)\s+)*function\s+&?\w+\s*\("),
    re.compile(r"^<\?(php|=)|\?>\s*$"),
]
CODE_JS = [
    re.compile(r"^(const|let|var)\s+[\w${\[]"),
    re.compile(r"^(import|export)\s"),
    re.compile(r"^(async\s+)?function\b"),
    re.compile(r"^[\w$]+(\.[\w$]+|\[[^\]]*\])+\s*\("),                    # obj.method(
    re.compile(r"^[\w$]+(\.[\w$]+|\[[^\]]*\])*\s*([+\-*/]?=)(?!=)"),   # x = / obj.y +=
    re.compile(r"^(this|document|window|console)\."),
]

# Signatures that can follow a doc comment. Group "name" is the function's
# name; the parameter list starts at the match's end (just after "(").
PHP_ATTRS = r"(?:#\[[^\]]*\]\s*)*"
PHP_FUNC = re.compile(PHP_ATTRS + r"(?:(?:abstract|final|public|protected|private|static|readonly)\s+)*"
                      r"(?:function\s*&?\s*(?P<name>\w+)?|fn)\s*\(")
JS_DECOR = r"(?:@[\w$.]+(?:\([^)]*\))?\s*)*"
JS_FUNCS = [
    re.compile(JS_DECOR + r"(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(?P<name>[\w$]*)\s*(?:<[^>(]*>)?\s*\("),
    re.compile(JS_DECOR + r"(?:export\s+)?(?:const|let|var)\s+(?P<name>[\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?"
               r"(?:function\s*\*?\s*[\w$]*\s*)?(?:<[^>(]*>)?\s*\("),
    re.compile(JS_DECOR + r"(?P<name>[\w$]+)\s*:\s*(?:async\s+)?(?:function\s*\*?\s*[\w$]*\s*)?\("),
    re.compile(JS_DECOR + r"(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*"
               r"(?P<name>[\w$]+)\s*(?:<[^>(]*>)?\s*\("),   # class or object method
]
JS_KEYWORDS = {"if", "for", "while", "switch", "catch", "return", "typeof", "new", "await", "yield", "super"}
DOC_PARAM = re.compile(r"@param\b(.*)")
WILDCARD = "*"   # a destructured parameter: matches whatever name the doc gives it


def language(path: str) -> str | None:
    suffix = PurePosixPath(path).suffix
    return "php" if suffix in PHP_EXT else "js" if suffix in JS_EXT else None


# ---- lexing -------------------------------------------------------------------

def lex(text: str, lang: str) -> list[dict]:
    """Every comment in the file, skipping strings (and, in PHP, the HTML
    outside <?php ... ?>), as dicts: kind (line|block|doc), start and end
    offsets of the whole comment, body (its text without the delimiters),
    and own_line (only whitespace before it on its line)."""
    out, i, n = [], 0, len(text)
    in_php = lang != "php"
    prev = ""   # last significant code character, to tell a JS regex from division

    def own_line(pos):
        start = text.rfind("\n", 0, pos) + 1
        return not text[start:pos].strip()

    while i < n:
        c = text[i]
        if not in_php:
            j = text.find("<?", i)
            if j < 0:
                break
            if text.startswith("<?php", j) or text.startswith("<?=", j) or (j + 2 < n and text[j + 2].isspace()):
                in_php = True
            i = j + 2
            continue
        two = text[i:i + 2]
        if two == "//" or (lang == "php" and c == "#" and text[i + 1:i + 2] != "["):
            start, body_at = i, i + (1 if c == "#" else 2)
            end = text.find("\n", i)
            end = n if end < 0 else end
            if lang == "php":
                close = text.find("?>", i, end)
                if close >= 0:
                    end = close
            out.append({"kind": "line", "start": start, "end": end, "body": text[body_at:end], "own_line": own_line(start)})
            i = end
            continue
        if two == "/*":
            end = text.find("*/", i + 2)
            end = n if end < 0 else end + 2
            doc = text.startswith("/**", i) and not text.startswith("/**/", i)
            out.append({"kind": "doc" if doc else "block", "start": i, "end": end,
                        "body": text[i + (3 if doc else 2):max(i + 2, end - 2)], "own_line": own_line(i)})
            i = end
            continue
        if lang == "php" and two == "?>":
            in_php = False
            i += 2
            continue
        if c in "'\"" or (lang == "js" and c == "`"):
            i = skip_string(text, i, c)
            prev = c
            continue
        if lang == "php" and text.startswith("<<<", i):
            m = re.match(r"<<<[ \t]*(['\"]?)(\w+)\1\r?\n", text[i:])
            if m:
                close = re.compile(rf"^[ \t]*{m.group(2)}\b", re.M).search(text, i + m.end())
                i = close.end() if close else n
                continue
        if lang == "js" and c == "/" and (prev == "" or prev in "(,=:[!&|?{};+-*%<>~^"):
            i = skip_regex(text, i)
            prev = "/"
            continue
        if not c.isspace():
            prev = c
        i += 1
    return out


def skip_string(text: str, i: int, quote: str) -> int:
    i += 1
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == quote:
            return i + 1
        i += 1
    return i


def skip_regex(text: str, i: int) -> int:
    """Past a JS regex literal starting at i; stops at the line's end if it never closes."""
    i += 1
    in_class = False
    while i < len(text) and text[i] != "\n":
        c = text[i]
        if c == "\\":
            i += 2
            continue
        if c == "[":
            in_class = True
        elif c == "]":
            in_class = False
        elif c == "/" and not in_class:
            return i + 1
        i += 1
    return i


def line_of(text: str, offset: int) -> int:
    return text.count("\n", 0, offset) + 1


def body_lines(comment: dict, text: str) -> list[tuple[int, str]]:
    """(line number, content) for each line of a comment, leading * trimmed."""
    first = line_of(text, comment["start"])
    return [(first + k, re.sub(r"^\s*\*+(?!/)", "", ln).strip()) for k, ln in enumerate(comment["body"].split("\n"))]


# ---- commented-out code -------------------------------------------------------

def looks_like_code(line: str, lang: str) -> bool:
    if not line or EXAMPLE_RE.match(line) or LABEL_RE.match(line) or line.startswith("@") or MARKER_RE.search(line):
        return False
    if line.endswith(";") and not STATEMENT_RE.search(line):
        return False
    if re.match(r"^[A-Z][a-z]+(\s+[a-z]+){3,}", line) and not line.rstrip().endswith((";", "{")):
        return False   # reads as a sentence
    rules = CODE_COMMON + (CODE_PHP if lang == "php" else CODE_JS)
    return any(r.search(line) for r in rules)


def commented_out(comments: list[dict], text: str, path: str, lang: str) -> list[dict]:
    """Blocks of consecutive code-like comment lines. A run is a block comment,
    or own-line line comments on consecutive lines; within a run, prose ends a
    block and empty comment lines don't."""
    runs, run = [], []
    for c in comments:
        if c["kind"] == "doc" or not c["own_line"]:
            continue
        lines = body_lines(c, text)
        if c["kind"] == "block":
            runs.append(lines)
            continue
        if run and lines[0][0] == run[-1][0] + 1:
            run += lines
        else:
            if run:
                runs.append(run)
            run = list(lines)
    if run:
        runs.append(run)

    blocks = []

    def close(cur):
        if cur:
            blocks.append({"file": path, "line": cur[0][0], "end_line": cur[-1][0], "lines": len(cur),
                           "preview": cur[0][1][:PREVIEW]})

    for lines in runs:
        cur = []
        for no, content in lines:
            if not content:
                continue
            if looks_like_code(content, lang):
                cur.append((no, content))
            else:
                close(cur)
                cur = []
        close(cur)
    return sorted(blocks, key=lambda b: b["line"])


# ---- markers --------------------------------------------------------------------

def markers(comments: list[dict], text: str, path: str) -> list[dict]:
    found = []
    for c in comments:
        for no, content in body_lines(c, text):
            m = MARKER_RE.search(content)
            if not m:
                continue
            kind = (m.group(1) or "TODO").upper()
            note = re.sub(r"^[\s:(\-]*(\w[\w.@-]*\)\s*)?[:\-]?\s*", "", content[m.end():])
            found.append({"file": path, "line": no, "kind": kind, "text": note.strip()[:PREVIEW]})
    return found


# ---- doc comments vs signatures ---------------------------------------------------

def documented_params(body: str, lang: str) -> list[str] | None:
    """@param names in order, without $; None when a tag can't be read (so
    the comment is skipped rather than guessed at)."""
    names = []
    for m in DOC_PARAM.finditer(body):
        rest = m.group(1)
        if lang == "php":
            v = re.search(r"\$(\w+)", rest)
            if not v:
                return None
            names.append(v.group(1))
            continue
        rest = rest.strip()
        if rest.startswith("{"):
            depth, k = 0, 0
            for k, ch in enumerate(rest):
                depth += (ch == "{") - (ch == "}")
                if depth == 0:
                    break
            rest = rest[k + 1:].strip()
        else:   # "@param Integer delta": a type written without braces
            words = re.match(r"([\w$.]+)\s+\[?([\w$.]+)", rest)
            if words and is_type_word(words.group(1)):
                rest = rest[words.start(2) - 1:].strip()
        v = re.match(r"\[?\s*(?:\.\.\.)?([\w$.]+)", rest)
        if not v:
            return None
        if "." not in v.group(1):   # obj.prop documents a property of a parameter, not a parameter
            names.append(v.group(1))
    return names


def param_list(text: str, open_at: int) -> str | None:
    """The text between the parenthesis that opens at open_at - 1 and its match."""
    depth, i = 1, open_at
    while i < len(text):
        ch = text[i]
        if ch in "'\"`":
            i = skip_string(text, i, ch)
            continue
        depth += (ch in "([{") - (ch in ")]}")
        if depth == 0:
            return text[open_at:i]
        i += 1
    return None


def split_top(params: str) -> list[str]:
    parts, depth, cur = [], 0, ""
    for ch in params:
        if ch == "," and depth == 0:
            parts.append(cur)
            cur = ""
            continue
        # The > of an arrow (`(x) => void`) closes nothing; counting it would
        # leave depth below zero and join every parameter after it.
        if not (ch == ">" and cur.endswith("=")):
            depth += (ch in "([{<") - (ch in ")]}>")
        cur += ch
    parts.append(cur)
    return [p.strip() for p in parts if p.strip()]


def actual_params(params: str, lang: str) -> list[str]:
    names = []
    for p in split_top(params):
        if lang == "php":
            v = re.search(r"\$(\w+)", p)
            if v:
                names.append(v.group(1))
            continue
        p = re.sub(r"^(?:(?:public|private|protected|readonly|override)\s+)*", "", p).lstrip(".")
        if p[:1] in "{[":
            names.append(WILDCARD)
            continue
        v = re.match(r"[\w$]+", p)
        if v and v.group(0) != "this":   # TS's `this:` parameter is a type, not an argument
            names.append(v.group(0))
    return names


def signature_after(text: str, at: int, lang: str) -> tuple[str, int, list[str]] | None:
    """(name, line, parameter names) of the function declared right after
    offset `at`, or None when what follows isn't a function."""
    pos = re.compile(r"\s*").match(text, at).end()
    patterns = [PHP_FUNC] if lang == "php" else JS_FUNCS
    for p in patterns:
        m = p.match(text, pos)
        if not m:
            continue
        name = m.group("name") or "(anonymous)"
        if lang == "js" and name in JS_KEYWORDS:
            return None
        params = param_list(text, m.end())
        if params is None:
            return None
        after = text[m.end() + len(params) + 1:m.end() + len(params) + 400]
        if lang == "js" and p is JS_FUNCS[-1] and not re.match(r"\s*(?::[^{;=]+)?\{", after):
            return None   # a call, not a method declaration
        if lang == "js" and p in JS_FUNCS[1:3] and "function" not in m.group(0) and not re.match(r"\s*(?::[^=]+)?=>", after):
            return None   # x = (a + b) * c: parenthesised, not an arrow
        name_at = m.start("name") if m.group("name") else m.start()
        return name, line_of(text, name_at), actual_params(params, lang)
    if lang == "js":
        m = re.compile(JS_DECOR + r"(?:export\s+)?(?:const|let|var)\s+(?P<name>[\w$]+)\s*=\s*(?:async\s+)?([\w$]+)\s*=>").match(text, pos)
        if m:
            return m.group("name"), line_of(text, m.start("name")), [m.group(2)]
    return None


def compare(documented: list[str], actual: list[str]) -> list[str]:
    # With a destructured parameter, extra documented names are usually its
    # properties, documented one by one (a React component's props).
    extra = [] if WILDCARD in actual else [i for i, d in enumerate(documented) if d not in actual]
    missing = [i for i, a in enumerate(actual) if a != WILDCARD and a not in documented]
    renamed = set(extra) & set(missing)
    problems = []
    if renamed:
        problems.append("renamed")
    if set(extra) - renamed:
        problems.append("documented_not_in_signature")
    if set(missing) - renamed:
        problems.append("undocumented_parameter")
    return problems


def doc_mismatches(comments: list[dict], text: str, path: str, lang: str) -> list[dict]:
    found = []
    for c in comments:
        if c["kind"] != "doc" or "@param" not in c["body"]:
            continue
        documented = documented_params(c["body"], lang)
        if not documented:
            continue
        sig = signature_after(text, c["end"], lang)
        if not sig:
            continue
        name, line, actual = sig
        problems = compare(documented, actual)
        if problems:
            found.append({"file": path, "line": line, "doc_line": line_of(text, c["start"]), "function": name,
                          "documented": documented, "actual": actual, "problems": problems})
    return found


# ---- entry point ------------------------------------------------------------------

def scan(path: str, text: str) -> dict:
    """Comments in one PHP or JS/TS file, as the three kinds of finding:
    {"commented_out": [...], "markers": [...], "doc_mismatches": [...]}.
    Any other suffix gives empty findings."""
    lang = language(path)
    if not lang:
        return {"commented_out": [], "markers": [], "doc_mismatches": []}
    comments = lex(text, lang)
    return {
        "commented_out": commented_out(comments, text, path, lang),
        "markers": markers(comments, text, path),
        "doc_mismatches": doc_mismatches(comments, text, path, lang),
    }
