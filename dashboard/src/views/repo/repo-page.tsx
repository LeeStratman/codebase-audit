// Repository view: everything about one repository, split into tabs. Summary
// answers "how is it and what do I do first"; the other tabs hold the tool
// detail, the live site, the people and the history.
import { useMemo } from 'react';

import { GradeBadge } from '@/components/grade-badge';
import { Callout } from '@/components/kit';
import { TabNav } from '@/components/tab-nav';
import { type Grade, reportCard } from '@/lib/grading';
import { type Crumb, type RepoTab, type Route, format } from '@/lib/router';
import type { Dataset, RepoRecord } from '@/lib/store';

import { CodeTab } from './code-tab';
import { HistoryTab } from './history-tab';
import { LiveTab } from './live-tab';
import { actionList } from './action-items';
import { RepoProvider, ran } from './parts';
import { PeopleTab } from './people-tab';
import { SubAppsTab } from './subapps-tab';
import { SummaryTab } from './summary-tab';

export type RepoRoute = Extract<Route, { view: 'repo' }>;
type TabSpec = { id: RepoTab; label: string; available: boolean; unavailable?: string };

const LIVE_STEPS = ['web', 'a11y'];

export function repoTabs(repo: RepoRecord, data: Dataset): TabSpec[] {
  const s = repo.latest;
  return [
    { id: 'summary', label: 'Summary', available: true },
    { id: 'code', label: 'Code', available: true },
    // Only for repositories made of several apps (lib/subapps.py); the others don't get the tab at all.
    ...(s.results?.subapps && s.results.subapps.status !== 'skipped' ? [{
      id: 'apps' as const, label: 'Sub-apps', available: s.results.subapps.status === 'ok' && !!s.results.subapps.apps?.length,
      unavailable: s.results.subapps.reason || 'No sub-app code was found.',
    }] : []),
    {
      id: 'live', label: 'Live site', available: LIVE_STEPS.some((n) => ran(s, n)),
      unavailable: s.results?.web?.reason || 'No live-site URLs are set for this repository in targets.json.',
    },
    {
      id: 'people', label: 'People & releases', available: !!data.contributors?.projects?.[repo.name] || !!ran(s, 'git_health'),
      unavailable: 'No contributor data yet. Run bin/contributors run.',
    },
    { id: 'history', label: 'History', available: true },
  ];
}

/** Where a category's evidence lives. */
export function categoryRoute(repo: string, categoryId: string): Route {
  if (categoryId === 'performance' || categoryId === 'accessibility') return { view: 'repo', repo, tab: 'live' };
  if (categoryId === 'team') return { view: 'repo', repo, tab: 'people' };
  return { view: 'repo', repo, tab: 'code', section: categoryId };
}

export function repoTitle(route: RepoRoute, data: Dataset): { title: string; crumbs: Crumb[] } | null {
  if (!data.repos.some((r) => r.name === route.repo)) return null;
  return {
    title: route.repo,
    crumbs: [{ label: 'Portfolio', route: { view: 'portfolio', filters: {} } }, { label: route.repo, route: { view: 'repo', repo: route.repo, tab: 'summary' } }],
  };
}

export function RepoPage({ route, data }: { route: RepoRoute; data: Dataset }) {
  const repo = data.repos.find((r) => r.name === route.repo)!;
  const s = repo.latest;
  const specs = repoTabs(repo, data);
  const spec = specs.find((t) => t.id === route.tab) ?? specs[0];
  const active = spec.available ? spec : specs[0];
  const rc = reportCard(s);
  const actions = useMemo(() => actionList(s), [s]);
  const tabRoute = { ...route, tab: active.id };

  return (
    <RepoProvider value={{ repo, s, actions }}>
      <header className="mb-5">
        <div className="flex items-center gap-3.5">
          <GradeBadge grade={rc.gpa == null ? null : rc.overall as Grade} gpa={rc.gpa} label="Overall" size="lg" />
          <div className="min-w-0">
            <h1 tabIndex={-1} className="text-2xl font-semibold tracking-tight break-words outline-none">{repo.name}</h1>
            <p className="mt-0.5 text-sm [overflow-wrap:anywhere] text-muted-foreground">
              <span className="mr-1 inline-block rounded-full border px-2 text-fine font-semibold">{repo.tier}</span>{' '}
              <span className="font-mono text-[0.92em]">{s.ref}</span> at <span className="font-mono text-[0.92em]">{(s.sha || '').slice(0, 8)}</span>
              {' '}· code as of {s.commit_date} · audited {s.audited_on}
            </p>
          </div>
        </div>
        {(s.paths || []).length > 0 && (
          <p className="mt-1.5 text-fine [overflow-wrap:anywhere] text-muted-foreground">
            Paths audited: <span className="font-mono">{s.paths.join(', ')}</span>
          </p>
        )}
      </header>
      <TabNav
        label={`${repo.name} sections`}
        active={active.id}
        tabs={specs.map((t) => ({ id: t.id, label: t.label, href: format({ view: 'repo', repo: repo.name, tab: t.id }), unavailable: t.available ? undefined : t.unavailable }))}
      />
      {!spec.available && <Callout>{spec.label} isn’t available: {spec.unavailable}</Callout>}
      {active.id === 'summary' && <SummaryTab route={tabRoute} data={data} />}
      {active.id === 'code' && <CodeTab route={tabRoute} />}
      {active.id === 'apps' && <SubAppsTab data={data} />}
      {active.id === 'live' && <LiveTab />}
      {active.id === 'people' && <PeopleTab route={tabRoute} data={data} />}
      {active.id === 'history' && <HistoryTab route={tabRoute} data={data} />}
    </RepoProvider>
  );
}
