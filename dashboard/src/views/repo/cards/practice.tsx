// Standards, testing, delivery and size step cards: PHPCS, tests, CI and
// repository practices, AI steering and docs, and size.
import { Fold, H3, Mono, Muted, Note, Tip, ToneBadge, type Urgency, num, plural } from '@/components/kit';
import { SimpleTable } from '@/components/simple-table';
import { Badge } from '@/components/ui/badge';
import { METRICS, gpaLetter, metric, reportCard } from '@/lib/grading';
import type { Summary } from '@/lib/store';

import { type CardBody, Path, Stat, Stats, kv, isNum } from '../parts';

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

/** Test files and approximate cases by language; an older record has only a file count. */
export const TestsCard: CardBody = ({ r, s }) => {
  const ratio = metric('tests')(s);
  const byLang = isNum(r.php_test_files) || isNum(r.js_test_files);
  const files = byLang ? (r.php_test_files || 0) + (r.js_test_files || 0) : r.test_files || 0;
  if (!files) return null;
  return (
    <>
      <Stats>
        <Stat label="Test lines per production line" title="PHP and JavaScript only, as graded">{ratio == null ? '—' : num(ratio, 2)}</Stat>
        {byLang ? (
          <>
            {!!r.php_test_files && <Stat label="PHP tests">{num(r.php_test_files)} {plural(r.php_test_files, 'file')} <Muted>· ~{num(r.php_test_cases_approx)} cases</Muted></Stat>}
            {!!r.js_test_files && <Stat label="JS tests">{num(r.js_test_files)} {plural(r.js_test_files, 'file')} <Muted>· ~{num(r.js_test_cases_approx)} cases</Muted></Stat>}
          </>
        ) : <Stat label="Test files">{num(r.test_files)}</Stat>}
        <Stat label="Test lines">{num(r.test_sloc)}</Stat>
      </Stats>
      {r.coverage && <Note>Coverage: {r.coverage}</Note>}
    </>
  );
};

/** A practices-shaped checklist: what is missing in one table, what is in place (or doesn't apply) folded
 *  under it. Each check names its group and explains itself on hover. `ungraded` names what
 *  graded=false means here ("not graded", "not counted"). */
function Checklist({ checks, heading, ungraded }: { checks: Summary[] | undefined; heading: string; ungraded: string }) {
  const list = checks || [];
  const groups = [...new Set(list.map((k) => k.group as string))];
  const byGroup = (a: Summary, b: Summary) => groups.indexOf(a.group) - groups.indexOf(b.group);
  const missing = list.filter((k) => k.ok === false).sort((a, b) => Number(!a.graded) - Number(!b.graded) || byGroup(a, b));
  const rest = list.filter((k) => k.ok !== false).sort(byGroup);
  const row = (k: Summary) => [
    <>
      <Tip title={k.label} body={k.why + (k.graded ? '' : `\n\nShown for information; ${ungraded}.`)}>
        <span tabIndex={0} className="cursor-help underline decoration-dotted decoration-muted-foreground/60 underline-offset-2 outline-none">{k.label}</span>
      </Tip>
      {k.ok == null && <> <Plain>n/a</Plain></>}
      <div className="text-fine text-muted-foreground">{k.group}{k.graded ? '' : ` · ${ungraded}`}</div>
    </>,
    <Muted>{k.evidence}</Muted>,
  ];
  return (
    <>
      <H3>Missing</H3>
      <SimpleTable headers={[heading, 'Evidence']} rows={missing.map(row)} text={[1]} wrap={[0, 1]} empty="Nothing missing." />
      {rest.length > 0 && (
        <Fold label={`${num(rest.filter((k) => k.ok).length)} in place${rest.some((k) => k.ok == null) ? `, ${num(rest.filter((k) => k.ok == null).length)} not applicable` : ''}`}>
          <SimpleTable headers={[heading, 'Evidence']} rows={rest.map(row)} text={[1]} wrap={[0, 1]} limit={null} />
        </Fold>
      )}
    </>
  );
}

const CHECK_KIND: Record<string, string> = { lint: 'lint', static: 'static analysis', tests: 'tests' };

export const PracticesCard: CardBody = ({ r }) => {
  const c = r.ci || {};
  const kinds = (list: string[] | undefined) => (list?.length
    ? <span className="inline-flex flex-wrap gap-1">{list.map((k) => <Plain key={k}>{CHECK_KIND[k] || k}</Plain>)}</span> : <Muted>none</Muted>);
  const systems = (c.systems || []) as Summary[];
  // One CI system goes in the heading; several get a column.
  const several = systems.length > 1;
  const pipes = systems.flatMap((sys) => ((sys.pipelines || []) as Summary[]).map((p) => [
    <><Mono>{p.trigger}</Mono>{!p.automatic && <> <Muted>(by hand)</Muted></>}</>, ...(several ? [sys.system] : []), kinds(p.checks),
    p.deploys ? (p.deploy_gated ? <ToneBadge tone="good">after checks</ToneBadge> : <ToneBadge tone="bad">no checks first</ToneBadge>) : <Muted>—</Muted>,
  ]));
  return (
    <>
      <H3>Pipelines{systems.length === 1 && <span className="text-fine font-normal text-muted-foreground"> {systems[0].system}</span>}</H3>
      <SimpleTable
        headers={['Runs on', ...(several ? ['System'] : []), 'Checks', 'Deploys']} rows={pipes}
        text={several ? [1, 2, 3] : [1, 2]} empty="No CI configuration found in the repository."
      />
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
      {inv.length > 0 && (
        <>
          <H3>What steers AI here</H3>
          <SimpleTable
            headers={['File', 'What it holds']}
            rows={inv.map((i) => [
              <div className="[overflow-wrap:anywhere]">
                <Path file={i.path} />
                <div className="text-fine text-muted-foreground">{GUIDANCE_KIND[i.kind] || i.kind}{i.scope && i.scope !== 'root' ? ` · for ${i.scope}` : ''}</div>
              </div>,
              <Muted>{i.detail}</Muted>,
            ])}
            text={[1]} wrap={[0, 1]}
          />
        </>
      )}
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

/** The report card's measure for this step, as model.ts labels it. */
const TESTS_MEASURE = 'PHP/JS test lines per production line';
// By the grade's points (4 = A … 0 = F): C and below are worth adding tests for later; A and B leave nothing to do.
const TESTS_URGENCY: Urgency[] = ['later', 'later', 'later', 'none', 'none'];

/** The answer: how much test code there is beside the production code, and its grade. */
TestsCard.result = ({ r, s }) => {
  const ratio = metric('tests')(s);
  if (!isNum(r.test_sloc)) return null;
  const files = isNum(r.php_test_files) || isNum(r.js_test_files) ? (r.php_test_files || 0) + (r.js_test_files || 0) : r.test_files || 0;
  const m = reportCard(s).cats.flatMap((cat) => cat.measures).find((x) => x.label === TESTS_MEASURE);
  const grade = m?.pts != null ? ` (grade ${gpaLetter(m.pts)})` : '';
  if (!files || !r.test_sloc) return { sentence: `No automated tests found${grade}`, urgency: ratio == null ? 'none' : 'later', allClear: false };
  return {
    sentence: `${ratio == null ? 'Tests found, but no PHP or JavaScript production code to compare them with'
      : `${num(ratio, 2)} lines of test code per line of production code`}${grade}; ${num(files)} test ${plural(files, 'file')}`,
    urgency: m?.pts != null ? TESTS_URGENCY[m.pts] : 'none',
    allClear: false,
  };
};

/** Passed and applicable graded checks in one group: the counts behind ai_pct and docs_pct. */
const groupScore = (checks: Summary[], group: string) => {
  const cs = checks.filter((k) => k.group === group && k.graded && k.ok != null);
  return { passed: cs.filter((k) => k.ok).length, applicable: cs.length };
};

/** The answer: whether AI assistants get instructions, and how much of each checklist passes. Not graded,
 *  so it asks for a fix only when a share is in its measure's red band (the bands the tiles elsewhere use). */
GuidanceCard.result = ({ r }) => {
  const checks = (r.checks || []) as Summary[];
  if (!checks.length || !isNum(r.ai_pct) || !isNum(r.docs_pct)) return null;
  const ai = groupScore(checks, 'AI steering');
  const docs = groupScore(checks, 'Documentation');
  const instructions = checks.find((k) => k.id === 'ai_instructions')?.ok !== false;
  const bad = (id: string, v: number) => METRICS.find((m) => m.id === id)?.band?.(v) === 'bad';
  return {
    sentence: `${instructions ? `${num(ai.passed)} of ${num(ai.applicable)} AI steering checks pass` : 'No instructions for AI assistants (CLAUDE.md, AGENTS.md or editor rules)'}; `
      + `${num(docs.passed)} of ${num(docs.applicable)} documentation checks that apply pass`,
    urgency: bad('ai', r.ai_pct) || bad('docs', r.docs_pct) ? 'later' : 'none',
    allClear: false,
  };
};

/** The answer: what CI checks, whether production waits for them, and how much of the checklist is in
 *  place. Its urgency is the CI part's, as the Fix-first list ranks it: an ungated production deploy next,
 *  missing checks later. The .env and basics items have Fix-first rules of their own, which the card links to. */
PracticesCard.result = ({ r }) => {
  const c = r.ci;
  if (!c || !isNum(c.ci_check_count) || !isNum(r.passed) || !isNum(r.applicable)) return null;
  const gated = c.production_deploy_gated;
  const prod = c.production_branch ? `production (${c.production_branch})` : 'production';
  const deploy = gated === false ? `, and ${prod} deploys without waiting for them` : gated ? `, and ${prod} deploys only after them` : '';
  return {
    sentence: `${num(c.ci_check_count)} of 3 CI checks (lint, static analysis, tests) run automatically${deploy}; ${num(r.passed)} of ${num(r.applicable)} repository practices in place`,
    urgency: gated === false ? 'next' : c.ci_check_count < 3 ? 'later' : 'none',
    allClear: false,
  };
};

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
