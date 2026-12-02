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

const VIEWS = { portfolio: PortfolioView, repo: RepoView, bugs: BugsView, team: TeamView, reference: ReferenceView };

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
  // The legacy views render once per navigation, as before (key changes on each).
  const { output, notFound } = useMemo((): { output: LegacyViewOutput | null; notFound: Partial<RouteError> | null } => {
    if (!data || !route) return { output: null, notFound: null };
    if ('error' in route) return { output: null, notFound: route };
    const out = VIEWS[route.view].render(route, data);
    return out.error ? { output: null, notFound: out } : { output: out, notFound: null };
  }, [data, key]);

  const repos: RepoMatch[] = useMemo(() => (data?.repos || [])
    .map((r) => { const rc = reportCard(r.latest); return { name: r.name, tier: r.tier, grade: rc.gpa == null ? null : rc.overall }; })
    .sort((a, b) => a.name.localeCompare(b.name)), [data]);

  const title = loadError ? 'Couldn’t load the reports' : !data ? 'Loading' : output ? output.title : 'Not found';
  useEffect(() => { document.title = `${title} · Code quality`; }, [title]);

  const openSearch = useCallback(() => setSearchOpen(true), []);
  const crumbs = output?.crumbs || [];
  const active = route && !('error' in route) && output ? route.view : null;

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
          ) : output ? (
            <LegacyView output={output} renderKey={key} focusHeading={key !== firstKey.current} />
          ) : (
            <Message title="Not found">
              {notFoundMessage(notFound || {})}{' '}
              <a href="#/" className="underline underline-offset-4">Go to the portfolio</a> or search for a repository.
            </Message>
          )}
        </div>
      </SidebarInset>
      <RepoSearch repos={repos} open={searchOpen} onOpenChange={setSearchOpen} />
    </SidebarProvider>
  );
}
