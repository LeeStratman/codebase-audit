// Shared helpers and the grading model: METRICS, CATEGORIES and reportCard.
// The React views (src/) and the Reference page read them; the data store
// (src/lib/store.ts) sets DATA and CONTRIB.
'use strict';

const TIER_ORDER = ['pilot', 'team', 'maintenance', 'dormant', 'org-solo', 'archived'];

// ---- helpers ---------------------------------------------------------------

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, digits) => (v == null ? '—' : typeof v === 'number' ? v.toLocaleString(undefined, digits != null ? { maximumFractionDigits: digits } : {}) : esc(v));
const pct = (v) => (v == null ? '—' : `${num(v, 1)}%`);

// A step's result when it ran; null when it was skipped, errored or is absent.
function step(s, name) {
  const r = s?.results?.[name];
  return r && (r.status === undefined || r.status === 'ok') ? r : null;
}
const latest = (t) => t.runs[t.runs.length - 1];
// The web step's result for grading speed: a local build (web.serve) has no CDN, caching or real content.
const livePerf = (s) => { const w = step(s, 'web'); return w && w.source !== 'local' ? w : null; };

// ---- metrics: one definition drives the table, tiles and colour bands -----
// band(v) returns 'good' | 'warn' | 'bad'. Bands are this dashboard's own
// starting thresholds, not an industry standard; adjust them here.

const lowBand = (good, warn) => Object.assign((v) => (v <= good ? 'good' : v <= warn ? 'warn' : 'bad'),
  { desc: `Good: ${good} or less. Watch: up to ${warn}. Act: above ${warn}.` });
const highBand = (good, warn) => Object.assign((v) => (v >= good ? 'good' : v >= warn ? 'warn' : 'bad'),
  { desc: `Good: ${good} or more. Watch: ${warn} to ${good}. Act: below ${warn}.` });

const METRICS = [
  { id: 'sloc', why: 'Size of the codebase, for context: bigger repositories carry more risk and need more care. Not graded.', label: 'SLOC', help: 'Production lines of code (non-blank)',
    get: (s) => step(s, 'size')?.prod?.sloc_total },
  { id: 'ccn', why: 'Cyclomatic complexity counts the paths through a function (each if, loop, case, && or ||). Higher means harder to read and test.', label: 'Mean CCN', help: 'Mean cyclomatic complexity per function (lizard)', digits: 2,
    get: (s) => step(s, 'complexity')?.ccn_mean, band: lowBand(3, 5) },
  { id: 'ccn10', why: 'Functions with more than 10 paths are where bugs cluster and changes go wrong. The share matters more than the average.', label: 'CCN>10', help: 'Share of functions with complexity above 10', fmt: pct,
    get: (s) => step(s, 'complexity')?.pct_ccn_gt_10, band: lowBand(3, 6) },
  { id: 'dup', why: 'Copy-pasted code means a fix has to be made in several places, and one is usually missed. Includes some import/header boilerplate.', label: 'Duplication', help: 'Duplicated code rate (lizard, includes import boilerplate)', fmt: pct,
    get: (s) => step(s, 'duplication')?.duplicate_rate_pct, band: lowBand(5, 15) },
  { id: 'phpcs', why: "Breaches of the WordPress/PHP coding standard that a formatter can't fix: escaping, naming, i18n, deprecated PHP. Formatting is excluded.", label: 'PHPCS/KLOC', help: 'PHPCS errors per 1,000 PHP lines, excluding formatting a fixer can apply', digits: 1,
    get: (s) => step(s, 'phpcs')?.non_formatting_errors_per_kloc, band: lowBand(10, 100) },
  { id: 'phpstan', why: "Type errors and likely bugs PHPStan finds without running the code: wrong argument types, undefined methods, impossible conditions. Missing-symbol errors from code the audit can't see are excluded.", label: 'PHPStan/KLOC', help: 'PHPStan level 6 errors per 1,000 PHP lines, excluding unresolved symbols', digits: 1,
    get: (s) => { const l = step(s, 'phpstan')?.by_level?.['6']; return l ? (l.per_kloc_excl_unresolved ?? l.per_kloc) : undefined; },
    band: lowBand(10, 50) },
  { id: 'mi', why: "phpmetrics' maintainability index combines size, complexity and comments per class into a 0-100+ score. Classes only, so procedural code isn't covered.", label: 'MI', help: 'Mean maintainability index of PHP classes (phpmetrics; 85+ good, under 65 hard to maintain)', digits: 1,
    get: (s) => step(s, 'phpmetrics')?.mi_mean, band: highBand(85, 65) },
  { id: 'cycles', why: 'Files or modules that depend on each other in a loop, from the architecture map (application-viewer). A loop means none of them can be changed, tested or reused on its own.', label: 'Cycles', help: 'Circular dependencies between modules and between files (application-viewer)',
    get: (s) => step(s, 'architecture')?.cycles, band: lowBand(0, 5) },
  { id: 'mmi', why: "Modularity Maturity Index (Lilienthal), 0-10: how well the code is split into modules and layers, kept free of cycles and built on consistent patterns. Only for class-based apps whose intended structure is written down; shown, not graded.", label: 'MMI', help: 'Modularity Maturity Index, 0-10 (reported, not graded)', digits: 1,
    get: (s) => step(s, 'mmi')?.mmi, band: highBand(8, 4) },
  { id: 'semgrep', why: "Semgrep's security and correctness rules for PHP, JS/TS and secrets: injection, XSS sinks, unsafe functions, hard-coded credentials.", label: 'Semgrep', help: 'Semgrep security and correctness findings',
    get: (s) => step(s, 'semgrep')?.findings, band: lowBand(0, 5) },
  { id: 'secrets', why: 'API keys, passwords and tokens gitleaks finds in the code as it is now. Each one should be rotated and removed.', label: 'Secrets now', help: 'Secrets found by gitleaks that are still in the current code (history total in the repo view)',
    get: (s) => step(s, 'secrets')?.in_current_tree ?? (step(s, 'secrets') ? 0 : undefined), band: lowBand(0, 0) },
  { id: 'npm', why: 'Known critical and high vulnerabilities in the npm packages the site ships to production, from npm audit.', label: 'npm crit+high', help: 'Critical and high npm advisories in production dependencies',
    get: (s) => { const n = step(s, 'dependencies')?.npm_audit_prod; return n && n.status === undefined ? (n.critical || 0) + (n.high || 0) : undefined; },
    band: lowBand(0, 5) },
  { id: 'composer', why: 'Known critical and high vulnerabilities in the Composer (PHP) packages the site ships to production, from composer audit --no-dev.', label: 'Composer crit+high', help: 'Critical and high Composer advisories in production dependencies',
    get: (s) => { const c = step(s, 'dependencies')?.composer_audit_prod; return c && c.status === undefined ? (c.by_severity?.critical || 0) + (c.by_severity?.high || 0) : undefined; },
    band: lowBand(0, 5) },
  { id: 'libs', why: 'Libraries copied into the repository (PHPMailer, Braintree SDK, jQuery) whose version has published vulnerabilities. No lockfile means no automated alert.', label: 'Copied libs', help: 'Copied-in libraries with known advisories',
    get: (s) => step(s, 'vendored_libs')?.with_advisories, band: lowBand(0, 0) },
  { id: 'tests', why: 'Lines of PHP/JS test code per line of PHP/JS production code. 0 means no automated tests were found.', label: 'Test:prod', help: 'PHP/JS test lines per PHP/JS production line', digits: 2,
    // PHP/JS only, so it matches the per-contributor rate (stylesheets aren't tested).
    // No production code: nothing to test, so no ratio.
    get: (s) => {
      const prod = codeSloc(s, 'prod');
      return prod && step(s, 'tests') ? codeSloc(s, 'tests') / prod : undefined;
    }, band: highBand(0.5, 0.01) },
  { id: 'commits', why: 'Commits in the last 365 days on all branches: how actively the repository is worked on. Not graded.', label: 'Commits 12mo', help: 'Commits in the last 365 days, all branches',
    get: (s) => step(s, 'git_health')?.window_stats?.commits },
  { id: 'bus', why: "The fewest people who wrote half the changed lines in the last year. 1 means one person's absence stalls the repository.", label: 'Bus factor', help: 'Fewest authors who wrote half the changed lines in the last year',
    get: (s) => step(s, 'git_health')?.window_stats?.bus_factor_lines, band: highBand(3, 2) },
  { id: 'unreleased', why: "Commits sitting on a development or stage branch that aren't in the audited (production) branch yet. A large number means work waiting to ship, or branches drifting apart.", label: 'Unreleased', help: 'Most commits on a development/stage branch not yet in the audited branch',
    get: (s) => { const u = step(s, 'git_health')?.unreleased; const v = u ? Object.values(u).map((x) => x.commits_not_in_audited_ref) : []; return v.length ? Math.max(...v) : undefined; },
    band: lowBand(10, 50) },
  { id: 'perf', why: "Lighthouse's performance score (0-100) for the live site's pages on a throttled mobile connection: how fast content appears and the page responds. Measures what is deployed today, not the audited commit. Not shown for a local build (web.serve): with no CDN, caching or real content its speed says little about the site.", label: 'Performance', help: 'Lighthouse performance score of the live pages (mobile, median of 3 runs)',
    get: (s) => livePerf(s)?.performance, band: highBand(90, 50) },
  { id: 'a11y', why: "Lighthouse's accessibility score (0-100): automated axe checks for contrast, labels, names, ARIA and structure, weighted by impact. Automated checks catch roughly a third of issues; a high score is necessary, not sufficient. For a repository with web.serve instead of web.urls, it's the audited commit run locally.", label: 'Accessibility', help: 'Lighthouse accessibility score of the live pages, or of a local build (web.serve)',
    get: (s) => step(s, 'web')?.accessibility, band: highBand(90, 50) },
  { id: 'ci', why: 'How many of lint, static analysis and automated tests CI runs by itself (on a push, pull request or deploy branch). Read from the CI configuration; scripts like `make ci` or `composer check` are followed to what they run.', label: 'CI checks', help: 'Of lint, static analysis and tests, how many CI runs automatically (0-3)',
    get: (s) => step(s, 'practices')?.ci?.ci_check_count, band: highBand(3, 1) },
  { id: 'ai', why: 'Share of the AI steering checks that pass: CLAUDE.md or AGENTS.md at the root that says how to build, run and test, covers conventions, is more than a stub, and names only paths and commands that exist. Read from files; says the topics are covered, not that the advice is right. Not graded.', label: 'AI steering', help: 'Share of AI steering checks passed (guidance step)', fmt: pct,
    get: (s) => step(s, 'guidance')?.ai_pct, band: highBand(80, 40) },
  { id: 'docs', why: "Share of the documentation checks that apply which pass: README purpose, run and test sections, CONTRIBUTING, CODEOWNERS, a pull request template, and LICENSE and SECURITY for public repositories, a CHANGELOG for released ones. Not graded.", label: 'Docs', help: 'Share of applicable documentation checks passed (guidance step)', fmt: pct,
    get: (s) => step(s, 'guidance')?.docs_pct, band: highBand(80, 50) },
];
const yesNo = (v) => (v == null ? '—' : v ? 'yes' : 'no');

// ---- report card: letter grades per category -----------------------------
// Each measure has thresholds for A, B, C and D (anything worse is F), set
// here as this audit's own targets, not an industry standard, calibrated so
// they separate these repositories. A category is the average of its
// measures, capped by any 'cap' measure: one leaked secret fails Security
// however clean the rest is. Overall is the average of categories.

const LETTERS = ['F', 'D', 'C', 'B', 'A'];
const low = (a, b, c, d) => ({ dir: 'low', t: [a, b, c, d] });   // lower is better
const high = (a, b, c, d) => ({ dir: 'high', t: [a, b, c, d] }); // higher is better

function gradeOf(v, scale) {
  const [a, b, c, d] = scale.t;
  const ok = (x) => (scale.dir === 'low' ? v <= x : v >= x);
  return ok(a) ? 4 : ok(b) ? 3 : ok(c) ? 2 : ok(d) ? 1 : 0;
}
const gpaLetter = (g) => (g == null ? '—' : g >= 3.5 ? 'A' : g >= 2.5 ? 'B' : g >= 1.5 ? 'C' : g >= 0.5 ? 'D' : 'F');
const perK = (n, sloc) => (n == null || !sloc ? undefined : (1000 * n) / sloc);
const phpSloc = (s) => step(s, 'size')?.prod?.sloc_by_language?.php;
// PHP and JS/TS lines, stylesheets left out: what semgrep and the tests ratio are
// rated against, the same lines lib/contrib/grades.py credits to each person.
const codeSloc = (s, kind = 'prod') => {
  const l = step(s, 'size')?.[kind]?.sloc_by_language;
  return l ? (l.php || 0) + (l['js/ts'] || 0) : undefined;
};
const metric = (id) => METRICS.find((m) => m.id === id).get;
// Share of feature-sized changes with a Jira key in a commit or branch name
// (from the contributor pipeline, latest year); commit messages alone otherwise.
// A past audit or trend snapshot uses the year its code is from, not the latest.
function trackedPct(s) {
  const year = Number((s.commit_date || '').slice(0, 4)) || Infinity;
  const rows = (CONTRIB?.team?.tracked_work || []).filter((r) => r.target === s.target && r.feature_changes >= 3 && Number(r.year) <= year);
  if (rows.length) return rows.sort((a, b) => Number(b.year) - Number(a.year))[0].pct;
  return step(s, 'git_health')?.window_stats?.ticket_ref_pct;
}

// Whether a phpcs result came from a ruleset with escaping, nonce and
// sanitising sniffs. Reports from before `security_sniffs` existed fall back
// to the tool description: the PSR-12 ruleset has none of those sniffs.
function phpcsHasSecuritySniffs(r) {
  return r.security_sniffs ?? !String(r.tool || '').startsWith('PHPCS PSR-12');
}

// PHPCS security errors per 1,000 PHP lines; undefined ("not measured") when
// PHPCS didn't run or its ruleset couldn't find security errors at all.
function phpcsSecurityPerK(s) {
  const r = step(s, 'phpcs');
  if (!r || !phpcsHasSecuritySniffs(r)) return undefined;
  return perK(r.by_category?.security?.errors ?? 0, phpSloc(s));
}

// What each person's share of a measure is rated against (lib/contrib/grades.py
// counts lines in the files the audit measured, credited by blame).
const phpLines = (c) => c.php_lines || 0;
const jsLines = (c) => c.js_lines || 0;
const codeLines = (c) => phpLines(c) + jsLines(c);
const tsLines = (c) => c.ts_lines || 0;
// ESLint security findings are graded only from reports that carry
// security_per_kloc: older ones still count detect-non-literal-fs-filename,
// which flagged every fs call with a variable path.

// ESLint findings other than eslint-plugin-security's, per 1,000 JS/TS lines.
// Reports from before the split carry only the total.
function eslintCorrectnessPerK(s) {
  const r = step(s, 'js_lint');
  if (!r) return undefined;
  return r.correctness_per_kloc ?? perK((r.findings || 0) - (r.security_findings || 0), step(s, 'size')?.prod?.sloc_by_language?.['js/ts']);
}

// Lines each Correctness measure covers, so a repository that is mostly
// TypeScript isn't graded half on its one PHP file. ESLint and tsc share the
// TypeScript lines when both are graded. `lines` is {php, js, ts}; `graded`
// the ids of the measures in the category that have a grade.
const WEIGHT = {
  php: (l) => l.php || 0,
  eslint: (l, graded) => (l.js || 0) - (graded.has('tsc') ? (l.ts || 0) / 2 : 0),
  tsc: (l) => (l.ts || 0) / 2,
};
const repoLines = (s) => ({ php: phpSloc(s), js: step(s, 'size')?.prod?.sloc_by_language?.['js/ts'], ts: step(s, 'typecheck')?.sloc });
const personLines = (c) => ({ php: phpLines(c), js: jsLines(c), ts: tsLines(c) });

// A measure with `person` is also graded per contributor (personReportCard):
// base(counts) is the code it's rated against, get(counts) the value on the
// same scale, any(counts) true when it applies however little code they own.
const CATEGORIES = [
  { id: 'security', label: 'Security', what: 'Leaked secrets, vulnerable libraries and dependencies, and risky code patterns.', measures: [
    { label: 'Secrets in current code', get: metric('secrets'), person: { base: codeLines, get: (c) => c.secrets || 0, any: (c) => c.secrets > 0 }, cap: true, scale: low(0, 0, 0, 0), fmt: (v) => num(v) },
    { label: 'Copied-in libraries with known advisories', get: metric('libs'), cap: true, scale: low(0, 0, 0, 1), fmt: (v) => num(v) },
    { label: 'npm critical + high advisories (production)', get: metric('npm'), cap: true, scale: low(0, 2, 5, 15), fmt: (v) => num(v) },
    { label: 'Composer critical + high advisories (production)', get: metric('composer'), cap: true, scale: low(0, 2, 5, 15), fmt: (v) => num(v) },
    { label: 'Semgrep findings per 1,000 PHP/JS lines', get: (s) => perK(step(s, 'semgrep')?.findings, codeSloc(s)), person: { base: codeLines, get: (c) => perK(c.semgrep || 0, codeLines(c)) }, scale: low(0.1, 0.5, 1, 2), fmt: (v) => num(v, 2) },
    { label: 'ESLint security findings per 1,000 JS/TS lines', get: (s) => step(s, 'js_lint')?.security_per_kloc, person: { base: jsLines, get: (c) => perK(c.eslint_security || 0, c.js_lines) }, scale: low(0.5, 1, 2, 4), fmt: (v) => num(v, 2) },
    { label: 'PHPCS security errors per 1,000 PHP lines', get: phpcsSecurityPerK, person: { base: phpLines, get: (c) => perK(c.phpcs_security || 0, c.php_lines) }, scale: low(5, 15, 30, 50), fmt: (v) => num(v, 1) },
  ] },
  { id: 'correctness', label: 'Correctness', what: 'Likely bugs found by static analysis: type errors, undefined names, unreachable code. Each measure counts in proportion to the code it covers.', weighted: true, measures: [
    { id: 'phpstan', label: 'PHPStan errors per 1,000 PHP lines', get: metric('phpstan'), weight: WEIGHT.php, person: { base: phpLines, get: (c) => perK(c.phpstan || 0, c.php_lines) }, scale: low(10, 30, 60, 100), fmt: (v) => num(v, 1) },
    { id: 'eslint', label: 'ESLint findings per 1,000 JS/TS lines (security rules graded under Security)', get: eslintCorrectnessPerK, weight: WEIGHT.eslint, person: { base: jsLines, get: (c) => perK(c.eslint || 0, c.js_lines) }, scale: low(5, 10, 20, 40), fmt: (v) => num(v, 1) },
    { id: 'tsc', label: 'TypeScript type errors per 1,000 TS lines (tsc)', get: (s) => step(s, 'typecheck')?.per_kloc, weight: WEIGHT.tsc, person: { base: tsLines, get: (c) => perK(c.tsc || 0, c.ts_lines) }, scale: low(1, 5, 15, 30), fmt: (v) => num(v, 1) },
  ] },
  { id: 'maintainability', label: 'Maintainability', what: 'How easy the code is to change: complexity, duplication, class maintainability.', measures: [
    { label: 'Functions with complexity over 10', get: metric('ccn10'), person: { base: (c) => c.functions || 0, unit: 'functions', min: 'min_functions', get: (c) => (100 * (c.ccn10 || 0)) / c.functions }, scale: low(3, 6, 10, 15), fmt: pct },
    { label: 'Duplicated code', get: metric('dup'), person: { base: codeLines, get: (c) => (100 * (c.dup_lines || 0)) / codeLines(c) }, scale: low(3, 5, 10, 15), fmt: pct },
    { label: 'Maintainability index of PHP classes', get: metric('mi'), scale: high(85, 75, 65, 55), fmt: (v) => num(v, 1) },
    { label: 'Code smells per 1,000 lines', get: (s) => step(s, 'smells')?.per_kloc, scale: low(0.75, 1.25, 2, 3), fmt: (v) => num(v, 2) },
  ] },
  { id: 'standards', label: 'Standards', what: 'WordPress/PHP coding-standard errors, formatting excluded.', measures: [
    { label: 'PHPCS errors per 1,000 PHP lines (no formatting)', get: metric('phpcs'), person: { base: phpLines, get: (c) => perK(c.phpcs || 0, c.php_lines) }, scale: low(25, 75, 150, 250), fmt: (v) => num(v, 1) },
  ] },
  { id: 'testing', label: 'Testing', what: 'Automated tests relative to production code.', measures: [
    { label: 'PHP/JS test lines per production line', get: metric('tests'), person: { base: codeLines, get: (c) => (c.test_lines || 0) / codeLines(c) }, scale: high(0.5, 0.25, 0.1, 0.02), fmt: (v) => num(v, 2) },
  ] },
  { id: 'delivery', label: 'Delivery', what: 'What CI checks before code ships, and the repository basics that make builds repeatable: lockfiles, pinned runtimes, ignored .env files, setup docs, shared standards.', measures: [
    { label: 'CI checks run automatically (lint, static analysis, tests)', get: metric('ci'), scale: high(3, 2, 1, 1), fmt: (v) => `${num(v)} of 3` },
    { label: 'Production deploy waits on checks', get: (s) => { const g = step(s, 'practices')?.ci?.production_deploy_gated; return g == null ? undefined : Number(g); }, cap: true, scale: high(1, 1, 1, 1), fmt: (v) => yesNo(v) },
    { label: 'Repository practices in place', get: (s) => step(s, 'practices')?.hygiene_pct, scale: high(90, 75, 50, 25), fmt: pct },
  ] },
  { id: 'performance', label: 'Performance', what: 'How fast the live site loads on a phone (Lighthouse, mobile). Only for repositories with web.urls in targets.json: a local build (web.serve) is measured but not graded.', measures: [
    { label: 'Lighthouse performance score', get: metric('perf'), scale: high(90, 75, 50, 35), fmt: (v) => num(v) },
    { label: 'Largest contentful paint (seconds)', get: (s) => { const v = livePerf(s)?.lcp_ms; return v == null ? undefined : v / 1000; }, scale: low(2.5, 4, 6, 8), fmt: (v) => `${num(v, 1)} s` },
  ] },
  { id: 'accessibility', label: 'Accessibility', what: 'Automated accessibility checks on the live site (Lighthouse/axe), or on the audited commit run locally for repositories with web.serve. Catches part of what a manual review would.', measures: [
    { label: 'Lighthouse accessibility score', get: metric('a11y'), scale: high(95, 90, 80, 70), fmt: (v) => num(v) },
    { label: 'Kinds of critical or serious issue across the site (crawl)', get: (s) => { const a = step(s, 'a11y'); return a ? (a.rules || []).filter((x) => x.impact === 'critical' || x.impact === 'serious').length : undefined; }, scale: low(2, 4, 8, 12), fmt: (v) => num(v) },
    { label: 'Keyboard traps (crawl)', get: (s) => step(s, 'a11y')?.keyboard_traps, cap: true, capOnly: true, scale: low(0, 0, 0, 0), fmt: (v) => num(v) },
  ] },
  { id: 'team', label: 'Team & process', what: 'Knowledge spread, traceable and reviewable changes, release flow. Not graded for repositories with no commits in a year.', active: true, measures: [
    { label: 'Bus factor (authors who wrote half the lines)', get: metric('bus'), scale: high(3, 2, 1, 1), fmt: (v) => num(v) },
    { label: 'Changes with a Jira key (branch or commit)', get: trackedPct, scale: high(80, 60, 40, 20), fmt: pct },
    { label: 'Commits over 400 lines', get: (s) => step(s, 'git_health')?.window_stats?.commits_over_400_lines_pct, scale: low(5, 10, 20, 30), fmt: pct },
    { label: 'Commits waiting on a development branch', get: metric('unreleased'), scale: low(10, 25, 50, 100), fmt: (v) => num(v) },
  ] },
];

// A category's grade from its graded measures: their average, capped by the
// worst `cap` measure.
// With `lines` ({php, js, ts}), measures with a `weight` count in proportion
// to the lines they cover; otherwise each counts the same.
function combineMeasures(ms, lines) {
  const graded = ms.filter((m) => m.pts != null);
  // capOnly measures (keyboard traps) can only pull a grade down, never lift the average.
  const averaged = graded.filter((m) => !m.capOnly);
  const ids = new Set(averaged.map((m) => m.id));
  const ws = averaged.map((m) => (lines && m.weight ? Math.max(0, m.weight(lines, ids)) : 1));
  const total = ws.reduce((a, w) => a + w, 0);
  const avg = !averaged.length ? null
    : total > 0 ? averaged.reduce((a, m, i) => a + m.pts * ws[i], 0) / total
      : averaged.reduce((a, m) => a + m.pts, 0) / averaged.length;
  const capping = graded.filter((m) => m.cap).sort((a, b) => a.pts - b.pts)[0];
  const pts = avg == null ? null : Math.min(avg, capping ? capping.pts : avg);
  const cappedBy = capping && avg != null && capping.pts < avg ? capping.label : null;
  return { measures: ms, pts, letter: gpaLetter(pts), capped: !!cappedBy, cappedBy };
}

function reportCard(s) {
  const cats = CATEGORIES.map((c) => {
    // 'active' categories need commit history: say whether it's missing or the repository is idle.
    const gh = step(s, 'git_health');
    const notGraded = !c.active ? null
      : !gh ? 'Not graded: commit history wasn’t measured in this audit.'
        : gh.window_stats?.commits > 0 ? null : 'Not graded: no commits in the last year.';
    const ms = notGraded ? [] : c.measures.map((m) => {
      const v = m.get(s);
      return { ...m, value: v, pts: v == null || Number.isNaN(v) ? null : gradeOf(v, m.scale) };
    });
    return { ...c, ...combineMeasures(ms, c.weighted ? repoLines(s) : null), notGraded };
  });
  const scored = cats.filter((c) => c.pts != null);
  const gpa = scored.length ? scored.reduce((a, c) => a + c.pts, 0) / scored.length : null;
  return { cats, gpa, overall: gpaLetter(gpa) };
}

const target = (m) => `${m.scale.dir === 'low' ? '≤' : '≥'} ${m.fmt(m.scale.t[0])}`;

function metricTip(m) {
  return [m.help + '.', m.why, m.band?.desc].filter(Boolean).join('\n\n');
}

const COLUMN_TIPS = {
  target: ['Repository', 'The repository audited. Click a name for its full report card and details.'],
  tier: ['Tier', 'How actively the repository is maintained, from targets.json: pilot and team repositories are worked on daily; maintenance gets occasional fixes; dormant gets none; org-solo is one person\'s; archived is no longer in production (shown for reference).'],
  overall: ['Overall', 'The average of the category grades, counting A as 4, B 3, C 2, D 1 and F 0. The number beside it is that average (a GPA). Categories that don\'t apply are left out.'],
  trend: ['Trend', 'The code grade over time: the overall grade without the live-site categories (only today\'s audit loads the site), at each quarter-end snapshot from bin/trend and each regular audit. The number is the change since about a year ago (or the oldest point): ▲ better, ▼ worse, ▶ steady (under 0.15). — means one audit only; run bin/trend to add past quarters.'],
  asof: ['Code as of', 'Date of the commit that was audited, on the production branch. Re-run the audit to refresh it.'],
};

// ---- state -----------------------------------------------------------------

let DATA = null;
let CONTRIB = null;

// ---- report card by contributor: the repository's grades, rated on the code each person owns

function personReportCard(counts, s) {
  const G = CONTRIB?.grades || {};
  const cats = CATEGORIES.filter((c) => c.measures.some((m) => m.person)).map((c) => {
    const ms = c.measures.filter((m) => m.person).map((m) => {
      const p = m.person;
      const base = p.base(counts);
      const enough = base >= (G[p.min || 'min_lines'] ?? (p.min ? 10 : 500));
      const v = m.get(s) != null && (enough || p.any?.(counts)) ? p.get(counts) : undefined;
      return { ...m, value: v, base, enough, pts: v == null || Number.isNaN(v) ? null : gradeOf(v, m.scale) };
    });
    return { ...c, ...combineMeasures(ms, c.weighted ? personLines(counts) : null) };
  });
  const scored = cats.filter((c) => c.pts != null);
  const gpa = scored.length ? scored.reduce((a, c) => a + c.pts, 0) / scored.length : null;
  return { cats, gpa, overall: gpaLetter(gpa) };
}
