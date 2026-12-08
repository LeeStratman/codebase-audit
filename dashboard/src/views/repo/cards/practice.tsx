// Standards, testing, delivery and size step cards: PHPCS, tests, CI and
// repository practices, AI steering and docs, and size.
import { Fragment } from 'react';

import { Fold, H3, Mono, Muted, Note, Tiles, Tip, ToneBadge, num, pct, plural } from '@/components/kit';
import { type Band, MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { Badge } from '@/components/ui/badge';
import type { Summary } from '@/lib/store';

import { type CardBody, Path, Stat, Stats, kv, isNum } from '../parts';

const yesNo = (v: boolean | null | undefined) => (v == null ? '—' : v ? 'yes' : 'no');
const highBand = (good: number, warn: number) => (v: number): Band => (v >= good ? 'good' : v >= warn ? 'warn' : 'bad');
const Plain = ({ children }: { children: React.ReactNode }) => <Badge variant="secondary" className="font-semibold">{children}</Badge>;

export const PhpcsCard: CardBody = ({ r }) => {
  const by = (r.by_category || {}) as Record<string, Summary>;
  const cats = kv(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.errors]))).map(([k]) => [k, num(by[k].errors), num(by[k].warnings)]);
  return (
    <>
      <Stats>
        <Stat label="Errors">{num(r.errors)}</Stat><Stat label="Excl. formatting">{num(r.non_formatting_errors)}</Stat>
        <Stat label="Per KLOC (excl.)">{num(r.non_formatting_errors_per_kloc, 1)}</Stat>
        <Stat label="Auto-fixable">{num(r.auto_fixable)}</Stat><Stat label="Warnings">{num(r.warnings)}</Stat>
        <Stat label="Files with errors">{num(r.files_with_errors)} / {num(r.files)}</Stat>
      </Stats>
      <H3>By category</H3>
      <SimpleTable headers={['Category', 'Errors', 'Warnings']} rows={cats} />
      <H3>Top sniffs</H3>
      <SimpleTable headers={['Sniff', 'Type', 'Count']} rows={(r.top_sniffs || []).map((x: Summary) => [<Mono>{x.sniff}</Mono>, x.type, num(x.count)])} text={[1]} />
    </>
  );
};

export const TestsCard: CardBody = ({ r }) => (
  <>
    <Stats>
      <Stat label="Test:prod lines">{num(r.test_to_prod_sloc_ratio, 2)}</Stat>
      <Stat label="PHP test files">{num(r.php_test_files)}</Stat><Stat label="PHP test cases">{num(r.php_test_cases_approx)}</Stat>
      <Stat label="JS test files">{num(r.js_test_files)}</Stat><Stat label="JS test cases">{num(r.js_test_cases_approx)}</Stat>
    </Stats>
    {r.coverage && <Note>Coverage: {r.coverage}</Note>}
  </>
);

/** A practices-shaped checklist, one table per group, failures first. `ungraded`
 *  names what graded=false means here ("not graded", "not counted"). */
function Checklist({ checks, heading, ungraded }: { checks: Summary[] | undefined; heading: string; ungraded: string }) {
  const mark = (ok: boolean | null) => (ok === true ? <ToneBadge tone="good">yes</ToneBadge> : ok === false ? <ToneBadge tone="bad">no</ToneBadge> : <Plain>n/a</Plain>);
  const order = (ok: boolean | null) => (ok === false ? 0 : ok == null ? 1 : 2);
  const list = checks || [];
  const groups = [...new Set(list.map((k) => k.group as string))];
  return (
    <>
      {groups.map((g) => (
        <Fragment key={g}>
          <H3>{g}</H3>
          <SimpleTable
            headers={[heading, '', 'Evidence']}
            rows={list.filter((k) => k.group === g).sort((a, b) => order(a.ok) - order(b.ok)).map((k) => [
              <>
                <Tip title={k.label} body={k.why + (k.graded ? '' : `\n\nShown for information; ${ungraded}.`)}>
                  <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 outline-none">{k.label}</span>
                </Tip>
                {!k.graded && <> <Muted>({ungraded})</Muted></>}
              </>,
              mark(k.ok), <Muted>{k.evidence}</Muted>,
            ])}
            text={[2]} wrap={[2]}
          />
        </Fragment>
      ))}
    </>
  );
}

const CHECK_KIND: Record<string, string> = { lint: 'lint', static: 'static analysis', tests: 'tests' };

export const PracticesCard: CardBody = ({ r }) => {
  const c = r.ci || {};
  const kinds = (list: string[] | undefined) => (list?.length
    ? <span className="inline-flex flex-wrap gap-1">{list.map((k) => <Plain key={k}>{CHECK_KIND[k] || k}</Plain>)}</span> : <Muted>none</Muted>);
  const pipes = ((c.systems || []) as Summary[]).flatMap((sys) => ((sys.pipelines || []) as Summary[]).map((p) => [
    <><Mono>{p.trigger}</Mono>{!p.automatic && <> <Muted>(by hand)</Muted></>}</>, sys.system, kinds(p.checks),
    p.deploys ? (p.deploy_gated ? <ToneBadge tone="good">after checks</ToneBadge> : <ToneBadge tone="bad">no checks first</ToneBadge>) : <Muted>—</Muted>,
  ]));
  return (
    <>
      <Stats>
        <Stat label="CI checks">{num(c.ci_check_count)} of 3</Stat>
        <Stat label="On every push or PR">{(c.checks_on_change || []).length ? c.checks_on_change.join(', ') : 'none'}</Stat>
        <Stat label="Production branch">{c.production_branch || '—'}</Stat>
        <Stat label="Deploy waits on checks">{yesNo(c.production_deploy_gated)}</Stat>
        <Stat label="Checklist">{num(r.passed)} of {num(r.applicable)}</Stat>
      </Stats>
      <H3>Pipelines</H3>
      <SimpleTable headers={['Runs on', 'System', 'Checks', 'Deploys']} rows={pipes} text={[1, 2, 3]} empty="No CI configuration found in the repository." />
      <Checklist checks={r.checks} heading="Practice" ungraded="not graded" />
    </>
  );
};

const GUIDANCE_KIND: Record<string, string> = {
  instructions: 'Instructions', editor_rules: 'Editor rules', skill: 'Skill', command: 'Slash command', subagent: 'Subagent', hook: 'Hook',
  permissions: 'Permissions', mcp_server: 'MCP server', lattice_standard: 'Lattice standard',
};

/** How the repository steers AI assistants, and how complete its own docs are. Not graded. */
export const GuidanceCard: CardBody = ({ r }) => {
  const inv: Summary[] = r.inventory || [];
  return (
    <>
      <Tiles>
        <MetricTile label="AI steering" value={pct(r.ai_pct)} band={r.ai_pct == null ? 'na' : highBand(80, 40)(r.ai_pct)} meaning="of checks pass" />
        <MetricTile label="Docs" value={pct(r.docs_pct)} band={r.docs_pct == null ? 'na' : highBand(80, 50)(r.docs_pct)} meaning="of checks that apply" />
        <MetricTile label="AI guidance files" value={num(inv.length)} meaning="instructions, skills, config" />
      </Tiles>
      <H3>What steers AI here</H3>
      <SimpleTable
        headers={['Kind', 'Path', 'Scope', 'Detail']}
        rows={inv.map((i) => [GUIDANCE_KIND[i.kind] || i.kind, <Path file={i.path} />, i.scope, <Muted>{i.detail}</Muted>])}
        text={[0, 1, 2, 3]} wrap={[3]} empty="No CLAUDE.md, AGENTS.md, .claude/ configuration or editor rules found."
      />
      <Checklist checks={r.checks} heading="Check" ungraded="not counted" />
    </>
  );
};

export const SizeCard: CardBody = ({ r }) => {
  const excluded = r.auto_excluded_third_party;
  return (
    <>
      <Stats>
        <Stat label="Production SLOC">{num(r.prod?.sloc_total)}</Stat>
        <Stat label="Test SLOC">{num(r.tests?.sloc_total)}</Stat>
      </Stats>
      <H3>By language</H3>
      <SimpleTable
        headers={['Language', 'SLOC', 'Files']}
        rows={kv(r.prod?.sloc_by_language).map(([k, v]) => [k, num(v), num(r.prod?.files_by_language?.[k])])}
      />
      {excluded?.files ? (
        <Fold label={`${num(excluded.files)} third-party or compiled files left out (${num(excluded.sloc)} lines)`}>
          <SimpleTable headers={['File']} rows={(excluded.list as string[]).map((f) => [<Path file={f} />])} />
        </Fold>
      ) : null}
    </>
  );
};

// ---- results: the answer each card leads with --------------------------------

PhpcsCard.result = ({ r }) => {
  if (!isNum(r.errors) || !isNum(r.warnings)) return null;
  if (r.errors === 0 && r.warnings === 0) return { sentence: 'No coding-standard errors or warnings', urgency: 'none', allClear: true };
  const nonFormatting = isNum(r.non_formatting_errors) ? ` (${num(r.non_formatting_errors)} not formatting)` : '';
  // More than 20 escaping, sanitising or nonce errors is next on the Fix-first list; the rest is later.
  const security = r.by_category?.security?.errors || 0;
  return {
    sentence: `${num(r.errors)} ${plural(r.errors, 'error')}${nonFormatting}, ${num(r.warnings)} ${plural(r.warnings, 'warning')}${security ? `; ${num(security)} escaping, sanitising or nonce` : ''}`,
    urgency: security > 20 ? 'next' : 'later',
    allClear: false,
  };
};
