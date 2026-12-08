// Security step cards: secrets, semgrep, what the web root exposes, Slim apps,
// dependency advisories and copied-in libraries. Files that may hold a secret
// (a key, .env, a hard-coded credential) are shown as text, never opened.
import { Fold, H3, Mono, Muted, Note, type Tone, ToneBadge, num, plural } from '@/components/kit';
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

function auditRow(label: string, a: Summary | null | undefined): React.ReactNode[] | null {
  if (!a) return null;
  if (a.status) return [label, <span className="text-muted-foreground italic">{a.reason || a.status}</span>, '', '', ''];
  return [label, num(a.critical), num(a.high), num(a.moderate), num(a.total)];
}

// Composer's audit shape as an auditRow: its "medium" goes in the Moderate column.
const composerRow = (label: string, c: Summary | null | undefined) => auditRow(label, c && (c.status ? c
  : { critical: c.by_severity?.critical || 0, high: c.by_severity?.high || 0, moderate: c.by_severity?.medium || 0, total: c.advisories }));

const ADVISORY_TONE: Record<string, Tone> = { critical: 'bad', high: 'bad', moderate: 'warn', medium: 'warn' };
const safeUrl = (u: string | undefined) => (/^https?:\/\//.test(u || '') ? u : null);

// Each advisory: production ones shown, dev-only ones folded away. production is null when the
// production-only audit failed, so it can't be told apart; those count as production here.
function AdvisoryList({ adv }: { adv: Summary[] }) {
  if (!adv.length) return null;
  const folders = new Set(adv.map((a) => a.folder)).size > 1;
  // Version ranges break after commas and pipes (">=8.0.0,<8.0.1|<7.15.2"), not mid-version.
  const range = (v: string | undefined) => (v || '').split(/(?<=[,|])/).map((p, i) => (
    <span key={i}>{i > 0 && <wbr />}<Mono className="whitespace-nowrap">{p}</Mono></span>
  ));
  const rows = (list: Summary[]) => list.map((a) => [
    <>
      <Mono>{a.package}</Mono>
      <div className="text-fine text-muted-foreground">
        {a.ecosystem}{folders && <> · <Mono>{a.folder}</Mono></>}{a.production == null ? ' · dev not checked' : ''}
      </div>
    </>,
    <ToneBadge tone={ADVISORY_TONE[a.severity] || 'na'}>{a.severity}</ToneBadge>,
    <>
      {safeUrl(a.url)
        ? <a href={a.url} target="_blank" rel="noopener" className="font-mono text-[0.92em] text-link underline-offset-4 hover:underline">{a.id}</a>
        : <Mono>{a.id}</Mono>}
      <div>{a.title}</div>
    </>,
    range(a.affected),
  ]);
  const head = ['Package', 'Severity', 'Advisory', 'Affected'];
  const prod = adv.filter((a) => a.production !== false);
  const dev = adv.filter((a) => a.production === false);
  return (
    <>
      <H3>Advisories in production packages</H3>
      <SimpleTable headers={head} rows={rows(prod)} text={[2, 3]} wrap={[2]} empty="None in production packages." />
      {dev.length > 0 && (
        <Fold label={`${num(dev.length)} more in dev-only packages`}>
          <SimpleTable headers={head} rows={rows(dev)} text={[2, 3]} wrap={[2]} />
        </Fold>
      )}
    </>
  );
}

const AUDIT_HEAD = ['Scope', 'Critical', 'High', 'Moderate', 'Total'];

export const DependenciesCard: CardBody = ({ r }) => {
  const comp = r.composer_audit;
  const outdated = r.composer_outdated_direct;
  const npmRows = [auditRow('npm production', r.npm_audit_prod), auditRow('npm all (incl. dev)', r.npm_audit_all)].filter((x): x is React.ReactNode[] => !!x);
  const compRows = comp?.status ? [] : [composerRow('Composer production', r.composer_audit_prod), composerRow('Composer all (incl. dev)', comp)]
    .filter((x): x is React.ReactNode[] => !!x);
  return (
    <>
      {compRows.length > 0 && (
        <>
          <H3>Composer advisories</H3>
          <SimpleTable headers={AUDIT_HEAD} rows={compRows} />
          {comp.packages?.length > 0 && <Note>Packages (all): <Mono>{comp.packages.join(', ')}</Mono></Note>}
        </>
      )}
      {outdated && (
        <>
          <H3>Outdated direct Composer packages</H3>
          <Stats>
            <Stat label="Behind">{num(outdated.direct_packages_behind)}</Stat>
            <Stat label="Major versions behind">{num(outdated.major_behind?.length)}</Stat>
          </Stats>
          {outdated.major_behind?.length > 0 && <Note>Major behind: <Mono>{outdated.major_behind.join(', ')}</Mono></Note>}
        </>
      )}
      {npmRows.length > 0 && (
        <>
          <H3>npm advisories</H3>
          <SimpleTable headers={AUDIT_HEAD} rows={npmRows} />
        </>
      )}
      <AdvisoryList adv={r.advisories || []} />
      <Note>Lockfiles audited in: <Mono>{(r.lockfile_dirs || []).join(', ') || 'none'}</Mono></Note>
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
  if (r.findings === 0) return { sentence: 'No secrets in git history', tone: 'good', allClear: true };
  const current = isNum(r.in_current_tree) ? r.in_current_tree : 0;
  return {
    sentence: current
      ? `${num(current)} ${plural(current, 'secret')} still in current code (${num(r.findings)} found in git history)`
      : `${num(r.findings)} ${plural(r.findings, 'secret')} found in git history, all since removed from the code`,
    tone: current ? 'bad' : 'warn',
    allClear: false,
    explanations: ['Secret values are redacted in the audit and never shown here. A secret removed from the code is still in git history and should be rotated.'],
  };
};

SemgrepCard.result = ({ r }) => {
  if (!isNum(r.findings)) return null;
  if (r.findings === 0) return { sentence: 'No Semgrep findings', tone: 'good', allClear: true };
  const errors = isNum(r.by_severity?.ERROR) ? r.by_severity.ERROR : 0;
  return {
    sentence: `${num(r.findings)} Semgrep ${plural(r.findings, 'finding')}${errors ? `, ${num(errors)} of ERROR severity` : ''}`,
    tone: errors ? 'bad' : 'warn',
    allClear: false,
  };
};

WebrootCard.result = ({ r }) => {
  const sev = r.by_severity;
  if (!isNum(sev?.high) || !isNum(sev?.medium) || !isNum(sev?.low) || !isNum(r.files_served)) return null;
  const served = `${num(r.files_served)} ${plural(r.files_served, 'file')} a server would serve`;
  if (!sev.high && !sev.medium && !sev.low) return { sentence: `Nothing risky among the ${served}`, tone: 'good', allClear: true };
  if (!sev.high && !sev.medium) return { sentence: `Nothing high or medium among the ${served}; ${num(sev.low)} low`, tone: 'good', allClear: false };
  const parts = [sev.high && `${num(sev.high)} high`, sev.medium && `${num(sev.medium)} medium`].filter(Boolean).join(', ');
  return {
    sentence: `${parts} risk${sev.high + sev.medium === 1 ? '' : 's'} among the ${served}`,
    tone: sev.high ? 'bad' : 'warn',
    allClear: false,
    explanations: sev.high ? ['Check each high finding against the server or with a request to staging before acting on it.'] : [],
  };
};
