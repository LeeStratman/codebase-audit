// A ranked list of things to act on, each with a severity badge. Shows the
// first few; the rest fold behind "Show all".
import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type Severity = 'fix-now' | 'fix-soon' | 'improve' | 'minor';
export type Finding = { id: string; severity: Severity; title: React.ReactNode; where?: string; href?: string; body?: React.ReactNode };

export const SEVERITY: Record<Severity, { label: string; className: string; rank: number }> = {
  'fix-now': { label: 'Fix now', className: 'bg-bad-bg text-bad', rank: 0 },
  'fix-soon': { label: 'Fix soon', className: 'bg-warn-bg text-warn', rank: 1 },
  improve: { label: 'Improve', className: 'bg-secondary text-secondary-foreground', rank: 2 },
  minor: { label: 'Minor', className: 'bg-secondary text-secondary-foreground', rank: 3 },
};

export function SeverityBadge({ severity, className }: { severity: Severity; className?: string }) {
  const s = SEVERITY[severity];
  return <Badge className={cn('min-w-[62px] rounded-full font-semibold', s.className, className)}>{s.label}</Badge>;
}

export function FindingsList({ items, limit = Infinity, empty = 'Nothing here.' }: { items: Finding[]; limit?: number; empty?: string }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const sorted = items.slice().sort((a, b) => SEVERITY[a.severity].rank - SEVERITY[b.severity].rank);
  const shown = all ? sorted : sorted.slice(0, limit);
  return (
    <>
      <ul className="divide-y">
        {shown.map((f) => (
          <li key={f.id} className="flex items-start gap-2.5 py-2.5 first:pt-0.5">
            <SeverityBadge severity={f.severity} className="mt-0.5" />
            <div className="min-w-0">
              <div className="font-semibold">
                {f.href ? <a href={f.href} className="text-link underline-offset-4 hover:underline">{f.title}</a> : f.title}
                {f.where && <span className="ml-1.5 text-fine font-normal text-muted-foreground">{f.where}</span>}
              </div>
              {f.body && <div className="mt-0.5 text-[13px]">{f.body}</div>}
            </div>
          </li>
        ))}
      </ul>
      {sorted.length > limit && (
        <Button variant="link" size="sm" className="h-auto px-0" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${sorted.length}`}
        </Button>
      )}
    </>
  );
}
