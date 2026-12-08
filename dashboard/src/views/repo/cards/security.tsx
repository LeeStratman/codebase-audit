// Security step cards: secrets, semgrep, what the web root exposes, Slim apps,
// dependency advisories and copied-in libraries. Files that may hold a secret
// (a key, .env, a hard-coded credential) are shown as text, never opened.
import { Fold, H3, Mono, Muted, Note, type Tone, ToneBadge, type Urgency, num, plural } from '@/components/kit';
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

// Slim 4 apps: which routes a login protects, and Slim-specific findings.
export const SlimCard: CardBody = ({ r }) => {
  const sev = r.by_severity || {};
  const apps = ((r.apps || []) as Summary[]).map((a) => [
    <Path file={a.bootstrap} line={a.line} />,
    <ToneBadge tone={!a.routes ? 'na' : a.routes_protected === a.routes ? 'good' : a.routes_protected ? 'warn' : 'bad'}>{num(a.routes_protected)} / {num(a.routes)}</ToneBadge>,
    a.auth ? <Mono>{a.auth}</Mono> : <Muted>none found</Muted>,
    ((a.middleware || []) as Summary[]).map((m) => m.names.join(', ')).join(' → ') || '—',
  ]);
  const routes = ((r.routes || []) as Summary[]).map((x) => [
    <Mono>{x.methods.join(' ')}</Mono>, <Mono>{x.path}</Mono>, <Path file={x.file} line={x.line} />,
    x.auth ? x.auth : <ToneBadge tone="warn">none</ToneBadge>,
  ]);
  return (
    <>
      <Stats>
        <Stat label="High">{num(sev.high)}</Stat>
        <Stat label="Medium">{num(sev.medium)}</Stat>
        <Stat label="Low">{num(sev.low)}</Stat>
        <Stat label="Apps">{num((r.apps || []).length)}</Stat>
        <Stat label="Routes with no auth">{num(r.routes_unprotected)} / {num(r.routes_total)}</Stat>
      </Stats>
      <SeverityTables detail={r.detail || []} bySeverity={sev} kinds={SLIM_KINDS} where="Where" />
      <H3>Apps</H3>
      <SimpleTable headers={['Bootstrap', 'Routes protected', 'Auth', 'App middleware, in the order added']} rows={apps} text={[2, 3]} wrap={[3]} empty="No bootstrap found." />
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

export const VendoredCard: CardBody = ({ r }) => (
  <SimpleTable
    headers={['Library', 'Version', 'File', 'Advisories']}
    rows={((r.libraries || []) as Summary[]).map((l) => [
      l.library, l.version, <Path file={l.file} />,
      (l.advisories || []).length
        ? <span className="inline-flex flex-wrap gap-1">{(l.advisories as string[]).map((a) => <ToneBadge key={a} tone="bad">{a}</ToneBadge>)}</span>
        : <ToneBadge tone="good">none known</ToneBadge>,
    ])}
    text={[2, 3]} wrap={[3]} empty="No copied-in libraries detected."
  />
);

// ---- results: the answer each card leads with --------------------------------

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
