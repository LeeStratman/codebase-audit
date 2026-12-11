"""Code smells: design weaknesses that aren't bugs but make code harder to change.

Fowler and Beck's catalogue (Refactoring), measured from what lizard already
reports per function (name, signature, length) and from git history:

  long_function         over 50 lines of code
  long_parameter_list   5 or more parameters (constructors left out: injected
                        dependencies are counted under large_class instead;
                        a JS function taking one destructured object, like a
                        React component's props, already has a parameter object)
  large_class           over 300 lines of code or over 20 methods
  data_clump            the same 3+ parameter names together in 3+ functions:
                        a value object waiting to be named. Hook callbacks
                        (add_action, add_filter, addAction, addFilter) are left
                        out, since the code firing the hook sets their
                        parameters; a clump one of whose functions is a
                        constructor taking all its names already has its value
                        object; a clump a repo has accepted (config/smells.json,
                        with the reason) is listed apart and not counted
  mysterious_name       a function or parameter named with a placeholder (tmp,
                        foo, obj, data2 ...), or with one letter (beyond loop
                        counters and comparators) in a function over 10 lines:
                        a name should grow with the scope it lives in
  change_coupling       two files in different folders that change together in
                        most commits that touch either (shotgun surgery: one
                        change needs edits in several places). Hub files that
                        change in over a quarter of all commits (the plugin's
                        main file with its version number, a bootstrap) would
                        pair with everything, so they are listed apart instead
  lazy_class            a class with one tiny method (listed, not counted)
  duplicated_code       from the duplication step (shown, graded there)

Primitive obsession needs type information lizard doesn't have, so it isn't
measured and the result says so. Every detector is a heuristic: a smell is
a prompt to look, not a defect.

Pure functions over lizard rows and commit file lists; lib/audit.py's smells
step gathers both.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import PurePosixPath

LONG_FUNCTION_NLOC = 50
LONG_PARAMS = 5
LARGE_CLASS_NLOC = 300
LARGE_CLASS_METHODS = 20
LAZY_CLASS_NLOC = 5
SHORT_NAME_SCOPE = 10          # one-letter parameters are fine in functions this short
CLUMP_SIZE = 3
CLUMP_MIN_FUNCTIONS = 3
CLUMP_MAX_PARAMS = 8           # wider signatures would explode into combinations
COUPLING_MIN_TOGETHER = 4
COUPLING_MIN_SHARE = 0.75
COUPLING_MAX_FILES = 20        # commits touching more are sweeps, not one change
HUB_SHARE = 0.25               # a file in more of the window's commits than this is a hub
TOP = 10

CONSTRUCTORS = {"__construct", "constructor", "__init__"}
# One-letter names that are idiomatic: loop counters, coordinates, comparators,
# exceptions, events, i18n and lodash/jQuery handles.
SHORT_OK = set("ijknxyzabe_t$") | {"cb", "el", "fn", "id", "ip", "db", "wp", "ev", "op", "to", "ms"}
PLACEHOLDERS = {"foo", "bar", "baz", "qux", "tmp", "temp", "stuff", "thing", "things", "obj", "arr", "var",
                "val", "dummy", "blah", "xxx", "asdf", "doit", "do_it", "myfunc", "my_function",
                "misc", "whatever", "something"}
NUMBERED = re.compile(r"^(?:[a-z]|data|obj|arr|var|val|tmp|temp|item|thing|str|num|func|function|foo|bar|test|value)_?\d+$",
                      re.I)
JS_PARAM = re.compile(r"^\.{0,3}([A-Za-z_$][\w$]*)")


def norm(name: str) -> str:
    return name.lstrip("$&.").lower()


def params_of(long_name: str, function: str) -> list[str]:
    """Parameter names from lizard's long name. PHP lists each `$name` twice
    (type slot and name); JS writes `fn ( a , b = 1 )`."""
    rest = long_name[len(function):] if long_name.startswith(function) else long_name
    if "$" in rest:
        seen = []
        for p in re.findall(r"&?\$\w+", rest):
            p = p.lstrip("&")
            if p not in seen and p != "$this":
                seen.append(p)
        return seen
    inner = rest.strip()
    if inner.startswith("(") and inner.endswith(")"):
        inner = inner[1:-1]
    out = []
    for part in inner.split(","):
        m = JS_PARAM.match(part.strip())
        if m and m.group(1) not in out:
            out.append(m.group(1))
    return out


# add_action( 'hook', [ self::class, 'method' ] ), array( $this, 'method' ), [ Other::class, 'method' ], 'function'
PHP_HOOK = re.compile(r"""add_(?:action|filter)\s*\(\s*['"][^'"]+['"]\s*,\s*"""
                      r"""(?:(?:\[|array\s*\()\s*([^,\])]+?)\s*,\s*['"](\w+)['"]|['"]([\w\\:]+)['"])""")
# wp.hooks: addAction( 'hook', 'namespace', callback )
JS_HOOK = re.compile(r"""\badd(?:Action|Filter)\s*\(\s*['"][^'"]+['"]\s*,\s*['"][^'"]+['"]\s*,\s*([A-Za-z_$][\w$.]*)\s*[,)]""")
SELF_REFS = {"self::class", "static::class", "__class__", "$this", "get_class($this)"}


def hook_callbacks(text: str, file: str) -> set[tuple[str, str]]:
    """The functions a file registers as hook callbacks: (file, method) for its own
    methods, ('*', 'Class::method') or ('*', 'function') for ones named outright."""
    found = set()
    for target, method, function in PHP_HOOK.findall(text):
        if function:
            found.add(("*", function.rpartition("\\")[2]))
        elif target.replace(" ", "").lower() in SELF_REFS:
            found.add((file, method))
        else:
            cls = target.strip().strip("'\"").removesuffix("::class").rpartition("\\")[2]
            found.add(("*", f"{cls}::{method}"))
    for callback in JS_HOOK.findall(text):
        found.add((file, callback.rpartition(".")[2]))
    return found


def is_hook_callback(f: dict, callbacks: set[tuple[str, str]]) -> bool:
    return (f["file"], f["method"]) in callbacks or ("*", f["function"]) in callbacks


def split_name(function: str) -> tuple[str | None, str]:
    """('Class', 'method') for `Class::method`; (None, name) otherwise."""
    if "::" in function:
        cls, _, meth = function.rpartition("::")
        return cls, meth
    return None, function


def mysterious(name: str, scope: int = SHORT_NAME_SCOPE + 1) -> bool:
    """A placeholder name anywhere, or a one-letter name in a scope (function
    length in lines) over SHORT_NAME_SCOPE."""
    n = norm(name)
    if not n or n.startswith("(") or n.startswith("__"):
        return False
    if len(n) == 1:
        return n not in SHORT_OK and scope > SHORT_NAME_SCOPE
    return n in PLACEHOLDERS or bool(NUMBERED.match(n))


def span(f: dict) -> dict:
    """A function's first line, and its last when lizard gave one (the viewer highlights between them)."""
    return {"line": f["line"], **({"end": f["end"]} if f.get("end") else {})}


def area(path: str) -> str:
    """The folder two levels down, or the file's own folder: the unit
    change coupling has to cross to count."""
    parts = PurePosixPath(path).parts[:-1]
    return "/".join(parts[:2]) or "."


def filter_commits(commits: list[list[str]], hub_share: float = HUB_SHARE) -> dict:
    """The commits change coupling counts, shared by the change-coupling smell and the
    application viewer's class-level coupling (lib/audit.py change_history), so both use one rule.

    Commits over COUPLING_MAX_FILES files are sweeps (a rename, a reformat), not one change, and are
    skipped. Hub files, in over `hub_share` of the remaining commits (10 or more of them), would pair
    with everything, so they are taken out of every commit and listed apart.

    Returns commits (sorted files, hubs removed), hubs, sweeps (how many commits were skipped),
    sized (the kept commits with hubs still in) and changes (commits per file, hubs included)."""
    sets = [sorted(set(f)) for f in commits]
    sized = [files for files in sets if 1 <= len(files) <= COUPLING_MAX_FILES]
    changes = Counter()
    for files in sized:
        changes.update(files)
    hubs = {f for f, n in changes.items() if len(sized) >= 10 and n / len(sized) > hub_share}
    return {"commits": [[f for f in files if f not in hubs] for files in sized], "hubs": hubs,
            "sweeps": sum(1 for files in sets if len(files) > COUPLING_MAX_FILES),
            "sized": sized, "changes": changes}


def analyze(rows: list[dict], code_lines: int, commits: list[list[str]], *,
            duplicated_blocks: int | None = None, ignore_param_sets=(), hub_share: float = HUB_SHARE,
            hook_callbacks: set[tuple[str, str]] = frozenset(), accepted_clumps=()) -> dict:
    """rows: lizard functions with file, function, long_name, nloc, line, and
    `destructured` when a JS function's parameters are one destructured object.
    commits: the production code files each commit in the window touched.
    hook_callbacks: from hook_callbacks(); accepted_clumps: [{params, reason}] a repo has reviewed."""
    ignore = [frozenset(norm(p) for p in s) for s in ignore_param_sets]
    accepted_sets = [(frozenset(norm(p) for p in a["params"]), a.get("reason", "")) for a in accepted_clumps]
    fns = []
    for r in rows:
        cls, meth = split_name(r["function"])
        fns.append({**r, "class": cls, "method": meth, "param_names": params_of(r.get("long_name", ""), r["function"])})

    long_fn = sorted((f for f in fns if f["nloc"] > LONG_FUNCTION_NLOC), key=lambda f: -f["nloc"])
    long_params = sorted((f for f in fns if len(f["param_names"]) >= LONG_PARAMS and f["method"] not in CONSTRUCTORS
                          and not f.get("destructured")),
                         key=lambda f: -len(f["param_names"]))

    classes = defaultdict(list)
    for f in fns:
        if f["class"]:
            classes[(f["file"], f["class"])].append(f)
    class_rows = [{"file": file, "class": cls, "methods": len(ms), "nloc": sum(m["nloc"] for m in ms),
                   "line": min(m["line"] for m in ms),
                   **({"end": max(m["end"] for m in ms)} if all(m.get("end") for m in ms) else {})}
                  for (file, cls), ms in classes.items()]
    large = sorted((c for c in class_rows if c["nloc"] > LARGE_CLASS_NLOC or c["methods"] > LARGE_CLASS_METHODS),
                   key=lambda c: -c["nloc"])
    lazy = [c for c in class_rows if c["methods"] == 1 and c["nloc"] <= LAZY_CLASS_NLOC]

    # Data clumps: every 3-name combination of a function's parameters; a
    # combination seen in 3+ functions is a clump. Combinations that share the
    # same functions are one clump, reported with all their names.
    combo_fns = defaultdict(set)
    for i, f in enumerate(fns):
        if is_hook_callback(f, hook_callbacks):
            continue  # the code firing the hook sets these parameters
        names = sorted({norm(p) for p in f["param_names"]})
        if CLUMP_SIZE <= len(names) <= CLUMP_MAX_PARAMS:
            for combo in combinations(names, CLUMP_SIZE):
                combo_fns[frozenset(combo)].add(i)
    by_set = defaultdict(set)
    for combo, idx in combo_fns.items():
        if len(idx) >= CLUMP_MIN_FUNCTIONS and not any(combo <= ig for ig in ignore):
            by_set[frozenset(idx)] |= combo
    clumps, accepted = [], []
    for idx, names in by_set.items():
        if any(idx < other and names <= by_set[other] for other in by_set):
            continue  # the same names in a wider set of functions is reported there
        members = [fns[i] for i in sorted(idx)]
        if any(m["method"] in CONSTRUCTORS and names <= {norm(p) for p in m["param_names"]} for m in members):
            continue  # the value object exists: this is its constructor and the code building it
        clump = {"params": sorted(names), "functions": len(members),
                 "files": len({m["file"] for m in members}),
                 "examples": [{"file": m["file"], "function": m["function"], **span(m)} for m in members[:4]]}
        reason = next((why for allowed, why in accepted_sets if names <= allowed), None)
        if reason is None:
            clumps.append(clump)
        else:
            accepted.append({**clump, "reason": reason})
    for found in (clumps, accepted):
        found.sort(key=lambda c: (-c["functions"], -len(c["params"])))

    named = []
    for f in fns:
        bad = [p for p in f["param_names"] if mysterious(p, f["nloc"])]
        if mysterious(f["method"]):
            bad.insert(0, f["method"] + "()")
        if bad:
            named.append({"file": f["file"], "function": f["function"], **span(f), "names": bad})

    # Change coupling across folders.
    filtered = filter_commits(commits, hub_share)
    sized, hubs, changes = filtered["sized"], filtered["hubs"], filtered["changes"]
    together = Counter()
    for files in filtered["commits"]:
        for a, b in combinations(files, 2):
            if area(a) != area(b):
                together[(a, b)] += 1
    coupled = []
    for (a, b), n in together.items():
        share = n / min(changes[a], changes[b])
        if n >= COUPLING_MIN_TOGETHER and share >= COUPLING_MIN_SHARE:
            coupled.append({"a": a, "b": b, "together": n, "share_pct": round(100 * share, 1)})
    coupled.sort(key=lambda c: (-c["together"], -c["share_pct"]))

    def slim(f, extra):
        return {"file": f["file"], "function": f["function"], **span(f), **{k: f[k] for k in extra}}

    counts = {
        "long_function": len(long_fn),
        "long_parameter_list": len(long_params),
        "large_class": len(large),
        "data_clump": len(clumps),
        "mysterious_name": len(named),
        "change_coupling": len(coupled),
    }
    total = sum(counts.values())
    kloc = code_lines / 1000 if code_lines else 0
    return {
        "tool": "lizard functions and signatures, git history; Fowler & Beck's smells as heuristics",
        "functions": len(fns),
        "classes": len(class_rows),
        "code_lines": code_lines,
        "counts": counts,
        "total": total,
        "per_kloc": round(total / kloc, 2) if kloc else None,
        "functions_with_smell_pct": round(100 * len({(f["file"], f["function"], f["line"]) for f in long_fn + long_params}
                                                   | {(n["file"], n["function"], n["line"]) for n in named}) / len(fns), 1)
                                    if fns else None,
        "also": {"lazy_class": len(lazy), "accepted_data_clump": len(accepted), "duplicated_code": duplicated_blocks, "hub_files": len(hubs),
                 "commits_in_window": len(sized)},
        "top": {
            "long_function": [slim(f, ["nloc"]) for f in long_fn[:TOP]],
            "long_parameter_list": [{**slim(f, []), "params": len(f["param_names"]),
                                     "names": [norm(p) for p in f["param_names"]]} for f in long_params[:TOP]],
            "large_class": large[:TOP],
            "data_clump": clumps[:TOP],
            "accepted_data_clump": accepted,
            "mysterious_name": named[:TOP],
            "change_coupling": coupled[:TOP],
            "lazy_class": lazy[:TOP],
            "hub_files": sorted(({"file": f, "commits": changes[f], "share_pct": round(100 * changes[f] / len(sized), 1)}
                                 for f in hubs), key=lambda h: -h["commits"])[:TOP],
        },
        "thresholds": {
            "long_function": f"over {LONG_FUNCTION_NLOC} lines of code",
            "long_parameter_list": f"{LONG_PARAMS}+ parameters, constructors excluded",
            "large_class": f"over {LARGE_CLASS_NLOC} lines or over {LARGE_CLASS_METHODS} methods",
            "data_clump": (f"{CLUMP_SIZE}+ parameter names shared by {CLUMP_MIN_FUNCTIONS}+ functions (hook callbacks "
                           f"left out; a clump a constructor takes whole already has its value object)"),
            "mysterious_name": (f"placeholder names (tmp, foo, obj, data2 ...), or one-letter names beyond i, j, k, x, y, "
                                f"e, a, b in functions over {SHORT_NAME_SCOPE} lines"),
            "change_coupling": (f"files in different folders changed together {COUPLING_MIN_TOGETHER}+ times, in "
                                f"{int(100 * COUPLING_MIN_SHARE)}%+ of the commits touching the less-changed one "
                                f"(commits over {COUPLING_MAX_FILES} files skipped; hub files in over "
                                f"{int(100 * hub_share)}% of commits left out)"),
        },
        "not_measured": {"primitive_obsession": "needs type information that lizard doesn't provide"},
    }


_SOURCE: dict = {}
# The signature's first "(" opens straight into "{": `function X({` or `({ a }) =>`.
DESTRUCTURED = re.compile(r"\(\s*\{")


def destructured(path, line: int) -> bool:
    """Whether the JS/TS function starting at `line` takes one destructured
    object, `({ a, b }) =>` or `function X({ a, b })`, looked up in its source."""
    if path.suffix not in (".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"):
        return False
    if path not in _SOURCE:
        try:
            _SOURCE.clear()  # one file at a time: lizard lists a file's functions together
            _SOURCE[path] = path.read_text(errors="replace").splitlines()
        except OSError:
            return False
    head = " ".join(_SOURCE[path][max(0, line - 1):line + 1])
    return bool(DESTRUCTURED.match(head[head.find("("):])) if "(" in head else False
