// The Summary tab: how the repository is and what to do first. The report card
// (one grade, each category's weakest measure), a few headline numbers, the
// ranked "Fix these first" list and the AI review. Every measure behind the
// grades opens on demand, at its own address.
import { useMemo, useState } from 'react';

import { GradeDetailDialog } from '@/components/grade-detail';
import { GradeStanding } from '@/components/grade-standing';
import { Grid, Link, num } from '@/components/kit';
import { type Band, MetricTile } from '@/components/metric-tile';
import { type GradeDetailAddress, detail, fromRoute, standing, toRoute } from '@/lib/grade-presenter';
import { glossary } from '@/lib/glossary';
import { METRICS, Trend } from '@/lib/grading';
import { leadCount } from '@/lib/lead-count';
import { format, replace } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import { StepCard, useRepo } from './parts';
import { type RepoRoute, categoryRoute } from './repo-page';
import { ActionItemsSection } from './summary-actions';
import { ArchitectureReviewCard, NarrativeCard } from './summary-report';

const monthYear = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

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
  return <span className={cn('text-fine font-semibold tabular-nums', tone || 'text-muted-foreground')} title="Since the previous audit">{up ? '▲' : '▼'} {metricFmt(id)(Math.abs(value - previous))}</span>;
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
      label={label} value={metricFmt(id)(value)} band={band} explain={glossary.lookup({ id, density: 'line' }) ? id : undefined} meaning={meaning} href={href}
      aside={<><Delta id={id} value={value} previous={previous} />{series && <Spark series={series} />}</>}
    />
  );
}

export function SummaryTab({ route, data }: { route: RepoRoute; data: Dataset }) {
  const { repo, s, actions } = useRepo();
  const t = data.reports.targets.find((x) => x.target === repo.name)!;
  const st = useMemo(() => standing(s), [s]);
  // The measures open at their own address, so the view can be bookmarked or handed on.
  const [open, setOpen] = useState<GradeDetailAddress | null>(() => fromRoute(route));
  const shown = open ? detail(open, data, glossary) : null;
  const openDetail = (a: GradeDetailAddress) => { setOpen(a); replace(toRoute(a)); };
  const closeDetail = () => { setOpen(null); replace({ view: 'repo', repo: repo.name, tab: 'summary' }); };

  const pts = Trend.points(t).filter((p) => p.code != null);
  const sm = Trend.summary(t);
  const scope = { repos: [repo.name], sources: ['likely' as const], status: ['open' as const] };
  const high = leadCount.tally({ ...scope, confidence: ['high'] }, data);
  const medium = leadCount.tally({ ...scope, confidence: ['medium'] }, data);
  const highN = high.available ? high.count : 0;
  const mediumN = medium.available ? medium.count : 0;
  const prev = repo.previous;
  const metricTile = (id: string, label: string, meaning: string) => {
    const m = METRICS.find((x) => x.id === id)!;
    const v = m.get(s);
    return <Tile id={id} label={label} value={v ?? null} band={v == null || !m.band ? 'na' : m.band(v)} previous={prev ? m.get(prev) ?? null : null} meaning={meaning} />;
  };

  return (
    <>
      <div className="mb-4 grid items-start gap-4 min-[1000px]:grid-cols-[minmax(0,1.5fr)_minmax(260px,1fr)]">
        <GradeStanding standing={st} onOpen={openDetail} evidenceHref={(id) => format(categoryRoute(repo.name, id))} />
        <div>
          <div className="mb-1.5 grid gap-2 min-[480px]:grid-cols-2 sm:gap-3">
            <Tile
              id="trend" label="Code grade over time" value={sm.delta == null ? null : sm.last.code}
              band={sm.delta == null ? 'na' : sm.delta >= 0.15 ? 'good' : sm.delta <= -0.15 ? 'bad' : 'na'}
              previous={sm.delta == null ? null : sm.base.code} series={pts.map((p) => p.code)}
              meaning={sm.delta == null ? 'Only one audit so far' : `GPA, compared with ${monthYear(sm.base.date)}`}
            />
            {high.available && (
              <Tile
                id="leads" label="Likely bugs to check" value={highN + mediumN} band={highN ? 'bad' : mediumN ? 'warn' : 'good'}
                meaning={`${highN} high, ${mediumN} medium confidence → Bugs`}
                href={format({ view: 'bugs', filters: { repos: [repo.name], sources: ['likely'], confidence: ['high', 'medium'], status: ['open'] } })}
              />
            )}
            {metricTile('secrets', 'Secrets in current code', 'each one should be rotated')}
            {metricTile('sloc', 'Production lines of code', 'size, for context')}
          </div>
          <p className="text-fine"><Link href={format({ view: 'repo', repo: repo.name, tab: 'history' })}>Full history →</Link></p>
        </div>
      </div>
      <Grid>
        <ActionItemsSection list={actions} open={route.section?.startsWith('action-') ? route.section.slice('action-'.length) : undefined} />
        {s.results?.narrative && <StepCard name="narrative" title="Plain-language review" body={NarrativeCard} wide />}
        {s.results?.architecture_review && <StepCard name="architecture_review" title="Architecture review" body={ArchitectureReviewCard} wide />}
      </Grid>
      <GradeDetailDialog shown={shown} onClose={closeDetail} />
    </>
  );
}
