// Team: how the team delivers and who knows what. Delivery (DORA and the
// release log), contributor profiles, the side-by-side comparison and
// knowledge risk; each person's profile hangs off Contributors.
import { Callout } from '@/components/kit';
import { PageHeader } from '@/components/page-header';
import { TabNav } from '@/components/tab-nav';
import { type Crumb, type Route, type TeamTab, format } from '@/lib/router';
import type { Dataset } from '@/lib/store';

import { CompareTab } from './compare-tab';
import { ContributorsTab } from './contributors-tab';
import { DeliveryTab } from './delivery-tab';
import { KnowledgeTab } from './knowledge-tab';
import { PersonPage } from './person-page';

type TeamRoute = Extract<Route, { view: 'team' }>;

const TABS: [TeamTab, string][] = [
  ['delivery', 'Delivery'],
  ['contributors', 'Contributors'],
  ['compare', 'Compare'],
  ['knowledge', 'Knowledge risk'],
];
const tabLabel = (tab: TeamTab) => TABS.find(([id]) => id === tab)![1];

/** The page title and breadcrumbs, or null for a person with no profile. */
export function teamTitle(route: TeamRoute, data: Dataset): { title: string; crumbs: Crumb[] } | null {
  if (!data.contributors) return { title: 'Team', crumbs: [] };
  const team: Crumb = { label: 'Team', route: { view: 'team', tab: 'delivery' } };
  if (route.person) {
    if (!data.contributors.people.some((p) => p.name === route.person)) return null;
    return { title: route.person, crumbs: [team, { label: 'Contributors', route: { view: 'team', tab: 'contributors' } }, { label: route.person, route }] };
  }
  const label = tabLabel(route.tab);
  return { title: `${label} · Team`, crumbs: [team, { label, route }] };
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
  if (route.person) return <PersonPage p={contrib.people.find((p) => p.name === route.person)!} data={data} route={route} />;
  return (
    <>
      <PageHeader title="Team">How the team ships, who works where, and where knowledge sits with one person.</PageHeader>
      <TabNav label="Team sections" active={route.tab} tabs={TABS.map(([id, label]) => ({ id, label, href: format({ view: 'team', tab: id }) }))} />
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
