// The Team pages' charts, drawn as SVG: a simple bar, stacked-bar or line
// chart with its table; quarterly lines over the team's middle half; and a
// range strip placing one value against that middle half.
import { useState } from 'react';

import { SimpleTable } from '@/components/simple-table';
import { cn } from '@/lib/utils';

import { Fold, Legend, Note, Section, Swatch, type SwatchKind, Tip, num } from './ui';

const CAT = (k: number) => `var(--cat-${(k % 4) + 1})`;

// ---- bar, stacked-bar and line charts, each with its table -------------------

type Point = { x: string; y: number | null };
export type ChartSpec = { kind: 'bar' | 'stacked-bar' | 'line'; unit?: string; series: { name: string; points: Point[] }[] };

const niceMax = (v: number) => {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v)!;
};
const fmtTick = (v: number) => num(v, v < 10 && v % 1 ? 1 : 0);
const AXIS = 'fill-muted-foreground text-[10px]';

function HorizontalBars({ spec }: { spec: ChartSpec }) {
  const pts = spec.series[0].points;
  const W = 560, rowH = 28, L = 170, R = 56, T = 4;
  const H = T + pts.length * rowH + 4;
  const max = niceMax(Math.max(...pts.map((p) => p.y || 0)));
  const x = (v: number) => L + (W - L - R) * (v / max);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img">
      {pts.map((p, i) => {
        const y = T + i * rowH;
        return (
          <g key={p.x}>
            <title>{`${p.x}: ${num(p.y)}${spec.unit ? ` ${spec.unit}` : ''}`}</title>
            <text x={L - 8} y={y + rowH / 2 + 4} textAnchor="end" className="fill-foreground text-[12px]">{p.x}</text>
            <rect x={L} y={y + 6} width={Math.max(0, x(p.y || 0) - L)} height={rowH - 12} rx={3} style={{ fill: CAT(0) }} />
            <text x={x(p.y || 0) + 6} y={y + rowH / 2 + 4} className="fill-muted-foreground text-[11px] tabular-nums">{num(p.y)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function ChartSvg({ spec }: { spec: ChartSpec }) {
  const xs = [...new Set(spec.series.flatMap((s) => s.points.map((p) => String(p.x))))];
  if (!xs.length) return <p className="text-xs text-muted-foreground">No data yet.</p>;
  if (spec.kind === 'bar' && spec.series.length === 1 && xs.some((x) => x.length > 8)) return <HorizontalBars spec={spec} />;
  const val = (s: ChartSpec['series'][number], x: string) => s.points.find((p) => String(p.x) === x)?.y ?? null;
  const W = 560, H = 210, L = 40, R = 10, T = 10, B = 28;
  const stacked = spec.kind === 'stacked-bar';
  const tops = xs.map((x) => (stacked ? spec.series.reduce((a, s) => a + (val(s, x) || 0), 0) : Math.max(...spec.series.map((s) => val(s, x) || 0))));
  const max = niceMax(Math.max(...tops));
  const bw = (W - L - R) / xs.length;
  const cx = (i: number) => L + bw * (i + 0.5);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const every = Math.ceil(xs.length / 8);
  const marks: React.ReactNode[] = [];
  if (spec.kind === 'line') {
    spec.series.forEach((s, k) => {
      let d = '';
      xs.forEach((x, i) => {
        const v = val(s, x);
        if (v == null) return;
        d += `${d && val(s, xs[i - 1]) != null ? 'L' : 'M'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`;
      });
      marks.push(<path key={`l${k}`} d={d} fill="none" strokeWidth={2} style={{ stroke: CAT(k) }} />);
      xs.forEach((x, i) => {
        const v = val(s, x);
        if (v != null) marks.push(<circle key={`d${k}-${i}`} cx={cx(i)} cy={y(v)} r={3.5} className="stroke-card" strokeWidth={1.5} style={{ fill: CAT(k) }}><title>{`${x} · ${s.name}: ${num(v, 1)}`}</title></circle>);
      });
    });
  } else {
    const inner = bw * 0.7;
    xs.forEach((x, i) => {
      let base = 0;
      spec.series.forEach((s, k) => {
        const v = val(s, x) || 0;
        const w = stacked ? inner : inner / spec.series.length;
        const left = stacked ? cx(i) - inner / 2 : cx(i) - inner / 2 + k * w;
        const top = stacked ? y(base + v) : y(v);
        const h = stacked ? y(base) - y(base + v) : y(0) - y(v);
        if (h > 0) {
          marks.push(<rect key={`${i}-${k}`} x={left} y={top} width={Math.max(1, w - 1)} height={h} rx={2} style={{ fill: CAT(k) }}><title>{`${x} · ${s.name}: ${num(v)}`}</title></rect>);
        }
        if (stacked) base += v;
      });
    });
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img">
      {[0, max / 2, max].map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-grid-line" />
          <text x={L - 6} y={y(v) + 4} textAnchor="end" className={AXIS}>{fmtTick(v)}</text>
        </g>
      ))}
      {marks}
      {xs.map((x, i) => ((xs.length - 1 - i) % every === 0
        ? <text key={x} x={cx(i)} y={H - 8} textAnchor="middle" className={AXIS}>{x}</text> : null))}
    </svg>
  );
}

const cellOf = (v: string | number | null) => (v == null ? '—' : typeof v === 'number' ? num(v) : v);

export function ChartTableCard({ title, explanation, chart, table }: {
  title: string; explanation?: string; chart: ChartSpec; table: { columns: string[]; rows: (string | number | null)[][] };
}) {
  return (
    <Section title={title}>
      {explanation && <Explain>{explanation}</Explain>}
      {chart.series.length > 1 && <Legend items={chart.series.map((s, k) => [((k % 4) + 1) as SwatchKind, s.name])} />}
      <div aria-label={title}><ChartSvg spec={chart} /></div>
      <Fold><SimpleTable headers={table.columns} rows={table.rows.map((r) => r.map(cellOf))} /></Fold>
    </Section>
  );
}

export const Explain = ({ children }: { children: React.ReactNode }) => (
  <p className="mb-2 max-w-[70ch] text-[12.5px] leading-normal">{children}</p>
);

// ---- quarterly lines over the team's middle half ------------------------------

export type BandPoint = { quarter: string; median: number; p25: number; p75: number; n?: number };
export type QuarterSeries = {
  name: string;
  values: Map<string, number | null | undefined>;
  /** `me`: one person, drawn blue with a dot per quarter and gaps where there's no value.
   *  A number: one of up to four people, a coloured line that ends in a dot. */
  style: 'me' | 1 | 2 | 3 | 4;
};

type QuarterChartProps = {
  title: string;
  quarters: string[];
  series: QuarterSeries[];
  band: Map<string, BandPoint>;
  digits?: number;
  /** Room on the right for the names at the line ends. */
  labelled?: boolean;
  size?: { W: number; H: number };
};

/** Runs of consecutive quarters with a value. */
function runs(qs: string[], get: (q: string) => number | null | undefined) {
  const out: number[][] = [];
  let cur: number[] = [];
  qs.forEach((q, i) => {
    if (get(q) == null) { if (cur.length) out.push(cur); cur = []; } else cur.push(i);
  });
  if (cur.length) out.push(cur);
  return out;
}

export function QuarterChart({ title, quarters: qs, series, band, digits = 1, labelled, size = { W: 520, H: 200 } }: QuarterChartProps) {
  const [hover, setHover] = useState<number | null>(null);
  const { W, H } = size;
  const L = 40, R = labelled ? 110 : 26, T = 12, B = 28;
  const vals = qs.flatMap((q) => [...series.map((s) => s.values.get(q)), band.get(q)?.p75]).filter((v): v is number => v != null);
  const max = Math.max(...vals) * 1.1 || 1;
  const x = (i: number) => L + (qs.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (qs.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const path = (idx: number[], get: (q: string) => number) => `M${idx.map((i) => `${x(i)},${y(get(qs[i]))}`).join('L')}`;

  const bands = runs(qs, (q) => band.get(q)?.p75).filter((r) => r.length > 1).map((r) => (
    `${path(r, (q) => band.get(q)!.p75)}L${r.slice().reverse().map((i) => `${x(i)},${y(band.get(qs[i])!.p25)}`).join('L')}Z`
  ));
  const medians = runs(qs, (q) => band.get(q)?.median).filter((r) => r.length > 1).map((r) => path(r, (q) => band.get(q)!.median));

  // Names at the line ends, nudged apart so they don't collide.
  const ends = labelled ? series.flatMap((s) => {
    const idx = qs.map((_, i) => i).filter((i) => s.values.get(qs[i]) != null);
    return idx.length ? [{ name: s.name, y: y(s.values.get(qs[idx[idx.length - 1]])!) }] : [];
  }).sort((a, b) => a.y - b.y) : [];
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
  for (let i = ends.length - 1; i >= 0; i--) ends[i].y = Math.min(ends[i].y, i === ends.length - 1 ? H - B - 4 : ends[i + 1].y - 13);

  const slot = (W - L - R) / qs.length;
  const fmt = (v: number | null | undefined) => num(v ?? null, digits);
  const b = hover == null ? undefined : band.get(qs[hover]);
  return (
    <div className="relative" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={title}>
        {[0, max / 2, max].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-grid-line" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" className={AXIS}>{num(v, v < 10 ? 1 : 0)}</text>
          </g>
        ))}
        {bands.map((d, i) => <path key={i} d={d} className="fill-band" />)}
        {medians.map((d, i) => <path key={i} d={d} fill="none" strokeWidth={2} strokeDasharray="4 3" className="stroke-band-line" />)}
        {series.map((s, k) => {
          const get = (q: string) => s.values.get(q)!;
          if (s.style === 'me') {
            return (
              <g key={k}>
                {runs(qs, (q) => s.values.get(q)).filter((r) => r.length > 1).map((r, j) => <path key={j} d={path(r, get)} fill="none" strokeWidth={2} className="stroke-series-1" />)}
                {qs.map((q, i) => (s.values.get(q) == null ? null : <circle key={q} cx={x(i)} cy={y(get(q))} r={4} strokeWidth={2} className="fill-series-1 stroke-card" />))}
              </g>
            );
          }
          const idx = qs.map((_, i) => i).filter((i) => s.values.get(qs[i]) != null);
          if (!idx.length) return null;
          const last = idx[idx.length - 1];
          return (
            <g key={k}>
              <path d={path(idx, get)} fill="none" strokeWidth={2} style={{ stroke: CAT(s.style - 1) }} />
              <circle cx={x(last)} cy={y(get(qs[last]))} r={4} strokeWidth={2} className="stroke-card" style={{ fill: CAT(s.style - 1) }} />
            </g>
          );
        })}
        {ends.map((e) => <text key={e.name} x={W - R + 8} y={e.y + 4} className="fill-foreground text-[11px]">{e.name}</text>)}
        {qs.map((q, i) => ((qs.length - 1 - i) % Math.ceil(qs.length / 6) === 0
          ? <text key={q} x={x(i)} y={H - 8} textAnchor="middle" className={AXIS}>{q}</text> : null))}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} className="stroke-muted-foreground opacity-50" />}
        {qs.map((q, i) => (
          <rect key={q} x={x(i) - slot / 2} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {hover != null && (
        <div
          className="pointer-events-none absolute top-2 min-w-[130px] rounded-md border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-md"
          style={{ left: `min(calc(${(x(hover) / W) * 100}% + 10px), calc(100% - 170px))` }}
        >
          <b>{qs[hover]}</b>
          {series.map((s) => (
            <div key={s.name} className="flex items-center"><Swatch kind={s.style} />{s.style === 'me' ? '' : `${s.name} `}{fmt(s.values.get(qs[hover]))}</div>
          ))}
          {b && <div className="flex items-center"><Swatch kind="med" />median {fmt(b.median)}</div>}
          {b && <div className="flex items-center"><Swatch kind="band" />middle half {fmt(b.p25)}–{fmt(b.p75)}</div>}
        </div>
      )}
    </div>
  );
}

/** One person's quarterly figure over the team's middle half and median. The
 *  band is anonymous: no one else is drawn or named. */
export function BandChart({ title, series, band, who, digits = 1, note }: {
  title: string; series: { quarter: string; value: number | null | undefined }[]; band: BandPoint[];
  who: string; digits?: number; note?: string;
}) {
  const qs = [...new Set([...series.map((d) => d.quarter), ...band.map((d) => d.quarter)])].sort().slice(-12);
  const values = new Map(series.map((d) => [d.quarter, d.value]));
  const bmap = new Map(band.map((d) => [d.quarter, d]));
  const any = qs.some((q) => values.get(q) != null || bmap.get(q)?.p75 != null);
  if (!qs.length || !any) return <Section title={title}><p className="text-xs text-muted-foreground">Not enough data yet.</p></Section>;
  const rows = qs.slice().reverse().map((q) => {
    const b = bmap.get(q);
    return [q, num(values.get(q) ?? null, digits), b ? num(b.median, digits) : '—', b ? `${num(b.p25, digits)}–${num(b.p75, digits)}` : '—'];
  });
  return (
    <Section title={title}>
      <Legend items={[['me', who], ['med', 'Team median'], ['band', 'Middle half of the team']]} />
      <QuarterChart title={title} quarters={qs} series={[{ name: who, values, style: 'me' }]} band={bmap} digits={digits} />
      {note && <Note>{note}</Note>}
      <Fold><SimpleTable headers={['Quarter', who, 'Team median', 'Middle half']} rows={rows} /></Fold>
    </Section>
  );
}

// ---- one value against the team's middle half ----------------------------------

export function Strip({ label, value, band, who, hint }: {
  label: string; value: number | null | undefined; band?: { median: number; p25: number; p75: number; n: number } | null; who: string; hint?: string;
}) {
  if (value == null) {
    return (
      <div>
        <div className="mb-1.5 text-[13px]">{label}</div>
        <div className="text-xs text-muted-foreground">Not enough code to rate.</div>
      </div>
    );
  }
  const max = Math.max(value, band?.p75 ?? 0, band ? band.p75 * 1.25 : 0, value * 1.1) || 1;
  const x = (v: number) => `${Math.min(100, (100 * v) / max)}%`;
  const tip = band
    ? `${who}: ${num(value, 2)} · team median ${num(band.median, 2)} · middle half ${num(band.p25, 2)}–${num(band.p75, 2)} (${band.n} people)`
    : `${num(value, 2)} (no team band: fewer than 3 people)`;
  return (
    <Tip title={label} body={tip}>
      <div tabIndex={0} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
        <div className="mb-1.5 text-[13px]">
          {label} <b className="tabular-nums">{num(value, 2)}</b>
          {band && <span className="ml-1 text-xs text-muted-foreground">team median {num(band.median, 2)}</span>}
        </div>
        <div className="relative h-3.5 rounded-full bg-grid-line">
          {band && (
            <>
              <span className="absolute inset-y-0 rounded-full border bg-band" style={{ left: x(band.p25), width: `calc(${x(band.p75)} - ${x(band.p25)})` }} />
              <span className="absolute -inset-y-[3px] w-0 border-l-2 border-dashed border-band-line" style={{ left: x(band.median) }} />
            </>
          )}
          <span className="absolute top-1/2 -mt-1.5 -ml-1.5 size-3 rounded-full border-2 border-card bg-series-1" style={{ left: x(value) }} />
        </div>
        {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
      </div>
    </Tip>
  );
}

/** A small bar for a share, scaled to the largest in its table. */
export const HBar = ({ value, max, former }: { value: number | null | undefined; max: number; former?: boolean }) => (
  <span className="inline-block h-2 w-[120px] overflow-hidden rounded-full bg-grid-line align-middle" aria-hidden="true">
    <i className={cn('block h-full rounded-full', former ? 'bg-band-line' : 'bg-series-1')} style={{ width: `${(100 * (value || 0)) / max}%` }} />
  </span>
);
