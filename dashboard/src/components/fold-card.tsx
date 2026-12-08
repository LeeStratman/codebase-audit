// A card that folds away: the title and a one-line summary show, the detail
// opens on click.
import { ChevronRight } from 'lucide-react';

import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

export function FoldCard({ title, note, children, className }: { title: string; note?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <Card className={cn('gap-0 py-0 shadow-none', className)}>
      <Collapsible className="group/fold">
        <CollapsibleTrigger className="flex w-full cursor-pointer flex-wrap items-baseline gap-x-2 gap-y-0.5 px-5 py-4 text-left">
          <ChevronRight className="size-4 shrink-0 translate-y-0.5 self-start text-muted-foreground transition-transform group-data-[state=open]/fold:rotate-90" aria-hidden="true" />
          <h2 className="text-base font-semibold">{title}</h2>
          {note && <span className="text-fine text-muted-foreground">{note}</span>}
        </CollapsibleTrigger>
        <CollapsibleContent className="px-5 pb-5">{children}</CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
