// Shared helpers, grading and the step-card renderers the views use. Data comes
// from store.js; pages are assembled by views/ and shown by shell.js.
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
const letter = (pts) => (pts == null ? '—' : LETTERS[Math.max(0, Math.min(4, Math.round(pts)))]);
const gpaLetter = (g) => (g == null ? '—' : g >= 3.5 ? 'A' : g >= 2.5 ? 'B' : g >= 1.5 ? 'C' : g >= 0.5 ? 'D' : 'F');
const gradeCls = (l) => ({ A: 'good', B: 'good', C: 'warn', D: 'bad', F: 'bad' }[l] || 'na');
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

const gradeBadge = (l, title = '') => `<span class="grade ${gradeCls(l)}" title="${esc(title)}">${esc(l)}</span>`;
const target = (m) => `${m.scale.dir === 'low' ? '≤' : '≥'} ${m.fmt(m.scale.t[0])}`;



function repoReportCard(s) {
  const rc = reportCard(s);
  return `<section class="card wide rc-card"><h2>Report card ${gradeBadge(rc.overall)} <span class="note">${rc.gpa == null ? '' : `GPA ${rc.gpa.toFixed(2)} of 4`}</span></h2>
    <div class="rc-grid">${rc.cats.map((c) => `<div class="rc-cat">
      <div class="rc-head">${gradeBadge(c.letter)}<div><b>${esc(c.label)}</b><div class="note">${esc(c.what)}</div></div></div>
      ${c.measures.length ? `<table class="rc-measures"><tbody>${c.measures.map((m) => `<tr><td class="text wrap"><span class="tip-target"${tipAttrs(m.label, `${c.label}. Target for an A: ${target(m)}; B ${m.scale.dir === 'low' ? '≤' : '≥'} ${m.fmt(m.scale.t[1])}; C ${m.scale.dir === 'low' ? '≤' : '≥'} ${m.fmt(m.scale.t[2])}; D ${m.scale.dir === 'low' ? '≤' : '≥'} ${m.fmt(m.scale.t[3])}; otherwise F.`)}>${esc(m.label)}</span></td><td>${m.value == null ? '—' : m.fmt(m.value)}</td><td>${m.pts == null ? '<span class="note">n/a</span>' : gradeBadge(LETTERS[m.pts])}</td><td class="note">A: ${target(m)}</td></tr>`).join('')}</tbody></table>` : `<p class="note">${esc(c.notGraded || 'Not measured in this audit.')}</p>`}
    </div>`).join('')}</div>
    <p class="note">Grades use this audit's own targets (in dashboard/public/legacy/app.js), not an industry standard. A category averages its measures (Correctness weights each by the lines it covers, so PHPStan counts for the PHP and ESLint and tsc share the JS/TS); in Security, secrets and vulnerable libraries or dependencies also cap the grade, and in Delivery a production deploy that doesn't wait on checks fails it. Overall averages the categories (A 4, B 3, C 2, D 1, F 0). — means the step didn't apply or didn't run.</p>
  </section>`;
}


// ---- column explanations: a styled tooltip on hover or keyboard focus ------
const tipAttrs = (title, body) => ` data-tip-title="${esc(title)}" data-tip="${esc(body)}" tabindex="0" aria-describedby="tip"`;

function metricTip(m) {
  return [m.help + '.', m.why, m.band?.desc].filter(Boolean).join('\n\n');
}

function categoryTip(c) {
  const lines = c.measures.map((m) => `• ${m.label} (A: ${target(m)})`);
  const caps = c.measures.filter((m) => m.cap).map((m) => m.label);
  return [c.what, `Graded on:\n${lines.join('\n')}`, (c.weighted ? 'The category averages its measures, weighted by the lines each covers' : 'The category averages its measures') + (caps.length ? `, and can grade no higher than ${caps.join(', ')}.` : '.')].join('\n\n');
}

const COLUMN_TIPS = {
  target: ['Repository', 'The repository audited. Click a name for its full report card and details.'],
  tier: ['Tier', 'How actively the repository is maintained, from targets.json: pilot and team repositories are worked on daily; maintenance gets occasional fixes; dormant gets none; org-solo is one person\'s; archived is no longer in production (shown for reference).'],
  overall: ['Overall', 'The average of the category grades, counting A as 4, B 3, C 2, D 1 and F 0. The number beside it is that average (a GPA). Categories that don\'t apply are left out.'],
  trend: ['Trend', 'The code grade over time: the overall grade without the live-site categories (only today\'s audit loads the site), at each quarter-end snapshot from bin/trend and each regular audit. The number is the change since about a year ago (or the oldest point): ▲ better, ▼ worse, ▶ steady (under 0.15). — means one audit only; run bin/trend to add past quarters.'],
  asof: ['Code as of', 'Date of the commit that was audited, on the production branch. Re-run the audit to refresh it.'],
};

function initTips() {
  const el = document.createElement('div');
  el.id = 'tip';
  el.setAttribute('role', 'tooltip');
  el.hidden = true;
  document.getElementById('legacy-layer').appendChild(el);
  const show = (t) => {
    el.innerHTML = `<b>${esc(t.dataset.tipTitle)}</b>${esc(t.dataset.tip).split('\n').map((l) => l ? `<span>${l}</span>` : '<i></i>').join('')}`;
    el.hidden = false;
    const r = t.getBoundingClientRect();
    const w = el.offsetWidth;
    el.style.left = `${Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - w - 8))}px`;
    el.style.top = `${r.bottom + window.scrollY + 6}px`;
  };
  const hide = () => { el.hidden = true; };
  document.addEventListener('mouseover', (e) => { const t = e.target.closest('[data-tip]'); if (t) show(t); else hide(); });
  document.addEventListener('focusin', (e) => { const t = e.target.closest('[data-tip]'); if (t) show(t); });
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, { passive: true });
}

function metricCell(m, s) {
  const v = m.get(s);
  if (v == null) return '<td class="na">—</td>';
  const cls = m.band ? m.band(v) : '';
  const text = m.fmt ? m.fmt(v) : num(v, m.digits);
  return `<td class="${cls}">${text}</td>`;
}

// ---- state -----------------------------------------------------------------

let DATA = null;
let CONTRIB = null;
const view = { tiers: [], q: '', sort: 'tier', dir: 1 }; // Raw numbers table on the Portfolio view



// ---- overview --------------------------------------------------------------

function sumOf(id) {
  const m = METRICS.find((x) => x.id === id);
  return DATA.targets.reduce((a, t) => a + (m.get(latest(t)) || 0), 0);
}

function tile(label, value, note, cls = '') {
  return `<div class="tile ${cls}"><div class="label">${esc(label)}</div><div class="value">${value}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>`;
}


function sortedTargets() {
  const order = Object.fromEntries(TIER_ORDER.map((t, i) => [t, i]));
  let rows = DATA.targets.map(latest);
  if (view.tiers.length) rows = rows.filter((s) => view.tiers.includes(s.tier));
  if (view.q) rows = rows.filter((s) => s.target.toLowerCase().includes(view.q.toLowerCase()));
  const key = (s) => {
    if (view.sort === 'target') return s.target;
    if (view.sort === 'tier') return order[s.tier] ?? 99;
    return METRICS.find((m) => m.id === view.sort).get(s);
  };
  return rows.sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka == null && kb == null) return a.target.localeCompare(b.target);
    if (ka == null) return 1;
    if (kb == null) return -1;
    const c = typeof ka === 'string' ? ka.localeCompare(kb) : ka - kb;
    return c * view.dir || a.target.localeCompare(b.target);
  });
}

function scorecardTable() {
  const head = (id, label, help, cls = '') => {
    const on = view.sort === id;
    return `<th class="${cls} ${on ? 'sorted' : ''}" data-sort="${id}"${tipAttrs(label, help)}>${esc(label)}${on ? `<span class="arrow">${view.dir > 0 ? '▲' : '▼'}</span>` : ''}</th>`;
  };
  const rows = sortedTargets();
  return `<table>
    <thead><tr>
      ${head('target', 'Repository', COLUMN_TIPS.target[1])}
      ${head('tier', 'Tier', COLUMN_TIPS.tier[1], 'text')}
      <th class="text"${tipAttrs(...COLUMN_TIPS.asof)}>Code as of</th>
      ${METRICS.map((m) => head(m.id, m.label, metricTip(m))).join('')}
    </tr></thead>
    <tbody>${rows.map((s) => `<tr>
      <td><a href="#/repo/${encodeURIComponent(s.target)}">${esc(s.target)}</a></td>
      <td class="text tier">${esc(s.tier)}</td>
      <td class="text">${esc(s.ref === 'working-tree' ? 'worktree' : s.commit_date)}</td>
      ${METRICS.map((m) => metricCell(m, s)).join('')}
    </tr>`).join('') || `<tr><td colspan="${METRICS.length + 3}" class="empty">No repositories match.</td></tr>`}</tbody>
  </table>`;
}


function bindSort() {
  document.querySelectorAll('#scorecard th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    const id = th.dataset.sort;
    if (view.sort === id) view.dir = -view.dir;
    else { view.sort = id; view.dir = 1; }
    redrawTable();
  }));
}

function redrawTable() {
  document.getElementById('scorecard').innerHTML = scorecardTable();
  bindSort();
}

// ---- repository page -------------------------------------------------------

const stat = (label, value) => `<div class="stat"><div class="label">${esc(label)}</div><div class="value">${value}</div></div>`;

function table(headers, rows, opts = {}) {
  if (!rows.length) return `<p class="note">${esc(opts.empty || 'None.')}</p>`;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((h, i) => `<th class="${i === 0 || (opts.text || []).includes(i) ? 'text' : ''}">${opts.htmlHead ? h : esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i === 0 || (opts.text || []).includes(i) ? 'text' : ''} ${(opts.wrap || []).includes(i) ? 'wrap' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

// A card for one audit step: shows why when the step didn't run.
function card(s, name, title, body, wide = false) {
  const r = s.results?.[name];
  let inner;
  if (!r) inner = '<p class="skipped">Not run.</p>';
  else if (r.status && r.status !== 'ok') inner = `<p class="skipped">${esc(r.status === 'skipped' ? 'Skipped' : 'Error')}: ${esc(r.reason || 'no reason given')}</p>`;
  else inner = body(r) + (r.tool ? `<p class="note">${esc(r.tool)}</p>` : '') + (r.note ? `<p class="note">${esc(r.note)}</p>` : '');
  return `<section class="card ${wide ? 'wide' : ''}" id="sec-${esc(name)}"><h2>${esc(title)}</h2>${inner}</section>`;
}

// File references. On a page that knows its target and run (setFileContext),
// or given opts.ctx, a path is a button that opens the file in CodeView.
/** @type {FileContext|null} */
let fileContext = null;
/** Which target and run plain path() calls belong to; the repo page sets it before it renders. @param {FileContext|null} ctx */
function setFileContext(ctx) { fileContext = ctx; }
/** @param {string} file @param {LineRef} [line] @param {{ link?: boolean, ctx?: FileContext }} [opts] @returns {string} HTML */
function path(file, line, opts = {}) {
  const text = `${esc(file)}${line != null ? `:${esc(line)}` : ''}`;
  const ctx = opts.ctx || fileContext;
  if (opts.link === false || !ctx?.target || !ctx?.run || !file) return `<span class="mono pathcell" title="${esc(file)}">${text}</span>`;
  return `<button type="button" class="mono pathcell file-link" title="Show ${esc(file)}" data-target="${esc(ctx.target)}" data-run="${esc(ctx.run)}" data-file="${esc(file)}"${line != null ? ` data-line="${esc(line)}"` : ''}>${text}</button>`;
}
const kv = (obj) => Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);


// The narrative step's AI review: overview, strengths, then findings by
// severity. "Fix soon" findings start open; the rest are one line until clicked.
const NARRATIVE_GROUPS = [['fix_soon', 'Fix soon', 'bad'], ['worth_improving', 'Worth improving', 'warn'], ['minor', 'Minor', 'info']];

function narrativeCard(r) {
  const lines = (f) => (f.line_end && f.line_end !== f.line_start ? `${f.line_start}–${f.line_end}` : f.line_start);
  const finding = (f, open) => `<details class="nv-finding"${open ? ' open' : ''}>
      <summary><strong>${esc(f.title)}</strong> <span class="note">${path(f.file, lines(f))} · ${esc(f.principle)}</span></summary>
      <p>${esc(f.problem)}</p>
      <p><span class="nv-label">Why it matters</span> ${esc(f.why_it_matters)}</p>
      <p><span class="nv-label">Fix</span> ${esc(f.suggested_fix)}</p>
    </details>`;
  const groups = NARRATIVE_GROUPS.map(([key, label, cls]) => {
    const list = (r.findings || []).filter((f) => f.severity === key);
    return list.length ? `<h3><span class="badge ${cls}">${num(list.length)}</span> ${esc(label)}</h3>${list.map((f) => finding(f, key === 'fix_soon')).join('')}` : '';
  }).join('');
  const reviewed = (r.files_reviewed || []).map((p) => [path(p.file), num(p.lines), esc((p.signals || []).join(', '))]);
  const leftOut = (r.files_left_out || []).length;
  const dropped = (r.findings_dropped || []).length;
  return `<p class="nv-overview">${esc(r.overview)}</p>
    ${(r.strengths || []).length ? `<h3>Doing well</h3><ul class="nv-strengths">${r.strengths.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${groups || '<p class="note">No findings.</p>'}
    <details><summary class="note">Reviewed ${num(reviewed.length)} files the other steps flagged most${leftOut ? `; ${num(leftOut)} left out as too large` : ''}${dropped ? `; ${num(dropped)} findings dropped` : ''}</summary>
      ${table(['File', 'Lines', 'Flagged by'], reviewed, { text: [2] })}</details>
    <p class="note">${esc(r.model)} · $${num(r.cost_usd, 2)} · ${num(r.duration_s)} s${(r.skills_used || []).length ? ` · skills: ${esc(r.skills_used.join(', '))}` : ''}</p>`;
}

function sizeCard(r) {
  const langs = kv(r.prod?.sloc_by_language).map(([k, v]) => [esc(k), num(v), num(r.prod?.files_by_language?.[k])]);
  const excluded = r.auto_excluded_third_party;
  return `<div class="stats">${stat('Production SLOC', num(r.prod?.sloc_total))}${stat('Test SLOC', num(r.tests?.sloc_total))}</div>
    <h3>By language</h3>${table(['Language', 'SLOC', 'Files'], langs)}
    ${excluded?.files ? `<details><summary class="note">${num(excluded.files)} third-party or compiled files left out (${num(excluded.sloc)} lines)</summary>${table(['File'], excluded.list.map((f) => [path(f)]))}</details>` : ''}`;
}

function testsCard(r) {
  return `<div class="stats">
    ${stat('Test:prod lines', num(r.test_to_prod_sloc_ratio, 2))}
    ${stat('PHP test files', num(r.php_test_files))}${stat('PHP test cases', num(r.php_test_cases_approx))}
    ${stat('JS test files', num(r.js_test_files))}${stat('JS test cases', num(r.js_test_cases_approx))}
  </div>${r.coverage ? `<p class="note">Coverage: ${esc(r.coverage)}</p>` : ''}`;
}

function complexityCard(r) {
  return `<div class="stats">
    ${stat('Functions', num(r.functions))}${stat('Mean CCN', num(r.ccn_mean, 2))}${stat('Median', num(r.ccn_median))}
    ${stat('90th percentile', num(r.ccn_p90))}${stat('Max', num(r.ccn_max))}${stat('CCN > 10', `${num(r.functions_ccn_gt_10)} (${pct(r.pct_ccn_gt_10)})`)}
    ${stat('CCN > 20', num(r.functions_ccn_gt_20))}${stat('Over 50 lines', num(r.functions_nloc_gt_50))}${stat('Over 5 params', num(r.functions_params_gt_5))}
  </div>
  <h3>Most complex functions</h3>
  ${table(['Function', 'File', 'CCN', 'Lines', 'Params'], (r.worst || []).map((f) => [`<span class="mono">${esc(f.function)}</span>`, path(f.file, f.line), num(f.ccn), num(f.nloc), num(f.params)]), { text: [1] })}`;
}

function duplicationCard(r) {
  return `<div class="stats">${stat('Duplicate rate', pct(r.duplicate_rate_pct))}${stat('Blocks', num(r.blocks))}${stat('Excl. imports/headers', num(r.blocks_excluding_imports_and_headers))}</div>
  <h3>Largest duplicated blocks</h3>
  ${table(['Lines', 'Copies', 'Locations'], (r.largest || []).map((b) => [num(b.lines), num(b.copies),
    b.locations.map((l) => `${path(l.file)} <span class="note">${esc(l.start)}–${esc(l.end)}</span>`).join('<br>')]), { text: [2], wrap: [2] })}`;
}

function phpcsCard(r) {
  const cats = kv(Object.fromEntries(Object.entries(r.by_category || {}).map(([k, v]) => [k, v.errors])))
    .map(([k]) => [esc(k), num(r.by_category[k].errors), num(r.by_category[k].warnings)]);
  return `<div class="stats">
    ${stat('Errors', num(r.errors))}${stat('Excl. formatting', num(r.non_formatting_errors))}${stat('Per KLOC (excl.)', num(r.non_formatting_errors_per_kloc, 1))}
    ${stat('Auto-fixable', num(r.auto_fixable))}${stat('Warnings', num(r.warnings))}${stat('Files with errors', `${num(r.files_with_errors)} / ${num(r.files)}`)}
  </div>
  <h3>By category</h3>${table(['Category', 'Errors', 'Warnings'], cats)}
  <h3>Top sniffs</h3>${table(['Sniff', 'Type', 'Count'], (r.top_sniffs || []).map((x) => [`<span class="mono">${esc(x.sniff)}</span>`, esc(x.type), num(x.count)]), { text: [1] })}`;
}

function phpstanCard(r) {
  const levels = Object.entries(r.by_level || {}).map(([lvl, v]) => [esc(lvl), num(v.errors), num(v.errors_excl_unresolved), num(v.per_kloc_excl_unresolved ?? v.per_kloc, 1), num(v.unresolved_symbols)]);
  const d = r.baseline_level_detail || {};
  return `${table(['Level', 'Errors', 'Excl. unresolved', 'Per KLOC', 'Unresolved symbols'], levels)}
    <p class="note">Analysed as PHP ${esc(r.php_version_analysed || '—')}${r.highest_clean_level_checked != null ? ` · clean up to level ${esc(r.highest_clean_level_checked)}` : ''}</p>
    <h3>Top error types</h3>${table(['Identifier', 'Count'], (d.top_identifiers || []).map((x) => [`<span class="mono">${esc(x.identifier)}</span>`, num(x.count)]))}
    <h3>Files with most errors</h3>${table(['File', 'Errors'], (d.top_files || []).map((x) => [path(x.file), num(x.errors)]))}`;
}

function phpmetricsCard(r) {
  return `<div class="stats">
    ${stat('Classes', num(r.classes))}${stat('Mean MI', num(r.mi_mean, 1))}${stat('Lowest MI', num(r.mi_min, 1))}
    ${stat('MI under 65', num(r.classes_mi_lt_65))}${stat('MI 65–85', num(r.classes_mi_65_85))}${stat('MI 85+', num(r.classes_mi_ge_85))}
    ${stat('Mean WMC', num(r.wmc_mean, 1))}${stat('Max coupling', num(r.efferent_coupling_max))}${stat('Mean LCOM', num(r.lcom_mean, 2))}
  </div>
  <h3>Hardest-to-maintain classes</h3>
  ${table(['Class', 'MI', 'WMC', 'Lines', 'Coupling'], (r.lowest_mi || []).map((c) => [`<span class="mono">${esc(c.class)}</span>`, num(c.mi, 1), num(c.wmc), num(c.loc), num(c.efferent)]))}`;
}

// The map is served by lib/dashboard.py from the run's raw/ folder (local only).
const mapUrl = (s) => `/map/${encodeURIComponent(s.target)}/${encodeURIComponent(s.run)}`;

function architectureCard(r, s) {
  const kinds = { cycle: 'Cycle', 'boundary-violation': 'Layer rule broken', 'unmatched-endpoint': 'REST endpoint', 'dead-code': 'Dead code', 'change-risk': 'Change risk', 'complexity-hotspot': 'Complexity' };
  return `<div class="tiles">
    ${tile('Cycles', num(r.cycles), `${num(r.module_cycles)} between modules, ${num(r.file_cycles)} between files`, r.cycles ? 'warn' : '')}
    ${tile('Layer rules broken', r.rules ? num(r.boundary_violations) : '—', r.rules ? `of ${num(r.rules)} rules` : 'no rules configured', r.boundary_violations ? 'bad' : '')}
    ${tile('Dead code', num(r.dead_code), 'never referenced')}
    ${tile('REST endpoints', num(r.unmatched_endpoints), 'route without a caller, or call without a route')}
    ${r.warnings ? tile('Warnings', num(r.warnings), 'see the map\'s Warnings tab', 'warn') : ''}
  </div>
  ${r.has_map ? `<p><a href="${mapUrl(s)}" target="_blank" rel="noopener">Open architecture map ↗</a></p>` : ''}
  <h3>Findings</h3>
  ${table(['Kind', 'Finding'], (r.top_issues || []).map((i) => [esc(kinds[i.kind] || i.kind), esc(i.message)]), { text: [1], wrap: [1], empty: 'No findings.' })}
  <p class="note">Config: ${esc(r.config_source)}</p>`;
}

// The MMI step: total and categories, then each criterion with its value, 0-10 score and source.
const MMI_CATEGORIES = [['modularity', 'Modularity', '45%'], ['hierarchy', 'Hierarchy', '30%'], ['patterns', 'Pattern consistency', '25%']];
const MMI_PREFIX = { modularity: '1.', hierarchy: '2.', patterns: '3.' };
const mmiBand = (v) => (v == null ? '' : v >= 8 ? 'good' : v >= 4 ? 'warn' : 'bad');

function mmiValue(c) {
  if (c.value == null) return c.missing_structure ? '<span class="note">none</span>' : '<span class="note">not measured</span>';
  if (c.unit === '%') return pct(c.value);
  if (c.unit === 'ratio') return num(c.value, 2);
  return esc(c.value);
}

function mmiCard(r) {
  const out10 = (v) => (v == null ? '—' : `${num(v, 1)}<span class="note"> / 10</span>`);
  const tiles = `<div class="tiles">
    ${tile('MMI', out10(r.mmi), r.mmi == null ? `incomplete: ${(r.incomplete || []).join(', ')} not measured` : 'reported, not graded', mmiBand(r.mmi))}
    ${MMI_CATEGORIES.map(([id, label, w]) => tile(`${label} (${w})`, out10(r.categories?.[id]), '', mmiBand(r.categories?.[id]))).join('')}
  </div>`;
  const rows = (cat) => (r.criteria || []).filter((c) => c.id.startsWith(MMI_PREFIX[cat])).map((c) => [
    `<span class="mono">${esc(c.id)}</span>`, esc(c.title), mmiValue(c),
    c.score == null ? '—' : `<span class="badge ${mmiBand(c.score)}">${num(c.score)}</span>`,
    esc(c.source === 'judgment' ? 'reviewer' : 'measured'),
    esc(c.reason) + ((c.refs || []).length ? `<br>${c.refs.map((x) => path(x)).join(' ')}` : '')]);
  const sections = MMI_CATEGORIES.map(([id, label, w]) => `<h3>${esc(label)} <span class="note">${esc(w)}</span></h3>
    ${table(['', 'Criterion', 'Value', 'Score', 'From', 'Why'], rows(id), { text: [1, 5], wrap: [1, 5] })}`).join('');
  const labels = { interface: 'Bypassed interfaces', layering: 'Layer order', domainLayering: 'Domain module order', patterns: 'Pattern order' };
  const worst = Object.entries(r.worst_violations || {}).flatMap(([k, list]) => list.map((v) => [esc(labels[k] || k), `${esc(v.from)} → ${esc(v.to)}`, num(v.count), path(v.location.path, v.location.startLine)]));
  const d = r.description || {};
  const named = (list) => (list || []).length ? esc(list.join(', ')) : '<span class="note">none</span>';
  return `${tiles}${sections}
    ${worst.length ? `<h3>Heaviest violations</h3>${table(['Boundary', 'From → to', 'References', 'Example'], worst, { text: [1, 3] })}` : ''}
    <p class="note">Described in ${esc(r.description_source)}: domain modules ${named(d.domainModules)}${d.domain_layering === 'peers' ? ' (independent peers)' : ''}; layers ${named(d.layers)}; patterns ${named(d.patterns)}.
      Large class over ${num(r.limits?.large_class_lines)} lines, large method over ${num(r.limits?.large_method_lines)}, large package over ${num(r.limits?.large_package_units)} classes, high complexity over ${num(r.limits?.high_ccn)}.</p>`;
}

// Rules about hard-coded credentials: their files aren't opened, so the secret isn't put on screen.
const SECRET_RULE = /secret|credential|password|passwd|token|api[-_.]?key|private[-_.]?key/i;

function semgrepCard(r) {
  const sev = (v) => `<span class="badge ${v === 'ERROR' ? 'bad' : 'warn'}">${esc(v)}</span>`;
  return `<div class="stats">${stat('Findings', num(r.findings))}${kv(r.by_severity).map(([k, v]) => stat(k, num(v))).join('')}${stat('Per KLOC', num(r.per_kloc, 2))}${r.scan_errors ? stat('Files not parsed', num(r.scan_errors)) : ''}</div>
  ${table(['Rule', 'Severity', 'Location'], (r.findings_detail || []).map((f) => [`<span class="mono">${esc(f.rule)}</span>${f.owasp || f.cwe ? `<div class="note">${esc([f.owasp, f.cwe].filter(Boolean).join(' · '))}</div>` : ''}`, sev(f.severity), path(f.file, f.line, { link: !SECRET_RULE.test(f.rule) })]), { text: [2], empty: 'No findings.' })}`;
}

// The webroot step: what a browser could request directly. Only PHP files open in the code
// viewer, so a committed key, .env or data file is never put on screen.
const WEBROOT_KINDS = {
  cli_script: 'Command-line script', sensitive_file: 'Key, log, backup or .env', vendor_dir: 'Committed packages',
  config_file: 'Config file', data_file: 'Data file', runs_on_load: 'Runs code, takes no input',
  no_direct_access_guard: 'No ABSPATH check', template_partial: 'Template partial', manifest: 'Package manifest', example_config: 'Example config',
};
const WEBROOT_BADGE = { high: 'bad', medium: 'warn', low: 'info' };
// A finding's kind label with its security concern (lib/concerns.py) underneath.
function findingWhat(label, c) {
  if (!c) return esc(label);
  const id = /^CWE-(\d+)$/.exec(c.cwe || '')?.[1];
  const cwe = id ? `<a href="https://cwe.mitre.org/data/definitions/${id}.html" target="_blank" rel="noopener">${esc(c.cwe)}</a>` : esc(c.cwe || '');
  return `${esc(label)}<div class="note"><span title="OWASP ${esc(c.owasp)} ${esc(c.owasp_name)}">${esc(c.name)} · OWASP ${esc(c.owasp)}</span> · ${cwe}</div>`;
}
function webrootCard(r) {
  const sev = r.by_severity || {};
  const rows = (list) => list.map((x) => [`<span class="badge ${WEBROOT_BADGE[x.severity]}">${esc(x.severity)}</span>`, findingWhat(WEBROOT_KINDS[x.kind] || x.kind, x.concern),
    path(x.file, x.line ?? null, { link: x.file.endsWith('.php') }), esc(x.why)]);
  const detail = r.detail || [];
  const main = detail.filter((x) => x.severity !== 'low');
  const low = detail.filter((x) => x.severity === 'low');
  return `<div class="stats">${stat('High', num(sev.high))}${stat('Medium', num(sev.medium))}${stat('Low', num(sev.low))}${stat('Files served', num(r.files_served))}${stat('PHP running on request', `${num(r.php_running_on_load)} / ${num(r.php_files)}`)}</div>
  <p class="note">Web root: ${(r.web_roots || []).map((x) => `<span class="mono">${esc(x)}</span>`).join(', ')} (${esc(r.found_by)}).${r.files_protected_by_htaccess ? ` ${num(r.files_protected_by_htaccess)} files sit behind an .htaccess that denies every request.` : ''}</p>
  ${table(['Severity', 'What', 'File', 'Why'], rows(main), { text: [1, 2, 3], wrap: [3], empty: 'Nothing high or medium.' })}
  ${low.length ? `<details><summary>${num(sev.low)} low${sev.low > low.length ? ` (first ${num(low.length)} shown)` : ''}</summary>${table(['Severity', 'What', 'File', 'Why'], rows(low), { text: [1, 2, 3], wrap: [3] })}</details>` : ''}`;
}

// The slim step: Slim 4 apps, which routes a login protects, and Slim-specific findings.
const SLIM_KINDS = {
  error_details_shown: 'Error details shown', cors_origin_reflected: 'CORS origin from a variable', app_without_auth: 'App with no login check',
  route_without_auth: 'Route without auth middleware', middleware_after_error: 'Middleware outside the error handler', no_error_middleware: 'No error middleware',
  superglobal_in_handler: 'Superglobal in a handler', exit_in_handler: 'exit/die in a handler', json_entities_decoded: 'html_entity_decode over JSON',
  session_start_in_handler: 'session_start in a handler', json_without_content_type: 'JSON without Content-Type', inline_auth_only: 'Auth checked in the handler',
  fat_route_closure: 'Long route closure', cors_any_origin: 'CORS for any origin',
};
function slimCard(r) {
  const sev = r.by_severity || {};
  const rows = (list) => list.map((x) => [`<span class="badge ${WEBROOT_BADGE[x.severity]}">${esc(x.severity)}</span>`, findingWhat(SLIM_KINDS[x.kind] || x.kind, x.concern),
    path(x.file, x.line ?? null), esc(x.why)]);
  const detail = r.detail || [];
  const main = detail.filter((x) => x.severity !== 'low');
  const low = detail.filter((x) => x.severity === 'low');
  const apps = (r.apps || []).map((a) => [path(a.bootstrap, a.line),
    `<span class="badge ${!a.routes ? 'na' : a.routes_protected === a.routes ? 'good' : a.routes_protected ? 'warn' : 'bad'}">${num(a.routes_protected)} / ${num(a.routes)}</span>`,
    a.auth ? `<span class="mono">${esc(a.auth)}</span>` : '<span class="note">none found</span>',
    esc((a.middleware || []).map((m) => m.names.join(', ')).join(' → ') || '—')]);
  const routes = (r.routes || []).map((x) => [`<span class="mono">${esc(x.methods.join(' '))}</span>`, `<span class="mono">${esc(x.path)}</span>`,
    path(x.file, x.line), x.auth ? esc(x.auth) : '<span class="badge warn">none</span>']);
  return `<div class="stats">${stat('High', num(sev.high))}${stat('Medium', num(sev.medium))}${stat('Low', num(sev.low))}${stat('Apps', num((r.apps || []).length))}${stat('Routes with no auth', `${num(r.routes_unprotected)} / ${num(r.routes_total)}`)}</div>
  ${table(['Severity', 'What', 'Where', 'Why'], rows(main), { text: [1, 2, 3], wrap: [3], empty: 'Nothing high or medium.' })}
  ${low.length ? `<details><summary>${num(sev.low)} low${sev.low > low.length ? ` (first ${num(low.length)} shown)` : ''}</summary>${table(['Severity', 'What', 'Where', 'Why'], rows(low), { text: [1, 2, 3], wrap: [3] })}</details>` : ''}
  <h3>Apps</h3>${table(['Bootstrap', 'Routes protected', 'Auth', 'App middleware, in the order added'], apps, { text: [2, 3], wrap: [3], empty: 'No bootstrap found.' })}
  ${routes.length ? `<details><summary>${num(routes.length)} routes</summary>${table(['Methods', 'Path', 'Defined in', 'Protected by'], routes, { text: [1, 2, 3] })}</details>` : ''}`;
}

function secretsCard(r) {
  return `<div class="stats">${stat('Findings in history', num(r.findings))}${stat('Still in current code', num(r.in_current_tree))}${stat('Distinct rule + file', num(r.unique_rule_file_pairs))}</div>
  <h3>By rule</h3>${table(['Rule', 'Findings'], kv(r.by_rule).map(([k, v]) => [`<span class="mono">${esc(k)}</span>`, num(v)]))}
  <h3>Where</h3>${table(['Rule', 'File', 'Commit', 'Date', 'In current code'], (r.detail || [])
    .slice().sort((a, b) => Number(b.in_current_tree) - Number(a.in_current_tree))
    .map((d) => [`<span class="mono">${esc(d.rule)}</span>`, path(d.file, null, { link: false }), `<span class="mono">${esc(d.commit)}</span>`, esc(d.date), d.in_current_tree ? '<span class="badge bad">yes</span>' : '<span class="badge good">removed</span>']), { text: [1], empty: 'No secrets found.' })}
  <p class="note">Secret values are redacted in the audit and never shown here. A secret removed from the code is still in git history and should be rotated.</p>`;
}

function auditRow(label, a) {
  if (!a) return null;
  if (a.status) return [esc(label), `<span class="skipped">${esc(a.reason || a.status)}</span>`, '', '', ''];
  return [esc(label), num(a.critical), num(a.high), num(a.moderate), num(a.total)];
}

// Composer's audit shape as an auditRow: its "medium" goes in the Moderate column.
const composerRow = (label, c) => auditRow(label, c && (c.status ? c
  : { critical: c.by_severity?.critical || 0, high: c.by_severity?.high || 0, moderate: c.by_severity?.medium || 0, total: c.advisories }));

// Each advisory: production ones shown, dev-only ones folded away. production is null when the
// production-only audit failed, so it can't be told apart; those count as production here.
const SEVERITY_BADGE = { critical: 'bad', high: 'bad', moderate: 'warn', medium: 'warn' };
function advisoryList(adv) {
  if (!adv.length) return '';
  const folders = new Set(adv.map((a) => a.folder)).size > 1;
  const safeUrl = (u) => (/^https?:\/\//.test(u || '') ? u : null);
  // Version ranges break after commas and pipes (">=8.0.0,<8.0.1|<7.15.2"), not mid-version.
  const range = (v) => esc(v || '').split(/(?<=[,|])/).map((p) => `<span class="mono" style="white-space:nowrap">${p}</span>`).join('<wbr>');
  const rows = (list) => list.map((a) => [
    `<span class="mono">${esc(a.package)}</span><div class="note">${esc(a.ecosystem)}${folders ? ` · <span class="mono">${esc(a.folder)}</span>` : ''}${a.production == null ? ' · dev not checked' : ''}</div>`,
    `<span class="badge ${SEVERITY_BADGE[a.severity] || 'na'}">${esc(a.severity)}</span>`,
    `${safeUrl(a.url) ? `<a class="mono" href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.id)}</a>` : `<span class="mono">${esc(a.id)}</span>`}<div>${esc(a.title)}</div>`,
    range(a.affected),
  ]);
  const head = ['Package', 'Severity', 'Advisory', 'Affected'];
  const opts = { text: [2, 3], wrap: [2] };
  const prod = adv.filter((a) => a.production !== false);
  const dev = adv.filter((a) => a.production === false);
  return `<h3>Advisories in production packages</h3>${table(head, rows(prod), { ...opts, empty: 'None in production packages.' })}
    ${dev.length ? `<details><summary class="note">${num(dev.length)} more in dev-only packages</summary>${table(head, rows(dev), opts)}</details>` : ''}`;
}

function dependenciesCard(r) {
  const comp = r.composer_audit;
  const outdated = r.composer_outdated_direct;
  const npmRows = [auditRow('npm production', r.npm_audit_prod), auditRow('npm all (incl. dev)', r.npm_audit_all)].filter(Boolean);
  const compRows = comp?.status ? [] : [composerRow('Composer production', r.composer_audit_prod), composerRow('Composer all (incl. dev)', comp)].filter(Boolean);
  return `${compRows.length ? `<h3>Composer advisories</h3>${table(['Scope', 'Critical', 'High', 'Moderate', 'Total'], compRows)}
      ${comp.packages?.length ? `<p class="note">Packages (all): <span class="mono">${esc(comp.packages.join(', '))}</span></p>` : ''}` : ''}
    ${outdated ? `<h3>Outdated direct Composer packages</h3><div class="stats">${stat('Behind', num(outdated.direct_packages_behind))}${stat('Major versions behind', num(outdated.major_behind?.length))}</div>
      ${outdated.major_behind?.length ? `<p class="note">Major behind: <span class="mono">${esc(outdated.major_behind.join(', '))}</span></p>` : ''}` : ''}
    ${npmRows.length ? `<h3>npm advisories</h3>${table(['Scope', 'Critical', 'High', 'Moderate', 'Total'], npmRows)}` : ''}
    ${advisoryList(r.advisories || [])}
    <p class="note">Lockfiles audited in: <span class="mono">${esc((r.lockfile_dirs || []).join(', ') || 'none')}</span></p>`;
}

function vendoredCard(r) {
  return table(['Library', 'Version', 'File', 'Advisories'], (r.libraries || []).map((l) => [esc(l.library), esc(l.version), path(l.file),
    (l.advisories || []).length ? l.advisories.map((a) => `<span class="badge bad">${esc(a)}</span>`).join(' ') : '<span class="badge good">none known</span>']), { text: [2, 3], wrap: [3], empty: 'No copied-in libraries detected.' });
}

function a11yCard(r) {
  const IMPACT_CLS = { critical: 'bad', serious: 'bad', moderate: 'warn', minor: '' };
  const imp = (v) => `<span class="badge ${IMPACT_CLS[v] ?? ''}">${esc(v)}</span>`;
  const rule = (x) => (x.help_url ? `<a href="${esc(x.help_url)}" target="_blank" rel="noopener">${esc(x.help)}</a>` : esc(x.help));
  const short = (u) => { try { return new URL(u).pathname; } catch { return u; } };
  return `<div class="tiles">
      ${tile('Pages scanned', num(r.pages_scanned), `of ${num(r.sitemap_pages)} from the ${esc(r.page_source)}`)}
      ${tile('Critical + serious', num(r.critical_serious), `${num(r.critical_serious_per_page, 2)} per page`, r.critical_serious ? 'bad' : 'good')}
      ${tile('Moderate + minor', num((r.by_impact?.moderate || 0) + (r.by_impact?.minor || 0)), '')}
      ${tile('Skip link', pct(r.pages_with_skip_link_pct), 'of pages', r.pages_with_skip_link_pct >= 100 ? 'good' : 'warn')}
      ${tile('Keyboard traps', num(r.keyboard_traps), '', r.keyboard_traps ? 'bad' : 'good')}
    </div>
    <h3>By rule</h3>${table(['Issue', 'Impact', 'WCAG', 'Distinct', 'Pages'], (r.rules || []).map((x) => [rule(x), imp(x.impact),
      `<span class="note">${esc((x.wcag || []).filter((t) => /^wcag\d{3,}/.test(t)).map((t) => t.replace(/^wcag(\d)(\d)(\d+)$/, '$1.$2.$3')).join(', ') || (x.kind === 'axe' ? '' : 'keyboard'))}</span>`,
      num(x.issues), num(x.pages)]), { text: [0, 2], wrap: [0], empty: 'No issues found.' })}
    <details><summary class="note">Each issue (${num((r.top_issues || []).length)} shown, worst first)</summary>
    ${table(['Issue', 'Impact', 'Element', 'Seen', 'Pages'], (r.top_issues || []).map((i) => [rule(i), imp(i.impact),
      `<span class="mono">${esc(i.selector)}</span>${i.label ? `<div class="note">${esc(i.label)}</div>` : ''}${i.html ? `<div class="note mono">${esc(i.html)}</div>` : ''}`,
      `<span class="note">${esc(i.state || 'keyboard walk')}</span><div><a class="mono" href="${esc(i.example_page)}" target="_blank" rel="noopener">${esc(short(i.example_page))}</a></div>`,
      num(i.pages)]), { text: [2, 3], wrap: [0, 2, 3] })}</details>
    <details><summary class="note">Pages scanned</summary>${table(['Page', 'Chosen from', 'axe findings on load', 'Toggles opened', 'Tab stops', 'Skip link'], (r.pages || []).map((p) => [
      `<a class="mono" href="${esc(p.url)}" target="_blank" rel="noopener">${esc(short(p.url))}</a>`, esc(p.via), num(p.violations),
      `<span class="note">${esc((p.toggles_opened || []).join(', '))}</span>`, num(p.keyboard?.stops), p.keyboard?.skip_link ? 'yes' : 'no']), { text: [1, 3, 5], wrap: [3] })}</details>
    ${(r.pages_failed || []).length ? `<p class="note">Pages that didn't load: ${esc(r.pages_failed.map((p) => `${p.url}: ${p.error}`).join('; '))}</p>` : ''}
    <p class="note">Measures ${esc(r.measures)}. Pages are sampled per site section from the sitemap. An issue is one element breaking one rule, counted once however many pages repeat it (a header problem shows on every page but counts once). Keyboard findings are heuristics: confirm by tabbing through the page. Read-only: the crawler blocks every non-GET request, so it never submits a form.</p>`;
}

function webCard(r) {
  const band = (v) => (v == null ? '' : v >= 90 ? 'good' : v >= 50 ? 'warn' : 'bad');
  const score = (v) => (v == null ? '—' : `<span class="badge ${band(v)}">${num(v)}</span>`);
  const secs = (ms) => (ms == null ? '—' : `${num(ms / 1000, 1)} s`);
  const pages = r.pages || [];
  return `<div class="tiles">${tile('Performance', num(r.performance), 'mean of pages', band(r.performance))}${tile('Accessibility', num(r.accessibility), 'mean of pages', band(r.accessibility))}${tile('Best practices', num(r.best_practices), '', band(r.best_practices))}${tile('SEO', num(r.seo), '', band(r.seo))}</div>
    <h3>Pages</h3>${table(['Page', 'Performance', 'Range', 'Accessibility', 'Best practices', 'SEO', 'LCP', 'TBT', 'CLS', 'Weight'], pages.map((p) => [
      `<a class="mono" href="${esc(p.final_url)}" target="_blank" rel="noopener">${esc(p.url)}</a>`, score(p.scores.performance),
      `<span class="note">${p.performance_range ? p.performance_range.join('–') : ''}</span>`, score(p.scores.accessibility), score(p.scores['best-practices']), score(p.scores.seo),
      secs(p.metrics.lcp_ms), `${num(p.metrics.tbt_ms)} ms`, num(p.metrics.cls, 3), `${num((p.metrics.bytes || 0) / 1024, 0)} KiB`]), { text: [0] })}
    ${pages.map((p) => `${pages.length > 1 ? `<h3 class="mono">${esc(p.url)}</h3>` : ''}
      <div class="grid">
        <div><h3>Accessibility checks failed</h3>${table(['Check', 'Elements', 'Example'], (p.accessibility_failed || []).map((a) => [esc(a.title), num(a.elements), `<span class="mono">${esc((a.examples || [])[0] || '')}</span>`]), { text: [2], wrap: [0, 2], empty: 'No automated check failed.' })}</div>
        <div><h3>Performance opportunities</h3>${table(['Opportunity', 'Estimate'], (p.performance_opportunities || []).map((o) => [esc(o.title), esc(o.detail || '')]), { text: [1], wrap: [0], empty: 'None flagged.' })}</div>
      </div>`).join('')}
    ${(r.errors || []).length ? `<p class="note">Runs that failed: ${esc(r.errors.map((e) => `${e.url}: ${e.reason}`).join('; '))}</p>` : ''}
    <p class="note">Measures ${esc(r.measures)}. Bands follow Lighthouse's own: 90+ good, 50–89 needs improvement, under 50 poor. Automated accessibility checks find only part of the issues a manual review with a screen reader and keyboard would.</p>`;
}

// Where things live in the PHP code (design step): data access, input, outside
// calls, and in WordPress code, templates and bootstrap files.
function designCard(r) {
  const files = (list, unit) => table(['File', unit], (list || []).map((f) => [path(f.file), num(f.count)]), { empty: 'None.' });
  const share = (n, p) => `${num(n)} <span class="note">(${num(p, 1)}%)</span>`;
  const wp = r.wordpress;
  return `<div class="stats">
      ${stat('PHP files', num(r.php_files))}${wp ? stat('Templates', num(r.templates)) : ''}
      ${stat('Files with DB queries', share(r.db_files, r.db_files_pct))}${stat('Files reading request input', share(r.input_files, r.input_files_pct))}
      ${stat('Files making HTTP calls', num(r.http_files))}
      ${wp ? stat('Templates with logic', num(r.templates_with_logic)) : ''}
      ${stat('Files over 1,000 lines', num(r.big_files))}${stat('Constructors adding hooks', num(r.constructors_with_hooks))}
      ${stat('Files with custom globals', num(r.custom_global_files))}
    </div>
    ${wp ? '' : '<p class="note">Not WordPress code, so templates and functions.php aren’t checked: an index.php here is a front controller.</p>'}
    <div class="grid design-grid" style="margin-top:8px">
      ${wp ? `<div style="grid-column:1/-1"><h3>Templates with logic</h3>${table(['Template', 'Lines', 'Holds'], (r.templates_with_logic_list || []).map((t) => [path(t.file), num(t.lines), esc(t.has.join(', '))]), { text: [2], wrap: [2], empty: 'None: templates only display.' })}</div>` : ''}
      ${wp ? `<div><h3>Bootstrap files over the limit</h3>${table(['File', 'Lines', 'Functions'], (r.bootstrap_bloat || []).map((b) => [path(b.file), num(b.lines), num(b.functions)]), { empty: 'None.' })}</div>` : ''}
      <div><h3>Database queries</h3>${files(r.db_top, 'Queries')}</div>
      <div><h3>Request input</h3>${files(r.input_top, 'Reads')}</div>
      ${(r.http_top || []).length ? `<div><h3>HTTP calls</h3>${files(r.http_top, 'Calls')}</div>` : ''}
      ${(r.big_files_list || []).length ? `<div><h3>Files over 1,000 lines</h3>${table(['File', 'Lines'], r.big_files_list.map((b) => [path(b.file), num(b.lines)]))}</div>` : ''}
      ${(r.constructors_with_hooks_list || []).length ? `<div><h3>Constructors that add hooks</h3>${table(['File', 'Class', 'Hooks'], r.constructors_with_hooks_list.map((c) => [path(c.file), `<span class="mono">${esc(c.class)}</span>`, num(c.hooks)]), { text: [1] })}</div>` : ''}
      ${(r.custom_global_top || []).length ? `<div><h3>Custom globals</h3>${files(r.custom_global_top, 'Globals')}</div>` : ''}
    </div>`;
}

// CI pipelines and the practice checklist, failures first within each group.
function practicesCard(r) {
  const c = r.ci || {};
  const kinds = (list) => (list || []).length ? list.map((k) => `<span class="badge">${esc({ lint: 'lint', static: 'static analysis', tests: 'tests' }[k] || k)}</span>`).join(' ') : '<span class="note">none</span>';
  const pipes = (c.systems || []).flatMap((sys) => (sys.pipelines || []).map((p) => [
    `<span class="mono">${esc(p.trigger)}</span>${p.automatic ? '' : ' <span class="note">(by hand)</span>'}`, esc(sys.system), kinds(p.checks),
    p.deploys ? (p.deploy_gated ? '<span class="badge good">after checks</span>' : '<span class="badge bad">no checks first</span>') : '<span class="note">—</span>',
  ]));
  return `<div class="stats">
      ${stat('CI checks', `${num(c.ci_check_count)} of 3`)}${stat('On every push or PR', (c.checks_on_change || []).length ? c.checks_on_change.join(', ') : 'none')}
      ${stat('Production branch', c.production_branch || '—')}${stat('Deploy waits on checks', yesNo(c.production_deploy_gated))}
      ${stat('Checklist', `${num(r.passed)} of ${num(r.applicable)}`)}
    </div>
    <h3>Pipelines</h3>${table(['Runs on', 'System', 'Checks', 'Deploys'], pipes, { text: [1, 2, 3], empty: 'No CI configuration found in the repository.' })}
    ${checklist(r.checks, 'Practice', 'not graded')}`;
}

// A practices-shaped checklist, one table per group, failures first.
// `ungraded` names what graded=false means here ("not graded", "not counted").
function checklist(checks, heading, ungraded) {
  const mark = (ok) => (ok === true ? '<span class="badge good">yes</span>' : ok === false ? '<span class="badge bad">no</span>' : '<span class="badge">n/a</span>');
  const order = { false: 0, null: 1, true: 2 };
  const groups = [...new Set((checks || []).map((k) => k.group))];
  return groups.map((g) => `<h3>${esc(g)}</h3>${table([heading, '', 'Evidence'],
    checks.filter((k) => k.group === g).sort((a, b) => order[a.ok] - order[b.ok]).map((k) => [
      `<span class="tip-target"${tipAttrs(k.label, k.why + (k.graded ? '' : `\n\nShown for information; ${ungraded}.`))}>${esc(k.label)}</span>${k.graded ? '' : ` <span class="note">(${ungraded})</span>`}`,
      mark(k.ok), `<span class="note">${esc(k.evidence)}</span>`]), { text: [2], wrap: [2] })}`).join('');
}

/** @typedef {'instructions'|'skill'|'command'|'subagent'|'hook'|'permissions'|'mcp_server'|'editor_rules'|'lattice_standard'} GuidanceKind */
/** @typedef {{ kind: GuidanceKind, path: string, scope: string, detail: string }} GuidanceItem */
/** @typedef {{ inventory: GuidanceItem[], checks: Object[], ai_pct: number|null, docs_pct: number|null, note: string }} GuidanceResult */

// How the repository steers AI assistants, and how complete its own docs are. Not graded.
/** @param {GuidanceResult} r @returns {string} */
function guidanceCard(r) {
  const KIND = { instructions: 'Instructions', editor_rules: 'Editor rules', skill: 'Skill', command: 'Slash command', subagent: 'Subagent', hook: 'Hook', permissions: 'Permissions', mcp_server: 'MCP server', lattice_standard: 'Lattice standard' };
  const inv = r.inventory || [];
  return `<div class="tiles">${tile('AI steering', pct(r.ai_pct), 'of checks pass', r.ai_pct == null ? '' : highBand(80, 40)(r.ai_pct))}${tile('Docs', pct(r.docs_pct), 'of checks that apply', r.docs_pct == null ? '' : highBand(80, 50)(r.docs_pct))}${tile('AI guidance files', num(inv.length), 'instructions, skills, config')}</div>
    <h3>What steers AI here</h3>${table(['Kind', 'Path', 'Scope', 'Detail'], inv.map((i) => [esc(KIND[i.kind] || i.kind), path(i.path), esc(i.scope), `<span class="note">${esc(i.detail)}</span>`]),
      { text: [0, 1, 2, 3], wrap: [3], empty: 'No CLAUDE.md, AGENTS.md, .claude/ configuration or editor rules found.' })}
    ${checklist(r.checks, 'Check', 'not counted')}
    ${r.note ? `<p class="note">${esc(r.note)}</p>` : ''}`;
}

function gitCard(r) {
  const w = r.window_stats || {};
  const all = r.all_time || {};
  const authors = kv(w.authors).map(([name, commits]) => [esc(name), num(commits), num(w.lines_changed_by_author?.[name]), num(all.authors?.[name])]);
  const unreleased = Object.entries(r.unreleased || {}).map(([b, v]) => [`<span class="mono">${esc(b)}</span>`, num(v.commits_not_in_audited_ref), esc(v.last_commit)]);
  return `<p class="note" style="margin-top:0">${esc(r.window || '')} · ${esc(r.history_scope || '')} · all time: ${num(all.commits)} commits, ${esc(all.first)} to ${esc(all.last)}</p>
    <div class="stats">
      ${stat('Commits (12 mo)', num(w.commits))}${stat('Active weeks', num(w.active_weeks))}${stat('Bus factor', num(w.bus_factor_lines))}
      ${stat('Top author share', pct(w.top_author_commit_share_pct))}${stat('Median commit size', `${num(w.commit_size_lines_median)} lines`)}${stat('Commits over 400 lines', pct(w.commits_over_400_lines_pct))}
      ${stat('Jira key in message', pct(w.ticket_ref_pct))}${stat('Message has body', pct(w.has_body_pct))}${stat('Subject ≤ 72 chars', pct(w.subject_le_72_chars_pct))}
      ${stat('Fix commits', pct(w.fix_commit_pct))}${stat('Reverts', pct(w.revert_commit_pct))}${stat('Merge commits', pct(w.merge_commit_pct))}
    </div>
    <div class="grid" style="margin-top:8px">
      <div><h3>Authors</h3>${table(['Author', 'Commits (12 mo)', 'Lines changed (12 mo)', 'Commits (all time)'], authors)}</div>
      <div><h3>Hotspots (changed often and complex)</h3>${table(['File', 'Changes', 'Total CCN', 'Score'], (r.hotspots || []).map((h) => [path(h.file), num(h.changes), num(h.ccn_total), num(h.score)]))}</div>
    </div>
    ${unreleased.length ? `<h3>Unreleased work</h3>${table(['Branch', 'Commits not in audited branch', 'Last commit'], unreleased)}` : ''}
    ${r.notes ? `<p class="note">${esc(r.notes)}</p>` : ''}`;
}

// ---- contributors ------------------------------------------------------------
// Each person's numbers appear on their own page, drawn against an anonymous
// team band. Side by side, by request: code contribution here, and every
// measure on the Compare page (compare.js). Former team members are combined.

function teamPage() {
  const t = CONTRIB.team;
  const s = CONTRIB.scope;
  const bugs = t.production_bugs || {};
  const counted = Object.entries(bugs).filter(([k]) => !k.includes('not counted')).reduce((a, [, v]) => a + v, 0);
  const latestYear = Math.max(...t.tracked_work.map((r) => Number(r.year)));
  const tracked = t.tracked_work.filter((r) => Number(r.year) === latestYear && r.feature_changes >= 3)
    .sort((a, b) => a.pct - b.pct);
  const recentQ = t.defects_and_changes_by_quarter.slice(-12);
  const without = Object.entries(t.people_without_profiles || {}).map(([k, v]) => `${v} ${k}`).join(', ');
  const bugClasses = Object.entries(bugs).sort((a, b) => b[1] - a[1]);
  return `
    <p class="sub">${num(s.targets.length)} repositories since ${esc(s.first_commit)} · ${num(s.jira_issues)} Jira issues (${esc(s.jira_projects.join(', '))}) · generated ${esc(new Date(CONTRIB.generated).toLocaleString())}</p>
    <div class="tiles">
      ${tile('Production bugs counted', num(counted), 'confirmed + likely + triaged, all systems')}
      ${tile('Fixed in these repositories', num(s.szz['with a linked fix']), 'a commit or branch carries the bug’s key')}
      ${tile('Attributed to a change', num(s.szz.attributed), 'SZZ found the introducing commit')}
      ${tile('No fix found here', num(s.szz['no linked fix (suggestions made)']), 'another system, or the fix had no Jira key', 'warn')}
      <a class="tile-link" href="#/bugs?source=triage">${tile('Candidates to triage', num(CONTRIB.triage.candidates.length), 'review them in Bugs →', CONTRIB.triage.candidates.length ? 'warn' : 'good')}</a>
    </div>
    <div class="grid">
      <section class="card"><h2>Profiles</h2>
        <div class="people">${CONTRIB.people.map((p) => `<a href="#/team/person/${encodeURIComponent(p.name)}">${esc(p.name)}</a>`).join('') || '<span class="note">No active contributors.</span>'}</div>
        ${without ? `<p class="note">No profile (team figures only): ${esc(without)}. Override in data/people.json.</p>` : ''}
        <p class="note">Or see every current contributor <a href="#/team/compare">side by side</a>.</p>
      </section>
      ${Kit.chartTable({
        title: 'Production bugs by class',
        explanation: 'Confirmed and likely bugs count toward defect figures; candidates wait for a decision in Bugs.',
        chart: { kind: 'bar', series: [{ name: 'Issues', points: bugClasses.map(([k, v]) => ({ x: k, y: v })) }] },
        table: { columns: ['Class', 'Issues'], rows: bugClasses.map(([k, v]) => [k, v]) },
      })}
      ${Kit.chartTable({
        title: 'Defects introduced per 100 changes, by quarter',
        explanation: 'By the quarter the defect was introduced. Recent quarters rise as bugs are found later.',
        chart: { kind: 'line', unit: 'per 100 changes', series: [{ name: 'Defects per 100 changes', points: recentQ.map((q) => ({ x: q.quarter, y: q.changes ? Math.round(1000 * q.defects_introduced / q.changes) / 10 : null })) }] },
        table: { columns: ['Quarter', 'Changes', 'Defects introduced', 'Per 100 changes'], rows: recentQ.slice().reverse().map((q) => [q.quarter, q.changes, Math.round(10 * q.defects_introduced) / 10, q.changes ? Math.round(1000 * q.defects_introduced / q.changes) / 10 : null]) },
      })}
      <section class="card"><h2>Tracked work, ${latestYear}</h2>
        ${table(['Repository', 'Changes', 'With Jira key', 'Share'], tracked.map((r) => [esc(r.target), num(r.feature_changes), num(r.with_jira_key), `<span class="badge ${r.pct >= 80 ? 'good' : r.pct >= 50 ? 'warn' : 'bad'}">${pct(r.pct)}</span>`]))}
        <p class="note">Feature-sized changes (20+ lines) with a Jira key in a commit or branch. Repositories with 3+ changes.</p>
      </section>
      ${teamQualityCard(t)}
      ${codeCard(t.code_contribution)}
      <section class="card wide"><h2>How these are measured</h2><ul>${CONTRIB.notes.map((n) => `<li class="note">${esc(n)}</li>`).join('')}</ul></section>
    </div>`;
}


// ---- person vs team range strip: one value against the team's middle half
function strip(label, value, band, opts = {}) {
  if (value == null) return `<div class="strip"><div class="strip-label">${esc(label)}</div><div class="note">Not enough code to rate.</div></div>`;
  const vals = [value, band?.p75 ?? 0].filter((v) => v != null);
  const max = Math.max(...vals, band ? band.p75 * 1.25 : 0, value * 1.1) || 1;
  const x = (v) => `${Math.min(100, 100 * v / max)}%`;
  const tip = band ? `${esc(opts.who || 'This person')}: ${num(value, 2)} · team median ${num(band.median, 2)} · middle half ${num(band.p25, 2)}–${num(band.p75, 2)} (${band.n} people)` : `${num(value, 2)} (no team band: fewer than 3 people)`;
  return `<div class="strip" title="${tip}">
    <div class="strip-label">${esc(label)} <b>${num(value, 2)}</b>${band ? ` <span class="note">team median ${num(band.median, 2)}</span>` : ''}</div>
    <div class="strip-track">${band ? `<span class="strip-band" style="left:${x(band.p25)};width:calc(${x(band.p75)} - ${x(band.p25)})"></span><span class="strip-med" style="left:${x(band.median)}"></span>` : ''}<span class="strip-dot" style="left:${x(value)}"></span></div>
    <div class="note strip-hint">${opts.hint || ''}</div>
  </div>`;
}

function qualitySection(p) {
  const q = p.quality;
  if (!q) return '';
  const qb = CONTRIB.team.quality_bands || { current: {}, delta: {} };
  const w = CONTRIB.team.quality_weights || {};
  const tierName = { correctness_security: 'Correctness & security', maintainability: 'Maintainability', conventions: 'Conventions' };
  const c = q.current, d = q.delta;
  return `
      <section class="card wide"><h2>Code quality</h2>
        <div class="legend"><span><i class="sw me"></i>${esc(p.name)}</span><span><i class="sw med"></i>Team median</span><span><i class="sw band"></i>Middle half of the team</span></div>
        <div class="strips">
          ${strip('Findings in code they wrote, per 1,000 lines', c.rated ? c.per_1k.total : null, qb.current.total, { who: p.name, hint: `Lower is better. Weighted findings in the ${num(c.lines)} lines of PHP/JS they have in production.` })}
          ${strip('Findings added per 1,000 lines changed', d.rated ? d.added_per_1k : null, qb.delta.added_per_1k, { who: p.name, hint: `Lower is better. ${num(d.changes)} changes measured, last ${'24'} months.` })}
          ${strip('Findings removed per 1,000 lines changed', d.rated ? d.removed_per_1k : null, qb.delta.removed_per_1k, { who: p.name, hint: 'Higher is better: cleaning up code as they go. Deleted files count under retired.' })}
          ${strip('Findings retired by deleting files, per 1,000 lines changed', d.rated ? d.retired_per_1k : null, qb.delta.retired_per_1k, { who: p.name, hint: 'Findings in files their changes deleted, such as a retired feature.' })}
        </div>
        <div class="grid inner">
          <div><h3>By tier (current, per 1,000 lines)</h3>
            ${table(['Tier', 'Weight', p.name, 'Team median'], Object.keys(tierName).map((t) => [tierName[t], num(w[t]), c.rated ? num(c.per_1k[t], 2) : '—', qb.current[t] ? num(qb.current[t].median, 2) : '—']))}
          </div>
          <div><h3>Per change</h3>
            ${table(['Measure', 'Weighted findings'], [['Added', num(d.added, 1)], ['Removed', num(d.removed, 1)], ['Retired (files deleted)', num(d.retired ?? 0, 1)], ['Net per 1,000 lines changed', d.net_per_1k == null ? '—' : num(d.net_per_1k, 2)]])}
          </div>
        </div>
        <details><summary class="note">Changes that added the most findings, and that removed the most</summary>
          ${table(['Repository', 'Date', 'Change', 'Added', 'Removed', 'Retired'], [...d.worst, ...d.best].map((x) => [esc(x.repo), esc(x.date), esc(x.label), num(x.added, 1), num(x.removed, 1), num(x.retired ?? 0, 1)]), { text: [2], wrap: [2], empty: 'No changes with findings.' })}
        </details>
        <details><summary class="note">Heaviest findings in code they wrote (to check or dispute)</summary>
          ${table(['Location', 'Tool', 'Rule', 'Tier', 'Their share'], c.examples.map((x) => [`<span class="mono">${esc(x.repo)}/${esc(x.path)}:${x.line}</span>`, esc(x.tool), `<span class="mono">${esc(x.rule)}</span>`, esc(tierName[x.tier] || x.tier), pct(Math.round(100 * x.share))]), { text: [0, 2], wrap: [0, 2], empty: 'None.' })}
        </details>
        <p class="note">From the audit's tools: PHPCS, PHPStan (level 6, unresolved symbols ignored), semgrep, ESLint, lizard complexity (over ${'15'}) and long functions (over 80 lines), and duplication. Weights: correctness & security ${num(w.correctness_security)}, maintainability ${num(w.maintainability)}, conventions ${num(w.conventions)}; formatting, doc comments and line length 0. ESLint uses the audit's neutral rule set. The per-change run sees only the files a change touched, so PHPStan's “not found” errors there are left out as missing context. PHPStan errors that vanish because a change made the code unreachable (a redirect and die() at the top of a page, say) don't count as removed. Findings in files a change deleted count as retired, not removed.</p>
      </section>`;
}

function teamQualityCard(t) {
  const qb = t.quality_bands;
  if (!qb) return '';
  const row = (label, b) => [label, b ? num(b.median, 2) : '—', b ? `${num(b.p25, 2)}–${num(b.p75, 2)}` : '—', b ? num(b.n) : '—'];
  return `<section class="card"><h2>Code quality, team</h2>
    ${table(['Weighted findings', 'Median', 'Middle half', 'People'], [
      row('In code people wrote, per 1,000 lines', qb.current.total),
      row('Added per 1,000 lines changed', qb.delta.added_per_1k),
      row('Removed per 1,000 lines changed', qb.delta.removed_per_1k),
      row('Retired by deleting files, per 1,000 lines changed', qb.delta.retired_per_1k)])}
    <p class="note">The band each profile is drawn against. Everyone with ${'2,000'}+ lines in production, or 10+ measured changes, former colleagues included. No names.</p>
  </section>`;
}

function codeCard(cc) {
  if (!cc || !cc.rows.length) return '';
  const max = Math.max(...cc.rows.map((r) => r.share_of_production_pct || 0)) || 1;
  const bar = (v, former) => `<span class="hbar"><i class="${former ? 'former' : ''}" style="width:${100 * (v || 0) / max}%"></i></span>`;
  return `<section class="card wide"><h2>Code contribution</h2>
    ${table(['Contributor', 'Lines in production today', 'Share', '', 'Lines added (all time)', 'Share', 'Main repositories'], cc.rows.map((r) => {
      const former = r.people != null;
      const name = former ? `${esc(r.name)} <span class="note">(${num(r.people)} people)</span>` : `<a href="#/team/person/${encodeURIComponent(r.name)}">${esc(r.name)}</a>`;
      return [name, num(r.lines_in_production), pct(r.share_of_production_pct), bar(r.share_of_production_pct, former), num(r.lines_added), pct(r.share_of_added_pct), r.top_repos.slice(0, 3).map((x) => esc(x.repo)).join(', ')];
    }), { text: [6], wrap: [6] })}
    <p class="note">In production today: ${num(cc.lines_in_production)} non-blank lines of code credited by blame to the last substantive change; whitespace-only, formatting, merge and bulk-import commits are skipped, and ${num(cc.imported_or_generated_lines)} lines from imports and first commits are credited to no one. Lines added: every other commit, vendor and build paths excluded. Volume says nothing about difficulty or quality: read it next to defects and issues resolved. Former team members are combined.</p>
  </section>`;
}

function personPage(p) {
  const rate = p.production_defect_rate_per_100_changes;
  const quarters = p.by_quarter.slice().reverse();
  const bands = CONTRIB.team.bands || {};
  const code = p.code;
  const features = (p.features || []).map((g) => `<details class="epic"><summary><b>${g.epic ? `${esc(g.epic_summary || g.epic)} <span class="mono note">${esc(g.epic)}</span>` : 'No epic'}</b> <span class="note">${num(g.count)} issue${g.count === 1 ? '' : 's'} · latest ${esc(g.latest || '—')}</span></summary>
    <ul>${g.issues.map((i) => `<li><span class="mono">${esc(i.key)}</span> ${esc(i.summary)} <span class="note">${esc(i.type)} · ${esc(i.resolved || '')}</span></li>`).join('')}${g.count > g.issues.length ? `<li class="note">and ${num(g.count - g.issues.length)} more</li>` : ''}</ul></details>`).join('');
  return `
    <div class="callout">Private to ${esc(p.name)} and their manager. Every attribution can be disputed: bug attribution is an estimate, and a fix often lands in code someone else last touched.</div>
    <div class="tiles">
      ${tile('Changes', num(p.changes), 'merged feature branches + days of direct commits')}
      ${tile('Production defects attributed', num(p.production_defects_attributed, 2), 'shared bugs split by lines')}
      ${tile('Defects per 100 changes', rate == null ? '—' : num(rate, 1), 'context matters: risky code yields more')}
      ${tile('Issues resolved (weighted)', num(p.issues_resolved_weighted, 1), 'severity 3/2/1, split across contributors')}
      ${tile('Production bugs fixed', num(p.production_bugs_fixed), `${num(p.production_bugs_fixed_in_others_code)} in code others wrote`, 'good')}
    </div>
    <div class="grid">
      <section class="card"><h2>Knowledge areas</h2>
        ${table(['Area', 'Share of changes', 'Lines changed'], p.knowledge_areas.map((a) => [`<span class="mono">${esc(a.area)}</span>`, pct(a.share_pct), num(a.lines)]), { empty: 'No area where this person made 40% or more of the changes in the last 24 months.' })}
        <p class="note">Where this person is a go-to: 40% or more of the changed lines in a folder over the last 24 months.</p>
      </section>
      ${bandChart('resolved', 'Issues resolved per quarter (weighted)', p.by_quarter.map((q) => ({ quarter: q.quarter, value: q.issues_resolved_weighted })), bands.issues_resolved_weighted || [], { who: p.name, note: `Team band: everyone active that quarter, former colleagues included; quarters with fewer than ${CONTRIB.team.band_min_people} active people have none.` })}
      ${bandChart('defects', 'Production defects per 100 changes (rolling 4 quarters)', p.by_quarter.map((q) => ({ quarter: q.quarter, value: q.defects_per_100_changes_4q })), bands.defects_per_100_changes_4q || [], { who: p.name, digits: 1, note: 'Lower is better. Rolling four quarters, by when the defect was introduced; recent quarters rise as bugs are found later.' })}
      ${code ? `<section class="card"><h2>Code contribution</h2>
        ${table(['Measure', 'Lines', 'Share of team'], [['In production today', num(code.lines_in_production), pct(code.share_of_production_pct)], ['Added, all time', num(code.lines_added), pct(code.share_of_added_pct)]])}
        ${table(['Repository', 'Lines in production'], code.top_repos.map((r) => [esc(r.repo), num(r.lines)]))}
        <p class="note">Whitespace, formatting, merge and bulk-import commits excluded. Volume, not quality.</p>
      </section>` : ''}
      <section class="card"><h2>By quarter</h2>
        ${table(['Quarter', 'Changes', 'Defects introduced', 'Issues resolved (weighted)'], quarters.map((q) => [esc(q.quarter), num(q.changes), num(q.defects_introduced, 2), num(q.issues_resolved_weighted, 1)]))}
      </section>
      ${personGradesSection(p)}
      ${reportCardSection(p)}
      ${qualitySection(p)}
      ${contributionsSection(p)}
      <section class="card wide"><h2>Work delivered, by epic</h2>
        ${features || '<p class="note">No completed Jira issues linked to this person’s commits.</p>'}
        <p class="note">Completed Jira issues whose key appears in this person’s commits or branches, grouped under their epic.</p>
      </section>
      <section class="card wide"><h2>Production defects traced to this person’s changes (${num((p.defects || []).length)})</h2>
        ${table(['Bug', 'Summary', 'Shipped in', 'Reported', 'Share', 'Fixed by', 'Traced to'], (p.defects || []).map((d) => [`<span class="mono">${esc(d.key)}</span>`, esc(d.summary), shippedIn(d.shipped_in), esc(d.reported), num(d.share, 2), d.fixed_by.map(esc).join('<br>'), d.traced_to.map((c) => `<span class="mono">${esc(c.repo)} ${esc(c.sha)}</span> ${esc(c.date)}<br>${esc(c.subject)}`).join('<br>')]), { text: [1, 5, 6], wrap: [1, 5, 6], empty: 'None attributed.' })}
        <p class="note">To dispute one, check the traced commit against the fix. If the fix was wrong to blame, mark the bug in data/triage.json.</p>
      </section>
    </div>`;
}


// ---- person vs team band chart ---------------------------------------------
// The person's line (series blue) over the team's middle half (gray band) and
// median (gray line). The band is anonymous: no other person is drawn or named.

function bandChart(id, title, series, band, opts = {}) {
  const qs = [...new Set([...series.map((d) => d.quarter), ...band.map((d) => d.quarter)])].sort().slice(-12);
  const pts = new Map(series.map((d) => [d.quarter, d.value]));
  const bmap = new Map(band.map((d) => [d.quarter, d]));
  const vals = qs.flatMap((q) => [pts.get(q), bmap.get(q)?.p75]).filter((v) => v != null);
  if (!qs.length || !vals.length) return `<section class="card"><h2>${esc(title)}</h2><p class="note">Not enough data yet.</p></section>`;
  const W = 520, H = 200, L = 40, R = 26, T = 12, B = 28;
  const max = Math.max(...vals) * 1.1 || 1;
  const x = (i) => L + (qs.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (qs.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max].map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${num(v, v < 10 ? 1 : 0)}</text>`).join('');
  const segs = (get) => {
    const out = []; let cur = [];
    qs.forEach((q, i) => { const v = get(q); if (v == null) { if (cur.length) out.push(cur); cur = []; } else cur.push([x(i), y(v)]); });
    if (cur.length) out.push(cur);
    return out;
  };
  const bandPaths = segs((q) => bmap.get(q)?.p75).map((top, k) => {
    const idx = top.map(([px]) => qs.findIndex((_, i) => x(i) === px));
    const bottom = idx.map((i) => [x(i), y(bmap.get(qs[i]).p25)]).reverse();
    return `<path class="band" d="M${top.concat(bottom).map((p) => p.join(',')).join('L')}Z"/>`;
  }).join('');
  const line = (get, cls) => segs(get).map((sg) => sg.length > 1 ? `<path class="${cls}" d="M${sg.map((p) => p.join(',')).join('L')}"/>` : '').join('');
  const dots = qs.map((q, i) => pts.get(q) == null ? '' : `<circle class="pt" cx="${x(i)}" cy="${y(pts.get(q))}" r="4"/>`).join('');
  const labels = qs.map((q, i) => ((qs.length - 1 - i) % Math.ceil(qs.length / 6) === 0) ? `<text x="${x(i)}" y="${H - 8}" class="axis" text-anchor="middle">${esc(q)}</text>` : '').join('');
  const hits = qs.map((q, i) => `<rect class="hit" x="${x(i) - (W - L - R) / qs.length / 2}" y="${T}" width="${(W - L - R) / qs.length}" height="${H - T - B}" data-i="${i}"/>`).join('');
  const rows = qs.map((q) => { const b = bmap.get(q); return [esc(q), pts.get(q) == null ? '—' : num(pts.get(q), opts.digits ?? 1), b ? num(b.median, opts.digits ?? 1) : '—', b ? `${num(b.p25, opts.digits ?? 1)}–${num(b.p75, opts.digits ?? 1)}` : '—']; });
  CHARTS[id] = { qs, rows };
  return `<section class="card chart-card"><h2>${esc(title)}</h2>
    <div class="legend"><span><i class="sw me"></i>${esc(opts.who || 'This person')}</span><span><i class="sw med"></i>Team median</span><span><i class="sw band"></i>Middle half of the team</span></div>
    <div class="chart" data-chart="${id}">
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${ticks}${bandPaths}${line((q) => bmap.get(q)?.median, 'median')}${line((q) => pts.get(q), 'me')}${dots}${labels}<line class="cross" y1="${T}" y2="${H - B}" x1="-10" x2="-10"/>${hits}</svg>
      <div class="tip" hidden></div>
    </div>
    ${opts.note ? `<p class="note">${opts.note}</p>` : ''}
    <details><summary class="note">Table view</summary>${table(['Quarter', opts.who || 'This person', 'Team median', 'Middle half'], rows.slice().reverse())}</details>
  </section>`;
}

const CHARTS = {};

function wireCharts() {
  document.querySelectorAll('.chart').forEach((el) => {
    const c = CHARTS[el.dataset.chart];
    const tip = el.querySelector('.tip');
    const cross = el.querySelector('.cross');
    el.querySelectorAll('.hit').forEach((h) => {
      h.addEventListener('mouseenter', () => {
        const i = Number(h.dataset.i);
        const r = c.rows[i];
        const cx = Number(h.getAttribute('x')) + Number(h.getAttribute('width')) / 2;
        cross.setAttribute('x1', cx); cross.setAttribute('x2', cx);
        tip.innerHTML = `<b>${r[0]}</b><div><i class="sw me"></i>${r[1]}</div><div><i class="sw med"></i>median ${r[2]}</div><div><i class="sw band"></i>middle half ${r[3]}</div>`;
        tip.hidden = false;
        const box = el.getBoundingClientRect();
        const px = cx / 520 * box.width;
        tip.style.left = `${Math.min(px + 10, box.width - 150)}px`;
      });
    });
    el.addEventListener('mouseleave', () => { tip.hidden = true; cross.setAttribute('x1', -10); cross.setAttribute('x2', -10); });
  });
}




// ---- releases ----------------------------------------------------------------
// A release is a day of changes landing on a repository's production branch.

const shippedIn = (r) => (r ? `<span class="mono">${esc(r.repo)}</span><br>${esc(r.date)}${r.rfc ? `<br><span class="note">${esc(r.rfc)}</span>` : ''}` : '<span class="note">—</span>');
const failBadge = (v) => (v == null ? '—' : `<span class="badge ${v === 0 ? 'good' : v <= 15 ? 'warn' : 'bad'}">${pct(v)}</span>`);
const relView = { repo: '', failedOnly: false };

function releaseDefects(r) {
  if (!r.defects.length) return '<span class="note">None traced</span>';
  return r.defects.map((b) => `<span class="mono">${esc(b.key)}</span> ${esc(b.summary)}<br><span class="note">reported ${esc(b.reported)}${b.days_to_report != null ? `, ${num(b.days_to_report)} days after release` : ''}${b.people.length ? ' · ' : ''}${b.people.map((x) => `${esc(x.name)} ${pct(Math.round(100 * x.share))}`).join(', ')}</span>`).join('<br>');
}

function releaseTable(list) {
  return table(['Released', 'Repository', 'RFC', 'Commits', 'Lead time (days)', 'Defects shipped'],
    list.map((r) => [esc(r.date), `<a href="#/repo/${encodeURIComponent(r.repo)}">${esc(r.repo)}</a>`, `<span class="mono">${esc(r.rfc || '—')}</span>`, num(r.commits), num(r.lead_time_days), releaseDefects(r)]),
    { text: [2, 5], wrap: [2, 5], empty: 'No releases match.' });
}

function restoreCell(r) {
  if (r.median_restore_days != null) return `${num(r.median_restore_days)} <span class="note">(${num(r.restores_12m)})</span>`;
  if (r.median_restore_days_all_time != null) return `<span class="note">${num(r.median_restore_days_all_time)} (${num(r.restores_all_time)}, all time)</span>`;
  return '—';
}

const days = (v) => (v == null ? '—' : `${num(v)} ${v === 1 ? 'day' : 'days'}`);

// The four DORA keys, measured from git history and Jira (see the notes on each).
function doraPanel(R, allTime) {
  const D = R.dora;
  if (!D) return '';
  const cfrAll = allTime.n ? Math.round(1000 * allTime.f / allTime.n) / 10 : null;
  return `
    <section class="card wide dora"><h2>DORA metrics <span class="note">last ${num(D.window_months)} months, all repositories</span></h2>
      <div class="tiles">
        ${tile('Deployment frequency', `${num(D.deployment_frequency_per_month, 1)} / month`, `${num(D.deployments)} releases across ${num(D.active_repos)} repositories`)}
        ${tile('Lead time for changes', days(D.lead_time_days), 'median release, commit to production')}
        ${tile('Change failure rate', D.change_failure_pct == null ? '—' : pct(D.change_failure_pct), `${num(D.failed_deployments)} of ${num(D.deployments)} · all time ${cfrAll == null ? '—' : pct(cfrAll)}`, D.failed_deployments ? 'warn' : '')}
        ${tile('Time to restore', D.time_to_restore_days != null ? days(D.time_to_restore_days) : D.time_to_restore_days_all_time != null ? `<span class="note-value">${days(D.time_to_restore_days_all_time)}</span>` : '—',
          D.restores ? `median of ${num(D.restores)} fixes` : `no traced fix in ${num(D.window_months)} months · all time, ${num(D.restores_all_time)} fixes`)}
      </div>
      <p class="note">Deployments are release days on each production branch (git first-parent history), not deploy events. Change failure rate and time to restore count only production bugs SZZ can trace to code, so both rest on a small sample. Time to restore runs from the Jira report to the release that shipped the fix.</p>
    </section>`;
}

function releasesPage() {
  const R = CONTRIB.releases;
  if (!R) return '<h1>No release data yet</h1><p class="sub">Run <code>bin/contributors analyze</code>, then refresh.</p>';
  const recent = R.summary.reduce((a, r) => ({ n: a.n + r.releases_12m, f: a.f + r.failed_12m }), { n: 0, f: 0 });
  const allTime = R.summary.reduce((a, r) => ({ n: a.n + r.releases_all_time, f: a.f + r.failed_all_time }), { n: 0, f: 0 });
  const leads = R.summary.map((r) => r.median_lead_time_days).filter((v) => v != null).sort((a, b) => a - b);
  const list = R.list.filter((r) => (!relView.repo || r.repo === relView.repo) && (!relView.failedOnly || r.defects.length));
  const repos = [...new Set(R.list.map((r) => r.repo))].sort();
  setTimeout(bindReleases);
  return `
    <p class="sub">A release is a day of changes landing on a repository's production branch. Each production bug that SZZ traces to a commit is traced on to the release that first shipped it.</p>
    <div class="callout">Change failure rates here are a floor. Only bugs whose fix carries a Jira key can be traced to code, and recent releases have had less time for bugs to surface.</div>
    ${doraPanel(R, allTime)}
    <div class="tiles">
      ${tile('Releases, last 12 months', num(recent.n), `${num(R.summary.filter((r) => r.releases_12m).length)} repositories`)}
      ${tile('Shipped a traced defect', num(recent.f), 'last 12 months', recent.f ? 'warn' : 'good')}
      ${tile('Change failure rate, all time', allTime.n ? pct(Math.round(1000 * allTime.f / allTime.n) / 10) : '—', `${num(allTime.f)} of ${num(allTime.n)} releases`)}
      ${tile('Median lead time', leads.length ? `${num(leads[Math.floor(leads.length / 2)])} days` : '—', 'commit to production, median repository')}
    </div>
    <div class="grid">
      <section class="card wide"><h2>By repository</h2>
        ${table(['Repository', 'Releases (12 mo)', 'Failed (12 mo)', 'Failure rate (12 mo)', 'Lead time (days)', 'Time to restore (days)', 'Last release', 'Failure rate, all time'],
          R.summary.filter((r) => r.releases_all_time).sort((a, b) => b.releases_12m - a.releases_12m || b.releases_all_time - a.releases_all_time).map((r) => [
            `<a href="#/repo/${encodeURIComponent(r.repo)}">${esc(r.repo)}</a>`, num(r.releases_12m), num(r.failed_12m), failBadge(r.change_failure_pct),
            num(r.median_lead_time_days), restoreCell(r), esc(r.last_release || '—'),
            `${failBadge(r.releases_all_time ? Math.round(1000 * r.failed_all_time / r.releases_all_time) / 10 : null)} <span class="note">${num(r.failed_all_time)} of ${num(r.releases_all_time)}</span>`]))}
        <p class="note">Time to restore: median of the last 12 months, or all time in grey when no fix shipped in the last 12 months.</p>
      </section>
      ${R.dora ? `<section class="card wide"><h2>Time to restore</h2>
        ${table(['Fix released', 'Repository', 'Bug', 'Reported', 'Days to restore'],
          R.dora.restore_list.map((x) => [esc(x.fixed), `<a href="#/repo/${encodeURIComponent(x.repo)}">${esc(x.repo)}</a>`, `<span class="mono">${esc(x.key)}</span> ${esc(x.summary)}`, esc(x.reported), num(x.days)]),
          { text: [2], wrap: [2], empty: 'No traced production bug has a released fix yet.' })}
        <p class="note">Days from the Jira report to the first release on that repository that shipped the fix commit. Fixes released before the bug was reported are left out.</p>
      </section>` : ''}
      ${Kit.chartTable({
        title: 'Releases by quarter',
        explanation: 'Each bar is a quarter’s releases; the red part shipped a defect we could trace. Recent quarters look cleaner than they are: bugs surface months later.',
        chart: { kind: 'stacked-bar', unit: 'releases', series: [
          { name: 'Clean', points: R.by_quarter.slice(-12).map((q) => ({ x: q.quarter, y: q.releases - q.failed })) },
          { name: 'Shipped a defect', points: R.by_quarter.slice(-12).map((q) => ({ x: q.quarter, y: q.failed })) }] },
        table: { columns: ['Quarter', 'Releases', 'Shipped a defect', 'Failure rate'], rows: R.by_quarter.slice(-12).reverse().map((q) => [q.quarter, q.releases, q.failed, q.change_failure_pct == null ? null : `${q.change_failure_pct}%`]) },
      })}
      <section class="card wide"><h2>Release log</h2>
        <div class="filters"><label>Repository <select id="rel-repo"><option value="">All</option>${repos.map((r) => `<option ${r === relView.repo ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
          <label><input type="checkbox" id="rel-failed" ${relView.failedOnly ? 'checked' : ''}> Only releases that shipped a defect</label></div>
        <div id="rel-table">${releaseTable(list)}</div>
        <p class="note">The last 12 months, plus older releases that shipped a traced defect. People are named by share of the traced lines; former colleagues are combined. Lead time: median days from a release's commits to the release.</p>
      </section>
    </div>`;
}

function bindReleases() {
  const sel = document.getElementById('rel-repo');
  const chk = document.getElementById('rel-failed');
  if (!sel) return;
  const redraw = () => {
    relView.repo = sel.value; relView.failedOnly = chk.checked;
    const list = CONTRIB.releases.list.filter((r) => (!relView.repo || r.repo === relView.repo) && (!relView.failedOnly || r.defects.length));
    document.getElementById('rel-table').innerHTML = releaseTable(list);
  };
  sel.addEventListener('change', redraw);
  chk.addEventListener('change', redraw);
}

// ---- developer report card: positions against the anonymous team band, no letters

const POSITION = {
  strength: ['good', 'Better than most of the team'],
  typical: ['na', 'Within the middle half'],
  growth: ['warn', 'Room to grow'],
};

function reportCardSection(p) {
  const rc = p.report_card;
  if (!rc) return '';
  const fmt = (m) => (m.value == null ? '—' : PCT_MEASURES.includes(m.id) ? pct(m.value) : num(m.value, 2));
  const rows = rc.measures.map((m) => {
    const [cls, text] = POSITION[m.position] || ['na', m.value == null ? 'Not enough data' : 'Too few people to compare'];
    const band = m.band ? `${fmt({ ...m, value: m.band.median })} <span class="note">(${fmt({ ...m, value: m.band.p25 })}–${fmt({ ...m, value: m.band.p75 })}, ${m.band.n} people)</span>` : '—';
    return [esc(m.area), esc(m.label), `<b>${fmt(m)}</b>`, band, m.better === 'low' ? 'Lower' : 'Higher', `<span class="badge ${cls}">${esc(text)}</span>`];
  });
  const list = (xs, empty) => (xs.length ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : `<p class="note">${empty}</p>`);
  return `
      <section class="card wide"><h2>Report card</h2>
        <div class="grid inner">
          <div><h3>Strengths</h3>${list(rc.strengths, 'None stand out from the team’s middle half.')}</div>
          <div><h3>Growth areas</h3>${list(rc.growth_areas, 'None: every measure is in or better than the middle half.')}</div>
        </div>
        ${table(['Area', 'Measure', p.name, 'Team median (middle half)', 'Better', 'Position'], rows, { text: [1], wrap: [1] })}
        <p class="note">Each measure is placed against the middle half of everyone with enough data, former colleagues included; no one else is named. A position is shown only when at least 5 people can be compared.${rc.tm_test_cases == null ? '' : ` ${num(rc.tm_test_cases)} completed Jira test cases name ${esc(p.name)} as assignee or reporter.`} No grades: this is evidence for a conversation.</p>
      </section>`;
}

// ---- per-repository contributor section

function projectSection(target) {
  const pr = CONTRIB?.projects?.[target];
  if (!pr) return '';
  const r = pr.releases;
  const cq = pr.change_quality;
  const contributors = pr.contributors.map((c) => [
    c.people ? `${esc(c.name)} <span class="note">(${num(c.people)})</span>` : CONTRIB.people.some((x) => x.name === c.name) ? `<a href="#/team/person/${encodeURIComponent(c.name)}">${esc(c.name)}</a>` : esc(c.name),
    num(c.changes_12m), pct(c.share_of_changes_pct), num(c.lines_in_production), pct(c.share_of_production_pct), esc(c.last_change || '—')]);
  const active = pr.contributors.filter((c) => c.changes_12m && !c.people).length;
  const areas = pr.knowledge_areas.map((a) => [`<span class="mono">${esc(a.area)}</span>`, num(a.lines), a.owners.length ? a.owners.map((o) => `${esc(o.name)} ${pct(o.share_pct)}`).join(', ') : '<span class="note">Shared</span>']);
  return `
    <h2 class="section">Contributors and releases</h2>
    <div class="tiles">
      ${tile('Active contributors', num(active), 'a change in the last 12 months', active <= 1 ? 'warn' : '')}
      ${tile('Releases, 12 months', r ? num(r.releases_12m) : '—', r ? `last ${esc(r.last_release || '—')}` : 'no production branch found')}
      ${tile('Change failure rate', r && r.change_failure_pct != null ? pct(r.change_failure_pct) : '—', r ? `all time ${num(r.failed_all_time)} of ${num(r.releases_all_time)}` : '', r && r.failed_12m ? 'warn' : '')}
      ${tile('Lead time', r && r.median_lead_time_days != null ? `${num(r.median_lead_time_days)} days` : '—', 'median, commit to production')}
      ${tile('Time to restore', r && r.median_restore_days != null ? days(r.median_restore_days) : r && r.median_restore_days_all_time != null ? `<span class="note-value">${days(r.median_restore_days_all_time)}</span>` : '—',
        !r ? '' : r.restores_12m ? `median of ${num(r.restores_12m)} fixes, 12 months` : r.restores_all_time ? `all time, ${num(r.restores_all_time)} fixes` : 'no traced fix released')}
      ${tile('Findings added per 1,000 lines changed', cq.added_per_1k == null ? '—' : num(cq.added_per_1k, 1), `removed ${cq.removed_per_1k == null ? '—' : num(cq.removed_per_1k, 1)} · retired ${cq.retired_per_1k == null ? '—' : num(cq.retired_per_1k, 1)} ·${num(cq.lines_changed)} lines measured`)}
      ${tile('Production bugs fixed here', num(pr.defects.length), 'traced by SZZ')}
    </div>
    <div class="grid">
      <section class="card wide"><h2>Who works on this</h2>
        ${table(['Contributor', 'Changes (12 mo)', 'Share', 'Lines in production', 'Share', 'Last change'], contributors, { empty: 'No contributors found.' })}
        <p class="note">Former team members are combined. Lines in production: blame at the production branch, whitespace and formatting skipped, imports excluded.</p>
      </section>
      ${Ownership.section(target, pr)}
      ${repoGradesCard(target)}
      ${repoContributorCard(pr)}
      <section class="card"><h2>Who knows what</h2>
        ${table(['Folder', 'Lines changed (24 mo)', 'Knowledge owner (40%+)'], areas, { empty: 'Not enough recent change to say.' })}
        <p class="note">A folder with one owner is a risk if that person is away.</p>
      </section>
      <section class="card"><h2>Production defects traced here</h2>
        ${table(['Bug', 'Summary', 'Shipped', 'Reported'], pr.defects.slice(0, 15).map((d) => [`<span class="mono">${esc(d.key)}</span>`, esc(d.summary), esc(d.shipped || '—'), esc(d.reported)]), { text: [1], wrap: [1], empty: 'None traced.' })}
        <p class="note">No names here; each person sees their own on their profile.</p>
      </section>
      <section class="card wide"><h2>Recent releases</h2>
        ${releaseTable(pr.recent_releases.map((x) => ({ ...x, defects: x.defects.map((b) => ({ ...b, people: [] })) })))}
      </section>
    </div>`;
}

// ---- report card by contributor: the repository's own grades, split by who
// wrote the code. Each measure tagged `person` in CATEGORIES is rated on the
// lines a person owns (blame) and graded on the repository's scale. Measures
// that belong to the repository (dependency and library advisories, class
// maintainability, smells) and Delivery aren't split.

const PERSON_SPLIT_NOTE = 'Not split by person: dependency and copied-in library advisories, the maintainability index of classes and code smells (they belong to the repository, not to lines someone wrote), and Delivery.';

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

function personGradeCell(c, who) {
  if (c.pts == null) {
    const why = c.measures.every((m) => m.base === 0) ? 'No code of this kind.' : 'Too little code of this kind to grade, or not measured in this audit.';
    return `<span class="note tip-target"${tipAttrs(`${who}: ${c.label}`, why)}>—</span>`;
  }
  const lines = c.measures.map((m) => `• ${m.label}: ${m.value == null ? (m.enough ? 'not measured' : `too little code (${num(Math.round(m.base))} ${m.person.unit || 'lines'})`) : `${m.fmt(m.value)} (${LETTERS[m.pts]})`}`);
  if (c.cappedBy) lines.push(`Capped by: ${c.cappedBy}`);
  return `<span class="grade ${gradeCls(c.letter)} tip-target"${tipAttrs(`${who}: ${c.label}`, lines.join('\n'))}>${esc(c.letter)}</span>`;
}

const gpaCell = (rc) => (rc.gpa == null ? '<span class="note">—</span>' : `${gradeBadge(rc.overall)} <span class="note">${rc.gpa.toFixed(2)}</span>`);

function repoGradesCard(target) {
  const pr = CONTRIB?.projects?.[target];
  const t = DATA?.targets?.find((x) => x.target === target);
  if (!pr?.grades?.length || !t) return '';
  const s = latest(t);
  const shown = pr.grades.filter((r) => codeLines(r.counts) || r.counts.secrets);
  if (!shown.length) return '';
  const total = shown.reduce((a, r) => a + codeLines(r.counts), 0);
  const cards = shown.map((r) => ({ r, rc: personReportCard(r.counts, s) }));
  const cats = cards[0].rc.cats;
  const repoRc = reportCard(s);
  const repoCats = cats.map((c) => repoRc.cats.find((x) => x.id === c.id));
  const repoScored = repoCats.filter((c) => c?.pts != null);
  const repoGpa = repoScored.length ? repoScored.reduce((a, c) => a + c.pts, 0) / repoScored.length : null;
  const imported = CONTRIB.grades?.imported;
  const nameCell = (r) => (r.name === imported ? '<span class="note">Imported or generated (no author)</span>'
    : r.people ? `Former team members <span class="note">(${num(r.people)})</span>`
      : CONTRIB.people.some((x) => x.name === r.name) ? `<a href="#/team/person/${encodeURIComponent(r.name)}">${esc(r.name)}</a>` : esc(r.name));
  const rows = cards.map(({ r, rc }) => [nameCell(r), num(codeLines(r.counts)), pct(total ? (100 * codeLines(r.counts)) / total : null), gpaCell(rc),
    ...rc.cats.map((c) => personGradeCell(c, r.name === imported ? 'Imported or generated' : r.people ? 'Former team members' : r.name))]);
  rows.push(['<b>Whole repository</b>', num(total), '', gpaCell({ gpa: repoGpa, overall: gpaLetter(repoGpa) }),
    ...repoCats.map((c) => (c?.pts == null ? '<span class="note">—</span>' : `<span class="grade ${gradeCls(c.letter)} tip-target"${tipAttrs(`Whole repository: ${c.label}`, 'The repository’s own grade, every measure included (see the report card).')}>${esc(c.letter)}</span>`))]);
  const G = CONTRIB.grades || {};
  return `
      <section class="card wide"><h2>Report card by contributor</h2>
        <p class="card-lead">The repository’s grades, split by who wrote the code. Each person is graded on the code they own here today, on the same scales as the repository’s report card. One person’s F next to someone else’s A shows where a grade comes from.</p>
        ${table(['Contributor', 'PHP/JS lines', 'Share', 'Average', ...cats.map((c) => c.label)], rows, { empty: 'No code credited.' })}
        <p class="note">Findings from the latest audit, credited by git blame (whitespace, formatting, merge and bulk-import commits skipped) to whoever last changed the line in substance; each rate uses that person’s own PHP and JS/TS lines in the files the audit measured. A grade needs at least ${num(G.min_lines ?? 500)} lines of the code a measure covers (${num(G.min_functions ?? 10)} functions for complexity); a secret counts however little code someone owns. Hover a grade to see its measures. Average is the mean of the categories shown, so don’t compare it with the repository’s overall grade, which covers more categories. ${PERSON_SPLIT_NOTE} Blame shows who last touched a line, not who designed the code: read this next to the per-change figures, which show whether each change left the code better or worse.</p>
      </section>`;
}

function personGradesSection(p) {
  const repos = (p.grades?.repos || []).map((r) => {
    const t = DATA?.targets?.find((x) => x.target === r.repo);
    return t ? { ...r, rc: personReportCard(r.counts, latest(t)), lines: codeLines(r.counts) } : null;
  }).filter((r) => r && (r.lines || r.counts.secrets));
  if (!repos.length) return '';
  const cats = repos[0].rc.cats;
  // Across repositories: each category's points weighted by the person's lines in each repository.
  const all = cats.map((c) => {
    const parts = repos.map((r) => ({ pts: r.rc.cats.find((x) => x.id === c.id).pts, w: r.lines || 1 })).filter((x) => x.pts != null);
    const w = parts.reduce((a, x) => a + x.w, 0);
    const pts = w ? parts.reduce((a, x) => a + x.pts * x.w, 0) / w : null;
    return { ...c, pts, letter: gpaLetter(pts), n: parts.length };
  });
  const scored = all.filter((c) => c.pts != null);
  const gpa = scored.length ? scored.reduce((a, c) => a + c.pts, 0) / scored.length : null;
  const rows = repos.map((r) => [`<a href="${esc(Router.format({ view: 'repo', repo: r.repo, tab: 'people' }))}">${esc(r.repo)}</a>`, num(r.lines), gpaCell(r.rc), ...r.rc.cats.map((c) => personGradeCell(c, `${p.name}, ${r.repo}`))]);
  rows.unshift(['<b>All repositories</b>', num(repos.reduce((a, r) => a + r.lines, 0)), gpaCell({ gpa, overall: gpaLetter(gpa) }),
    ...all.map((c) => (c.pts == null ? '<span class="note">—</span>' : `<span class="grade ${gradeCls(c.letter)} tip-target"${tipAttrs(`${p.name}: ${c.label}, all repositories`, `Weighted by their lines in each of the ${c.n} repositor${c.n === 1 ? 'y' : 'ies'} graded for it.`)}>${esc(c.letter)}</span>`))]);
  return `
      <section class="card wide"><h2>Grades on the code they wrote</h2>
        <p class="card-lead">Each repository’s report card, rated on the code ${esc(p.name)} owns there today (git blame) and graded on that repository’s scales.</p>
        ${table(['Repository', 'Their PHP/JS lines', 'Average', ...cats.map((c) => c.label)], rows)}
        <p class="note">All repositories weights each repository’s grade by their lines there. Hover a grade for its measures. Blame credits whoever last changed a line in substance, so inherited code they edited heavily counts as theirs. ${PERSON_SPLIT_NOTE}</p>
      </section>`;
}

// ---- per-repository contributor report card: positions, not grades

const PCT_MEASURES = ['rework', 'cleanup', 'tests', 'traceability'];
const SHORT = {
  code_findings: 'Findings in their code',
  change_added: 'Findings added per change',
  change_removed: 'Findings removed per change',
  change_retired: 'Findings retired by deleting',
  defect_rate: 'Defects per 100 changes',
  rework: 'Rework',
  cleanup: 'Cleaned up by others',
  tests: 'Changes touching tests',
  traceability: 'Changes with a Jira key',
};

function repoContributorCard(pr) {
  const spec = CONTRIB.repo_report_card?.measures;
  if (!spec || !pr.report_card?.length) return '';
  const fmt = (id, v) => (v == null ? '—' : PCT_MEASURES.includes(id) ? pct(v) : num(v, 1));
  const head = ['Contributor', ...spec.map((m) => `<span${tipAttrs(SHORT[m.id], `${m.label}. ${m.better === 'low' ? 'Lower' : 'Higher'} is better.${m.band ? ` Median ${fmt(m.id, m.band.median)}, middle half ${fmt(m.id, m.band.p25)}–${fmt(m.id, m.band.p75)} across ${m.band.n} person-repository pairs.` : ' Too few people to compare.'}`)}>${esc(SHORT[m.id])}</span>`)];
  const rows = pr.report_card.map((c) => [
    `<a href="#/team/person/${encodeURIComponent(c.name)}">${esc(c.name)}</a>`,
    ...c.measures.map((m) => {
      if (m.value == null) return '<span class="note">—</span>';
      const [cls, text] = POSITION[m.position] || ['na', 'Too few people to compare'];
      return `<span class="badge ${cls}" title="${esc(text)}">${fmt(m.id, m.value)}</span>`;
    })]);
  const bands = spec.map((m) => [esc(SHORT[m.id]), m.band ? `${fmt(m.id, m.band.median)} <span class="note">(${fmt(m.id, m.band.p25)}–${fmt(m.id, m.band.p75)})</span>` : '—', m.better === 'low' ? 'Lower' : 'Higher']);
  return `
      <section class="card wide"><h2>Contributor report card, this repository</h2>
        <div class="legend"><span><span class="badge good">value</span> better than most</span><span><span class="badge na">value</span> within the middle half</span><span><span class="badge warn">value</span> room to grow</span></div>
        ${table(head, rows, { htmlHead: true })}
        <details><summary class="note">Team reference: median and middle half for each measure</summary>
          ${table(['Measure', 'Median (middle half)', 'Better'], bands)}
        </details>
        <p class="note">Each measure counts only this person's work in this repository, and is placed against the middle half of every person-repository pair with enough data (former colleagues included, not shown). A dash means too little work here to measure. The last 12 months for rework, cleanup by others, tests and Jira keys; current code for findings; 24 months for per-change findings. Hover a heading for its definition. Positions, not grades: read it alongside the work itself.</p>
      </section>`;
}


// ---- contribution reviews: each change, its quality and the work it left for others

const FLAG_CLASS = { bad: 'bad', warn: 'warn', good: 'good', info: 'info' };
const CONTRIB_FILTERS = [
  ['all', 'All'],
  ['flagged', 'Needs a look'],
  ['cleanup', 'Cleaned up by others'],
  ['good', 'Clean'],
];

function contributionMatches(c, f) {
  if (f === 'flagged') return c.flags.some((x) => x.level === 'bad' || x.level === 'warn');
  if (f === 'cleanup') return c.cleanup.lines > 0;
  if (f === 'good') return c.flags.some((x) => x.level === 'good') && !c.flags.some((x) => x.level === 'bad' || x.level === 'warn');
  return true;
}

function contributionRow(c, i) {
  const cl = c.cleanup;
  const flags = c.flags.map((f) => `<span class="badge ${FLAG_CLASS[f.level]}">${esc(f.text)}</span>`).join(' ');
  const findings = c.findings
    ? `+${num(c.findings.added, 1)} / −${num(c.findings.removed, 1)}`
    : '<span class="note">not measured</span>';
  const cleanupCell = !c.code_added ? '<span class="note">no code</span>'
    : `${num(cl.lines)} lines${cl.pct != null ? ` (${pct(cl.pct)})` : ''}${cl.window_open ? ` <span class="note">still open, ${num(cl.days_old)} days old</span>` : ''}`;
  const facts = table(['Measure', 'Value'], [
    ['Code lines added', num(c.code_added)],
    ['Weighted findings added / removed', findings],
    ['Rewritten or deleted by others', cleanupCell],
    ['…of which in fix commits', cl.lines ? `${num(cl.fix_lines)} lines` : '—'],
    ['Follow-up commits by others', cl.commit_count ? `${num(cl.commit_count)} by ${num(cl.people)} ${cl.people === 1 ? 'person' : 'people'}` : '—'],
    ['Own rework within 21 days', `${num(c.own_rework)} lines`],
    ['Reverted', c.reverted_by.length ? c.reverted_by.map((r) => `<span class="mono">${esc(r.sha)}</span> ${esc(r.date)} by ${esc(r.author)}`).join('<br>') : 'No'],
    ['Production bugs traced here', c.bugs.length ? c.bugs.map((b) => `<span class="mono">${esc(b)}</span>`).join(', ') : 'None'],
    ['Touched tests', c.tests ? 'Yes' : 'No'],
    ['Jira', c.keys.length ? c.keys.map((k) => `<span class="mono">${esc(k)}</span>`).join(', ') : 'No key'],
  ]);
  const followups = cl.commits.length ? `<h3>Who cleaned it up</h3>${table(['Commit', 'Date', 'By', 'Subject', 'Lines', 'Fix?'], cl.commits.map((x) => [
    `<span class="mono">${esc(x.sha)}</span>`, esc(x.date), esc(x.author), esc(x.subject), num(x.lines), x.fix ? '<span class="badge bad">fix</span>' : '<span class="note">change</span>']), { text: [3], wrap: [3] })}` : '';
  const rules = c.findings?.top_added?.length ? `<h3>Findings it added</h3>${table(['Tool', 'Rule', 'Tier', 'Net'], c.findings.top_added.map((r) => [esc(r.tool), `<span class="mono">${esc(r.rule)}</span>`, esc(r.tier.replace('_', ' & ')), `+${num(r.n)}`]), { text: [1], wrap: [1] })}` : '';
  return `<details class="contrib" data-i="${i}">
    <summary><span class="note">${esc(c.date)}</span> <b>${esc(c.repo)}</b> <span class="${c.kind === 'branch' ? 'mono' : ''}">${esc(c.label)}</span>
      <span class="note">· ${num(c.code_added)} code lines</span><div class="flags">${flags}</div></summary>
    <div class="contrib-body"><div>${facts}</div><div>${followups}${rules}${!followups && !rules ? '<p class="note">No follow-up work by others and no findings added.</p>' : ''}</div></div>
  </details>`;
}

function contributionsSection(p) {
  const ct = p.contributions;
  if (!ct || !ct.list.length) return '';
  const s = ct.summary || {};
  const counts = Object.fromEntries(CONTRIB_FILTERS.map(([id]) => [id, ct.list.filter((c) => contributionMatches(c, id)).length]));
  return `
      <section class="card wide" id="contribs"><h2>Contribution reviews, last 12 months</h2>
        <div class="tiles">
          ${tile('Changes reviewed', num(s.changes), `${num(s.flagged)} with a red flag`)}
          ${tile('Cleaned up by others', s.cleanup_pct == null ? '—' : pct(s.cleanup_pct), `${num(s.cleanup_lines)} of ${num(s.code_added)} lines, changes 90+ days old`, s.cleanup_pct >= 25 ? 'warn' : '')}
          ${tile('…in fixes', s.cleanup_lines ? pct(100 * s.cleanup_fix_lines / s.cleanup_lines) : '—', `${num(s.cleanup_fix_lines)} lines; the rest is later change`)}
          ${tile('Changes needing cleanup', num(s.needed_cleanup), `25%+ rewritten by others, of ${num(s.closed_changes)} old enough`, s.needed_cleanup ? 'warn' : '')}
          ${tile('Reverted', num(s.reverted), `${num(s.with_bugs)} with a production bug traced`, s.reverted ? 'warn' : '')}
          ${tile('Cleanup done for others', num(s.done_for_others_lines), 'lines of others’ recent changes they rewrote', 'good')}
        </div>
        <div class="seg" role="group" aria-label="Filter contributions">${CONTRIB_FILTERS.map(([id, label], k) => `<button type="button" data-cf="${id}" class="${k === 0 ? 'on' : ''}">${esc(label)} <span class="note">${num(counts[id])}</span></button>`).join('')}</div>
        <div class="contrib-list">${ct.list.map(contributionRow).join('')}</div>
        <p class="note">A change is a merged feature branch, or one day’s direct commits. Cleanup by others: lines of the change that someone else rewrote or deleted within 90 days (blame, whitespace and formatting skipped; commits inside the same change don’t count). A rewrite is a fix when its subject has a fix word or it is linked to a production bug; the rest is often a later requirement change, not a mistake, so read the commits before drawing a conclusion. Changes under 90 days old are still open and don’t count toward the rate. Flags are things to look at, not grades.</p>
      </section>`;
}

function bindContributions(p) {
  const sec = document.getElementById('contribs');
  if (!sec || !p) return;
  sec.querySelectorAll('[data-cf]').forEach((b) => b.addEventListener('click', () => {
    sec.querySelectorAll('[data-cf]').forEach((x) => x.classList.toggle('on', x === b));
    sec.querySelectorAll('details.contrib').forEach((d) => {
      d.hidden = !contributionMatches(p.contributions.list[+d.dataset.i], b.dataset.cf);
    });
  }));
}
