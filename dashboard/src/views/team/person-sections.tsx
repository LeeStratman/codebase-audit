// The longer sections of a person's page: grades on the code they wrote, their
// report card against the team, code quality, and contribution reviews.
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';

import { Strip } from '@/components/charts';
import { GradeDetailDialog } from '@/components/grade-detail';
import { chipClass as chip } from '@/components/chip';
import { type Grade, gradeVariants } from '@/components/grade-badge';
import { Fold, H3, Lead, Legend, Link, Mono, Muted, Note, Section, Tiles, Tip, type Tone, ToneBadge, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { glossary } from '@/lib/glossary';
import { type PersonDetailAddress, personDetail, personFromRoute, personToRoute } from '@/lib/grade-presenter';
import { LETTERS, type PersonCategory, type ReportCard, codeLines, gpaLetter, personReportCard } from '@/lib/grading';
import { type Route, format, replace } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

const PERSON_SPLIT_NOTE = 'Not split by person: dependency and copied-in library advisories, the maintainability index of classes and code smells (they belong to the repository, not to lines someone wrote), and Delivery.';

// ---- grades on the code they wrote ---------------------------------------------

export function LetterTip({ letter, title, body }: { letter: string; title: string; body: string }) {
  return (
    <Tip title={title} body={body}>
      <span tabIndex={0} className={gradeVariants({ grade: (letter as Grade) || 'none' })}>{letter}</span>
    </Tip>
  );
}

export const Dash = () => <Muted>—</Muted>;

export function GpaCell({ rc }: { rc: { gpa: number | null; overall: string } }) {
  if (rc.gpa == null) return <Dash />;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={gradeVariants({ grade: rc.overall as Grade, size: 'sm' })}>{rc.overall}</span>
      <Muted>{rc.gpa.toFixed(2)}</Muted>
    </span>
  );
}

export function PersonGradeCell({ c, who, onOpen }: { c: PersonCategory; who: string; onOpen?: () => void }) {
  // With somewhere to open, the cell leads to the one rendering of the measures
  // behind it (src/components/grade-detail.tsx) instead of restating them in a tooltip.
  if (onOpen) {
    return (
      <button
        type="button"
        onClick={onOpen}
        title={`${who}: ${c.label} — the measures behind this`}
        className={cn(
          'cursor-pointer hover:brightness-95 hover:ring-1 hover:ring-current',
          c.pts == null ? 'text-muted-foreground' : gradeVariants({ grade: c.letter as Grade }),
        )}
      >
        {c.pts == null ? '—' : c.letter}
      </button>
    );
  }
  if (c.pts == null) {
    const why = c.measures.every((m) => m.base === 0) ? 'No code of this kind.' : 'Too little code of this kind to grade, or not measured in this audit.';
    return (
      <Tip title={`${who}: ${c.label}`} body={why}>
        <span tabIndex={0} className="text-muted-foreground">—</span>
      </Tip>
    );
  }
  const lines = c.measures.map((m) => `• ${m.label}: ${m.value == null
    ? (m.enough ? 'not measured' : `too little code (${num(Math.round(m.base))} ${m.person.unit || 'lines'})`)
    : `${m.fmt(m.value)} (${LETTERS[m.pts!]})`}`);
  if (c.cappedBy) lines.push(`Capped by: ${c.cappedBy}`);
  return <LetterTip letter={c.letter} title={`${who}: ${c.label}`} body={lines.join('\n')} />;
}

export function PersonGrades({ p, data, route }: { p: Summary; data: Dataset; route: Extract<Route, { view: 'team' }> }) {
  // The measures open at their own address, as a repository's do.
  const [open, setOpen] = useState<PersonDetailAddress | null>(() => personFromRoute(route));
  const shown = open ? personDetail(open, data, glossary) : null;
  const openDetail = (a: PersonDetailAddress) => { setOpen(a); replace(personToRoute(a)); };
  const closeDetail = () => { setOpen(null); replace({ view: 'team', tab: 'contributors', person: p.name }); };
  const repos = ((p.grades?.repos || []) as Summary[]).flatMap((r) => {
    const t = data.reports.targets.find((x) => x.target === r.repo);
    if (!t) return [];
    const lines = codeLines(r.counts);
    return lines || r.counts.secrets ? [{ repo: r.repo as string, rc: personReportCard(r.counts, t.runs[t.runs.length - 1]), lines }] : [];
  });
  if (!repos.length) return null;
  const cats = repos[0].rc.cats;
  // Across repositories: each category's points weighted by the person's lines in each repository.
  const all = cats.map((c) => {
    const parts = repos.map((r) => ({ pts: r.rc.cats.find((x) => x.id === c.id)!.pts, w: r.lines || 1 })).filter((x) => x.pts != null);
    const w = parts.reduce((a, x) => a + x.w, 0);
    const pts = w ? parts.reduce((a, x) => a + x.pts! * x.w, 0) / w : null;
    return { ...c, pts, letter: gpaLetter(pts), n: parts.length };
  });
  const scored = all.filter((c) => c.pts != null);
  const gpa = scored.length ? scored.reduce((a, c) => a + c.pts!, 0) / scored.length : null;
  const rows: React.ReactNode[][] = [
    [<b>All repositories</b>, num(repos.reduce((a, r) => a + r.lines, 0)), <GpaCell rc={{ gpa, overall: gpaLetter(gpa) }} />,
      ...all.map((c) => (c.pts == null ? <Dash /> : (
        <LetterTip
          letter={c.letter} title={`${p.name}: ${c.label}, all repositories`}
          body={`Weighted by their lines in each of the ${c.n} repositor${c.n === 1 ? 'y' : 'ies'} graded for it.`}
        />
      )))],
    ...repos.map((r) => [
      <Link href={format({ view: 'repo', repo: r.repo, tab: 'people' })}>{r.repo}</Link>, num(r.lines), <GpaCell rc={r.rc} />,
      ...r.rc.cats.map((c) => <PersonGradeCell c={c} who={`${p.name}, ${r.repo}`} onOpen={() => openDetail({ person: p.name, repo: r.repo })} />),
    ]),
  ];
  return (
    <Section title="Grades on the code they wrote" wide>
      <Lead>Each repository’s report card, rated on the code {p.name} owns there today (git blame) and graded on that repository’s scales.</Lead>
      <SimpleTable headers={['Repository', 'Their PHP/JS lines', 'Average', ...cats.map((c) => c.label)]} rows={rows} />
      <Note>
        All repositories weights each repository’s grade by their lines there. Click a grade for the measures behind it. Blame credits whoever last
        changed a line in substance, so inherited code they edited heavily counts as theirs. {PERSON_SPLIT_NOTE}
      </Note>
      <GradeDetailDialog
        shown={shown}
        onClose={closeDetail}
        heading={open ? `${p.name} in ${open.repo}` : undefined}
        footnote={(
          <Note>
            Graded on the code {p.name} owns in this repository today (git blame), on the repository’s own scales. A measure needs enough of the code it
            covers before it is graded. {PERSON_SPLIT_NOTE}
          </Note>
        )}
      />
    </Section>
  );
}

// ---- report card: positions against the anonymous team band, no letters -----

export const POSITION: Record<string, [Tone, string]> = {
  strength: ['good', 'Better than most of the team'],
  typical: ['na', 'Within the middle half'],
  growth: ['warn', 'Room to grow'],
};
const PCT_MEASURES = ['rework', 'cleanup', 'tests', 'traceability'];

export function ReportCard({ p }: { p: Summary }) {
  const rc = p.report_card;
  if (!rc) return null;
  const fmt = (id: string, v: number | null | undefined) => (v == null ? '—' : PCT_MEASURES.includes(id) ? pct(v) : num(v, 2));
  const rows = (rc.measures as Summary[]).map((m) => {
    const [tone, text] = POSITION[m.position] || ['na', m.value == null ? 'Not enough data' : 'Too few people to compare'];
    const band = m.band
      ? <>{fmt(m.id, m.band.median)} <Muted>({fmt(m.id, m.band.p25)}–{fmt(m.id, m.band.p75)}, {m.band.n} people)</Muted></>
      : '—';
    return [m.area, m.label, <b>{fmt(m.id, m.value)}</b>, band, m.better === 'low' ? 'Lower' : 'Higher', <ToneBadge tone={tone}>{text}</ToneBadge>];
  });
  const list = (xs: string[], empty: string) => (xs.length
    ? <ul className="list-disc space-y-0.5 pl-5 text-[13px]">{xs.map((x) => <li key={x}>{x}</li>)}</ul>
    : <p className="text-fine text-muted-foreground">{empty}</p>);
  return (
    <Section title="Report card" wide>
      <div className="mb-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div><H3>Strengths</H3>{list(rc.strengths, 'None stand out from the team’s middle half.')}</div>
        <div><H3>Growth areas</H3>{list(rc.growth_areas, 'None: every measure is in or better than the middle half.')}</div>
      </div>
      <SimpleTable headers={['Area', 'Measure', p.name, 'Team median (middle half)', 'Better', 'Position']} rows={rows} text={[1]} wrap={[1]} />
      <Note>
        Each measure is placed against the middle half of everyone with enough data, former colleagues included; no one else is named. A position is shown
        only when at least 5 people can be compared.
        {rc.tm_test_cases != null && ` ${num(rc.tm_test_cases)} completed Jira test cases name ${p.name} as assignee or reporter.`} No grades: this is
        evidence for a conversation.
      </Note>
    </Section>
  );
}

// ---- code quality: findings in their code and what their changes did -----------

const TIER_NAME: Record<string, string> = { correctness_security: 'Correctness & security', maintainability: 'Maintainability', conventions: 'Conventions' };

export function Quality({ p, team }: { p: Summary; team: Summary }) {
  const q = p.quality;
  if (!q) return null;
  const qb = team.quality_bands || { current: {}, delta: {} };
  const w = team.quality_weights || {};
  const c = q.current, d = q.delta;
  return (
    <Section title="Code quality" wide>
      <Legend items={[['me', p.name], ['med', 'Team median'], ['band', 'Middle half of the team']]} />
      <div className="mt-1.5 mb-3.5 grid gap-4 sm:grid-cols-[repeat(auto-fit,minmax(240px,1fr))]">
        <Strip label="Findings in code they wrote, per 1,000 lines" value={c.rated ? c.per_1k.total : null} band={qb.current.total} who={p.name}
          hint={`Lower is better. Weighted findings in the ${num(c.lines)} lines of PHP/JS they have in production.`} />
        <Strip label="Findings added per 1,000 lines changed" value={d.rated ? d.added_per_1k : null} band={qb.delta.added_per_1k} who={p.name}
          hint={`Lower is better. ${num(d.changes)} changes measured, last 24 months.`} />
        <Strip label="Existing findings removed per 1,000 lines changed" value={d.rated ? d.removed_per_1k : null} band={qb.delta.removed_per_1k} who={p.name}
          hint="Higher is better: cleaning up code as they go. Deleted files count under retired." />
        <Strip label="Findings retired by deleting files, per 1,000 lines changed" value={d.rated ? d.retired_per_1k : null} band={qb.delta.retired_per_1k} who={p.name}
          hint="Findings in files their changes deleted, such as a retired feature." />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <H3>By tier (current, per 1,000 lines)</H3>
          <SimpleTable
            headers={['Tier', 'Weight', p.name, 'Team median']}
            rows={Object.keys(TIER_NAME).map((t) => [TIER_NAME[t], num(w[t]), c.rated ? num(c.per_1k[t], 2) : '—', qb.current[t] ? num(qb.current[t].median, 2) : '—'])}
          />
        </div>
        <div>
          <H3>Per change</H3>
          <SimpleTable
            headers={['Measure', 'Weighted findings']}
            rows={[['Added', num(d.added, 1)], ['Removed (others’ or older code)', num(d.removed, 1)], ['Fixed their own (earlier change)', num(d.own_fixed ?? 0, 1)], ['Retired (files deleted)', num(d.retired ?? 0, 1)],
              ['Net per 1,000 lines changed', d.net_per_1k == null ? '—' : num(d.net_per_1k, 2)]]}
          />
        </div>
      </div>
      <Fold label="Changes that added the most findings, and that removed the most">
        <SimpleTable
          headers={['Repository', 'Date', 'Change', 'Added', 'Removed', 'Retired']}
          rows={[...d.worst, ...d.best].map((x: Summary) => [x.repo, x.date, x.label, num(x.added, 1), num(x.removed, 1), num(x.retired ?? 0, 1)])}
          text={[2]} wrap={[2]} empty="No changes with findings."
        />
      </Fold>
      <Fold label="Heaviest findings in code they wrote (to check or dispute)">
        <SimpleTable
          headers={['Location', 'Tool', 'Rule', 'Tier', 'Their share']}
          rows={(c.examples as Summary[]).map((x) => [<Mono>{x.repo}/{x.path}:{x.line}</Mono>, x.tool, <Mono>{x.rule}</Mono>, TIER_NAME[x.tier] || x.tier, pct(Math.round(100 * x.share))])}
          text={[0, 2]} wrap={[0, 2]}
        />
      </Fold>
      <Note>
        From the audit's tools: PHPCS, PHPStan (level 6, unresolved symbols ignored), semgrep, ESLint, lizard complexity (over 15) and long functions (over
        80 lines), and duplication. Weights: correctness &amp; security {num(w.correctness_security)}, maintainability {num(w.maintainability)}, conventions{' '}
        {num(w.conventions)}; formatting, doc comments and line length 0. ESLint uses the audit's neutral rule set. The per-change run sees only the files a
        change touched, so PHPStan's “not found” errors there are left out as missing context. PHPStan errors that vanish because a change made the code
        unreachable (a redirect and die() at the top of a page, say) don't count as removed. Findings in files a change deleted count as retired, not removed.
      </Note>
    </Section>
  );
}

// ---- contribution reviews: each change, its quality and the work it left for others

const FILTERS: [string, string][] = [['all', 'All'], ['flagged', 'Needs a look'], ['cleanup', 'Cleaned up by others'], ['good', 'Clean']];
const FLAG_TONE: Record<string, Tone> = { bad: 'bad', warn: 'warn', good: 'good', info: 'info' };

function matches(c: Summary, f: string) {
  const red = c.flags.some((x: Summary) => x.level === 'bad' || x.level === 'warn');
  if (f === 'flagged') return red;
  if (f === 'cleanup') return c.cleanup.lines > 0;
  if (f === 'good') return c.flags.some((x: Summary) => x.level === 'good') && !red;
  return true;
}

function ContributionBody({ c }: { c: Summary }) {
  const cl = c.cleanup;
  const findings = c.findings ? `+${num(c.findings.added, 1)} / −${num(c.findings.removed, 1)}` : <Muted>not measured</Muted>;
  const cleanupCell = !c.code_added ? <Muted>no code</Muted> : (
    <>
      {num(cl.lines)} lines{cl.pct != null && ` (${pct(cl.pct)})`}
      {cl.window_open && <> <Muted>still open, {num(cl.days_old)} days old</Muted></>}
    </>
  );
  const list = (xs: React.ReactNode[], sep: React.ReactNode) => xs.map((x, i) => <span key={i}>{i > 0 && sep}{x}</span>);
  const facts = [
    ['Code lines added', num(c.code_added)],
    ['Weighted findings added / removed', findings],
    ['Rewritten or deleted by others', cleanupCell],
    ['…of which in fix commits', cl.lines ? `${num(cl.fix_lines)} lines` : '—'],
    ['Follow-up commits by others', cl.commit_count ? `${num(cl.commit_count)} by ${num(cl.people)} ${cl.people === 1 ? 'person' : 'people'}` : '—'],
    ['Own rework within 21 days', `${num(c.own_rework)} lines`],
    ['Reverted', c.reverted_by.length ? list(c.reverted_by.map((r: Summary) => <><Mono>{r.sha}</Mono> {r.date} by {r.author}</>), <br />) : 'No'],
    ['Production bugs traced here', c.bugs.length ? list(c.bugs.map((b: string) => <Mono>{b}</Mono>), ', ') : 'None'],
    ['Touched tests', c.tests ? 'Yes' : 'No'],
    ['Jira', c.keys.length ? list(c.keys.map((k: string) => <Mono>{k}</Mono>), ', ') : 'No key'],
  ];
  const followups = cl.commits.length > 0;
  const rules = c.findings?.top_added?.length > 0;
  return (
    <div className="grid grid-cols-1 gap-4 pt-1 pb-3 lg:grid-cols-2">
      <div><SimpleTable headers={['Measure', 'Value']} rows={facts} /></div>
      <div>
        {followups && (
          <>
            <H3>Who cleaned it up</H3>
            <SimpleTable
              headers={['Commit', 'Date', 'By', 'Subject', 'Lines', 'Fix?']}
              rows={(cl.commits as Summary[]).map((x) => [<Mono>{x.sha}</Mono>, x.date, x.author, x.subject, num(x.lines),
                x.fix ? <ToneBadge tone="bad">fix</ToneBadge> : <Muted>change</Muted>])}
              text={[3]} wrap={[3]}
            />
          </>
        )}
        {rules && (
          <>
            <H3>Findings it added</H3>
            <SimpleTable
              headers={['Tool', 'Rule', 'Tier', 'Net']}
              rows={(c.findings.top_added as Summary[]).map((r) => [r.tool, <Mono>{r.rule}</Mono>, r.tier.replace('_', ' & '), `+${num(r.n)}`])}
              text={[1]} wrap={[1]}
            />
          </>
        )}
        {!followups && !rules && <p className="text-fine text-muted-foreground">No follow-up work by others and no findings added.</p>}
      </div>
    </div>
  );
}

function ContributionRow({ c }: { c: Summary }) {
  return (
    <Collapsible className="group/c border-t first:border-t-0">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-2 py-2.5 text-left text-[13px]">
        <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/c:rotate-90" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <Muted>{c.date}</Muted> <b>{c.repo}</b> <span className={cn(c.kind === 'branch' && 'font-mono text-[0.92em] break-all')}>{c.label}</span>{' '}
          <Muted>· {num(c.code_added)} code lines</Muted>
          {c.flags.length > 0 && (
            <span className="mt-1 flex flex-wrap gap-1">
              {c.flags.map((f: Summary, i: number) => <ToneBadge key={i} tone={FLAG_TONE[f.level]} className="font-medium whitespace-normal">{f.text}</ToneBadge>)}
            </span>
          )}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pl-6"><ContributionBody c={c} /></CollapsibleContent>
    </Collapsible>
  );
}

export function Contributions({ p }: { p: Summary }) {
  const [f, setF] = useState('all');
  const ct = p.contributions;
  if (!ct || !ct.list.length) return null;
  const s = ct.summary || {};
  const list: Summary[] = ct.list;
  const counts = Object.fromEntries(FILTERS.map(([id]) => [id, list.filter((c) => matches(c, id)).length]));
  const shown = list.filter((c) => matches(c, f));
  return (
    <Section title="Contribution reviews, last 12 months" wide id="contribs">
      <Tiles>
        <MetricTile label="Changes reviewed" value={num(s.changes)} meaning={`${num(s.flagged)} with a red flag`} />
        <MetricTile label="Cleaned up by others" value={s.cleanup_pct == null ? '—' : pct(s.cleanup_pct)} band={s.cleanup_pct >= 25 ? 'warn' : 'na'}
          meaning={`${num(s.cleanup_lines)} of ${num(s.code_added)} lines, changes 90+ days old`} />
        <MetricTile label="…in fixes" value={s.cleanup_lines ? pct((100 * s.cleanup_fix_lines) / s.cleanup_lines) : '—'} meaning={`${num(s.cleanup_fix_lines)} lines; the rest is later change`} />
        <MetricTile label="Changes needing cleanup" value={num(s.needed_cleanup)} band={s.needed_cleanup ? 'warn' : 'na'}
          meaning={`25%+ rewritten by others, of ${num(s.closed_changes)} old enough`} />
        <MetricTile label="Reverted" value={num(s.reverted)} band={s.reverted ? 'warn' : 'na'} meaning={`${num(s.with_bugs)} with a production bug traced`} />
        <MetricTile label="Cleanup done for others" value={num(s.done_for_others_lines)} band="good" meaning="lines of others’ recent changes they rewrote" />
      </Tiles>
      <ToggleGroup type="single" spacing={2} aria-label="Filter contributions" className="mb-2 flex-wrap" value={f} onValueChange={(v) => v && setF(v)}>
        {FILTERS.map(([id, label]) => (
          <ToggleGroupItem key={id} value={id} size="sm" className={chip}>{label}<span className="ml-1 font-semibold tabular-nums">{num(counts[id])}</span></ToggleGroupItem>
        ))}
      </ToggleGroup>
      <div>{shown.map((c, i) => <ContributionRow key={`${c.date}-${c.repo}-${c.label}-${i}`} c={c} />)}</div>
      <Note>
        A change is a merged feature branch, or one day’s direct commits. Cleanup by others: lines of the change that someone else rewrote or deleted within
        90 days (blame, whitespace and formatting skipped; commits inside the same change don’t count). A rewrite is a fix when its subject has a fix word or
        it is linked to a production bug; the rest is often a later requirement change, not a mistake, so read the commits before drawing a conclusion.
        Changes under 90 days old are still open and don’t count toward the rate. Flags are things to look at, not grades.
      </Note>
    </Section>
  );
}
