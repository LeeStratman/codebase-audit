// Bugs: every bug lead in one queue, filterable, each opening to its evidence
// and the line to record a decision with. Filters live in the URL.
import { useMemo, useRef, useState } from 'react';

import { chipClass as chip } from '@/components/chip';
import { MetricTile } from '@/components/metric-tile';
import { PageHeader } from '@/components/page-header';
import { ShowMore } from '@/components/show-more';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { type LeadScope, leadCount } from '@/lib/lead-count';
import { type BugFilters, replace } from '@/lib/router';
import type { Dataset } from '@/lib/store';

import { ByRepoCard, ReliabilityCard, SuggestionsCard } from './detail-cards';
import { LeadRow } from './lead-row';
import { BUGS_PAGE, filter, items, latestRun } from './model';

const ALL = '__all__';

const FilterRow = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex flex-wrap items-center gap-1.5">
    <span className="w-full text-fine font-semibold text-muted-foreground sm:w-[86px]">{label}</span>
    {children}
  </div>
);
const Count = ({ n }: { n: number }) => <span className="ml-1 font-semibold tabular-nums">{n.toLocaleString()}</span>;

export function BugsPage({ filters, data }: { filters: BugFilters; data: Dataset }) {
  if (!data.bugrisk && !data.contributors) {
    return (
      <>
        <PageHeader title="Bugs" />
        <p className="rounded-lg border border-l-[3px] border-l-link bg-card px-3.5 py-2.5 text-sm text-muted-foreground">
          No bug data yet. Run <code className="font-mono">bin/bugrisk</code> and <code className="font-mono">bin/contributors run</code>, then refresh.
        </p>
      </>
    );
  }
  return <Queue filters={filters} data={data} />;
}

function Queue({ filters, data }: { filters: BugFilters; data: Dataset }) {
  const all = useMemo(() => items(data), [data]);
  // Every number here is the Lead Count's, so the queue, the sidebar and the
  // portfolio cannot disagree about what an outstanding lead is.
  const c = useMemo(() => {
    const n = (scope: LeadScope) => { const t = leadCount.tally(scope, data); return t.available ? t.count : 0; };
    const open: LeadScope = { status: ['open'] };
    return {
      high: n({ ...open, sources: ['likely'], confidence: ['high'] }),
      medium: n({ ...open, sources: ['likely'], confidence: ['medium'] }),
      low: n({ ...open, sources: ['likely'], confidence: ['low'] }),
      triage: n({ ...open, sources: ['triage'] }),
      likely: n({ sources: ['likely'] }),
      triageAll: n({ sources: ['triage'] }),
    };
  }, [data]);
  const repos = useMemo(() => [...new Set(all.map((b) => b.repo).filter((r): r is string => !!r))].sort(), [all]);
  const [f, setF] = useState<BugFilters>(filters);
  const queue = useRef<HTMLDivElement>(null);
  const update = (next: BugFilters) => {
    setF(next);
    replace({ view: 'bugs', filters: next });
  };

  const rows = filter(all, f);
  const triageHidden = f.repos?.length && (!f.sources?.length || f.sources.includes('triage'));
  const pickRepo = (repo: string) => {
    update({ ...f, repos: [repo] });
    queue.current?.scrollIntoView({ block: 'start' });
  };

  return (
    <>
      <PageHeader title="Bugs">
        Every bug lead in one queue. <b>Likely bugs</b> come from the code on each production branch; <b>Jira candidates</b> are issues that look like
        production bugs. Neither is confirmed: open one, check it, and record what you find so the list shrinks.
      </PageHeader>
      <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] sm:gap-3">
        <MetricTile label="High confidence" value={c.high.toLocaleString()} band={c.high ? 'bad' : 'good'} meaning="open likely bugs" />
        <MetricTile label="Medium confidence" value={c.medium.toLocaleString()} band={c.medium ? 'warn' : 'na'} meaning="open likely bugs" />
        <MetricTile label="Low confidence" value={c.low.toLocaleString()} meaning="open likely bugs, hidden by default" />
        {data.contributors && <MetricTile label="Jira candidates" value={c.triage.toLocaleString()} band={c.triage ? 'warn' : 'good'} meaning="need a decision: bug or not" />}
      </div>

      <Card ref={queue} className="mb-4 scroll-mt-4 gap-0 px-5 py-4 shadow-none">
        <div className="flex flex-col gap-2 border-b pb-3">
          <FilterRow label="Source">
            <ToggleGroup
              type="single" spacing={2} aria-label="Source" className="flex-wrap"
              value={f.sources?.[0] ?? ALL}
              onValueChange={(v) => v && update({ ...f, sources: v === ALL ? undefined : [v] })}
            >
              <ToggleGroupItem value={ALL} size="sm" className={chip}>All</ToggleGroupItem>
              <ToggleGroupItem value="likely" size="sm" className={chip}>Likely bugs<Count n={c.likely} /></ToggleGroupItem>
              <ToggleGroupItem value="triage" size="sm" className={chip}>Jira candidates<Count n={c.triageAll} /></ToggleGroupItem>
            </ToggleGroup>
          </FilterRow>
          <FilterRow label="Confidence">
            <ToggleGroup type="multiple" spacing={2} aria-label="Confidence" value={f.confidence || []} onValueChange={(v) => update({ ...f, confidence: v })}>
              {['high', 'medium', 'low'].map((k) => <ToggleGroupItem key={k} value={k} size="sm" className={chip}>{k}</ToggleGroupItem>)}
            </ToggleGroup>
            <span className="ml-1 text-fine text-muted-foreground">likely bugs only</span>
          </FilterRow>
          <FilterRow label="Status">
            <ToggleGroup type="multiple" spacing={2} aria-label="Status" className="flex-wrap" value={f.status || []} onValueChange={(v) => update({ ...f, status: v })}>
              <ToggleGroupItem value="open" size="sm" className={chip}>Needs review</ToggleGroupItem>
              <ToggleGroupItem value="closed" size="sm" className={chip}>Resolved or set aside</ToggleGroupItem>
            </ToggleGroup>
          </FilterRow>
          <FilterRow label="Find">
            <Select value={f.repos?.[0] ?? ALL} onValueChange={(v) => update({ ...f, repos: v === ALL ? undefined : [v] })}>
              <SelectTrigger size="sm" aria-label="Repository" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All repositories</SelectItem>
                {repos.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input
              type="search" aria-label="Search leads" placeholder="File, title or id" className="h-8 w-full sm:w-56"
              value={f.query || ''} onChange={(e) => update({ ...f, query: e.target.value || undefined })}
            />
          </FilterRow>
        </div>
        <p className="mt-2 mb-1 text-fine text-muted-foreground" aria-live="polite">
          {rows.length.toLocaleString()} lead{rows.length === 1 ? '' : 's'}
          {triageHidden ? '. Jira candidates aren’t tied to a repository, so a repository filter hides them' : ''}.
        </p>
        {rows.length
          ? (
            <ShowMore items={rows} mode={{ kind: 'paged', page: BUGS_PAGE }} resetKey={JSON.stringify(f)}>
              {(shown) => <div className="[&>*:first-child]:border-t-0">{shown.map((b) => <LeadRow key={`${b.source}:${b.id}`} item={b} run={latestRun(data, b.repo)} />)}</div>}
            </ShowMore>
          )
          : <p className="py-2 text-sm text-muted-foreground">No leads match these filters.</p>}
      </Card>

      <div className="flex flex-col gap-4">
        <ByRepoCard data={data} onPick={pickRepo} />
        <SuggestionsCard data={data} />
        <ReliabilityCard data={data} />
      </div>
    </>
  );
}
