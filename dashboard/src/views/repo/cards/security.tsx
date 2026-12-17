// Security step cards: secrets, semgrep, what the web root exposes, Slim apps,
// dependency advisories and copied-in libraries. Files that may hold a secret
// (a key, .env, a hard-coded credential) are shown as text, never opened.
import { Fold, H3, Mono, Muted, Note, type Tone, ToneBadge, type Urgency, num, plural } from '@/components/kit';
import { ShowMore } from '@/components/show-more';
import { SimpleTable } from '@/components/simple-table';
import type { Summary } from '@/lib/store';

import { type CardBody, Path, Stat, Stats, isNum, kv } from '../parts';

// Rules about hard-coded credentials: their files aren't opened, so the secret isn't put on screen.
const SECRET_RULE = /secret|credential|password|passwd|token|api[-_.]?key|private[-_.]?key/i;

export const SecretsCard: CardBody = ({ r }) => {
  const detail = ((r.detail || []) as Summary[]).slice().sort((a, b) => Number(b.in_current_tree) - Number(a.in_current_tree));
  return (
    <>
      <Stats>
        <Stat label="Findings in history">{num(r.findings)}</Stat>
        <Stat label="Still in current code">{num(r.in_current_tree)}</Stat>
        <Stat label="Distinct rule + file">{num(r.unique_rule_file_pairs)}</Stat>
      </Stats>
      <H3>By rule</H3>
      <SimpleTable headers={['Rule', 'Findings']} rows={kv(r.by_rule).map(([k, v]) => [<Mono>{k}</Mono>, num(v)])} />
      <H3>Where</H3>
      <SimpleTable
        headers={['Rule', 'File', 'Commit', 'Date', 'In current code']}
        rows={detail.map((d) => [
          <Mono>{d.rule}</Mono>, <Path file={d.file} link={false} />, <Mono>{d.commit}</Mono>, d.date,
          d.in_current_tree ? <ToneBadge tone="bad">yes</ToneBadge> : <ToneBadge tone="good">removed</ToneBadge>,
        ])}
        text={[1]} empty="No secrets found."
      />
    </>
  );
};

export const SemgrepCard: CardBody = ({ r }) => (
  <>
    <Stats>
      <Stat label="Findings">{num(r.findings)}</Stat>
      {kv(r.by_severity).map(([k, v]) => <Stat key={k} label={k}>{num(v)}</Stat>)}
      <Stat label="Per KLOC">{num(r.per_kloc, 2)}</Stat>
      {!!r.scan_errors && <Stat label="Files not parsed">{num(r.scan_errors)}</Stat>}
    </Stats>
    <SimpleTable
      headers={['Rule', 'Severity', 'Location']}
      rows={((r.findings_detail || []) as Summary[]).map((f) => [
        <>
          <Mono>{f.rule}</Mono>
          {(f.owasp || f.cwe) && <div className="text-fine text-muted-foreground">{[f.owasp, f.cwe].filter(Boolean).join(' · ')}</div>}
        </>,
        <ToneBadge tone={f.severity === 'ERROR' ? 'bad' : 'warn'}>{f.severity}</ToneBadge>,
        <Path file={f.file} line={f.line} link={!SECRET_RULE.test(f.rule)} />,
      ])}
      text={[2]} empty="No findings."
    />
  </>
);

// ---- web root and Slim: findings with a severity, a kind and its security concern

const SEVERITY_TONE: Record<string, Tone> = { high: 'bad', medium: 'warn', low: 'info' };

/** A finding's kind with its security concern (lib/concerns.py) underneath. */
function FindingWhat({ label, c }: { label: string; c?: Summary | null }) {
  if (!c) return <>{label}</>;
  const id = /^CWE-(\d+)$/.exec(c.cwe || '')?.[1];
  return (
    <>
      {label}
      <div className="text-fine text-muted-foreground">
        <span title={`OWASP ${c.owasp} ${c.owasp_name}`}>{c.name} · OWASP {c.owasp}</span> ·{' '}
        {id ? <a href={`https://cwe.mitre.org/data/definitions/${id}.html`} target="_blank" rel="noopener" className="text-link underline-offset-4 hover:underline">{c.cwe}</a> : c.cwe || ''}
      </div>
    </>
  );
}

function SeverityTables({ detail, bySeverity, kinds, where, link = () => true, emptyMain = 'Nothing high or medium.' }: {
  /** emptyMain null: no high/medium table at all when there is nothing to list (the card's answer already says so). */
  detail: Summary[]; bySeverity: Summary; kinds: Record<string, string>; where: string; link?: (x: Summary) => boolean; emptyMain?: string | null;
}) {
  const rows = (list: Summary[]) => list.map((x) => [
    <ToneBadge tone={SEVERITY_TONE[x.severity]}>{x.severity}</ToneBadge>,
    <FindingWhat label={kinds[x.kind] || x.kind} c={x.concern} />,
    <Path file={x.file} line={x.line ?? null} link={link(x)} />,
    x.why,
  ]);
  const head = ['Severity', 'What', where, 'Why'];
  const main = detail.filter((x) => x.severity !== 'low');
  const low = detail.filter((x) => x.severity === 'low');
  return (
    <>
      {(main.length > 0 || emptyMain != null) && <SimpleTable headers={head} rows={rows(main)} text={[1, 2, 3]} wrap={[1, 2, 3]} empty={emptyMain ?? undefined} />}
      {low.length > 0 && (
        <Fold label={`${num(bySeverity.low)} low${bySeverity.low > low.length ? ` (first ${num(low.length)} shown)` : ''}`}>
          <SimpleTable headers={head} rows={rows(low)} text={[1, 2, 3]} wrap={[1, 2, 3]} />
        </Fold>
      )}
    </>
  );
}

const WEBROOT_KINDS: Record<string, string> = {
  cli_script: 'Command-line script', sensitive_file: 'Key, log, backup or .env', vendor_dir: 'Committed packages',
  config_file: 'Config file', data_file: 'Data file', runs_on_load: 'Runs code, takes no input',
  no_direct_access_guard: 'No ABSPATH check', template_partial: 'Template partial', manifest: 'Package manifest', example_config: 'Example config',
};

// Only PHP files open in the code viewer, so a committed key, .env or data file is never put on screen.
export const WebrootCard: CardBody = ({ r }) => {
  const sev = r.by_severity || {};
  return (
    <>
      <Stats>
        <Stat label="High">{num(sev.high)}</Stat>
        <Stat label="Medium">{num(sev.medium)}</Stat>
        <Stat label="Low">{num(sev.low)}</Stat>
        <Stat label="Files served">{num(r.files_served)}</Stat>
        <Stat label="PHP run on request" title="PHP files that run code when requested directly, of all PHP files served">{num(r.php_running_on_load)} of {num(r.php_files)}</Stat>
      </Stats>
      <Note><ServedFrom r={r} /></Note>
      <SeverityTables detail={r.detail || []} bySeverity={sev} kinds={WEBROOT_KINDS} where="File" link={(x) => x.file.endsWith('.php')} emptyMain={null} />
    </>
  );
};

/** What the scan treated as served. A WordPress plugin or theme is served whole, so its
 *  top-level files and folders aren't listed as if they were web roots. */
function ServedFrom({ r }: { r: Summary }) {
  const htaccess = r.files_protected_by_htaccess
    ? ` ${num(r.files_protected_by_htaccess)} of them sit behind an .htaccess that denies every request.` : '';
  if (r.wordpress && String(r.found_by || '').startsWith('WordPress')) {
    return <>Treated as served: the whole plugin or theme, since WordPress serves wp-content as is.{htaccess}</>;
  }
  const roots = (r.web_roots || []) as string[];
  return <>Served from {roots.map((x, i) => <span key={x}>{i > 0 && ', '}<Mono>{x}</Mono></span>)} ({r.found_by}).{htaccess}</>;
}

const SLIM_KINDS: Record<string, string> = {
  error_details_shown: 'Error details shown', cors_origin_reflected: 'CORS origin from a variable', app_without_auth: 'App with no login check',
  route_without_auth: 'Route without auth middleware', middleware_after_error: 'Middleware outside the error handler', no_error_middleware: 'No error middleware',
  superglobal_in_handler: 'Superglobal in a handler', exit_in_handler: 'exit/die in a handler', json_entities_decoded: 'html_entity_decode over JSON',
  session_start_in_handler: 'session_start in a handler', json_without_content_type: 'JSON without Content-Type', inline_auth_only: 'Auth checked in the handler',
  fat_route_closure: 'Long route closure', cors_any_origin: 'CORS for any origin',
};

/** What a kind means, for kinds whose findings each carry their own reason (route, method or count).
 *  Kinds whose findings share one reason (lib/slim.py WHY) use that reason. */
const SLIM_KIND_WHY: Record<string, string> = {
  app_without_auth: 'No route has auth middleware, and the bootstrap runs no login code. If the server doesn\'t require a login for the app\'s path, anyone can call it.',
  route_without_auth: 'Routes with no auth middleware in an app whose other routes have it. Medium when the route can change data (POST, PUT, PATCH, DELETE or any method).',
  middleware_after_error: 'Middleware added after the error middleware runs outside it, so exceptions it throws skip the error handler. Add the error middleware last.',
  inline_auth_only: 'The route relies on a check inside its handler, not middleware: easy to leave out of the next route.',
  fat_route_closure: 'Long closures in the routes file: move each to a controller.',
  json_without_content_type: 'JSON written with no Content-Type set where it is written: it goes out as text/html unless something later adds it.',
};

type SlimGroup = { severity: string; kind: string; items: Summary[] };

/** Findings of one severity and kind together, in the report's order (severity, then kind). */
function slimGroups(detail: Summary[]): SlimGroup[] {
  const groups: SlimGroup[] = [];
  for (const x of detail) {
    const last = groups[groups.length - 1];
    if (last && last.severity === x.severity && last.kind === x.kind) last.items.push(x);
    else groups.push({ severity: x.severity, kind: x.kind, items: [x] });
  }
  return groups;
}

/** One row per kind: where it is (each location opens with its own reason) and what it means. */
function SlimFindings({ groups, byKind }: { groups: SlimGroup[]; byKind: Record<string, number> }) {
  const count = (g: SlimGroup) => Math.max(byKind[g.kind] ?? 0, g.items.length);
  const why = (g: SlimGroup) => (g.items.every((x) => x.why === g.items[0].why) ? g.items[0].why : SLIM_KIND_WHY[g.kind] || g.items[0].why);
  return (
    <SimpleTable
      headers={['What', 'Where']}
      rows={groups.map((g) => [
        <div className="space-y-1">
          <div>
            <ToneBadge tone={SEVERITY_TONE[g.severity]} className="mr-1.5">{g.severity}</ToneBadge>
            <FindingWhat label={`${SLIM_KINDS[g.kind] || g.kind}${count(g) > 1 ? ` (${num(count(g))})` : ''}`} c={g.items[0].concern} />
          </div>
          <p className="max-w-[60ch] text-fine">{why(g)}</p>
        </div>,
        <>
          <ShowMore items={g.items} mode={{ kind: 'all', cap: 3 }}>
            {(shown) => shown.map((x, i) => <div key={i} className="[overflow-wrap:anywhere]"><Path file={x.file} line={x.line ?? null} note={x.why} /></div>)}
          </ShowMore>
          {count(g) > g.items.length && <div className="text-fine text-muted-foreground">The report lists {num(g.items.length)} of {num(count(g))}.</div>}
        </>,
      ])}
      text={[1]} wrap={[0, 1]}
    />
  );
}

// Slim 4 apps: which routes a login protects, and Slim-specific findings.
export const SlimCard: CardBody = ({ r }) => {
  const groups = slimGroups((r.detail || []) as Summary[]);
  const main = groups.filter((g) => g.severity !== 'low');
  const low = groups.filter((g) => g.severity === 'low');
  const lowListed = low.reduce((n, g) => n + g.items.length, 0);
  const lowCount = Math.max(r.by_severity?.low ?? 0, lowListed);
  const byKind = (r.by_kind || {}) as Record<string, number>;
  // Apps with the most unprotected routes first: those are the ones to check.
  const apps = ((r.apps || []) as Summary[]).slice()
    .sort((a, b) => (b.routes - b.routes_protected) - (a.routes - a.routes_protected) || String(a.bootstrap).localeCompare(b.bootstrap))
    .map((a) => [
      <div className="[overflow-wrap:anywhere]">
        <Path file={a.bootstrap} line={a.line} />
        <div className="text-fine text-muted-foreground" title="App middleware, in the order added">{((a.middleware || []) as Summary[]).map((m) => m.names.join(', ')).join(' → ') || 'no app middleware'}</div>
      </div>,
      <ToneBadge tone={!a.routes ? 'na' : a.routes_protected === a.routes ? 'good' : a.routes_protected ? 'warn' : 'bad'}>{num(a.routes_protected)} / {num(a.routes)}</ToneBadge>,
      a.auth ? <Mono className="[overflow-wrap:anywhere]">{a.auth}</Mono> : <Muted>none found</Muted>,
    ]);
  const routes = ((r.routes || []) as Summary[]).map((x) => [
    <Mono>{x.methods.join(' ')}</Mono>, <Mono>{x.path}</Mono>, <Path file={x.file} line={x.line} />,
    x.auth ? x.auth : <ToneBadge tone="warn">none</ToneBadge>,
  ]);
  return (
    <>
      {main.length > 0 && <SlimFindings groups={main} byKind={byKind} />}
      {low.length > 0 && (
        <Fold label={`${num(lowCount)} low`}>
          <SlimFindings groups={low} byKind={byKind} />
        </Fold>
      )}
      <H3>Apps, least protected first</H3>
      <SimpleTable headers={['App and its middleware', 'Protected', 'Auth']} rows={apps} text={[2]} wrap={[0]} empty="No bootstrap found." />
      {routes.length > 0 && (
        <Fold label={`${num(routes.length)} routes`}>
          <SimpleTable headers={['Methods', 'Path', 'Defined in', 'Protected by']} rows={routes} text={[1, 2, 3]} />
        </Fold>
      )}
    </>
  );
};

// ---- dependencies --------------------------------------------------------------

// Known-vulnerability counts by severity. Composer's "medium" is npm's "moderate".
type SevCounts = { critical: number; high: number; moderate: number; low: number };
const SEVERITIES = ['critical', 'high', 'moderate', 'low'] as const;
const ZERO: SevCounts = { critical: 0, high: 0, moderate: 0, low: 0 };
const ECOSYSTEMS = [
  { name: 'Composer', all: 'composer_audit', prod: 'composer_audit_prod' },
  { name: 'npm', all: 'npm_audit_all', prod: 'npm_audit_prod' },
] as const;

/** An audit's counts, or null when it didn't run (it has a status instead). */
function sevCounts(a: Summary | null | undefined): SevCounts | null {
  if (!a || a.status) return null;
  const s = a.by_severity || a; // Composer nests them; npm doesn't.
  return { critical: s.critical || 0, high: s.high || 0, moderate: s.moderate || s.medium || 0, low: s.low || 0 };
}
const add = (a: SevCounts, b: SevCounts): SevCounts => ({ critical: a.critical + b.critical, high: a.high + b.high, moderate: a.moderate + b.moderate, low: a.low + b.low });
const minus = (a: SevCounts, b: SevCounts): SevCounts => ({
  critical: Math.max(0, a.critical - b.critical), high: Math.max(0, a.high - b.high),
  moderate: Math.max(0, a.moderate - b.moderate), low: Math.max(0, a.low - b.low),
});
const total = (c: SevCounts) => c.critical + c.high + c.moderate + c.low;
/** "1 critical, 25 high, 53 moderate", or "none". */
const describe = (c: SevCounts) => SEVERITIES.filter((k) => c[k]).map((k) => `${num(c[k])} ${k}`).join(', ') || 'none';

type Scope = { name: string; prod: SevCounts | null; dev: SevCounts | null; all: SevCounts | null; reason?: string };

/** One entry per ecosystem the repository has a lockfile for: production and dev-only counts. */
function scopes(r: Summary): Scope[] {
  return ECOSYSTEMS.flatMap(({ name, all, prod }) => {
    const a = r[all] as Summary | undefined;
    if (!a || (a.status === 'skipped' && /^no /.test(a.reason || ''))) return [];
    const allC = sevCounts(a);
    const prodC = sevCounts(r[prod]);
    return [{
      name, all: allC, prod: prodC, dev: allC && prodC ? minus(allC, prodC) : null,
      reason: a.status ? a.reason || a.status : r[prod]?.status ? r[prod].reason || r[prod].status : undefined,
    }];
  });
}

const ADVISORY_TONE: Record<string, Tone> = { critical: 'bad', high: 'bad', moderate: 'warn', medium: 'warn' };
const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, moderate: 2, medium: 2, low: 1 };
const safeUrl = (u: string | undefined) => (/^https?:\/\//.test(u || '') ? u : null);

// One advisory: its id (linked when the audit gave a URL), title and affected versions.
// Version ranges break after commas and pipes (">=8.0.0,<8.0.1|<7.15.2"), not mid-version.
function Advisory({ a }: { a: Summary }) {
  const range = (a.affected || '').split(/(?<=[,|])/).map((p: string, i: number) => (
    <span key={i}>{i > 0 && <wbr />}<Mono className="whitespace-nowrap">{p}</Mono></span>
  ));
  return (
    <div>
      {safeUrl(a.url)
        ? <a href={a.url} target="_blank" rel="noopener" className="font-mono text-[0.92em] text-link underline-offset-4 hover:underline">{a.id}</a>
        : <Mono>{a.id}</Mono>}{' '}
      {a.title}
      {a.affected && <div className="text-fine text-muted-foreground">Affects {range}</div>}
    </div>
  );
}

// Advisories grouped by package: one row each, with its worst severity. A package
// with several advisories lists them behind a disclosure, so the table stays short.
function PackageTable({ adv, folders }: { adv: Summary[]; folders: boolean }) {
  const groups = new Map<string, Summary[]>();
  for (const a of adv) {
    const key = `${a.ecosystem}\u0000${a.folder}\u0000${a.package}`;
    groups.set(key, [...(groups.get(key) || []), a]);
  }
  const rows = [...groups.values()]
    .map((list) => list.slice().sort((x, y) => (SEVERITY_RANK[y.severity] || 0) - (SEVERITY_RANK[x.severity] || 0)))
    .sort((x, y) => (SEVERITY_RANK[y[0].severity] || 0) - (SEVERITY_RANK[x[0].severity] || 0) || y.length - x.length)
    .map((list) => {
      const a = list[0];
      return [
        <>
          <Mono>{a.package}</Mono>
          <div className="text-fine text-muted-foreground">
            {a.ecosystem}{folders && <> · <Mono>{a.folder}</Mono></>}{a.production == null ? ' · dev not checked' : ''}
          </div>
        </>,
        <ToneBadge tone={ADVISORY_TONE[a.severity] || 'na'}>{a.severity === 'medium' ? 'moderate' : a.severity}</ToneBadge>,
        list.length === 1 ? <Advisory a={a} /> : (
          <details className="group">
            <summary className="cursor-pointer marker:text-muted-foreground">{num(list.length)} advisories</summary>
            <div className="mt-1.5 space-y-2">{list.map((x, i) => <Advisory key={i} a={x} />)}</div>
          </details>
        ),
      ];
    });
  return <SimpleTable headers={['Package', 'Worst', 'Advisories']} rows={rows} text={[2]} wrap={[2]} className="[&_td]:align-top [&_td:nth-child(3)]:w-full" />;
}

const packageCount = (adv: Summary[]) => new Set(adv.map((a) => `${a.ecosystem}\u0000${a.folder}\u0000${a.package}`)).size;

export const DependenciesCard: CardBody = ({ r }) => {
  const sc = scopes(r);
  const adv = (r.advisories || []) as Summary[];
  const folders = new Set(adv.map((a) => a.folder)).size > 1;
  // production is null when the production-only audit failed, so it can't be told apart; those count as production.
  const prodAdv = adv.filter((a) => a.production !== false);
  const devAdv = adv.filter((a) => a.production === false);
  const outdated = r.composer_outdated_direct;
  const major = (outdated?.major_behind || []) as string[];
  const cell = (c: SevCounts | null, s: Scope) => (c ? describe(c) : <span className="italic text-muted-foreground">{s.reason || 'not checked'}</span>);
  return (
    <>
      {sc.length > 0 && (
        <SimpleTable
          headers={['Packages', 'Production', 'Dev only']}
          rows={sc.map((s) => [s.name, cell(s.prod, s), s.dev ? describe(s.dev) : s.all ? `all packages: ${describe(s.all)}` : cell(null, s)])}
          text={[1, 2]}
        />
      )}
      {prodAdv.length > 0 && (
        <>
          <H3>Production packages with advisories</H3>
          <PackageTable adv={prodAdv} folders={folders} />
        </>
      )}
      {devAdv.length > 0 && (
        <Fold label={`${num(packageCount(devAdv))} dev-only ${plural(packageCount(devAdv), 'package')} with advisories`}>
          <PackageTable adv={devAdv} folders={folders} />
        </Fold>
      )}
      {outdated && (
        <>
          <H3>Outdated</H3>
          <p className="text-body">
            {num(outdated.direct_packages_behind)} direct Composer {plural(outdated.direct_packages_behind || 0, 'package')} behind
            {major.length > 0 ? <>, {num(major.length)} by a major version: {major.map((m, i) => <span key={m}>{i > 0 && ', '}<Mono>{m}</Mono></span>)}</> : ''}.
          </p>
        </>
      )}
    </>
  );
};

type LibCopies = { library: string; version: string; advisories: string[]; files: string[] };

/** Copies of the same library and version together, those with the most advisories first. */
function libCopies(libs: Summary[]): LibCopies[] {
  const by = new Map<string, LibCopies>();
  for (const l of libs) {
    const key = `${l.library}\u0000${l.version}`;
    const g: LibCopies = by.get(key) ?? { library: l.library, version: l.version, advisories: l.advisories || [], files: [] };
    g.files.push(l.file);
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => b.advisories.length - a.advisories.length || a.library.localeCompare(b.library) || a.version.localeCompare(b.version));
}

export const VendoredCard: CardBody = ({ r }) => (
  <SimpleTable
    headers={['Library', 'Known advisories']}
    rows={libCopies((r.libraries || []) as Summary[]).map((g) => [
      <div className="[overflow-wrap:anywhere]">
        <span className="font-semibold">{g.library} {g.version}</span>
        {g.files.length > 1 && <Muted> · {num(g.files.length)} copies</Muted>}
        <ShowMore items={g.files} mode={{ kind: 'all', cap: 3 }}>
          {(shown) => shown.map((f) => <div key={f} className="text-fine"><Path file={f} /></div>)}
        </ShowMore>
      </div>,
      g.advisories.length
        ? <span className="inline-flex flex-wrap gap-1">{g.advisories.map((a) => <ToneBadge key={a} tone="bad" className="h-auto whitespace-normal text-left">{a}</ToneBadge>)}</span>
        : <ToneBadge tone="good">none known</ToneBadge>,
    ])}
    text={[1]} wrap={[0, 1]} empty="No copied-in libraries detected."
  />
);

// ---- results: the answer each card leads with --------------------------------

/** The answer: how many copies have known advisories, and which versions. As the Fix-first list
 *  ranks them, a copied-in library with a known vulnerability is a live exposure (now). */
VendoredCard.result = ({ r }) => {
  const libs = r.libraries as Summary[] | undefined;
  if (!Array.isArray(libs)) return null;
  if (!libs.length) return { sentence: 'No copied-in PHPMailer, Braintree PHP SDK or jQuery found', urgency: 'none', allClear: true };
  const bad = libs.filter((l) => (l.advisories || []).length);
  const copies = `${num(libs.length)} copied-in ${plural(libs.length, 'library', 'libraries')}`;
  if (!bad.length) return { sentence: `${copies}, none with known vulnerabilities`, urgency: 'none', allClear: false };
  const names = libCopies(bad).map((g) => `${g.library} ${g.version}`);
  const listed = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${num(names.length - 3)} more` : names.join(', ');
  return {
    sentence: `${bad.length === libs.length ? copies : `${num(bad.length)} of ${copies}`} ${bad.length === 1 ? 'has' : 'have'} known vulnerabilities: ${listed}`,
    urgency: 'now',
    allClear: false,
    explanations: ['A copied-in library never gets security updates, and no package audit sees it. Replace it with the package manager’s version, or update the copy by hand.'],
  };
};

SecretsCard.result = ({ r }) => {
  if (!isNum(r.findings)) return null;
  if (r.findings === 0) return { sentence: 'No secrets in git history', urgency: 'none', allClear: true };
  const current = isNum(r.in_current_tree) ? r.in_current_tree : 0;
  return {
    sentence: current
      ? `${num(current)} ${plural(current, 'secret')} still in current code (${num(r.findings)} found in git history)`
      : `${num(r.findings)} ${plural(r.findings, 'secret')} found in git history, all since removed from the code`,
    urgency: current ? 'now' : 'next',
    allClear: false,
    explanations: ['Secret values are redacted in the audit and never shown here. A secret removed from the code is still in git history and should be rotated.'],
  };
};

SemgrepCard.result = ({ r }) => {
  if (!isNum(r.findings)) return null;
  if (r.findings === 0) return { sentence: 'No Semgrep findings', urgency: 'none', allClear: true };
  const errors = isNum(r.by_severity?.ERROR) ? r.by_severity.ERROR : 0;
  return {
    sentence: `${num(r.findings)} Semgrep ${plural(r.findings, 'finding')}${errors ? `, ${num(errors)} of ERROR severity` : ''}`,
    // As the Fix-first list ranks it: ERROR findings next, the rest later.
    urgency: errors ? 'next' : 'later',
    allClear: false,
  };
};

WebrootCard.result = ({ r }) => {
  const sev = r.by_severity;
  if (!isNum(sev?.high) || !isNum(sev?.medium) || !isNum(sev?.low) || !isNum(r.files_served)) return null;
  const served = `${num(r.files_served)} ${plural(r.files_served, 'file')} a server would serve`;
  if (!sev.high && !sev.medium && !sev.low) return { sentence: `Nothing risky among the ${served}`, urgency: 'none', allClear: true };
  if (!sev.high && !sev.medium) return { sentence: `Nothing high or medium among the ${served}; ${num(sev.low)} low`, urgency: 'later', allClear: false };
  const parts = [sev.high && `${num(sev.high)} high`, sev.medium && `${num(sev.medium)} medium`].filter(Boolean).join(', ');
  return {
    sentence: `${parts} risk${sev.high + sev.medium === 1 ? '' : 's'} among the ${served}`,
    urgency: sev.high ? 'now' : 'next',
    allClear: false,
    explanations: sev.high ? ['Check each high finding against the server or with a request to staging before acting on it.'] : [],
  };
};

/** The answer: high and medium findings, and how many routes no login protects. As the Fix-first
 *  list ranks them: a high finding is a live exposure (now), medium next, low later. */
SlimCard.result = ({ r }) => {
  const sev = r.by_severity;
  const apps = (r.apps || []).length;
  if (!isNum(sev?.high) || !isNum(sev?.medium) || !isNum(sev?.low) || !isNum(r.routes_total)) return null;
  const across = `across ${num(apps)} ${plural(apps, 'app')}`;
  const unprotected = isNum(r.routes_unprotected) && r.routes_unprotected
    ? `; ${num(r.routes_unprotected)} of ${num(r.routes_total)} routes have no login check` : '';
  if (!sev.high && !sev.medium && !sev.low) return { sentence: `No Slim findings ${across}`, urgency: 'none', allClear: true };
  const parts = [sev.high && `${num(sev.high)} high`, sev.medium && `${num(sev.medium)} medium`].filter(Boolean).join(' and ');
  return {
    sentence: parts
      ? `${parts} ${plural(sev.high + sev.medium, 'finding')} ${across}${unprotected}`
      : `Nothing high or medium ${across}; ${num(sev.low)} low${unprotected}`,
    urgency: sev.high ? 'now' : sev.medium ? 'next' : 'later',
    allClear: false,
  };
};

DependenciesCard.result = ({ r }) => {
  const sc = scopes(r);
  if (!sc.length || sc.some((s) => !s.all)) return null;
  const lockfiles = `Lockfiles audited in: ${((r.lockfile_dirs || []) as string[]).join(', ') || 'none'}.`;
  const unsplit = sc.filter((s) => !s.prod);
  if (unsplit.length) {
    return {
      sentence: `Production packages couldn't be checked apart from dev ones for ${unsplit.map((s) => s.name).join(' and ')}; ${describe(unsplit.reduce((t, s) => add(t, s.all!), ZERO))} across all packages`,
      urgency: 'next', allClear: false, explanations: [lockfiles],
    };
  }
  const prod = sc.reduce((t, s) => add(t, s.prod!), ZERO);
  const dev = sc.reduce((t, s) => add(t, s.dev!), ZERO);
  const major = ((r.composer_outdated_direct?.major_behind || []) as string[]).length;
  if (!total(prod) && !total(dev) && !major) return { sentence: 'No known vulnerabilities in any package', urgency: 'none', allClear: true };
  const devScopes = sc.filter((s) => total(s.dev!)).map((s) => s.name).join(' and ');
  const more: { sentence: string; urgency: Urgency }[] = [
    ...(total(dev) ? [{ sentence: `${num(total(dev))} known vulnerabilities in dev-only ${devScopes} packages`, urgency: 'later' as const }] : []),
    ...(major ? [{ sentence: `${num(major)} direct Composer ${plural(major, 'package')} a major version behind`, urgency: 'later' as const }] : []),
  ];
  const prodSerious = prod.critical + prod.high;
  return {
    sentence: prodSerious
      ? `${describe({ ...prod, moderate: 0, low: 0 })} ${plural(prodSerious, 'advisory', 'advisories')} in production packages${prod.moderate ? ` (${num(prod.moderate)} moderate)` : ''}`
      : prod.moderate
        ? `${num(prod.moderate)} moderate ${plural(prod.moderate, 'advisory', 'advisories')} in production packages`
        : prod.low
          ? 'Only low-severity advisories in production packages'
          : 'No known vulnerabilities in production packages',
    // Production alone sets the main answer, ranked as the summary's Fix-first list does
    // (critical: now, high: next); dev-only advisories and outdated packages get their own lines.
    urgency: prod.critical ? 'now' : prodSerious || prod.moderate ? 'next' : prod.low ? 'later' : 'none',
    more,
    allClear: false,
    explanations: [lockfiles],
  };
};
