// Compare: every current contributor, named, side by side on each measure.
// Report-card measures are drawn against the team's middle half and median;
// volume measures as a share of the team total (former colleagues and everyone
// without a profile combined); quarterly series as one line per person.
import { type BandPoint, Explain, QuarterChart } from '@/components/charts';
import { Callout, Fold, Grid, Legend, Link, Note, Section, type SwatchKind, Tip, num, pct } from '@/components/kit';
import { SimpleTable } from '@/components/simple-table';
import type { Contributors, Summary } from '@/lib/store';

import { personHref } from './contributors-tab';

const AREAS = ['Code quality', 'Reliability', 'Testing', 'Process'];
const PERCENT = new Set(['rework', 'cleanup', 'tests', 'traceability']);
const POSITION: Record<string, string> = { strength: 'Strength', typical: 'Typical', growth: 'Growth area' };
const QUARTERS = 12;

// Plain-English summary under each chart: what it shows and the catch.
const EXPLAIN: Record<string, string | ((spec: MeasureSpec) => string)> = {
  code_findings: 'How much the audit tools flag in the code this person has in production today, per 1,000 of their lines. Issues are weighted: correctness or security 3, maintainability 2, style 1. Whoever last edited a line owns its issues, so editing old code can inherit them.',
  change_added: 'When this person changes code, how many new issues the tools find afterwards that weren’t there before, per 1,000 lines changed (last 24 months). This is what their changes introduced, not what they inherited.',
  change_removed: 'The other side of the same changes: how many existing issues their changes cleaned up in code someone else wrote, or code older than the history measured, per 1,000 lines changed. Higher means they tend to leave code better than they found it. Fixing an issue they added themselves in an earlier change doesn’t count here (it cancels that addition in the net instead), nor does moving code to another file. Issues in files they deleted are counted under “retired”.',
  change_retired: 'Issues that went away because this person deleted the files they were in, per 1,000 lines changed. Retiring an old feature can clear a lot at once, so one change can drive this figure. It’s kept apart from “removed” because the code was deleted, not fixed.',
  defect_rate: 'For every 100 changes this person made, how many were traced to a production bug. Few bugs can be linked to the code that caused them, so this undercounts for everyone.',
  fixes_others: 'For every 100 changes this person made, how many fixed a production bug in code someone else wrote. Higher means more time spent fixing what others shipped.',
  rework: 'Of the code they added in the last 12 months, the share they rewrote themselves within 21 days. Some of this is normal iteration. A high share can mean work went out before it was settled.',
  cleanup: 'Of the code they added in the last 12 months, the share someone else rewrote or deleted within 90 days. Lower means their code tends to stay as written.',
  tests: 'The share of their changes in the last 12 months that also touched test files.',
  traceability: 'The share of their feature-sized changes (20+ lines) in the last 12 months that carry a Jira key, so the work can be traced back to a ticket.',
  prod: 'Of all the code running in production today, the share each person wrote, as git blame credits it. It shows who knows the code now, not who worked hardest. Imported and generated code is left out.',
  added: 'Of every line ever added across these repositories (vendor and build files left out), each person’s share. Lines later deleted or rewritten still count.',
  resolved: 'Each person’s share of all completed Jira issues, weighted by severity (3, 2 or 1) and split evenly when several people worked on one issue.',
  fixed: (spec) => `Each person’s share of the production bugs fixed in code someone else wrote. There are only ${num(spec.total)} such bugs in total, so a single bug moves a share a lot.`,
  'cmp-changes': 'How many changes each person made per quarter. A change is a merged feature branch, or a day’s direct commits on one repository, so one big feature and one small fix both count as one.',
  'cmp-resolved': 'Each line is one person’s severity-weighted Jira issues resolved per quarter. The grey band is where the middle half of the team landed that quarter, so a line above it means more resolved than most.',
  'cmp-defects': 'For each quarter, production defects traced to that person’s changes per 100 changes, averaged over the last four quarters so one bad quarter doesn’t spike the line. Lines falling to 0 near the right are partly because recent bugs haven’t been found yet.',
};

type Basis = { count: number; unit: string };
type Row = { name: string; value: number | null; raw?: number; basis: Basis[]; position: string | null; formerPeople?: number; other?: boolean };
type MeasureSpec = {
  id: string; label: string; area?: string; better: 'low' | 'high' | null; mode: 'band' | 'share';
  band: { median: number; p25: number; p75: number; n: number } | null; total: number | null; format: 'percent' | 'number'; rows: Row[];
};
type TrendSpec = { id: string; label: string; series: { name: string; points: { quarter: string; value: number | null }[] }[]; band: BandPoint[] | null; digits: number; note: string };

function ExplainFor({ spec }: { spec: { id: string; total?: number | null } }) {
  const e = EXPLAIN[spec.id];
  return e ? <Explain>{typeof e === 'function' ? e(spec as MeasureSpec) : e}</Explain> : null;
}

const fmt = (spec: Pick<MeasureSpec, 'format'> | null, v: number | null | undefined) =>
  (v == null ? '—' : spec?.format === 'percent' ? pct(v) : num(v, v < 10 ? 2 : 1));
const basisText = (basis: Basis[]) => basis.map((b) => `${num(b.count)} ${b.unit}`).join(', ');

// ---- one measure: a row per person on a shared scale ----------------------------

function MeasureChart({ spec, people }: { spec: MeasureSpec; people: Set<string> }) {
  const W = 540, L = 170, R = 64, ROW = 26, T = 6;
  const H = T + spec.rows.length * ROW + 18;
  const share = spec.mode === 'share';
  const vals = spec.rows.map((r) => r.value).filter((v): v is number => v != null);
  if (spec.band) vals.push(spec.band.p75);
  const max = (share ? Math.max(...vals, 0) : Math.max(...vals, 0) * 1.1) || 1;
  const x = (v: number) => L + (W - L - R) * Math.min(1, v / max);
  const y = (i: number) => T + i * ROW + ROW / 2;
  const top = T, bottom = T + spec.rows.length * ROW;
  const dir = spec.better === 'low' ? 'Lower is better' : spec.better === 'high' ? 'Higher is better' : 'Volume, not a score';
  const nameOf = (r: Row) => (r.formerPeople != null ? `${r.name} (${r.formerPeople})` : r.name);

  return (
    <div className="min-w-0">
      <h3 className="text-[13px] font-semibold">{spec.label}</h3>
      <p className="mt-0.5 mb-1.5 text-fine text-muted-foreground">
        {dir}{spec.mode === 'band' && !spec.band && ' · no team band: too few people with enough data'}
      </p>
      <ExplainFor spec={spec} />
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={spec.label}>
        {[0, max / 2, max].map((v) => (
          <g key={v}>
            <line x1={x(v)} x2={x(v)} y1={top} y2={bottom} className="stroke-grid-line" />
            <text x={x(v)} y={H - 4} textAnchor="middle" className="fill-muted-foreground text-axis">
              {share || spec.format === 'percent' ? `${num(v, 0)}%` : num(v, v < 10 ? 1 : 0)}
            </text>
          </g>
        ))}
        {spec.mode === 'band' && spec.band && (
          <>
            <rect x={x(spec.band.p25)} y={top} width={Math.max(1, x(spec.band.p75) - x(spec.band.p25))} height={bottom - top} rx={3} className="fill-band" />
            <line x1={x(spec.band.median)} x2={x(spec.band.median)} y1={top} y2={bottom} strokeWidth={2} strokeDasharray="4 3" className="stroke-band-line" />
          </>
        )}
        {spec.rows.map((r, i) => {
          const name = nameOf(r);
          const label = <text x={L - 10} y={y(i) + 4} textAnchor="end" className="fill-foreground text-axis">{name}</text>;
          if (r.value == null) {
            return <g key={name}>{label}<text x={L} y={y(i) + 4} className="fill-muted-foreground text-axis italic">not enough data</text></g>;
          }
          const tip = [
            share ? `${fmt(null, r.raw)} of ${fmt(null, spec.total)} · ${pct(r.value)} of the team` : fmt(spec, r.value),
            r.position ? `Position: ${POSITION[r.position]}` : '',
            r.basis.length ? `Measured from ${basisText(r.basis)}` : '',
            spec.band ? `Team median ${fmt(spec, spec.band.median)}, middle half ${fmt(spec, spec.band.p25)}–${fmt(spec, spec.band.p75)} (${spec.band.n} people)` : '',
          ].filter(Boolean).join('\n');
          const end = share ? x(r.value) : x(r.value) + 6;
          const grey = r.formerPeople != null || r.other;
          return (
            <Tip key={name} title={name} body={tip}>
              <g tabIndex={0} className="group/row outline-none">
                <rect x={0} y={y(i) - ROW / 2} width={W} height={ROW} className="fill-transparent group-hover/row:fill-foreground/5 group-focus/row:fill-foreground/5" />
                {label}
                {share
                  ? <rect x={L} y={y(i) - 6} width={Math.max(2, x(r.value) - L)} height={12} rx={4} className={grey ? 'fill-band-line' : 'fill-series-1'} />
                  : <circle cx={x(r.value)} cy={y(i)} r={6} strokeWidth={2} className="fill-series-1 stroke-card" />}
                <text x={end + 6} y={y(i) + 4} className="fill-muted-foreground text-axis tabular-nums">{share ? pct(r.value) : fmt(spec, r.value)}</text>
              </g>
            </Tip>
          );
        })}
      </svg>
      <Fold>
        <SimpleTable
          headers={['Contributor', share ? 'Value (share)' : 'Value', 'Position', 'Measured from']}
          rows={spec.rows.map((r) => [
            r.formerPeople != null || !people.has(r.name) ? r.name : <Link href={personHref(r.name)}>{r.name}</Link>,
            share ? `${fmt(null, r.raw)} (${pct(r.value)})` : r.value == null ? 'not enough data' : fmt(spec, r.value),
            r.position ? POSITION[r.position] : '', basisText(r.basis),
          ])}
          text={[3]} wrap={[3]}
        />
      </Fold>
    </div>
  );
}

// ---- one quarterly series: a line per person over the team band -----------------

function TrendChart({ spec }: { spec: TrendSpec }) {
  const qs = [...new Set(spec.series.flatMap((s) => s.points.map((p) => p.quarter)))].sort().slice(-QUARTERS);
  const bmap = new Map((spec.band || []).map((b) => [b.quarter, b]));
  const series = spec.series.map((s, k) => ({
    name: s.name, style: ((k % 4) + 1) as 1 | 2 | 3 | 4, values: new Map(s.points.map((p) => [p.quarter, p.value])),
  }));
  const any = qs.some((q) => series.some((s) => s.values.get(q) != null) || bmap.get(q)?.p75 != null);
  if (!qs.length || !any) return <Section title={spec.label}><p className="text-fine text-muted-foreground">Not enough data yet.</p></Section>;
  const d = spec.digits;
  const legend: [SwatchKind, string][] = [
    ...series.map((s) => [s.style, s.name] as [SwatchKind, string]),
    ...(spec.band ? [['med', 'Team median'], ['band', 'Middle half of the team']] as [SwatchKind, string][] : []),
  ];
  const rows = qs.slice().reverse().map((q) => {
    const b = bmap.get(q);
    return [q, ...series.map((s) => num(s.values.get(q) ?? null, d)),
      ...(spec.band ? [b ? num(b.median, d) : '—', b ? `${num(b.p25, d)}–${num(b.p75, d)}` : '—'] : [])];
  });
  return (
    <Section title={spec.label}>
      <ExplainFor spec={spec} />
      <Legend items={legend} />
      <QuarterChart title={spec.label} quarters={qs} series={series} band={bmap} digits={d} labelled={series.length <= 4} size={{ W: 560, H: 230 }} />
      <Note>{spec.note}</Note>
      <Fold>
        <SimpleTable headers={['Quarter', ...series.map((s) => s.name), ...(spec.band ? ['Team median', 'Middle half'] : [])]} rows={rows} />
      </Fold>
    </Section>
  );
}

// ---- data: the specs the charts draw from ----------------------------------------

function bandSpecs(contrib: Contributors): MeasureSpec[] {
  const people: Summary[] = contrib.people;
  const first: Summary[] = people[0]?.report_card?.measures || [];
  return first.map((m) => ({
    id: m.id, label: m.label, area: m.area, better: m.better, mode: 'band', band: m.band, total: null,
    format: PERCENT.has(m.id) ? 'percent' : 'number',
    rows: people.map((p) => {
      const pm = p.report_card.measures.find((x: Summary) => x.id === m.id) || {};
      return { name: p.name, value: pm.value ?? null, basis: pm.basis || [], position: pm.position ?? null };
    }),
  }));
}

function shareSpec(id: string, label: string, rowsIn: { name: string; raw: number; formerPeople?: number }[], total: number | undefined): MeasureSpec | null {
  if (!total) return null;
  // One order on every chart: people by name, the combined group last.
  const sorted = rowsIn.slice().sort((a, b) => Number(a.formerPeople != null) - Number(b.formerPeople != null) || a.name.localeCompare(b.name));
  const named = sorted.filter((r) => r.formerPeople == null);
  const rows: Row[] = sorted.map((r) => ({ ...r, value: Math.round((1000 * r.raw) / total) / 10, basis: [], position: null }));
  if (!sorted.some((r) => r.formerPeople != null)) {
    const rest = total - named.reduce((a, r) => a + r.raw, 0);
    if (rest > 0.05) rows.push({ name: 'Everyone else', raw: rest, value: Math.round((1000 * rest) / total) / 10, basis: [], position: null, other: true });
  }
  return { id, label, better: null, mode: 'share', band: null, total, format: 'number', rows };
}

function volumeSpecs(contrib: Contributors): (MeasureSpec | 'missing' | null)[] {
  const cc = contrib.team.code_contribution;
  const vt = contrib.team.volume_totals;
  const row = (r: Summary, key: string) => ({ name: r.name, raw: r[key], formerPeople: r.people ?? undefined });
  const people: Summary[] = contrib.people;
  return [
    cc ? shareSpec('prod', 'Lines in production today', cc.rows.map((r: Summary) => row(r, 'lines_in_production')), cc.lines_in_production) : null,
    cc ? shareSpec('added', 'Lines added (all time)', cc.rows.map((r: Summary) => row(r, 'lines_added')), cc.lines_added) : null,
    vt ? shareSpec('resolved', 'Issues resolved (weighted, all time)', people.map((p) => ({ name: p.name, raw: p.issues_resolved_weighted })), vt.issues_resolved_weighted) : 'missing',
    vt ? shareSpec('fixed', 'Production bugs fixed in code others wrote (all time)', people.map((p) => ({ name: p.name, raw: p.production_bugs_fixed_in_others_code })), vt.production_bugs_fixed_in_others_code) : 'missing',
  ];
}

function trendSpecs(contrib: Contributors): TrendSpec[] {
  const series = (key: string) => contrib.people.map((p: Summary) => ({
    name: p.name, points: p.by_quarter.map((q: Summary) => ({ quarter: q.quarter, value: q[key] })),
  }));
  const bands = contrib.team.bands || {};
  return [
    { id: 'cmp-changes', label: 'Changes per quarter', series: series('changes'), band: null, digits: 0, note: 'Volume, not a score. No team band.' },
    {
      id: 'cmp-resolved', label: 'Issues resolved per quarter (weighted)', series: series('issues_resolved_weighted'), band: bands.issues_resolved_weighted || null, digits: 1,
      note: 'Severity 3/2/1, split across contributors. Band: everyone active that quarter, former colleagues included.',
    },
    {
      id: 'cmp-defects', label: 'Production defects per 100 changes (rolling 4 quarters)', series: series('defects_per_100_changes_4q'), band: bands.defects_per_100_changes_4q || null, digits: 1,
      note: 'Lower is better. Counted in the quarter the defect was introduced, so recent quarters can still rise.',
    },
  ];
}

// ---- the page -------------------------------------------------------------------------

const ChartGrid = ({ children }: { children: React.ReactNode }) => (
  <div className="grid gap-x-7 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(380px,1fr))]">{children}</div>
);

export function CompareTab({ contrib }: { contrib: Contributors }) {
  const specs = bandSpecs(contrib);
  const people = new Set(contrib.people.map((p) => p.name));
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        {num(contrib.people.length)} current contributors · generated {new Date(contrib.generated).toLocaleString()}
      </p>
      <Callout>
        Every current contributor, named, side by side. These numbers start a conversation; they are not a verdict. Each one comes from a narrow slice of
        the work, and difficulty, reviews, mentoring and design work don’t show up here. Hover a value to see what it was measured from. A small basis is a
        weak signal.
      </Callout>
      <Legend
        className="mb-3"
        items={[['dot', 'Contributor'], ['med', 'Team median'], ['band', 'Middle half of the team (everyone with enough data, former colleagues included)']]}
      />
      <Grid>
        {AREAS.map((area) => {
          const ms = specs.filter((s) => s.area === area);
          return ms.length ? (
            <Section key={area} title={area} wide>
              <ChartGrid>{ms.map((s) => <MeasureChart key={s.id} spec={s} people={people} />)}</ChartGrid>
            </Section>
          ) : null;
        })}
        <Section title="Volume" wide>
          <ChartGrid>
            {volumeSpecs(contrib).map((s, i) => (s === 'missing'
              ? <p key={i} className="text-[0.92em] text-muted-foreground">Re-run <code className="font-mono">bin/contributors analyze</code> to add issues resolved and bugs fixed.</p>
              : s && <MeasureChart key={s.id} spec={s} people={people} />))}
          </ChartGrid>
          <Note>Share of the team total. Former colleagues and anyone without a profile are combined. Volume says nothing about difficulty or quality.</Note>
        </Section>
        {trendSpecs(contrib).map((s) => <TrendChart key={s.id} spec={s} />)}
      </Grid>
    </>
  );
}
