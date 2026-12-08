// The History tab: the repository's report card over time (quarter-end
// snapshots from bin/trend plus each audit, graded on today's thresholds),
// and the list of audit runs. Trend.points and Trend.summary (src/lib/grading/trend.ts) are the model.
import { useState } from 'react';

import { GradeBadge, toGrade } from '@/components/grade-badge';
import { Fold, Grid, Muted, Note, Section, num } from '@/components/kit';
import { SimpleTable } from '@/components/simple-table';
import { CATEGORIES, type CategoryGrade, LETTERS, type Measure, type ReportCard, Trend, type TrendPoint, gpaLetter, step } from '@/lib/grading';
import type { Dataset, Target } from '@/lib/store';
import { cn } from '@/lib/utils';

import { useRepo } from './parts';
import type { RepoRoute } from './repo-page';

type Point = TrendPoint & { rc: ReportCard & { cats: CategoryGrade[] } };

const LIVE = new Set(['performance', 'accessibility']);
const STEADY = 0.15;
const DAY = 86400000;
const monthLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
const shortLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: '2-digit' });
const DIR_TEXT = { good: 'text-good', bad: 'text-bad', steady: 'text-muted-foreground', na: '' };

/** The point to compare today with: the newest at least a year older than the latest, else the oldest. */
function baseline(pts: Point[]) {
  if (pts.length < 2) return null;
  const last = Date.parse(pts[pts.length - 1].date);
  const older = pts.slice(0, -1).filter((p) => last - Date.parse(p.date) >= 365 * DAY);
  return older.length ? older[older.length - 1] : pts[0];
}

function direction(delta: number | null) {
  if (delta == null) return { cls: 'na' as const, word: '—', arrow: '' };
  if (delta >= STEADY) return { cls: 'good' as const, word: 'better', arrow: '▲' };
  if (delta <= -STEADY) return { cls: 'bad' as const, word: 'worse', arrow: '▼' };
  return { cls: 'steady' as const, word: 'steady', arrow: '▶' };
}

const catTitle = (c: CategoryGrade) => c.measures.filter((m) => m.pts != null).map((m) => `${m.label}: ${m.fmt(m.value!)} (${LETTERS[m.pts!]})`).join('\n') || 'Not graded';

/** Latest against the baseline: ▲ better, ▼ worse, by which way the measure improves.
 *  Changes under `eps` read as the same. */
function ChangeCell({ a, b, better, eps = 1e-9 }: { a: number | null | undefined; b: number | null | undefined; better: 'low' | 'high'; eps?: number }) {
  if (a == null || b == null) return <td className="px-2 py-1.5 text-center text-muted-foreground">—</td>;
  const d = b - a;
  if (Math.abs(d) < eps) return <td className="px-2 py-1.5 text-center text-muted-foreground">same</td>;
  const improved = better === 'low' ? d < 0 : d > 0;
  return <td className={cn('px-2 py-1.5 text-center', improved ? 'text-good' : 'text-bad')} title={`${improved ? 'Better' : 'Worse'} than at the baseline`}>{improved ? '▲' : '▼'}</td>;
}

const Dot = () => <Muted>·</Muted>;
const valueTone = (pts: number | null) => (pts == null ? '' : pts >= 3 ? 'text-good' : pts === 2 ? 'text-warn' : 'text-bad');

function Chart({ pts }: { pts: Point[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 190, L = 30, R = 16, T = 12, B = 26;
  const t0 = Date.parse(pts[0].date), t1 = Date.parse(pts[pts.length - 1].date);
  const x = (p: Point) => L + (t1 === t0 ? (W - L - R) / 2 : ((Date.parse(p.date) - t0) / (t1 - t0)) * (W - L - R));
  const y = (v: number) => T + (H - T - B) * (1 - v / 4);
  const drawn = pts.filter((p) => p.code != null);
  const path = drawn.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.code!).toFixed(1)}`).join('');
  const xs = pts.map(x);
  // Labels every few points from the latest, skipping any that would overlap the one before.
  const every = Math.ceil(pts.length / 7);
  const labels: number[] = [];
  pts.forEach((_, i) => {
    if ((pts.length - 1 - i) % every !== 0) return;
    if (labels.length && xs[i] - xs[labels[labels.length - 1]] < 44) labels.pop();
    labels.push(i);
  });
  const p = hover == null ? null : pts[hover];
  const worst = p?.rc.cats.filter((c) => !LIVE.has(c.id) && c.pts != null).sort((a, b) => a.pts! - b.pts!)[0];
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img"
        aria-label={`Code grade over time, ${monthLabel(pts[0].date)} to ${monthLabel(pts[pts.length - 1].date)}`}>
        {LETTERS.map((l, i) => (
          <g key={l}>
            <line x1={L} x2={W - R} y1={y(i)} y2={y(i)} className="stroke-grid-line" />
            <text x={L - 8} y={y(i) + 4} textAnchor="end" className="fill-muted-foreground text-axis">{l}</text>
          </g>
        ))}
        <path d={path} fill="none" strokeWidth={2} className="stroke-series-1" />
        {drawn.map((q, i) => <circle key={i} cx={x(q)} cy={y(q.code!)} r={4} strokeWidth={2} className="fill-series-1 stroke-card" />)}
        {labels.map((i) => <text key={i} x={xs[i]} y={H - 7} textAnchor="middle" className="fill-muted-foreground text-axis">{shortLabel(pts[i].date)}</text>)}
        {hover != null && <line x1={xs[hover]} x2={xs[hover]} y1={T} y2={H - B} className="stroke-muted-foreground opacity-50" />}
        {pts.map((_, i) => {
          const a = i ? (xs[i - 1] + xs[i]) / 2 : L - 10;
          const b = i < pts.length - 1 ? (xs[i] + xs[i + 1]) / 2 : W - R + 10;
          return <rect key={i} x={a} y={T} width={b - a} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />;
        })}
      </svg>
      {p && (
        <div
          className="pointer-events-none absolute top-2 min-w-[150px] rounded-md border bg-popover px-2 py-1.5 text-fine text-popover-foreground shadow-md"
          style={{ left: `max(0px, min(calc(${(xs[hover!] / W) * 100}% + 10px), calc(100% - 170px)))` }}
        >
          <b>{p.date}</b> <span className="font-mono text-muted-foreground">{(p.s.sha || '').slice(0, 8)}</span>
          <div className="mt-0.5 flex items-center gap-1">
            Code grade {p.code == null ? '—' : <><GradeBadge grade={toGrade(gpaLetter(p.code))} size="sm" /> {p.code.toFixed(2)}</>}
          </div>
          {worst && <div className="text-muted-foreground">Lowest: {worst.label} {worst.letter}</div>}
          <div className="text-muted-foreground">{p.s.history ? 'Quarter-end snapshot' : 'Regular audit'}</div>
        </div>
      )}
    </div>
  );
}

const th = 'h-8 px-2 text-center text-fine font-medium whitespace-nowrap text-muted-foreground';
const td = 'px-2 py-1.5 text-center whitespace-nowrap tabular-nums';
const tdText = 'px-2 py-1.5 text-left';

function TrendTable({ head, base, pts, children }: { head: string; base: Point; pts: Point[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-fine">
        <thead>
          <tr className="border-b">
            <th className={cn(th, 'text-left')}>{head}</th>
            {pts.map((p, i) => <th key={i} className={th} title={`${p.date} · ${(p.s.sha || '').slice(0, 8)}${p.s.history ? ' · snapshot' : ' · audit'}`}>{shortLabel(p.date)}</th>)}
            <th className={th} title={`Latest compared with ${monthLabel(base.date)}`}>Change</th>
          </tr>
        </thead>
        <tbody className="[&>tr]:border-b [&>tr:last-child]:border-0">{children}</tbody>
      </table>
    </div>
  );
}

function TrendSection({ t }: { t: Target }) {
  const pts = Trend.points(t) as Point[];
  if (pts.length < 2) {
    return (
      <Section title="Trend" wide>
        <p className="text-fine text-muted-foreground">
          {t.history_snapshots
            ? 'No commits on the audited branch in the last two years, so every quarter-end snapshot is the same code as today\'s audit. Nothing to compare yet.'
            : <>Only one audit of this repository so far. Run <code className="font-mono">bin/trend {t.target}</code> to audit how it stood at the end of each of the last eight quarters, then refresh.</>}
        </p>
      </Section>
    );
  }
  const base = baseline(pts.filter((p) => p.code != null)) || pts[0];
  const last = pts[pts.length - 1];
  const delta = base.code != null && last.code != null ? last.code - base.code : null;
  const dir = direction(delta);
  const bi = pts.indexOf(base);
  const mmis = pts.map((p) => step(p.s, 'mmi')?.mmi as number | undefined);

  return (
    <Section
      wide
      title={<>Trend <span className={cn('mx-1.5 text-[13px] font-semibold', DIR_TEXT[dir.cls])}>{dir.arrow} {dir.word}</span></>}
      aside={`code grade ${gpaLetter(base.code)} in ${monthLabel(base.date)} → ${gpaLetter(last.code)} now${delta == null ? '' : ` (${delta > 0 ? '+' : ''}${delta.toFixed(2)})`}`}
    >
      <Chart pts={pts} />
      <TrendTable head="Category" base={base} pts={pts}>
        <tr className="border-b-2!">
          <td className={tdText}><b>Code grade</b></td>
          {pts.map((p, i) => <td key={i} className={td}>{p.code == null ? '·' : <GradeBadge grade={toGrade(gpaLetter(p.code))} size="sm" label={`GPA ${p.code.toFixed(2)}`} />}</td>)}
          <ChangeCell a={base.code} b={last.code} better="high" eps={STEADY} />
        </tr>
        {CATEGORIES.map((c, ci) => {
          const cells = pts.map((p) => p.rc.cats[ci]);
          if (cells.every((x) => x.pts == null)) return null;
          return (
            <tr key={c.id}>
              <td className={tdText}>{c.label}{LIVE.has(c.id) && <Muted> (live site, today only)</Muted>}</td>
              {cells.map((x, i) => (
                <td key={i} className={td}>
                  {x.pts == null ? <Dot /> : <span title={catTitle(x)}><GradeBadge grade={toGrade(x.letter)} size="sm" label={c.label} /></span>}
                </td>
              ))}
              <ChangeCell a={base.rc.cats[ci].pts} b={last.rc.cats[ci].pts} better="high" eps={STEADY} />
            </tr>
          );
        })}
        {mmis.some((v) => v != null) && (
          <tr>
            <td className={tdText}>MMI <Muted>0–10, reported, not graded</Muted></td>
            {mmis.map((v, i) => (
              <td key={i} className={td}>{v == null ? <Dot /> : <span className={v >= 8 ? 'text-good' : v >= 4 ? 'text-warn' : 'text-bad'}>{num(v, 1)}</span>}</td>
            ))}
            <ChangeCell a={mmis[bi]} b={mmis[mmis.length - 1]} better="high" eps={0.05} />
          </tr>
        )}
      </TrendTable>
      <Fold label="Measures over time">
        <TrendTable head="Measure" base={base} pts={pts}>
          <tr>
            <td className={tdText}>Production lines of code <Muted>size, not graded</Muted></td>
            {pts.map((p, i) => <td key={i} className={td}>{num(step(p.s, 'size')?.prod?.sloc_total)}</td>)}
            <td />
          </tr>
          {CATEGORIES.filter((c) => !LIVE.has(c.id)).flatMap((c) => {
            const ci = CATEGORIES.indexOf(c);
            return (c as unknown as { measures: Measure[] }).measures.map((m, mi) => {
              const ms = pts.map((p) => p.rc.cats[ci].measures[mi]);
              if (ms.every((x) => x?.value == null)) return null;
              return (
                <tr key={`${c.id}-${mi}`}>
                  <td className={cn(tdText, 'min-w-[220px]')}>{m.label} <Muted>{c.label}</Muted></td>
                  {ms.map((x, i) => <td key={i} className={td}>{x?.value == null ? <Dot /> : <span className={valueTone(x.pts)}>{m.fmt(x.value)}</span>}</td>)}
                  <ChangeCell a={base.rc.cats[ci].measures[mi]?.value} b={last.rc.cats[ci].measures[mi]?.value} better={m.scale.dir} />
                </tr>
              );
            });
          })}
        </TrendTable>
      </Fold>
      <Note>
        Each point is the code on the audited branch at a quarter's end (from <code className="font-mono">bin/trend</code>) or a regular audit, graded with
        today's thresholds and the same pinned tools. The <b>code grade</b> averages every category except the live-site ones, which only today's audit
        measures. Advisory counts use today's vulnerability databases, so older code can look worse for flaws found since. Paths are today's{' '}
        <span className="font-mono">targets.json</span> paths: code that lived elsewhere then isn't counted. Change compares the latest point with{' '}
        {monthLabel(base.date)}.
      </Note>
    </Section>
  );
}

export function HistoryTab({ data }: { route: RepoRoute; data: Dataset }) {
  const { repo, s } = useRepo();
  const t = data.reports.targets.find((x) => x.target === repo.name)!;
  const tools = Object.entries((s.tools || {}) as Record<string, string>)
    .map(([k, v]) => `${k} ${(String(v).match(/v?\d+\.\d+(\.\d+)?/) || [v])[0]}`).join(' · ');
  return (
    <Grid>
      <TrendSection t={t} />
      <Section id="sec-runs" title="Audit runs" wide>
        <SimpleTable
          headers={['Run', 'Code as of', 'Audited']}
          rows={t.runs.slice().reverse().map((r) => [<span className="font-mono text-[0.92em]">{r.run}</span>, r.commit_date, r.audited_on])}
        />
        <Note>Tools: {tools}</Note>
      </Section>
    </Grid>
  );
}
