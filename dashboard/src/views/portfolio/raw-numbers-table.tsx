// Every repository's latest numbers, one column per metric, coloured by the
// metric's band (METRICS in src/lib/grading/model.ts). Click a heading to sort.
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';

import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { COLUMN_TIPS, METRICS, type Metric, TIER_ORDER, metricTip } from '@/lib/grading';
import { format } from '@/lib/router';
import type { Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

type Sort = { key: string; dir: 1 | -1 };
// Kept across visits to the page, as before.
let lastSort: Sort = { key: 'tier', dir: 1 };

const BAND_CELL = { good: 'bg-good-bg text-good', warn: 'bg-warn-bg text-warn', bad: 'bg-bad-bg text-bad' };

function sortRows(rows: Summary[], sort: Sort) {
  const order = Object.fromEntries(TIER_ORDER.map((t, i) => [t, i]));
  const key = (s: Summary): string | number | null | undefined => {
    if (sort.key === 'target') return s.target;
    if (sort.key === 'tier') return order[s.tier] ?? 99;
    return METRICS.find((m) => m.id === sort.key)!.get(s);
  };
  return rows.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka == null && kb == null) return a.target.localeCompare(b.target);
    if (ka == null) return 1;
    if (kb == null) return -1;
    const c = typeof ka === 'string' ? ka.localeCompare(kb as string) : ka - (kb as number);
    return c * sort.dir || a.target.localeCompare(b.target);
  });
}

function SortHead({ id, label, tip, sort, onSort, className }: {
  id: string; label: string; tip: string; sort: Sort; onSort: (id: string) => void; className?: string;
}) {
  const on = sort.key === id;
  const Arrow = sort.dir > 0 ? ArrowUp : ArrowDown;
  return (
    <TableHead className={cn('text-right text-label', className)} aria-sort={on ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" onClick={() => onSort(id)} className={cn('inline-flex items-center gap-1 font-medium hover:text-foreground', on ? 'text-foreground' : 'text-muted-foreground')}>
            {label}
            {on && <Arrow className="size-3" aria-hidden="true" />}
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-80 whitespace-pre-line"><b className="block">{label}</b>{tip}</TooltipContent>
      </Tooltip>
    </TableHead>
  );
}

function MetricCell({ m, s }: { m: Metric; s: Summary }) {
  const v = m.get(s);
  if (v == null) return <TableCell className="text-right text-muted-foreground">—</TableCell>;
  return (
    <TableCell className={cn('text-right tabular-nums', m.band && BAND_CELL[m.band(v)])}>
      {m.fmt ? m.fmt(v) : v.toLocaleString(undefined, m.digits != null ? { maximumFractionDigits: m.digits } : {})}
    </TableCell>
  );
}

export function RawNumbersTable({ rows }: { rows: Summary[] }) {
  const [sort, setSort] = useState(lastSort);
  const onSort = (key: string) => {
    lastSort = sort.key === key ? { key, dir: sort.dir > 0 ? -1 : 1 } : { key, dir: 1 };
    setSort(lastSort);
  };
  const sorted = sortRows(rows, sort);
  return (
    <div className="rounded-xl border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <SortHead id="target" label="Repository" tip={COLUMN_TIPS.target[1]} sort={sort} onSort={onSort} className="sticky left-0 z-[1] bg-card pl-3 text-left" />
            <SortHead id="tier" label="Tier" tip={COLUMN_TIPS.tier[1]} sort={sort} onSort={onSort} className="text-left" />
            <TableHead className="text-label">
              <Tooltip>
                <TooltipTrigger className="cursor-help">Code as of</TooltipTrigger>
                <TooltipContent className="max-w-80"><b className="block">{COLUMN_TIPS.asof[0]}</b>{COLUMN_TIPS.asof[1]}</TooltipContent>
              </Tooltip>
            </TableHead>
            {METRICS.map((m) => <SortHead key={m.id} id={m.id} label={m.label} tip={metricTip(m)} sort={sort} onSort={onSort} />)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((s) => (
            <TableRow key={s.target} className="group">
              <TableCell className="sticky left-0 z-[1] bg-card pl-3 font-medium group-hover:bg-muted">
                <a href={format({ view: 'repo', repo: s.target, tab: 'summary' })} className="text-link underline-offset-4 hover:underline">{s.target}</a>
              </TableCell>
              <TableCell className="text-fine text-muted-foreground">{s.tier}</TableCell>
              <TableCell>{s.ref === 'working-tree' ? 'worktree' : s.commit_date}</TableCell>
              {METRICS.map((m) => <MetricCell key={m.id} m={m} s={s} />)}
            </TableRow>
          ))}
          {!sorted.length && (
            <TableRow><TableCell colSpan={METRICS.length + 3} className="py-6 text-muted-foreground">No repositories match.</TableCell></TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
