// A repository's code grade over time, as a sparkline and the change since
// about a year ago (Trend.summary). Live-site categories are left out.
import { Trend, gpaLetter } from '@/lib/grading';
import type { Target } from '@/lib/store';
import { cn } from '@/lib/utils';

const STEADY = 0.15;
const monthLabel = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

function direction(delta: number) {
  if (delta >= STEADY) return { cls: 'text-good', word: 'better', arrow: '▲' };
  if (delta <= -STEADY) return { cls: 'text-bad', word: 'worse', arrow: '▼' };
  return { cls: 'text-muted-foreground', word: 'steady', arrow: '▶' };
}

function Sparkline({ pts }: { pts: { date: string; code: number }[] }) {
  const W = 72, H = 22, P = 3;
  const t0 = Date.parse(pts[0].date), t1 = Date.parse(pts[pts.length - 1].date);
  const x = (p: { date: string }) => P + (t1 === t0 ? (W - 2 * P) / 2 : ((Date.parse(p.date) - t0) / (t1 - t0)) * (W - 2 * P));
  const y = (v: number) => P + (H - 2 * P) * (1 - v / 4);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)},${y(p.code).toFixed(1)}`).join('');
  const end = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true" className="shrink-0">
      <line x1={P} x2={W - P} y1={y(2)} y2={y(2)} className="stroke-border" strokeWidth={1} />
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.5} />
      <circle cx={x(end)} cy={y(end.code)} r={2.5} fill="currentColor" />
    </svg>
  );
}

export function TrendCell({ target }: { target: Target }) {
  const sm = Trend.summary(target);
  if (sm.delta == null) {
    const why = target.history_snapshots
      ? 'No commits in the snapshot window: every past quarter is the same code as today.'
      : 'Only one audit. Run bin/trend to add past quarters.';
    return <span className="text-fine text-muted-foreground" title={why}>{target.history_snapshots ? 'unchanged' : '—'}</span>;
  }
  const dir = direction(sm.delta);
  const tip = `Code grade ${gpaLetter(sm.base.code)} (${sm.base.code.toFixed(2)}) in ${monthLabel(sm.base.date)}, `
    + `${gpaLetter(sm.last.code)} (${sm.last.code.toFixed(2)}) now: ${dir.word}. ${sm.pts.length} points. `
    + 'Live-site categories are left out: only today’s audit measures them.';
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap', dir.cls)} title={tip}>
      <Sparkline pts={sm.pts} />
      <span className="min-w-9 text-fine tabular-nums">{dir.arrow} {sm.delta > 0 ? '+' : ''}{sm.delta.toFixed(1)}</span>
    </span>
  );
}
