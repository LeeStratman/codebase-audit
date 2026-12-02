// Team: how the team delivers and who knows what. Delivery (DORA and the
// release log), contributor profiles, the side-by-side comparison and
// knowledge risk; each person's profile hangs off Contributors.
import { PageHeader } from '@/components/page-header';
import { type Route, type TeamTab, format } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import { CompareTab } from './compare-tab';
import { ContributorsTab } from './contributors-tab';
import { DeliveryTab } from './delivery-tab';
import { KnowledgeTab } from './knowledge-tab';
import { PersonPage } from './person-page';
import { Callout } from './ui';

type TeamRoute = Extract<Route, { view: 'team' }>;

const TABS: [TeamTab, string][] = [
  ['delivery', 'Delivery'],
  ['contributors', 'Contributors'],
  ['compare', 'Compare'],
  ['knowledge', 'Knowledge risk'],
];
const tabLabel = (tab: TeamTab) => TABS.find(([id]) => id === tab)![1];

/** The page title and breadcrumbs, or null for a person with no profile. */
export function teamTitle(route: TeamRoute, data: Dataset): { title: string; crumbs: LegacyCrumb[] } | null {
  if (!data.contributors) return { title: 'Team', crumbs: [] };
  const team: LegacyCrumb = { label: 'Team', route: { view: 'team', tab: 'delivery' } };
  if (route.person) {
    if (!data.contributors.people.some((p) => p.name === route.person)) return null;
    return { title: route.person, crumbs: [team, { label: 'Contributors', route: { view: 'team', tab: 'contributors' } }, { label: route.person, route }] };
  }
  const label = tabLabel(route.tab);
  return { title: `${label} · Team`, crumbs: [team, { label, route }] };
}

function TabNav({ tab }: { tab: TeamTab }) {
  return (
    <nav aria-label="Team sections" className="mb-5 inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted p-[3px] text-muted-foreground">
      {TABS.map(([id, label]) => (
        <a
          key={id}
          href={format({ view: 'team', tab: id })}
          aria-current={id === tab ? 'page' : undefined}
          className={cn(
            'rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
            id === tab && 'bg-background text-foreground shadow-sm dark:border dark:border-input dark:bg-input/30',
          )}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}

export function TeamPage({ route, data }: { route: TeamRoute; data: Dataset }) {
  const contrib = data.contributors;
  if (!contrib) {
    return (
      <>
        <PageHeader title="Team" />
        <Callout>No contributor data yet. Run <code className="font-mono">bin/contributors run</code>, then refresh.</Callout>
      </>
    );
  }
  if (route.person) return <PersonPage p={contrib.people.find((p) => p.name === route.person)!} data={data} />;
  return (
    <>
      <PageHeader title="Team">How the team ships, who works where, and where knowledge sits with one person.</PageHeader>
      <TabNav tab={route.tab} />
      {route.tab !== 'compare' && (
        <Callout>
          Team figures are for everyone. Profiles and comparisons are evidence for a conversation, not a verdict: each measure is a narrow slice of the work.
        </Callout>
      )}
      {route.tab === 'delivery' && <DeliveryTab contrib={contrib} />}
      {route.tab === 'contributors' && <ContributorsTab contrib={contrib} />}
      {route.tab === 'compare' && <CompareTab contrib={contrib} />}
      {route.tab === 'knowledge' && <KnowledgeTab data={data} />}
    </>
  );
}
