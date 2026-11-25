"""File risk: where the next production fixes are most likely to land.

For each production code file: recent churn, recent authors, past fixes,
past production-bug fixes, size, complexity and age. A logistic model of
"a fix commit will touch this file within horizon_months" is fitted on the
snapshot 2×horizon ago (outcome: the following horizon), and tested on the
snapshot 1×horizon ago against what actually happened since. The test says
how much better than chance, and than churn or size alone, the ranking is.
The model is then refitted on the most recent full window and applied to
production today. Pooled across targets: one repository has too few fixes
to fit on its own.

A fix commit is a commit linked to a counted production bug or with a fix
word in its subject (risk.common.fix_commits). Fix-worded commits are a
noisy proxy, which is why the backtest matters more than the score.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import math
from collections import defaultdict

from audit import VENV_BIN, nonblank_lines
from contrib.bugs import NOISE_RE
from risk.common import code_hash, CFG, Target, cfg_hash, fix_commits, months_ago, run, snapshot

H = CFG["hotspots"]
FX = CFG["fixes"]
FEATURES = ["churn_12m", "authors_12m", "fixes_24m", "bug_fixes", "nloc", "ccn_sum", "ccn_max", "age_days"]


def complexity(ctx, files: list[str]) -> dict[str, dict]:
    out = {f: {"ccn_sum": 0, "ccn_max": 0, "functions": 0} for f in files}
    for i in range(0, len(files), 400):
        chunk = files[i:i + 400]
        text = run([VENV_BIN / "lizard", "--csv", *[ctx.src / f for f in chunk]])
        prefix = str(ctx.src.resolve()) + "/"
        for r in csv.reader(io.StringIO(text)):
            if len(r) < 7 or not r[1].isdigit():
                continue
            path = r[6]
            path = path[len(prefix):] if path.startswith(prefix) else path.split("/src/", 1)[-1]
            if path in out:
                ccn = int(r[1])
                o = out[path]
                o["ccn_sum"] += ccn - 1  # decision points beyond the first path
                o["ccn_max"] = max(o["ccn_max"], ccn)
                o["functions"] += 1
    for f in files:
        out[f]["nloc"] = nonblank_lines(ctx.src / f)
    return out


def history(con, t: Target):
    """Per commit: date, author, whether it counts as work; per commit, its code paths."""
    commits = {}
    for c in con.execute("SELECT sha, date, author, merge, bulk, subject FROM commits WHERE target = ?", (t.name,)):
        commits[c["sha"]] = {"date": c["date"][:10], "author": c["author"],
                             "work": not (c["merge"] or c["bulk"] or NOISE_RE.search(c["subject"]))}
    paths = defaultdict(list)
    for r in con.execute("SELECT sha, path FROM commit_files WHERE target = ?", (t.name,)):
        if t.code_path(r["path"]):
            paths[r["sha"]].append(r["path"])
    return commits, paths


def features_at(t: Target, ctx, day: str, rev: str, commits, paths, fixes) -> dict[str, dict]:
    files = t.prod_code(ctx)
    comp = complexity(ctx, files)
    reach = t.reachable(rev)
    d12, d24 = months_ago(12, dt.date.fromisoformat(day)), months_ago(24, dt.date.fromisoformat(day))
    feats = {f: {"churn_12m": 0, "authors": set(), "fixes_24m": 0, "bug_fixes": 0, "first": None} for f in files}
    for sha in reach:
        c = commits.get(sha)
        if not c or not c["work"] or c["date"] > day:
            continue
        fx = fixes.get(sha)
        for p in paths.get(sha, ()):
            f = feats.get(p)
            if f is None:
                continue
            f["first"] = min(f["first"] or c["date"], c["date"])
            if c["date"] > d12:
                f["churn_12m"] += 1
                f["authors"].add(c["author"])
            if fx and fx["files"] <= FX["max_files"]:
                if c["date"] > d24:
                    f["fixes_24m"] += 1
                if fx["precise"]:
                    f["bug_fixes"] += 1
    out = {}
    for p, f in feats.items():
        age = (dt.date.fromisoformat(day) - dt.date.fromisoformat(f["first"])).days if f["first"] else 3650
        out[p] = {"churn_12m": f["churn_12m"], "authors_12m": len(f["authors"]), "fixes_24m": f["fixes_24m"],
                  "bug_fixes": f["bug_fixes"], "age_days": max(age, 0), **comp[p]}
    return out


def outcome(paths, fixes, start: str, end: str) -> set[str]:
    hit = set()
    for sha, fx in fixes.items():
        if start < fx["date"] <= end and fx["files"] <= FX["max_files"]:
            hit.update(paths.get(sha, ()))
    return hit


def snapshot_days() -> list[tuple[str, str, str]]:
    """(label, day, outcome end) per past snapshot, oldest first."""
    h = H["horizon_months"]
    out = []
    for i in range(H["snapshots"], 0, -1):
        day = months_ago(i * h)
        end = months_ago((i - 1) * h) if i > 1 else dt.date.today().isoformat()
        out.append((f"s{i * h}m", day, end))
    return out


def target_data(con, t: Target, cached, log=print) -> dict:
    """Feature rows per past snapshot (with what a fix touched in the following
    horizon) and for production today."""
    today = dt.date.today().isoformat()
    snaps = snapshot_days()
    fixes = fix_commits(con, t)

    def build():
        commits, paths = history(con, t)
        rows = {}
        for label, day, end in [*snaps, ("now", today, None)]:
            rev = t.sha if label == "now" else t.rev_at(day)
            if not rev:
                continue
            ctx = t.ctx() if label == "now" else snapshot(t, rev, f"snap-{label}")
            feats = features_at(t, ctx, day, rev, commits, paths, fixes)
            hit = outcome(paths, fixes, day, end) if end else set()
            rows[label] = [{"target": t.name, "path": p, **v, "y": int(p in hit)} for p, v in feats.items()]
        return rows

    key = cfg_hash(code_hash(__file__), H, FX, snaps, sorted((s, f["strength"]) for s, f in fixes.items()))
    rows = cached("hotspots", t, key, build)
    past = [v for k, v in rows.items() if k != "now"]
    log(f"    {t.name}: {len(past)} snapshots, {sum(r['y'] for v in past for r in v)} file-fixes to learn from, "
        f"{len(rows.get('now', []))} files now")
    return rows


# ---- logistic regression (no numpy here) -------------------------------------

def vec(r: dict) -> list[float]:
    return [math.log1p(r[f]) for f in FEATURES]


def standardize(X):
    n, k = len(X), len(X[0])
    mu = [sum(x[j] for x in X) / n for j in range(k)]
    sd = [math.sqrt(sum((x[j] - mu[j]) ** 2 for x in X) / n) or 1.0 for j in range(k)]
    return mu, sd


def solve(A, b):
    n = len(A)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        if abs(M[c][c]) < 1e-12:
            continue
        for r in range(n):
            if r != c:
                f = M[r][c] / M[c][c]
                for j in range(c, n + 1):
                    M[r][j] -= f * M[c][j]
    return [M[i][n] / M[i][i] if abs(M[i][i]) > 1e-12 else 0.0 for i in range(n)]


def fit(rows: list[dict], ridge: float = 1.0, iters: int = 25) -> dict:
    X = [vec(r) for r in rows]
    y = [r["y"] for r in rows]
    mu, sd = standardize(X)
    Z = [[1.0] + [(x[j] - mu[j]) / sd[j] for j in range(len(mu))] for x in X]
    k = len(Z[0])
    w = [0.0] * k
    base = sum(y) / len(y)
    w[0] = math.log(base / (1 - base)) if 0 < base < 1 else 0.0
    for _ in range(iters):
        g = [0.0] * k
        Hm = [[0.0] * k for _ in range(k)]
        for z, yi in zip(Z, y):
            s = sum(a * b for a, b in zip(w, z))
            p = 1 / (1 + math.exp(-max(min(s, 30), -30)))
            d = p * (1 - p)
            for i in range(k):
                g[i] += (yi - p) * z[i]
                zi = d * z[i]
                for j in range(i, k):
                    Hm[i][j] += zi * z[j]
        for i in range(k):
            for j in range(i):
                Hm[i][j] = Hm[j][i]
            if i:
                g[i] -= ridge * w[i]
                Hm[i][i] += ridge
        step = solve(Hm, g)
        w = [a + b for a, b in zip(w, step)]
        if max(abs(s) for s in step) < 1e-6:
            break
    return {"w": w, "mu": mu, "sd": sd}


def predict(m: dict, r: dict) -> float:
    x = vec(r)
    s = m["w"][0] + sum(m["w"][j + 1] * (x[j] - m["mu"][j]) / m["sd"][j] for j in range(len(x)))
    return 1 / (1 + math.exp(-max(min(s, 30), -30)))


def auc(scores: list[float], y: list[int]) -> float | None:
    pos = sum(y)
    neg = len(y) - pos
    if not pos or not neg:
        return None
    order = sorted(range(len(y)), key=lambda i: scores[i])
    rank_sum, i = 0.0, 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and scores[order[j + 1]] == scores[order[i]]:
            j += 1
        avg = (i + j) / 2 + 1
        rank_sum += sum(avg for k in range(i, j + 1) if y[order[k]])
        i = j + 1
    return round((rank_sum - pos * (pos + 1) / 2) / (pos * neg), 3)


def capture(scores: list[float], y: list[int], share: float) -> float | None:
    """Share of fixed files that fall in the top `share` of files by score."""
    pos = sum(y)
    if not pos:
        return None
    k = max(1, int(len(y) * share))
    top = sorted(range(len(y)), key=lambda i: -scores[i])[:k]
    return round(sum(y[i] for i in top) / pos, 3)


def evaluate(scores, y) -> dict:
    return {"auc": auc(scores, y), "top10_captures": capture(scores, y, 0.10), "top20_captures": capture(scores, y, 0.20)}


def model(per_target: dict[str, dict]) -> dict:
    labels = [label for label, _, _ in snapshot_days()]
    test_labels = labels[-H["test_snapshots"]:]
    train_labels = labels[:-H["test_snapshots"]]
    pick = lambda ls: [r for v in per_target.values() for l in ls for r in v.get(l, [])]  # noqa: E731
    train, test, now = pick(train_labels), pick(test_labels), pick(["now"])
    if not train or sum(r["y"] for r in train) < 10 or sum(r["y"] for r in test) < 5:
        return {"status": "skipped", "now": [],
                "reason": f"too little fix history to fit and test a model ({sum(r['y'] for r in train)} training, "
                          f"{sum(r['y'] for r in test)} test file-fixes)"}
    m = fit(train)
    y = [r["y"] for r in test]
    backtest = {
        "train_snapshots": train_labels, "test_snapshots": test_labels,
        "train_files": len(train), "train_fixed": sum(r["y"] for r in train),
        "test_files": len(test), "test_fixed": sum(y),
        "model": evaluate([predict(m, r) for r in test], y),
        "churn_only": evaluate([r["churn_12m"] + r["nloc"] / 1e6 for r in test], y),
        "past_fixes_only": evaluate([r["fixes_24m"] + r["churn_12m"] / 1e3 for r in test], y),
        "size_only": evaluate([r["nloc"] for r in test], y),
        "by_target": {},
    }
    for name, v in per_target.items():
        rows = [r for l in test_labels for r in v.get(l, [])]
        yy = [r["y"] for r in rows]
        if sum(yy) >= 5:
            backtest["by_target"][name] = {"files": len(rows), "fixed": sum(yy),
                                           **evaluate([predict(m, r) for r in rows], yy)}
    every = train + test
    final = fit(every)  # every snapshot, applied to today
    weights = {f: round(final["w"][j + 1], 3) for j, f in enumerate(FEATURES)}
    scored = [{**{k: r[k] for k in ("target", "path", *FEATURES, "functions")}, "risk": round(predict(final, r), 4)}
              for r in now]
    scored.sort(key=lambda r: -r["risk"])
    return {"status": "ok", "backtest": backtest, "weights_standardized": weights,
            "base_rate": round(sum(r["y"] for r in every) / len(every), 4), "now": scored}
