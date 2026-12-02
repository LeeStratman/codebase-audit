// App shell: the sidebar, repository search, breadcrumbs and the page area.
// It loads the data once, then shows whichever view the URL names.
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AppSidebar } from '@/components/app-sidebar';
import { LegacyView } from '@/components/legacy-view';
import { type RepoMatch, RepoSearch } from '@/components/repo-search';
import {
  Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator,
} from '@/components/ui/breadcrumb';
import { Separator } from '@/components/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useLocationHash } from '@/hooks/use-location-hash';
import { type Route, type RouteError, format, parse } from '@/lib/router';
import { type Dataset, load } from '@/lib/store';
import { BugsPage } from '@/views/bugs/bugs-page';
import { PortfolioPage } from '@/views/portfolio/portfolio-page';
import { RepoPage, repoTitle } from '@/views/repo/repo-page';
import { TeamPage, teamTitle } from '@/views/team/team-page';

// Views not yet ported to React (public/legacy/views/).
const LEGACY_VIEWS: Record<Exclude<Route['view'], 'portfolio' | 'bugs' | 'team' | 'repo'>, LegacyView> = { reference: ReferenceView };

type Page = { title: string; crumbs: LegacyCrumb[]; element: React.ReactNode } | { notFound: Partial<RouteError> };

/** What the route shows. `key` changes on every navigation, so each view starts afresh, as before. */
function resolve(route: Route | RouteError, data: Dataset, key: string): Page {
  if ('error' in route) return { notFound: route };
  if (route.view === 'portfolio') {
    return { title: 'Portfolio', crumbs: [], element: <PortfolioPage key={key} filters={route.filters} data={data} /> };
  }
  if (route.view === 'bugs') {
    return { title: 'Bugs', crumbs: [], element: <BugsPage key={key} filters={route.filters} data={data} /> };
  }
  if (route.view === 'repo') {
    const head = repoTitle(route, data);
    if (!head) return { notFound: { error: 'unknown-repo', repo: route.repo } };
    return { ...head, element: <RepoPage key={key} route={route} data={data} /> };
  }
  if (route.view === 'team') {
    const head = teamTitle(route, data);
    if (!head) return { notFound: { error: 'unknown-person', person: route.person } };
    return { ...head, element: <TeamPage key={key} route={route} data={data} /> };
  }
  const out = LEGACY_VIEWS[route.view].render(route, data);
  if (out.error) return { notFound: out };
  return { title: out.title, crumbs: out.crumbs || [], element: <LegacyView output={out} renderKey={key} /> };
}

function notFoundMessage(err: RouteError | Partial<RouteError>) {
  if (err.error === 'unknown-repo') return `No report for “${err.repo}”.`;
  if (err.error === 'unknown-person') return `No profile for “${err.person}”.`;
  return 'There’s no page at this address.';
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h1 tabIndex={-1} className="mb-4 text-2xl font-semibold tracking-tight outline-none">{title}</h1>
      <p className="rounded-lg border border-l-[3px] border-l-primary bg-card px-3.5 py-2.5 text-sm text-muted-foreground">{children}</p>
    </>
  );
}

export default function App() {
  const [data, setData] = useState<Dataset | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const { hash, key } = useLocationHash();
  const firstKey = useRef(key);

  useEffect(() => {
    load().then(setData, (e: Error) => setLoadError(e.message));
  }, []);

  const route: Route | RouteError | null = data ? parse(hash, data) : null;
  const page = useMemo(() => (data && route ? resolve(route, data, key) : null), [data, key]);
  const shown = page && 'element' in page ? page : null;

  // After each navigation (not the first load): back to the top, focus on the heading.
  useEffect(() => {
    if (key === firstKey.current) return;
    window.scrollTo(0, 0);
    document.querySelector<HTMLElement>('#app h1')?.focus({ preventScroll: true });
  }, [key]);

  const repos: RepoMatch[] = useMemo(() => (data?.repos || [])
    .map((r) => { const rc = reportCard(r.latest); return { name: r.name, tier: r.tier, grade: rc.gpa == null ? null : rc.overall }; })
    .sort((a, b) => a.name.localeCompare(b.name)), [data]);

  const title = loadError ? 'Couldn’t load the reports' : !data ? 'Loading' : shown ? shown.title : 'Not found';
  useEffect(() => { document.title = `${title} · Code quality`; }, [title]);

  const openSearch = useCallback(() => setSearchOpen(true), []);
  const crumbs = shown?.crumbs || [];
  const active = route && !('error' in route) && shown ? route.view : null;

  return (
    <SidebarProvider>
      <a href="#app" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-1.5">
        Skip to content
      </a>
      <AppSidebar active={active} data={data} onSearch={openSearch} routeKey={key} />
      <SidebarInset className="min-w-0">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          {crumbs.length > 1 && (
            <>
              <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
              <Breadcrumb>
                <BreadcrumbList>
                  {crumbs.map((c, i) => (
                    <Fragment key={i}>
                      {i > 0 && <BreadcrumbSeparator />}
                      <BreadcrumbItem>
                        {i < crumbs.length - 1
                          ? <BreadcrumbLink href={format(c.route)}>{c.label}</BreadcrumbLink>
                          : <BreadcrumbPage>{c.label}</BreadcrumbPage>}
                      </BreadcrumbItem>
                    </Fragment>
                  ))}
                </BreadcrumbList>
              </Breadcrumb>
            </>
          )}
        </header>
        <div id="app" tabIndex={-1} className="w-full max-w-[1320px] px-4 pt-5 pb-16 outline-none md:px-9">
          {loadError ? (
            <Message title="Couldn’t load the reports">{loadError}. Start the dashboard with <code className="font-mono">bin/dashboard</code>.</Message>
          ) : !data ? (
            <p className="text-muted-foreground">Loading reports…</p>
          ) : shown ? (
            shown.element
          ) : (
            <Message title="Not found">
              {notFoundMessage(page && 'notFound' in page ? page.notFound : {})}{' '}
              <a href="#/" className="underline underline-offset-4">Go to the portfolio</a> or search for a repository.
            </Message>
          )}
        </div>
      </SidebarInset>
      <RepoSearch repos={repos} open={searchOpen} onOpenChange={setSearchOpen} />
    </SidebarProvider>
  );
}
