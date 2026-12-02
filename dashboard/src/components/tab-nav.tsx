// A row of tabs that are links: each tab is an address, so the browser's back
// button and bookmarks work. A tab with nothing to show is greyed out with why.
import { cn } from '@/lib/utils';

export type TabItem = { id: string; label: string; href: string; unavailable?: string };

export function TabNav({ label, tabs, active }: { label: string; tabs: TabItem[]; active: string }) {
  return (
    <nav aria-label={label} className="mb-5 inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted p-[3px] text-muted-foreground">
      {tabs.map((t) => (t.unavailable ? (
        <span key={t.id} title={t.unavailable} aria-disabled="true" className="cursor-not-allowed rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap opacity-45">
          {t.label}
        </span>
      ) : (
        <a
          key={t.id}
          href={t.href}
          aria-current={t.id === active ? 'page' : undefined}
          className={cn(
            'rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
            t.id === active && 'bg-background text-foreground shadow-sm dark:border dark:border-input dark:bg-input/30',
          )}
        >
          {t.label}
        </a>
      )))}
    </nav>
  );
}
