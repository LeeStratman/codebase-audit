// The Summary tab: how the repository is and what to do first. The overall
// grade and each category's weakest measure, a few headline numbers, the
// ranked "Fix these first" list, the AI review and the full report card.
import { GradeBadge, toGrade } from '@/components/grade-badge';
import { Fold, Grid, Link, ToneBadge, num } from '@/components/kit';
import { type Band, MetricTile } from '@/components/metric-tile';
import { Card } from '@/components/ui/card';
import { type CategoryGrade, METRICS, Trend, explanation, gradeTarget, reportCard } from '@/lib/grading';
import { format } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

import { StepCard, useRepo } from './parts';
import { type RepoRoute, categoryRoute } from './repo-page';
import { FixFirstSection } from './summary-fixfirst';
import { NarrativeCard, ReportCard } from './summary-report';

const monthYear = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

function worstMeasure(c: CategoryGrade) {
  const graded = c.measures.filter((m) => m.pts != null);
  if (!graded.length) return c.notGraded || 'Not measured in this audit.';
  const w = graded.slice().sort((a, b) => a.pts! - b.pts!)[0];
  if (w.pts === 4) return 'Every measure meets its target.';
  return `${w.label}: ${w.fmt(w.value!)} (A needs ${gradeTarget(w)})`;
}

/** Which way is better for a metric, read from its colour band. */
function betterDir(id: string) {
  const m = METRICS.find((x) => x.id === id);
  if (!m?.band) return null;
  return m.band(0) === 'good' ? 'low' : m.band(1e9) === 'good' ? 'high' : null;
}

function metricFmt(id: string) {
  const def = METRICS.find((x) => x.id === id);
  return (v: number | null | undefined) => (v == null ? '—' : def ? (def.fmt ? def.fmt(v) : num(v, def.digits)) : num(v, 2));
}

/** The change since the previous audit, green or red by which way is better. */
function Delta({ id, value, previous }: { id: string; value: number | null | undefined; previous: number | null | undefined }) {
  if (previous == null || value == null || Math.abs(value - previous) <= 1e-9) return null;
  const up = value > previous;
  const dir = betterDir(id);
  const tone = dir == null ? '' : (dir === 'high') === up ? 'text-good' : 'text-bad';
  return <span className={cn('text-xs font-semibold tabular-nums', tone || 'text-muted-foreground')} title="Since the previous audit">{up ? '▲' : '▼'} {metricFmt(id)(Math.abs(value - previous))}</span>;
}

function Spark({ series }: { series: (number | null)[] }) {
  const v = series.filter((x): x is number => x != null);
  if (v.length < 2) return null;
  const W = 64, H = 22, P = 2;
  const lo = Math.min(...v), hi = Math.max(...v);
  const x = (i: number) => P + (i * (W - 2 * P)) / (series.length - 1);
  const y = (n: number) => P + (H - 2 * P) * (hi === lo ? 0.5 : 1 - (n - lo) / (hi - lo));
  let d = '';
  series.forEach((n, i) => { if (n != null) d += `${d && series[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(n).toFixed(1)}`; });
  const last = series.length - 1;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" className="ml-auto text-series-1">
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} />
      {series[last] != null && <circle cx={x(last)} cy={y(series[last]!)} r={2.2} fill="currentColor" />}
    </svg>
  );
}

function Tile({ id, label, value, band = 'na', previous, series, meaning, href }: {
  id: string; label: string; value: number | null | undefined; band?: Band; previous?: number | null;
  series?: (number | null)[]; meaning: string; href?: string;
}) {
  return (
    <MetricTile
      label={label} value={metricFmt(id)(value)} band={band} explain={explanation(id) ? id : undefined} meaning={meaning} href={href}
      aside={<><Delta id={id} value={value} previous={previous} />{series && <Spark series={series} />}</>}
    />
  );
}

export function SummaryTab({ data }: { route: RepoRoute; data: Dataset }) {
  const { repo, s } = useRepo();
  const t = data.reports.targets.find((x) => x.target === repo.name)!;
  const rc = reportCard(s);
  const graded = rc.cats.filter((c) => c.pts != null);
  const best = graded.slice().sort((a, b) => b.pts! - a.pts!)[0];
  const worst = graded.slice().sort((a, b) => a.pts! - b.pts!)[0];
  const pts = Trend.points(t).filter((p) => p.code != null);
  const sm = Trend.summary(t);
  const leads = ((data.bugrisk?.leads || []) as Summary[]).filter((l) => l.target === repo.name && !['not_a_bug', 'fixed'].includes(l.triage));
  const high = leads.filter((l) => l.confidence === 'high').length;
  const medium = leads.filter((l) => l.confidence === 'medium').length;
  const prev = repo.previous;
  const metricTile = (id: string, label: string, meaning: string) => {
    const m = METRICS.find((x) => x.id === id)!;
    const v = m.get(s);
    return <Tile id={id} label={label} value={v ?? null} band={v == null || !m.band ? 'na' : m.band(v)} previous={prev ? m.get(prev) ?? null : null} meaning={meaning} />;
  };

  return (
    <>
      <div className="mb-4 grid items-start gap-4 min-[1000px]:grid-cols-[minmax(0,1.5fr)_minmax(260px,1fr)]">
        <Card className="min-w-0 gap-0 px-5 py-4 shadow-none">
          <div className="mb-3.5 flex items-center gap-3.5">
            <GradeBadge grade={rc.gpa == null ? null : toGrade(rc.overall)} gpa={rc.gpa} label="Overall" size="xl" explain="overall" />
            <div>
              <h2 className="mb-0.5 text-base font-semibold">Overall grade {rc.overall}</h2>
              <p className="text-[13px] leading-relaxed">
                {rc.gpa == null ? 'Not enough measured to grade.' : `GPA ${rc.gpa.toFixed(2)} of 4.`}
                {best && worst && best !== worst
                  ? ` Strongest in ${best.label.toLowerCase()} (${best.letter}), weakest in ${worst.label.toLowerCase()} (${worst.letter}).` : ''}
              </p>
            </div>
          </div>
          <ul className="grid gap-x-4.5 gap-y-0.5 sm:grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
            {rc.cats.map((c) => (
              <li key={c.id} className="flex items-start gap-2.5 border-t py-2">
                <GradeBadge grade={c.pts == null ? null : toGrade(c.letter)} label={c.label} explain={c.id} className="mt-px" />
                <div className="min-w-0">
                  <Link href={format(categoryRoute(repo.name, c.id))}><b>{c.label}</b></Link>
                  {c.capped && <> <ToneBadge tone="warn" title={`Held down by: ${c.cappedBy}`}>capped</ToneBadge></>}
                  <div className="text-xs text-muted-foreground">{worstMeasure(c)}</div>
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <div>
          <div className="mb-1.5 grid gap-2 min-[480px]:grid-cols-2 sm:gap-3">
            <Tile
              id="trend" label="Code grade over time" value={sm.delta == null ? null : sm.last.code}
              band={sm.delta == null ? 'na' : sm.delta >= 0.15 ? 'good' : sm.delta <= -0.15 ? 'bad' : 'na'}
              previous={sm.delta == null ? null : sm.base.code} series={pts.map((p) => p.code)}
              meaning={sm.delta == null ? 'Only one audit so far' : `GPA, compared with ${monthYear(sm.base.date)}`}
            />
            {data.bugrisk && (
              <Tile
                id="leads" label="Likely bugs to check" value={high + medium} band={high ? 'bad' : medium ? 'warn' : 'good'}
                meaning={`${high} high, ${medium} medium confidence → Bugs`}
                href={format({ view: 'bugs', filters: { repos: [repo.name], sources: ['likely'], confidence: ['high', 'medium'], status: ['open'] } })}
              />
            )}
            {metricTile('secrets', 'Secrets in current code', 'each one should be rotated')}
            {metricTile('sloc', 'Production lines of code', 'size, for context')}
          </div>
          <p className="text-xs"><Link href={format({ view: 'repo', repo: repo.name, tab: 'history' })}>Full history →</Link></p>
        </div>
      </div>
      <Grid>
        <FixFirstSection s={s} />
        {s.results?.narrative && <StepCard name="narrative" title="Plain-language review" body={NarrativeCard} wide />}
      </Grid>
      <div className="mt-4">
        <Fold label={<span className="text-sm font-semibold text-foreground">Every measure behind the grade, with its target</span>}>
          <ReportCard s={s} />
        </Fold>
      </div>
    </>
  );
}
