// Jump to a repository: a command palette over every audited repository,
// opened from the sidebar or by pressing "/" anywhere outside a text field.
import { useEffect, useRef } from 'react';

import { type Grade, GradeBadge } from '@/components/grade-badge';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { go } from '@/lib/router';

export type RepoMatch = { name: string; tier: string; grade: Grade | null };

// Substring match, earlier matches first (cmdk sorts by the score), as the old search box did.
const substring = (value: string, search: string) => {
  const at = value.toLowerCase().indexOf(search.trim().toLowerCase());
  return at < 0 ? 0 : 1 / (1 + at);
};

export function RepoSearch({ repos, open, onOpenChange }: { repos: RepoMatch[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || (e.target as Element).closest?.('input, textarea, select, [contenteditable]')) return;
      e.preventDefault();
      onOpenChange(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onOpenChange]);

  // Re-sorting keeps the old scroll position, which can hide the best match: go back to the top.
  const list = useRef<HTMLDivElement>(null);
  const toTop = () => requestAnimationFrame(() => list.current?.scrollTo({ top: 0 }));

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Jump to a repository" description="Type part of a repository's name" filter={substring}>
      <CommandInput placeholder="Jump to a repository" onValueChange={toTop} />
      <CommandList ref={list}>
        <CommandEmpty>No repository matches.</CommandEmpty>
        <CommandGroup heading="Repositories">
          {repos.map((r) => (
            <CommandItem
              key={r.name}
              value={r.name}
              onSelect={() => { onOpenChange(false); go({ view: 'repo', repo: r.name, tab: 'summary' }); }}
            >
              <GradeBadge grade={r.grade} />
              <span className="flex-1 break-all">{r.name}</span>
              <span className="text-fine text-muted-foreground">{r.tier}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
