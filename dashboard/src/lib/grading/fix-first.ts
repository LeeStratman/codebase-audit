// The Fix-first rules behind the summary's action items: a short, ranked list of what to improve in one
// repository, written for the developer who works in it. Every item comes
// from data the audit, the practices step and bin/bugrisk already hold; the
// rules below only choose, rank and phrase.
import { num } from '@/lib/format';
import type { BugRisk, Summary } from '@/lib/store';

import { calibrate, type Claim, type ClaimState } from './calibrate';
import { eslintCorrectnessPerK, metric, step } from './model';

export type FixItem = {
  prio: 1 | 2 | 3 | 4; area: string; weight: number; title: string; why: string; fix: string; effort: 'S' | 'M' | 'L';
  where: { path: string; line?: number | string | null; label?: string; notFile?: boolean; hot?: string | null }[];
  link?: { href: string; text: string } | null;
  /** What the rule behind the item could not check, so a reader can weigh it */
  unchecked?: string;
  /** Stable name of the rule that produced it, e.g. "webReachable". Set explicitly per rule:
   *  minified function names can't be relied on. */
  rule: string;
  /** The audit step whose card holds the evidence, e.g. "webroot"; null when no single card does
   *  (likely bugs, the WordPress entry-point check). */
  source: string | null;
};
/** What a rule itself returns: named() adds its rule name and source. */
export type RuleItem = Omit<FixItem, 'rule' | 'source'>;
/** How active each file is: changes this year, and the bug-risk model's view of it. */
type Activity = Record<string, { changes?: number; risk?: number; fixes?: number }>;

let BUGRISK: BugRisk | null = null;
/** Hands over the likely-bug feed once it loads (lib/store.ts). */
export const setBugRisk = (d: BugRisk | null) => { BUGRISK = d; };


// How active each file is: changes in the last year (audit) and the bug-risk model.
function activity(s: Summary): Activity {
  const a: Activity = {};
  for (const h of step(s, 'git_health')?.hotspots || []) a[h.file] = { changes: h.changes };
  for (const h of BUGRISK?.hotspots?.by_target?.[s.target] || []) {
    a[h.path] = { ...(a[h.path] || {}), changes: Math.max(a[h.path]?.changes || 0, h.churn_12m || 0), risk: h.risk, fixes: h.fixes_24m };
  }
  return a;
}
const activeNote = (act: Activity, file: string) => {
  const x = act[file];
  if (!x) return '';
  const bits = [];
  if (x.changes) bits.push(`changed ${x.changes}× this year`);
  if (x.fixes) bits.push(`${x.fixes} fix${x.fixes === 1 ? '' : 'es'} in 2 years`);
  return bits.join(', ');
};
/** One claim state for findings that each carry their own ({state, note}): confirmed if any is,
 *  weakened only if all are, else unchecked. `missing` names what an older report didn't record. */
function overall(checks: ({ state: ClaimState; note?: string } | undefined)[], missing: string): { state: ClaimState; note?: string } {
  if (checks.some((c) => !c)) return { state: 'unchecked', note: missing };
  const hit = (st: ClaimState) => checks.find((c) => c!.state === st);
  return hit('confirmed') || (checks.every((c) => c!.state === 'weakened') ? checks[0]! : hit('unchecked')!);
}
/** A location label with the reason the code gives there, if any. */
const withReason = (label: string, reason?: string) =>
  (reason ? `${label}: “${reason.length > 80 ? `${reason.slice(0, 80)}…` : reason}”` : label);
/** 1 when the file changed three or more times this year, else 0 (sorts active files first). */
const isActive = (act: Activity, file: string) => ((act[file]?.changes || 0) >= 3 ? 1 : 0);

// ---- rules: each returns an item or null --------------------------------
// item: { prio, area, title, why, where: [{ path, line, label, hot, notFile }], fix, effort, weight, link }
// notFile marks a where entry that isn't linked: something other than a file (rule, class, branch, URL), or a file that may hold a secret.

// How often checked leads have turned out real so far, across all repositories.
function precisionNote() {
  const p: Summary[] = Object.values(BUGRISK?.precision || {});
  const checked = p.reduce((a: number, x) => a + (x.checked || 0), 0), real = p.reduce((a: number, x) => a + (x.real || 0), 0);
  return checked >= 10 ? ` So far ${real} of ${checked} checked leads (${Math.round((100 * real) / checked)}%) were real, so expect most to be false alarms.` : '';
}

const LIB_FIX: Record<string, string> = {
  jQuery: 'jQuery: delete the copy and `wp_enqueue_script( \'jquery\' )`, WordPress’s maintained one (or install it with npm in a non-WordPress app).',
  PHPMailer: 'PHPMailer: use WordPress’s own (`wp_mail()`), or `composer require phpmailer/phpmailer` outside WordPress, and delete the copied folder.',
  Braintree: 'Braintree: `composer require braintree/braintree_php` and load it through the autoloader instead of the copied folder.',
  default: 'Install it with Composer or npm so updates and audit alerts reach you, then delete the copied folder.',
};

/** A rule with its stable name and the step whose card holds its evidence. */
const named = (rule: string, source: string | null, fn: (s: Summary, act: Activity) => RuleItem | null) =>
  (s: Summary, act: Activity): FixItem | null => {
    try {
      const it = fn(s, act);
      return it && { ...it, rule, source };
    } catch (e) {
      console.warn('fix-first rule failed', rule, e);
      return null;
    }
  };

const RULES: ((s: Summary, act: Activity) => FixItem | null)[] = [
  named('secrets', 'secrets', function secrets(s: Summary): RuleItem | null {
    const r = step(s, 'secrets');
    if (!r?.in_current_tree) return null;
    const files = new Map();
    for (const d of r.detail || []) if (d.in_current_tree && !files.has(d.file)) files.set(d.file, d.rule);
    return {
      prio: 1, area: 'Security', weight: 100 + r.in_current_tree,
      title: `${num(r.in_current_tree)} secret${r.in_current_tree === 1 ? '' : 's'} still in the code`,
      why: 'Anyone with read access to the repository, or a copy of it, has these credentials.',
      // Not linked: a file holding a secret is never opened on screen.
      where: [...files].map(([path, rule]) => ({ path, label: rule, notFile: true })),
      fix: 'Rotate each one at its provider first: it is in git history, so deleting the line does not un-leak it. Then read it from the environment or a config file outside the repository.',
      effort: 'S',
    };
  }),
  named('webReachable', 'webroot', function webReachable(s: Summary): RuleItem | null {
    const r = step(s, 'webroot');
    const high = (r?.detail || []).filter((x: Summary) => x.severity === 'high');
    if (!high.length) return null;
    const cli = high.filter((x: Summary) => x.kind === 'cli_script').length;
    const served = overall(high.map((x: Summary) => x.claim), 'where the web root is (a report made before it was recorded)');
    return calibrate(s, {
      prio: 1, area: 'Security', weight: 85 + high.length,
      title: cli === high.length
        ? `${num(cli)} command-line script${cli === 1 ? '' : 's'} can be run from a browser`
        : `${num(high.length)} script${high.length === 1 ? '' : 's'} or private file${high.length === 1 ? '' : 's'} reachable from the web`,
      claims: [{
        kind: 'security', ...served,
        text: cli ? 'Cron and command-line scripts sit in the web root with no check that they were started from the command line, so anyone who guesses the URL can run them.'
          : 'Keys, logs, backups or .env files sit in the folder the server hands out.',
      }],
      where: high.slice(0, 6).map((x: Summary) => ({ path: x.file, line: x.line ?? undefined, label: withReason(x.kind === 'cli_script' ? 'runs on request' : 'downloadable', x.reason), notFile: !x.file.endsWith('.php') })),
      guard: { text: 'Start each script with `if (PHP_SAPI !== \'cli\') { http_response_code(404); exit; }`, or deny the folder in .htaccess (`Require all denied`).', effort: 'S' },
      restructure: { text: 'Move them out of the web root (cron/ at the repository root, next to src/) and update the crontab paths.', effort: 'M', warranted: served.state },
      checks: [],
      // A guessed web root already says the server config wasn't read.
      unchecked: served.state === 'confirmed' ? ['the server’s own rules (vhost, nginx), which may already block these paths'] : [],
    });
  }),
  named('slimExposed', 'slim', function slimExposed(s: Summary): RuleItem | null {
    const high = (step(s, 'slim')?.detail || []).filter((x: Summary) => x.severity === 'high');
    if (!high.length) return null;
    const n = (kind: string) => high.filter((x: Summary) => x.kind === kind).length;
    const [noAuth, errors, cors] = [n('app_without_auth'), n('error_details_shown'), n('cors_origin_reflected')];
    const parts = [noAuth && `${num(noAuth)} app${noAuth === 1 ? '' : 's'} with no login check`,
      errors && `error details shown in ${num(errors)} place${errors === 1 ? '' : 's'}`,
      cors && `${num(cors)} CORS header${cors === 1 ? '' : 's'} copying the request's origin`].filter(Boolean);
    const LABEL: Record<string, string> = { app_without_auth: 'no login check', error_details_shown: 'shows error details', cors_origin_reflected: 'CORS origin from the request' };
    // Up to three of each kind, so every kind gets a location.
    const where = Object.keys(LABEL).flatMap((k) => high.filter((x: Summary) => x.kind === k).slice(0, 3));
    const fixes = [noAuth && 'For each app with no login check, confirm the server requires a login for its path; if not, add the same SAML check its siblings run in the bootstrap, or an auth middleware on the app.',
      errors && 'Set displayErrorDetails from an environment variable and keep it false in production (addErrorMiddleware(false, true, true)).',
      cors && 'In ResponseEmitter, send Access-Control-Allow-Origin only when the request\'s Origin is on a fixed allow-list, or drop the CORS headers if the API is same-origin.'].filter(Boolean);
    return {
      prio: 1, area: 'Security', weight: 80 + high.length,
      title: `Slim: ${parts.join(', ')}`,
      why: 'Each one hands data or internals to people who shouldn\'t have them: unauthenticated API calls, stack traces with paths and queries, or signed-in requests from other websites.',
      where: where.map((x: Summary) => ({ path: x.file, line: x.line ?? undefined, label: LABEL[x.kind] })),
      fix: fixes.join(' '),
      effort: 'S',
    };
  }),
  named('wpEntryPoints', null, function wpEntryPoints(s: Summary): RuleItem | null {
    const all = (step(s, 'wpauth')?.detail || []).filter((x: Summary) => x.severity === 'high');
    if (!all.length) return null;
    // A read-only route or handler that answers anyone is WordPress's way to serve public data.
    const high = all.filter((x: Summary) => x.claim?.state !== 'weakened');
    const readOnly = all.length - high.length;
    const n = (kind: string) => high.filter((x: Summary) => x.kind === kind).length;
    const [open, noCb, ajax] = [n('rest_route_public'), n('rest_route_no_permission_callback'), n('ajax_nopriv_unchecked')];
    const parts = [open && `${num(open)} REST route${open === 1 ? '' : 's'} open to anyone`,
      noCb && `${num(noCb)} REST route${noCb === 1 ? '' : 's'} with no permission_callback`,
      ajax && `${num(ajax)} AJAX action${ajax === 1 ? '' : 's'} anyone can call`].filter(Boolean);
    const LABEL: Record<string, string> = { rest_route_public: 'permission_callback is __return_true', rest_route_no_permission_callback: 'no permission_callback', ajax_nopriv_unchecked: 'nopriv, no check' };
    // Up to three of each kind, so every kind gets a location.
    const where = Object.keys(LABEL).flatMap((k) => high.filter((x: Summary) => x.kind === k).slice(0, 3));
    const fixes = [(open || noCb) && 'Give each REST route a permission_callback that returns current_user_can(...) for the capability the route needs; keep __return_true only where the data is genuinely public.',
      ajax && 'In each wp_ajax_nopriv_ handler, call check_ajax_referer() with the nonce the page prints, and add a current_user_can() check if the action is not meant for visitors — or drop the nopriv registration if it never was.'].filter(Boolean);
    const changes = overall(high.map((x: Summary) => x.claim), 'whether each handler writes anything (a report made before writes were read)');
    return calibrate(s, {
      prio: 1, area: 'Security', weight: 82 + high.length,
      title: parts.length ? `WordPress: ${parts.join(', ')}` : 'WordPress: open entry points',
      claims: high.length ? [{
        kind: 'security', ...changes,
        text: 'These are URLs on the live site that answer without checking who is asking, so anyone who finds the action name or route can read or change whatever the handler touches.'
          + (readOnly ? ` ${num(readOnly)} more answer anyone but only read (GET, no writes found one helper deep), so they are left out.` : ''),
      }] : [{ kind: 'security', state: 'weakened', text: '', note: 'every open entry point only reads' }],
      where: where.map((x: Summary) => ({ path: x.file, line: x.line ?? undefined, label: withReason(LABEL[x.kind], x.reason) })),
      guard: { text: fixes.join(' '), effort: 'S' },
      checks: [],
      unchecked: [readOnly > 0 && 'whether the data the read-only entry points return is meant to be public',
        'protection added by another plugin or the web server'].filter(Boolean) as string[],
    });
  }),
  named('copiedLibs', 'vendored_libs', function copiedLibs(s: Summary): RuleItem | null {
    const libs = (step(s, 'vendored_libs')?.libraries || []).filter((l: Summary) => (l.advisories || []).length);
    if (!libs.length) return null;
    return {
      prio: 1, area: 'Security', weight: 90 + libs.length,
      title: `${libs.length} copied-in librar${libs.length === 1 ? 'y has' : 'ies have'} known vulnerabilities`,
      why: 'A library pasted into the repository never gets security updates, and no audit tool warns about it.',
      where: libs.map((l: Summary) => ({ path: l.file, label: `${l.library} ${l.version}: ${l.advisories[0]}${l.advisories.length > 1 ? ` (+${l.advisories.length - 1} more)` : ''}` })),
      fix: [...new Set(libs.map((l: Summary) => LIB_FIX[Object.keys(LIB_FIX).find((k) => l.library.includes(k))!] || LIB_FIX.default))].join(' '),
      effort: 'M',
    };
  }),
  named('npmProd', 'dependencies', function npmProd(s: Summary): RuleItem | null {
    const d = step(s, 'dependencies');
    const n = d?.npm_audit_prod;
    const count = n && n.status === undefined ? (n.critical || 0) + (n.high || 0) : 0;
    if (!count) return null;
    const where = Object.entries(d!.by_component || {})
      .map(([dir, c]: [string, any]) => ({ dir, n: (c.npm_audit_prod?.critical || 0) + (c.npm_audit_prod?.high || 0) }))
      .filter((x: Summary) => x.n).map((x: Summary) => ({ path: `${x.dir}/package.json`.replace(/^\.\//, ''), label: `${x.n} critical/high` }));
    return {
      prio: n.critical ? 1 : 2, area: 'Security', weight: 80 + count,
      title: `${num(count)} critical or high npm advisor${count === 1 ? 'y' : 'ies'} in shipped packages`,
      why: 'These packages end up in the browser or on the server, so their known vulnerabilities are live.',
      where, fix: 'In each folder run `npm audit --omit=dev`, then `npm audit fix` (with a pnpm-lock.yaml: `pnpm audit --prod`, then `pnpm audit --fix`). Upgrade what it can’t fix by hand, starting with critical ones.',
      effort: 'S',
    };
  }),
  named('composerAudit', 'dependencies', function composerAudit(s: Summary): RuleItem | null {
    // Production packages when the audit has them; older reports only count all (incl. dev).
    const d = step(s, 'dependencies');
    const hasProd = d?.composer_audit_prod && d.composer_audit_prod.status === undefined;
    const key = hasProd ? 'composer_audit_prod' : 'composer_audit';
    const c = d?.[key];
    const critHigh = (x: Summary) => (x?.by_severity?.critical || 0) + (x?.by_severity?.high || 0);
    const bad = critHigh(c);
    if (!bad) return null;
    const dirs = Object.entries(d!.by_component || {}).map(([dir, v]: [string, any]) => ({ dir, n: critHigh(v[key]) })).filter((x: Summary) => x.n);
    return {
      prio: c.by_severity.critical ? 1 : 2, area: 'Security', weight: 75 + bad,
      title: `${num(bad)} critical or high Composer advisor${bad === 1 ? 'y' : 'ies'}${hasProd ? '' : ' (incl. dev)'}`,
      why: 'Known vulnerabilities in PHP packages the code loads.',
      where: dirs.length
        ? dirs.map((x: Summary) => ({ path: `${x.dir}/composer.json`.replace(/^\.\//, ''), label: `${x.n} critical/high` }))
        : (c.packages || []).slice(0, 6).map((p: Summary) => ({ path: p, label: 'composer package', notFile: true })),
      fix: 'Run `composer audit`, then `composer update <package> --with-dependencies` for each. Check the changelog for majors.',
      effort: 'S',
    };
  }),
  named('envFiles', 'practices', function envFiles(s: Summary): RuleItem | null {
    const k = (step(s, 'practices')?.checks || []).find((c: Summary) => c.id === 'env_ignored');
    if (!k || k.ok !== false) return null;
    const committed = k.evidence.startsWith('committed');
    return {
      prio: committed ? 1 : 2, area: 'Security', weight: committed ? 95 : 40,
      title: committed ? '.env file committed to the repository' : '.env files are not ignored',
      why: committed ? 'Whatever it holds is now in git history for everyone with access.' : 'The project reads .env files, so a real one is one `git add .` away from being committed.',
      where: [{ path: '.gitignore', label: k.evidence }],
      fix: committed ? 'Rotate every value in it, `git rm --cached` the file, and add `.env` to .gitignore.' : 'Add `.env` (and `.env.local`) to .gitignore.',
      effort: 'S',
    };
  }),
  named('likelyBugs', null, function likelyBugs(s: Summary, act: Activity): RuleItem | null {
    const leads = (BUGRISK?.leads || []).filter((l: Summary) => l.target === s.target && ['high', 'medium'].includes(l.confidence)
      && !['not_a_bug', 'fixed'].includes(l.triage));
    if (!leads.length) return null;
    const order: Record<string, number> = { high: 0, medium: 1 };
    leads.sort((a: Summary, b: Summary) => order[a.confidence] - order[b.confidence] || (isActive(act, b.path) - isActive(act, a.path)));
    const high = leads.filter((l: Summary) => l.confidence === 'high').length;
    return {
      prio: 2, area: 'Correctness', weight: 70 + high * 2 + leads.length,
      title: `${leads.length} likely bug${leads.length === 1 ? '' : 's'} to check${high ? ` (${high} high confidence)` : ''}`,
      why: 'Code in production that static analysis, missed fixes or broken conventions say is probably wrong today.' + precisionNote(),
      where: leads.slice(0, 4).map((l: Summary) => ({ path: l.path, line: l.line, label: l.title })),
      fix: 'Open each lead in Bugs, check it, and record bug / not_a_bug / fixed in data/bugrisk-triage.json so the list shrinks.',
      effort: leads.length > 10 ? 'M' : 'S', link: { href: `#/bugs?repo=${encodeURIComponent(s.target)}&source=likely`, text: 'Open these in Bugs' },
    };
  }),
  named('ungatedDeploy', 'practices', function ungatedDeploy(s: Summary): RuleItem | null {
    const p = step(s, 'practices');
    if (!p || p.ci?.production_deploy_gated !== false) return null;
    return {
      prio: 2, area: 'Delivery', weight: 65,
      title: `Production (${p.ci.production_branch}) deploys with no checks`,
      why: 'Whatever reaches the branch goes live, including code that doesn’t parse.',
      where: [{ path: (p.ci.systems[0] || {}).file || 'bitbucket-pipelines.yml', label: p.ci.production_deploy }],
      fix: 'Add a step before the deploy that runs `composer install` and phpcs + phpstan with your shared PHPCS and PHPStan ruleset, for example as a `composer check` script. Start errors-only so existing code passes, then tighten.',
      effort: 'M',
    };
  }),
  named('semgrep', 'semgrep', function semgrep(s: Summary, act: Activity): RuleItem | null {
    const r = step(s, 'semgrep');
    const errs = (r?.findings_detail || []).filter((f: Summary) => f.severity === 'ERROR');
    if (!errs.length) return null;
    errs.sort((a: Summary, b: Summary) => isActive(act, b.file) - isActive(act, a.file));
    const rules = [...new Set(errs.map((f: Summary) => f.rule))];
    const traced = errs.filter((f: Summary) => f.taint).length;
    const notPhp = errs.some((f: Summary) => !f.file.endsWith('.php'));
    return calibrate(s, {
      prio: 2, area: 'Security', weight: 60 + errs.length,
      title: `${errs.length} high-severity Semgrep finding${errs.length === 1 ? '' : 's'}`,
      claims: [{
        kind: 'security', text: `Risky patterns such as ${rules.slice(0, 3).join(', ')}.`,
        ...(traced ? { state: 'confirmed' as const, note: `${traced} traced from request data to the line` }
          : { state: 'unchecked' as const, note: 'whether request data reaches these lines (pattern matches, not traced)' }),
      }],
      where: errs.slice(0, 4).map((f: Summary) => ({ path: f.file, line: f.line, label: f.taint ? `${f.rule} (traced)` : f.rule })),
      guard: { text: 'Fix each at the line shown. The rule name says what is unsafe (curl-ssl-verifypeer-off: turn TLS verification back on; tainted-sql: use $wpdb->prepare).', effort: errs.length > 8 ? 'M' : 'S' },
      checks: ['semgrep'],
      unchecked: notPhp ? ['nosemgrep reasons in JavaScript files (only PHP is read for them)'] : [],
    });
  }),
  named('phpcsSecurity', 'phpcs', function phpcsSecurity(s: Summary): RuleItem | null {
    const r = step(s, 'phpcs');
    const total = r?.by_category?.security?.errors || 0;
    if (total < 5) return null;
    // Output through the project's own escaping functions is escaped; the shared ruleset doesn't know them.
    const known = r!.security_via_project_escapers != null;
    const via: number = r!.security_via_project_escapers || 0;
    const n = total - via;
    const escapers: string[] = r!.project_escapers || [];
    const sniffs = (r!.top_sniffs || []).filter((x: Summary) => /Security|Escape|Nonce|Sanitiz|Validat|PreparedSQL|DirectDatabase/i.test(x.sniff));
    return calibrate(s, {
      prio: n > 20 ? 2 : 3, area: 'Security', weight: 50 + Math.min(n, 40),
      title: `${num(n)} escaping, sanitising or nonce errors (PHPCS)`,
      claims: [{
        kind: 'security', text: 'Unescaped output and unchecked input are how cross-site scripting and CSRF get in.'
          + (via ? ` ${num(via)} more go through the project’s own escaping functions (${escapers.slice(0, 3).join(', ')}) and are left out.` : ''),
        ...(!known ? { state: 'unchecked' as const, note: 'whether the output goes through the project’s own escaping functions (a report made before they were read)' }
          : n < 5 ? { state: 'weakened' as const, note: `${num(via)} of ${num(total)} go through the project’s own escaping functions` }
            : { state: 'confirmed' as const }),
      }],
      where: sniffs.slice(0, 4).map((x: Summary) => ({ path: x.sniff, label: `${num(x.count)}×`, notFile: true })),
      guard: { text: 'Escape on output (esc_html, esc_attr, wp_kses_post), sanitise on input, and check a nonce on every form or AJAX handler. Run `vendor/bin/phpcs --sniffs=WordPress.Security.EscapeOutput` to list them by file.', effort: n > 50 ? 'L' : 'M' },
      checks: ['WordPress.Security'],
      unchecked: ['whether the flagged values can hold user input'],
    });
  }),
  named('complexHotspots', 'complexity', function complexHotspots(s: Summary, act: Activity): RuleItem | null {
    const worst = (step(s, 'complexity')?.worst || []).filter((f: Summary) => f.ccn > 15);
    if (!worst.length) return null;
    const hot = worst.filter((f: Summary) => isActive(act, f.file));
    const list = (hot.length ? hot : worst.filter((f: Summary) => f.ccn > 20)).slice(0, 4);
    if (!list.length) return null;
    return {
      prio: hot.length ? 2 : 3, area: 'Maintainability', weight: hot.length ? 55 + hot.length : 30 + list.length,
      title: hot.length ? `${hot.length} very complex function${hot.length === 1 ? '' : 's'} in files that change often` : 'Very complex functions',
      why: hot.length ? 'Complex code that keeps being edited is where regressions come from: each change has dozens of paths to get wrong.'
        : 'Each of these has more than 20 paths through it. They change rarely, so leave them until you need to touch them.',
      where: list.map((f: Summary) => ({ path: f.file, line: f.line, label: `${f.function}(): complexity ${f.ccn}, ${f.nloc} lines` })),
      fix: 'Before the next change, pin the current behaviour with a few tests. Then pull each branch of the big conditional into a named function, one decision per function.',
      effort: 'L',
    };
  }),
  named('phpstan', 'phpstan', function phpstan(s: Summary, act: Activity): RuleItem | null {
    const r = step(s, 'phpstan');
    const l = r?.by_level?.['6'];
    const per = l ? (l.per_kloc_excl_unresolved ?? l.per_kloc) : null;
    const total0 = l ? (l.errors_excl_unresolved ?? l.errors) : 0;
    if (per == null || per < 30 || total0 < 30) return null;
    const d = r!.baseline_level_detail || {};
    const top = (d.top_identifiers || [])[0];
    const types = (d.top_identifiers || []).filter((x: Summary) => /^missingType/.test(x.identifier)).reduce((a: Summary, x: Summary) => a + x.count, 0);
    const total = l.errors_excl_unresolved ?? l.errors;
    const files = (d.top_files || []).slice().sort((a: Summary, b: Summary) => isActive(act, b.file) - isActive(act, a.file) || b.errors - a.errors);
    return {
      prio: 3, area: 'Correctness', weight: 35 + Math.min(per / 10, 15),
      title: `${num(total)} PHPStan errors (${num(per, 0)} per 1,000 lines)`,
      why: 'Real type bugs hide among the noise; nobody reads a list this long.',
      where: files.slice(0, 3).map((f: Summary) => ({ path: f.file, label: `${num(f.errors)} errors` })),
      fix: types > total / 2
        ? `Most are missing type declarations (${num(types)} missingType.*). They’re mechanical: add parameter, return and array-shape types file by file, starting with the busiest file above, and the real errors will stand out.`
        : `Start with the most common, ${top ? `${top.identifier} (${num(top.count)})` : 'the top identifier'}, in the files above.`,
      effort: 'L',
    };
  }),
  named('duplication', 'duplication', function duplication(s: Summary): RuleItem | null {
    const blocks = (step(s, 'duplication')?.largest || []).filter((b: Summary) => b.copies >= 3 || b.lines >= 40);
    if (!blocks.length) return null;
    const diverged = (BUGRISK?.leads || []).filter((l: Summary) => l.target === s.target && l.kind === 'clone-divergence' && l.triage !== 'not_a_bug').length;
    return {
      prio: 3, area: 'Maintainability', weight: 30 + blocks.length + diverged * 3,
      title: `Copy-pasted blocks${diverged ? `; ${diverged} cop${diverged === 1 ? 'y' : 'ies'} may have missed a fix` : ''}`,
      why: 'A fix made in one copy has to be found and repeated in every other, and usually one is missed.',
      where: blocks.slice(0, 3).map((b: Summary) => ({ path: b.locations[0].file, line: b.locations[0].start, label: `${b.lines} lines × ${b.copies} copies` })),
      fix: 'Extract each block into one shared function or include, and call it from every copy. Do the block with the most copies first.',
      effort: 'M',
    };
  }),
  named('eslint', 'js_lint', function eslint(s: Summary): RuleItem | null {
    const r = step(s, 'js_lint');
    // Security rules are graded under Security, so they don't count here either.
    const per = eslintCorrectnessPerK(s);
    const n = (r?.findings || 0) - (r?.security_findings || 0);
    if (!r || (per || 0) < 10 || n < 20) return null;
    return {
      prio: 3, area: 'Correctness', weight: 25 + Math.min(per! / 5, 10),
      title: `${num(n)} ESLint findings (${num(per, 0)} per 1,000 lines)`,
      why: 'Unused variables, undefined names and unreachable code: small bugs, cheap to fix.',
      where: (r.top_rules || []).filter((x: Summary) => !x.rule.startsWith('security/')).slice(0, 4).map((x: Summary) => ({ path: x.rule, label: `${num(x.count)}×`, notFile: true })),
      fix: 'Run ESLint with the project’s config and `--fix` for what it can do. Treat no-undef and no-unreachable as bugs, the rest as clean-up.',
      effort: 'M',
    };
  }),
  named('typecheck', 'typecheck', function typecheck(s: Summary, act: Activity): RuleItem | null {
    const r = step(s, 'typecheck');
    if (!r || (r.per_kloc || 0) < 5 || (r.errors || 0) < 10) return null;
    const files = (r.top_files || []).slice().sort((a: Summary, b: Summary) => isActive(act, b.file) - isActive(act, a.file) || b.errors - a.errors);
    const top = (r.top_codes || [])[0];
    return {
      prio: 3, area: 'Correctness', weight: 30 + Math.min(r.per_kloc / 2, 15),
      title: `${num(r.errors)} TypeScript type errors (${num(r.per_kloc, 0)} per 1,000 lines)`,
      why: 'The code doesn’t compile under its own tsconfig, so the types can’t be trusted to catch the next mistake.',
      where: files.slice(0, 3).map((f: Summary) => ({ path: f.file, label: `${num(f.errors)} errors` })),
      fix: `Run \`tsc --noEmit\`, starting with ${top ? `${top.code} (${num(top.count)})` : 'the most common error'} in the files above, then add it to CI so new errors fail the build.`,
      effort: 'M',
    };
  }),
  named('noTests', 'tests', function noTests(s: Summary, act: Activity): RuleItem | null {
    const t = step(s, 'tests');
    const commits = step(s, 'git_health')?.window_stats?.commits || 0;
    const ratio = metric('tests')(s); // undefined when there's no production code to test
    if (!t || ratio == null || ratio >= 0.02 || !commits) return null;
    const hottest = Object.entries(act).sort((a: Summary, b: Summary) => (b[1].changes || 0) - (a[1].changes || 0))[0];
    return {
      prio: 3, area: 'Testing', weight: 28,
      title: 'No automated tests to speak of',
      why: 'Every change is checked by hand, or not at all. Tests on the busiest file pay back fastest.',
      where: hottest ? [{ path: hottest[0], label: 'the file changed most this year' }] : [],
      fix: 'Add PHPUnit (or Jest) and write one test for the file above, covering what it does today. For WordPress, wp-env or the WordPress core test suite gives a ready test setup.',
      effort: 'M',
    };
  }),
  named('noChecks', 'practices', function noChecks(s: Summary): RuleItem | null {
    const p = step(s, 'practices');
    if (!p || p.ci?.production_deploy_gated === false || p.ci?.ci_check_count) return null;
    if (!(step(s, 'git_health')?.window_stats?.commits > 0)) return null;
    return {
      prio: 3, area: 'Delivery', weight: 27,
      title: 'Nothing checks a change automatically',
      why: 'No CI runs lint, static analysis or tests, so problems surface in production or in review.',
      where: [{ path: 'bitbucket-pipelines.yml', label: (p.ci.systems || []).length ? 'present, but runs no checks' : 'not present', notFile: !(p.ci.systems || []).length }],
      fix: 'Add a `pull-requests` pipeline that runs phpcs and phpstan with your shared ruleset (and ESLint if there’s JavaScript).',
      effort: 'M',
    };
  }),
  named('unreleased', 'git_health', function unreleased(s: Summary): RuleItem | null {
    const u = step(s, 'git_health')?.unreleased || {};
    const [branch, v] = Object.entries(u as Record<string, Summary>).sort((a, b) => b[1].commits_not_in_audited_ref - a[1].commits_not_in_audited_ref)[0] || [];
    if (!v || v.commits_not_in_audited_ref < 50) return null;
    return {
      prio: 3, area: 'Delivery', weight: 20,
      title: `${num(v.commits_not_in_audited_ref)} commits waiting on ${branch}`,
      why: 'The longer work waits, the bigger and riskier the eventual release, and the harder to tell what broke.',
      where: [{ path: `origin/${branch}`, label: `last commit ${v.last_commit}`, notFile: true }],
      fix: 'Release what is ready, or delete what was abandoned, so the branches agree again. Then release in smaller batches.',
      effort: 'M',
    };
  }),
  named('knowledge', 'git_health', function knowledge(s: Summary): RuleItem | null {
    const w = step(s, 'git_health')?.window_stats;
    if (!w || w.bus_factor_lines !== 1 || (w.commits || 0) < 20 || Object.keys(w.authors || {}).length < 2) return null;
    return {
      prio: 3, area: 'Team', weight: 15,
      title: 'One person wrote over half of this year’s changes',
      why: 'If they’re away, changes stall or get made without the context.',
      where: [],
      fix: 'Pair on or review the next few changes with someone else, and write the non-obvious parts into the README.',
      effort: 'S',
    };
  }),

  // ---- architecture: the code map (architecture), phpmetrics and the design scan
  named('cycles', 'architecture', function cycles(s: Summary, act: Activity): RuleItem | null {
    const a = step(s, 'architecture');
    if (!a?.cycles) return null;
    const loops = (a.top_issues || []).filter((i: Summary) => i.kind === 'cycle').map((i: Summary) => {
      const group = Number((i.message.match(/group of (\d+)/) || [])[1]) || null;
      const chain = i.message.replace(/^[^:]*:\s*/, '').replace(/\s*\(part of a group.*\)\s*$/, '').split(' → ');
      return { chain, group, level: i.level };
    }).sort((x: Summary, y: Summary) => Number(y.level === 'module') - Number(x.level === 'module') || (y.group || 0) - (x.group || 0));
    const jsIndex = loops.some((l: Summary) => l.chain.some((f: string) => /\/index\.[jt]sx?$/.test(f)));
    const name = (f: Summary) => f.split('/').pop();
    const files: string[] = [...new Set<string>(loops.flatMap((l: Summary) => l.chain))];
    const active = files.filter((f) => isActive(act, f));
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 33 + Math.min(a.cycles, 10) + (a.module_cycles || 0) * 5,
      title: `${num(a.cycles)} circular dependenc${a.cycles === 1 ? 'y' : 'ies'}${a.module_cycles ? ` (${a.module_cycles} between modules)` : ''}`,
      claims: [
        { kind: 'structure', state: 'confirmed', text: 'Files that depend on each other in a loop can’t be understood or tested one at a time (the acyclic-dependencies principle).' },
        { kind: 'cost', text: 'A change in one ripples round the loop.',
          ...(!step(s, 'git_health') ? { state: 'unchecked' as const, note: 'how often the files in these loops change (no history in this report)' }
            : active.length ? { state: 'confirmed' as const, note: `${active.length} file${active.length === 1 ? '' : 's'} in them changed 3+ times this year` }
              : { state: 'weakened' as const, note: 'no file in these loops changed more than twice this year' }) },
      ],
      where: loops.slice(0, 4).map((l: Summary) => ({ path: l.chain[0], label: `${l.chain.slice(1, -1).map(name).join(' → ')} → back${l.group ? `; part of a group of ${l.group}` : ''}` })),
      guard: { text: 'Add a check that fails on a new loop (dependency-cruiser’s no-circular, deptrac, or an architecture test), so the count can only go down.', effort: 'S' },
      restructure: {
        text: (jsIndex ? 'Several loops run through a folder’s index.js: a component importing its own folder’s index is the usual cause, so import the sibling file directly. ' : '')
          + 'In each loop find the dependency that points the wrong way, usually a lower-level file (model, repository, shared component) reaching up into a service, controller or entry file, and cut it: pass the value in, or move the shared piece into a file both can use. Start with the loops whose files change most.',
        effort: 'M', warranted: active.length ? 'confirmed' : 'unchecked',
      },
      checks: [],
    });
  }),
  named('bigClasses', 'phpmetrics', function bigClasses(s: Summary, act: Activity): RuleItem | null {
    const pm = step(s, 'phpmetrics');
    const big = (pm?.lowest_mi || []).filter(isBigClass);
    if (!big.length) return null;
    // Groups of methods that share no field or call: 1 is one job however long.
    const known = big.every((c: Summary) => classGroups(c) != null);
    const split = big.filter((c: Summary) => classJobs(c) == null || classJobs(c)! >= 2);
    const shown = split.length ? split : big;
    const active = shown.some((c: Summary) => c.file && isActive(act, c.file));
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 32 + shown.length,
      title: `${shown.length} class${shown.length === 1 ? '' : 'es'} doing too much`,
      claims: [{
        kind: 'structure', text: 'This much logic in one class means it has several jobs (single responsibility): each change risks the others, and it can’t be tested in parts.'
          + (pm!.efferent_coupling_max >= 15 ? ` Separately, the most coupled class depends on ${pm!.efferent_coupling_max} others.` : ''),
        ...(!known ? { state: 'unchecked' as const, note: 'whether each class’s methods fall into separate groups (cohesion wasn’t recorded in this report)' }
          : split.length ? { state: 'confirmed' as const, note: `${split.length} split into separate groups of methods` }
            : { state: 'weakened' as const, note: 'each one’s methods share their fields, so it is one large job, not several' }),
      }],
      where: shown.slice(0, 4).map((c: Summary) => ({ path: c.class, notFile: true, label: `${num(c.loc)} lines, complexity ${num(c.wmc)}, maintainability ${num(c.mi, 0)}${classGroups(c) != null ? `, ${classGroups(c)} method group${classGroups(c) === 1 ? '' : 's'}` : ''}` })),
      guard: { text: 'Before the next change to one of them, pin its current behaviour with a few tests.', effort: 'S' },
      restructure: { text: 'Group its methods by the data and collaborators they use. Each group becomes its own class and the original delegates to it. Move one group at a time, with a test around it first.', effort: 'L', warranted: split.length && active ? 'confirmed' : 'unchecked' },
      checks: [],
      unchecked: active ? [] : ['whether these classes change often enough for a split to pay back'],
    });
  }),
  named('logicInTemplates', 'design', function logicInTemplates(s: Summary): RuleItem | null {
    const d = step(s, 'design');
    const list = (d?.templates_with_logic_list || []).filter((t: Summary) => t.has.includes('database queries') || t.has.includes('HTTP calls'));
    if (!d?.wordpress || !list.length) return null;
    const known = list.every((t: Summary) => t.cached != null);
    const cached = list.filter((t: Summary) => t.cached).length;
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 34 + list.length,
      title: `${list.length} template${list.length === 1 ? ' runs its' : 's run their'} own queries or outside calls`,
      claims: [
        { kind: 'structure', state: 'confirmed', text: 'Templates should only display data. A query or API call inside one can’t be reused or tested, and gets copied into the next template.' },
        { kind: 'cost', text: 'Nor can it be cached.',
          ...(!known ? { state: 'unchecked' as const, note: 'whether the templates cache what they fetch (a report made before it was checked)' }
            : cached === list.length ? { state: 'weakened' as const, note: 'each one already keeps its result in a transient or the object cache' }
              : { state: 'confirmed' as const }) },
      ],
      where: list.slice(0, 4).map((t: Summary) => ({ path: t.file, label: t.has.join(', ') + (t.cached ? ' (cached)' : '') })),
      guard: { text: 'Add a check that fails when `$wpdb` or `wp_remote_*` appears in a template file, so no new template starts doing it.', effort: 'S' },
      restructure: { text: 'Move each query into a function in the theme’s includes/ (or a small class) that returns the data, and call that from the template. Build the query with WP_Query or $wpdb->prepare() there, never by string concatenation.', effort: 'M', warranted: 'confirmed' },
      checks: ['WordPress.DB'],
      unchecked: ['whether the same query is copied into other templates'],
    });
  }),
  named('scatteredData', 'design', function scatteredData(s: Summary): RuleItem | null {
    const d = step(s, 'design');
    if (!d) return null;
    // Queries only matter where they sit beside request handling; runs before that was measured count every query file.
    const placed = d.db_beside_requests != null;
    const mixedFiles: number = placed ? d.db_beside_requests : d.db_files;
    const spread = placed ? mixedFiles >= 3 : d.db_files >= 8 && d.db_files_pct >= 5;
    const input = d.input_files >= 10 && d.input_files_pct >= 8;
    if (!spread && !input) return null;
    // Unprepared SQL that PHPCS or Semgrep reported; switched-off sniffs are shown by calibration instead.
    const unprepared = (step(s, 'phpcs')?.top_sniffs || []).filter((x: Summary) => /PreparedSQL/.test(x.sniff))
      .reduce((n: number, x: Summary) => n + (x.count || 0), 0)
      + (step(s, 'semgrep')?.findings_detail || []).filter((f: Summary) => /sql/i.test(f.rule)).length;
    const top: Summary[] = placed ? d.db_beside_requests_top || [] : d.db_top || [];
    const bits = [];
    if (spread) bits.push(placed ? `database queries beside request handling in ${mixedFiles} files` : `database queries in ${d.db_files} files`);
    if (input) bits.push(`raw request input read in ${d.input_files} files`);
    const claims: Claim[] = [];
    if (spread) {
      claims.push(placed
        ? { kind: 'structure', state: 'confirmed', text: `${mixedFiles} files both query the database and handle a request (raw input, a REST route or a template), so a table change or an input check has no single place to go.` }
        : { kind: 'structure', state: 'unchecked', text: 'With data access spread across files, there’s no single place to change a table.', note: 'where the queries sit relative to request handling (a run made before that was measured)' });
      claims.push(unprepared > 0
        ? { kind: 'security', state: 'confirmed', text: `PHPCS or Semgrep flag ${unprepared} unprepared ${unprepared === 1 ? 'query' : 'queries'}: check each for SQL injection.` }
        : { kind: 'security', state: 'weakened', text: '', note: 'every query passes the prepared-SQL checks or switches them off with a stated reason' });
    }
    if (input) claims.push({ kind: 'structure', state: 'confirmed', text: 'Raw request input is read in many places, so validation is repeated or missed.' });
    const move = spread && placed && mixedFiles > 0;
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 30,
      title: bits.join('; ').replace(/^./, (c) => c.toUpperCase()),
      claims,
      where: [
        ...(spread ? top.slice(0, 2).map((f: Summary) => ({ path: f.file, label: `${f.count} queries` })) : []),
        ...(input ? (d.input_top || []).slice(0, 2).map((f: Summary) => ({ path: f.file, label: `${f.count} input reads` })) : []),
      ],
      guard: { text: 'Add one architecture test that fails when `$wpdb` or a superglobal appears outside the data layer (or, for input, the route handler).', effort: 'S' },
      restructure: { text: `Move the queries out of the ${mixedFiles} files that mix them with request handling, into a function or class the handler calls.`, effort: mixedFiles > 5 ? 'L' : 'M', warranted: move ? 'confirmed' : 'unchecked' },
      checks: spread && !unprepared ? ['WordPress.DB.PreparedSQL'] : [],
      unchecked: ['whether request input reaches these queries unvalidated (no data-flow analysis)'],
    });
  }),
  named('bloatedBootstrap', 'design', function bloatedBootstrap(s: Summary, act: Activity): RuleItem | null {
    const d = step(s, 'design');
    if (!d) return null;
    const boot = d.bootstrap_bloat || [];
    const bootFiles = new Set(boot.map((b: Summary) => b.file));
    const big = (d.big_files_list || []).filter((b: Summary) => !bootFiles.has(b.file));
    if (!boot.length && !big.length) return null;
    const files: string[] = [...boot, ...big].map((b: Summary) => b.file);
    const active = files.filter((f) => isActive(act, f));
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 24 + boot.length * 2 + big.length,
      title: boot.length ? `${boot.map((b: Summary) => b.file.split('/').pop()).filter((v: Summary, i: Summary, a: Summary) => a.indexOf(v) === i).join(', ')} doing too much` : `${big.length} file${big.length === 1 ? '' : 's'} over 1,000 lines`,
      claims: [
        { kind: 'structure', state: 'confirmed', text: 'Everything lands in one file, so nothing can be found without searching.' },
        { kind: 'cost', text: 'Unrelated changes collide in it.',
          ...(!step(s, 'git_health') ? { state: 'unchecked' as const, note: 'how often these files change (no history in this report)' }
            : active.length ? { state: 'confirmed' as const, note: `${active.length} changed 3+ times this year` }
              : { state: 'weakened' as const, note: 'none changed more than twice this year' }) },
      ],
      where: [...boot.map((b: Summary) => ({ path: b.file, label: `${num(b.lines)} lines, ${b.functions} functions${b.requires ? `, ${b.requires} includes` : ''}` })), ...big.map((b: Summary) => ({ path: b.file, label: `${num(b.lines)} lines` }))].slice(0, 4),
      guard: { text: 'Stop it growing: put new code in an included file, and add a CI check that fails when the file passes its current size.', effort: 'S' },
      restructure: {
        text: boot.length
          ? 'Split it by concern into includes/ (setup, enqueue, shortcodes, ACF, admin …) and require them. Move anything that isn’t presentation, such as custom post types and integrations, into a plugin so it survives a theme change.'
          : 'Split each file by concern into smaller files with one job each.',
        effort: 'M', warranted: active.length ? 'confirmed' : 'unchecked',
      },
      checks: [],
    });
  }),
  named('unmatchedRoutes', 'architecture', function unmatchedRoutes(s: Summary): RuleItem | null {
    const a = step(s, 'architecture');
    const missing = (a?.top_issues || []).filter((i: Summary) => i.kind === 'unmatched-endpoint' && /is called but/.test(i.message));
    if (!missing.length) return null;
    return {
      prio: 3, area: 'Architecture', weight: 31,
      title: `${missing.length} REST call${missing.length === 1 ? '' : 's'} to a route this code doesn’t register`,
      why: 'Either the route lives in another plugin (a hidden dependency worth writing down) or the call fails in production.',
      where: missing.slice(0, 4).map((i: Summary) => ({ path: i.message.replace(/ is called but.*$/, ''), label: 'called, no matching register_rest_route()', notFile: true })),
      fix: 'For each route, find where it’s registered. If it’s another plugin, note the dependency in the README; if nowhere, fix or remove the call.',
      effort: 'S',
    };
  }),
  named('deadCode', 'architecture', function deadCode(s: Summary): RuleItem | null {
    const a = step(s, 'architecture');
    if (!a || (a.dead_code || 0) < 20) return null;
    const untuned = /no config\/architecture/.test(a.config_source || '');
    return {
      prio: 3, area: 'Architecture', weight: 14 + Math.min(a.dead_code / 20, 10),
      title: `${num(a.dead_code)} functions, methods or classes nothing references`,
      why: 'Unused code still has to be read, kept compatible and security-patched.'
        + (untuned ? ' The code map isn’t tuned for this repository (no config/architecture file), so entry points it doesn’t know about can look unused: check before deleting.' : ''),
      where: (a.top_issues || []).filter((i: Summary) => i.kind === 'dead-code').slice(0, 4)
        .map((i: Summary) => ({ path: i.message.replace(/ is never referenced$/, ''), label: 'never referenced', notFile: true })),
      fix: 'Check each isn’t called by name (a hook or REST callback string, a template, a cron job, another repository), then delete it. Commit deletions separately so they’re easy to revert.',
      effort: 'M',
    };
  }),
  named('hooksInConstructors', 'design', function hooksInConstructors(s: Summary): RuleItem | null {
    const d = step(s, 'design');
    if (!d || d.constructors_with_hooks < 5) return null;
    const tests = step(s, 'tests');
    const hasTests = (tests?.test_files || 0) > 0;
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 12,
      title: `${d.constructors_with_hooks} classes register hooks in their constructor`,
      claims: [{
        kind: 'structure', text: 'Creating the object changes how WordPress behaves, so it can’t be built in a test, or twice, without side effects (dependency inversion).',
        ...(hasTests ? { state: 'confirmed' as const, note: 'the project has tests these classes stand in the way of' }
          : { state: 'unchecked' as const, note: 'whether it gets in the way of testing (the project has no tests yet)' }),
      }],
      where: d.constructors_with_hooks_list.slice(0, 4).map((c: Summary) => ({ path: c.file, label: `${c.class}: ${c.hooks} hooks` })),
      guard: { text: 'Add a check that fails when a new constructor calls add_action or add_filter.', effort: 'S' },
      restructure: { text: 'Move the add_action/add_filter calls into a register() method that the plugin’s bootstrap calls once; the constructor only stores what the class needs.', effort: 'M', warranted: hasTests ? 'confirmed' : 'unchecked' },
      checks: [],
    });
  }),
  named('customGlobals', 'design', function customGlobals(s: Summary): RuleItem | null {
    const d = step(s, 'design');
    if (!d || d.custom_global_files < 4) return null;
    const globals: Summary[] | undefined = d.custom_globals;
    const shared = (globals || []).filter((g) => g.writers > 1);
    return calibrate(s, {
      prio: 3, area: 'Architecture', weight: 10,
      title: `Shared state through global variables in ${d.custom_global_files} files`,
      claims: [{
        kind: 'structure', text: 'Any file can change a global, so a bug in one place shows up somewhere else.',
        ...(!globals ? { state: 'unchecked' as const, note: 'which files write each global (a report made before it was recorded)' }
          : shared.length ? { state: 'confirmed' as const, note: `${shared.length} written in more than one file` }
            : { state: 'weakened' as const, note: 'each one is written in a single file and only read elsewhere' }),
      }],
      where: shared.length
        ? shared.slice(0, 3).map((g) => ({ path: `$${g.name}`, notFile: true, label: `written in ${g.writers} files, read in ${g.readers}` }))
        : d.custom_global_top.slice(0, 3).map((f: Summary) => ({ path: f.file, label: `${f.count} custom global${f.count === 1 ? '' : 's'}` })),
      guard: { text: 'Add a check that fails on a new `global $…` outside the files that use one today.', effort: 'S' },
      restructure: { text: 'Pass the value as a parameter, or keep it in one small class with a getter, so there’s one place that writes it.', effort: 'S', warranted: shared.length ? 'confirmed' : 'unchecked' },
      checks: [],
    });
  }),

  // The axe crawl of the live site (a11y step), when it has run.
  named('accessibility', 'a11y', function accessibility(s: Summary): RuleItem | null {
    const a = step(s, 'a11y');
    if (!a || !(a.critical_serious > 0 || a.keyboard_traps > 0)) return null;
    const IMPACT: Record<string, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };
    const rules = (a.rules || []).filter((r: Summary) => r.impact === 'critical' || r.impact === 'serious')
      .sort((x: Summary, y: Summary) => IMPACT[x.impact] - IMPACT[y.impact] || y.pages - x.pages || y.issues - x.issues);
    const example = (rule: Summary) => (a.top_issues || []).find((t: Summary) => t.rule === rule);
    const critical = rules.some((r: Summary) => r.impact === 'critical');
    const bits = [`${num(a.critical_serious)} critical or serious issue${a.critical_serious === 1 ? '' : 's'}`];
    if (a.keyboard_traps) bits.push(`${num(a.keyboard_traps)} keyboard trap${a.keyboard_traps === 1 ? '' : 's'}`);
    const sitewide = rules.filter((r: Summary) => a.pages_scanned && r.pages >= a.pages_scanned * 0.8);
    return {
      prio: critical || a.keyboard_traps ? 2 : 3, area: 'Accessibility', weight: 45 + Math.min(a.critical_serious, 30),
      title: `${a.source === 'local' ? 'Local build' : 'Live site'}: ${bits.join(', ')} (axe crawl of ${num(a.pages_scanned)} pages)`,
      why: (a.keyboard_traps ? 'A keyboard trap stops anyone not using a mouse from leaving part of the page. ' : '')
        + 'Critical and serious issues shut some visitors out entirely, and are the legal exposure.',
      where: rules.slice(0, 4).map((r: Summary) => {
        const ex = example(r.rule);
        return { path: ex?.example_page || r.rule, notFile: true, label: `${r.help} (${r.impact}): ${num(r.issues)} on ${num(r.pages)} page${r.pages === 1 ? '' : 's'}${ex?.selector ? `, e.g. ${ex.selector}` : ''}` };
      }),
      fix: (sitewide.length
        ? `Start with ${sitewide.map((r: Summary) => r.rule).join(', ')}: ${sitewide.length === 1 ? 'it appears' : 'they appear'} on nearly every page, so ${sitewide.length === 1 ? 'it lives' : 'they live'} in the theme’s header, footer or shared templates, and one fix clears every page. `
        : '')
        + (a.keyboard_traps ? 'Fix keyboard traps before anything else. ' : '')
        + (a.pages_with_skip_link_pct === 0 ? 'Add a “Skip to content” link as the first focusable element. ' : '')
        + 'Each rule’s help page says exactly what to change.',
      effort: 'M',
      link: rules[0]?.help_url ? { href: rules[0].help_url, text: `How to fix “${rules[0].rule}”` } : null,
    };
  }),
  named('liveSite', 'web', function liveSite(s: Summary): RuleItem | null {
    const w = step(s, 'web');
    if (!w) return null;
    // With an axe crawl, accessibility has its own item; only performance is left here.
    const local = w.source === 'local';
    const a11y = step(s, 'a11y') ? undefined : w.accessibility, perf = local ? undefined : w.performance;
    if (!(a11y < 90) && !(perf < 50)) return null;
    const bits = [];
    if (a11y < 90) bits.push(`accessibility ${a11y}`);
    if (perf < 50) bits.push(`performance ${perf}`);
    return {
      prio: 3, area: local ? 'Local build' : 'Live site', weight: 22,
      title: `${local ? 'Local build' : 'Live site'} scores ${bits.join(', ')} (Lighthouse)`,
      why: a11y < 90 ? 'Failed accessibility checks shut some visitors out, and are a legal exposure.' : 'Slow pages on phones lose visitors before the content appears.',
      where: (w.pages || []).slice(0, 2).map((p: Summary) => ({ path: p.url, notFile: true, label: `a11y ${p.scores?.accessibility}, perf ${p.scores?.performance}` })),
      fix: `See the ${local ? 'Local build' : 'Live site'} card below for the failed checks and the largest savings; fix the ones that appear on every page first (they live in the theme’s templates).`,
      effort: 'M',
    };
  }),
  named('basics', 'practices', function basics(s: Summary): RuleItem | null {
    const p = step(s, 'practices');
    if (!p) return null;
    const FIX: Record<string, string> = {
      lockfiles: 'commit the lockfile (`composer install` / `npm install` creates it)',
      runtime_pinned: 'add `"php": ">=8.x"` to composer.json `require`, and a `.nvmrc`',
      deps_not_committed: 'add vendor/ and node_modules/ to .gitignore and `git rm -r --cached` them; install in CI',
      readme_setup: 'add a "Local setup" section with the commands to run it',
      standards_config: 'add a phpcs.xml.dist that references your shared PHPCS ruleset',
      local_env: 'add a docker-compose or wp-env setup, or a Makefile with the usual commands',
      git_hooks: 'add a pre-commit hook (Husky or lefthook) that runs phpcs on staged files',
      editorconfig: 'add an .editorconfig (tabs for PHP, as WordPress does)',
      ci_on_change: 'run the CI checks on pull requests too, not only on deploy branches',
    };
    const missing = (p.checks || []).filter((k: Summary) => k.graded && k.ok === false && FIX[k.id]);
    if (!missing.length) return null;
    return {
      prio: 4, area: 'Basics', weight: 10 + missing.length,
      title: `${missing.length} repository basic${missing.length === 1 ? '' : 's'} missing`,
      why: 'Each is a one-off change that makes builds repeatable and onboarding faster.',
      where: missing.map((k: Summary) => ({ path: k.label, label: FIX[k.id], notFile: true })),
      fix: 'Do them in one small pull request; none changes how the code behaves.',
      effort: 'S',
    };
  }),
];

/** A class big enough that the audit suggests splitting it: Fix-first's "classes doing too much" and the class card share this. */
export const isBigClass = (c: Summary) => (c.wmc || 0) >= 50 || (c.loc || 0) >= 500;

/**
 * A class's groups of methods that share no field or call, or null when unknown. The audit recounts them
 * (lcom_source "scan"); a run made before that has only phpmetrics' count, which follows `$this->` uses but not
 * `self::` calls. A missed link can only add groups, so its 1 is sure and its 2+ is not.
 */
export const classGroups = (c: Summary): number | null => {
  if (typeof c.lcom !== 'number') return null;
  return c.lcom_source === 'scan' || c.lcom <= 1 ? c.lcom : null;
};

/**
 * Of a class's method groups, how many look like separate jobs: groups of two or more methods. A lone method that
 * uses nothing else in the class is usually an interface or hook method, not a second job. Without the method
 * lists (a run before the recount), the group count.
 */
export const classJobs = (c: Summary): number | null => {
  const groups = classGroups(c);
  if (groups == null || !Array.isArray(c.lcom_groups)) return groups;
  return Math.max(1, (c.lcom_groups as string[][]).filter((g) => g.length >= 2).length);
};

/** The items for one run, most urgent first. */
export function fixFirstItems(s: Summary): FixItem[] {
  const act = activity(s);
  const out: FixItem[] = [];
  for (const rule of RULES) {
    const it = rule(s, act); // a rule that throws is logged and skipped by named()
    if (it) {
      it.where = (it.where || []).map((w) => ({ ...w, hot: activeNote(act, w.path) }));
      out.push(it);
    }
  }
  return out.sort((a, b) => a.prio - b.prio || b.weight - a.weight);
}
