// Portfolio: the health of every repository at a glance, what needs attention,
// what changed over about a year, and every repository as grades or raw numbers.
import { useMemo, useState } from 'react';

import { gradeVariants } from '@/components/grade-badge';
import { PageHeader } from '@/components/page-header';
import { Input } from '@/components/ui/input';
import { Toggle } from '@/components/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { type PortfolioFilters, replace } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import { AttentionCard } from './attention-card';
import { GradeHeatmap } from './grade-heatmap';
import { filterRows, health } from './model';
import { MoversCard } from './movers-card';
import { RawNumbersTable } from './raw-numbers-table';
import { SummaryTiles } from './summary-tiles';

const chip = 'h-7 rounded-full border px-3 text-[12.5px] font-normal data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';

export function PortfolioPage({ filters, data }: { filters: PortfolioFilters; data: Dataset }) {
  const rows = useMemo(() => health(data), [data]);
  const [f, setF] = useState<PortfolioFilters>(filters);
  const update = (next: PortfolioFilters) => {
    setF(next);
    replace({ view: 'portfolio', filters: next });
  };

  const tiers = TIER_ORDER.filter((t) => rows.some((r) => r.tier === t));
  const latestAudit = data.repos.map((r) => r.latest.audited_on).sort().pop();
  const table = f.layout === 'table';

  return (
    <>
      <PageHeader title="Portfolio">
        The latest audit of every repository, last run {latestAudit || '—'}. Start with what needs attention; every grade opens the measures behind it.
      </PageHeader>
      <SummaryTiles rows={rows} data={data} />
      <div className="mb-7 grid items-start gap-4 lg:grid-cols-2">
        <AttentionCard rows={rows.filter((r) => r.tier !== 'archived')} />
        <MoversCard rows={rows} data={data} />
      </div>

      <section>
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[17px] font-semibold">All repositories</h2>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="Show"
            value={table ? 'table' : 'heatmap'}
            onValueChange={(v) => v && update({ ...f, layout: v as PortfolioFilters['layout'] })}
          >
            <ToggleGroupItem value="heatmap" className="px-3">Grades</ToggleGroupItem>
            <ToggleGroupItem value="table" className="px-3">Raw numbers</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Toggle size="sm" className={chip} pressed={!f.tiers?.length} onPressedChange={() => update({ ...f, tiers: [] })}>All tiers</Toggle>
          <ToggleGroup type="multiple" spacing={2} aria-label="Tiers" className="flex-wrap" value={f.tiers || []} onValueChange={(v) => update({ ...f, tiers: v })}>
            {tiers.map((t) => <ToggleGroupItem key={t} value={t} size="sm" className={chip}>{t}</ToggleGroupItem>)}
          </ToggleGroup>
          <Input
            type="search"
            aria-label="Filter repositories"
            placeholder="Filter repositories"
            className="h-8 w-full sm:ml-auto sm:w-56"
            value={f.query || ''}
            onChange={(e) => update({ ...f, query: e.target.value || undefined })}
          />
        </div>

        {table ? (
          <>
            <RawNumbersTable rows={filterRows(data.repos.map((r) => ({ ...r.latest, name: r.name, tier: r.tier })), f.tiers, f.query)} />
            <Legend>
              <Swatch className="bg-good" /> good <Swatch className="bg-warn" /> watch <Swatch className="bg-bad" /> act
              <span className="ml-2">— not applicable or skipped. Click a column to sort; hover a heading for what it measures.</span>
            </Legend>
          </>
        ) : (
          <>
            <GradeHeatmap rows={filterRows(rows, f.tiers, f.query)} data={data} />
            <Legend>
              <span className="inline-flex items-center gap-0.5">
                {(['A', 'B', 'C', 'D', 'F'] as const).map((g) => <span key={g} className={gradeVariants({ grade: g, size: 'sm' })}>{g}</span>)}
              </span>
              <span>A meets the target, F is far from it.</span>
              <span className="ml-2">Click a grade to see the measures behind it, or <b>?</b> for what a column means.</span>
            </Legend>
          </>
        )}
      </section>
    </>
  );
}

const Legend = ({ children }: { children: React.ReactNode }) => (
  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">{children}</div>
);
const Swatch = ({ className }: { className: string }) => <span className={cn('inline-block size-2.5 rounded-[3px]', className)} />;
