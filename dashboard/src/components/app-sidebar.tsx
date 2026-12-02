import { Bug, FileText, LayoutGrid, Search, Users } from 'lucide-react';
import { useEffect } from 'react';

import { Kbd } from '@/components/kbd';
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarHeader,
  SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar,
} from '@/components/ui/sidebar';
import type { ViewName } from '@/lib/router';
import type { Dataset } from '@/lib/store';

const NAV: { view: ViewName; label: string; href: string; icon: typeof Bug }[] = [
  { view: 'portfolio', label: 'Portfolio', href: '#/', icon: LayoutGrid },
  { view: 'bugs', label: 'Bugs', href: '#/bugs', icon: Bug },
  { view: 'team', label: 'Team', href: '#/team', icon: Users },
  { view: 'reference', label: 'Reference', href: '#/reference', icon: FileText },
];

const FEED_LABEL: Record<string, string> = { contributors: 'Contributor data', bugrisk: 'Likely-bug data' };

/** Open leads to review: high and medium confidence likely bugs, plus Jira candidates. */
export function openBugCount(data: Dataset) {
  return (data.bugrisk?.leads || []).filter((l) => ['high', 'medium'].includes(l.confidence) && !['not_a_bug', 'fixed'].includes(l.triage)).length
    + (data.contributors?.triage?.candidates || []).filter((c) => c.linked_to_code || c.recent).length;
}

export function AppSidebar({ active, data, onSearch, routeKey }: {
  active: ViewName | null;
  data: Dataset | null;
  onSearch: () => void;
  routeKey: string;
}) {
  const { setOpenMobile } = useSidebar();
  useEffect(() => { setOpenMobile(false); }, [routeKey, setOpenMobile]);

  const bugs = data ? openBugCount(data) : 0;
  const audited = data?.repos.map((r) => r.latest.audited_on).sort().pop();
  const missing = data ? Object.entries(data.feeds).filter(([, s]) => !s.ok) : [];

  return (
    <Sidebar>
      <SidebarHeader className="gap-3 p-3">
        <a href="#/" className="flex items-center gap-2 px-1 py-1 text-[15px] font-semibold text-sidebar-foreground">
          <span aria-hidden="true" className="size-[18px] rounded-[5px] bg-[linear-gradient(135deg,var(--good)_0_50%,var(--primary)_50%_100%)]" />
          Code quality
        </a>
        <button
          type="button"
          onClick={onSearch}
          className="flex h-8 w-full items-center gap-2 rounded-md border bg-background px-2.5 text-sm text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <Search className="size-4" aria-hidden="true" />
          <span className="flex-1 text-left">Jump to a repository</span>
          <Kbd>/</Kbd>
        </button>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu aria-label="Main">
              {NAV.map((n) => (
                <SidebarMenuItem key={n.view}>
                  <SidebarMenuButton asChild isActive={active === n.view}>
                    <a href={n.href} aria-current={active === n.view ? 'page' : undefined}>
                      <n.icon aria-hidden="true" />
                      <span>{n.label}</span>
                    </a>
                  </SidebarMenuButton>
                  {n.view === 'bugs' && bugs > 0 && (
                    <SidebarMenuBadge className="bg-warn-bg text-warn rounded-full" title={`${bugs} open leads to review (high and medium confidence, plus Jira candidates)`}>
                      {bugs.toLocaleString()}
                    </SidebarMenuBadge>
                  )}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      {data && (
        <SidebarFooter className="border-t px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          <div>{data.repos.length.toLocaleString()} repositories</div>
          <div>Last audit {audited || '—'}</div>
          {missing.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-warn">
              {missing.map(([name, s]) => (
                <li key={name} title={s.ok ? undefined : s.detail}>{FEED_LABEL[name] || name} missing</li>
              ))}
            </ul>
          )}
        </SidebarFooter>
      )}
    </Sidebar>
  );
}
