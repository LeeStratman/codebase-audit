// Small building blocks shared by the views: number formats, cards, notes,
// tone badges, tooltips, folds, stats and the legend swatches charts use.
import { ChevronRight } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

// ---- formats (as the old views: a dash for no value) -----------------------

export { num, pct } from '@/lib/format';
export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

// ---- layout ------------------------------------------------------------------

/** Cards in two columns on wide screens; `wide` cards span both. */
export const Grid = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <div className={cn('grid grid-cols-1 items-start gap-4 lg:grid-cols-2', className)}>{children}</div>
);

export function Section({ title, aside, wide, id, className, children }: {
  title: React.ReactNode; aside?: React.ReactNode; wide?: boolean; id?: string; className?: string; children: React.ReactNode;
}) {
  return (
    <Card id={id} className={cn('min-w-0 gap-0 px-5 py-4 shadow-none', wide && 'lg:col-span-2', className)}>
      <h2 className="mb-2.5 text-base font-semibold">
        {title}
        {aside && <span className="ml-2 text-fine font-normal text-muted-foreground">{aside}</span>}
      </h2>
      {children}
    </Card>
  );
}

export const Tiles = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <div className={cn('mb-5 grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] sm:gap-3', className)}>{children}</div>
);

export const Note = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <p className={cn('mt-2 max-w-[110ch] text-fine text-muted-foreground', className)}>{children}</p>
);
export const Lead = ({ children }: { children: React.ReactNode }) => <p className="mb-3 max-w-[85ch] text-body leading-relaxed">{children}</p>;
export const Muted = ({ children }: { children: React.ReactNode }) => <span className="text-muted-foreground">{children}</span>;
export const Mono = ({ children, className }: { children: React.ReactNode; className?: string }) => <span className={cn('font-mono text-[0.92em]', className)}>{children}</span>;
export const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="mt-4 mb-2 text-heading font-semibold">{children}</h3>;

export const Callout = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <p className={cn('mb-5 rounded-lg border border-l-[3px] border-l-link bg-card px-3.5 py-2.5 text-body text-muted-foreground', className)}>{children}</p>
);

export const Link = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <a href={href} className="text-link underline-offset-4 hover:underline">{children}</a>
);

// ---- badges and tooltips ---------------------------------------------------------

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'na';
/** How soon a card's answer needs acting on: it sets the answer's word and colour. The same
 *  Now / Next / Later the summary's Fix-first list uses. */
export type Urgency = 'now' | 'next' | 'later' | 'none';
const TONE: Record<Tone, string> = {
  good: 'bg-good-bg text-good',
  warn: 'bg-warn-bg text-warn',
  bad: 'bg-bad-bg text-bad',
  info: 'bg-secondary text-secondary-foreground',
  na: 'bg-muted text-muted-foreground',
};

export function ToneBadge({ tone, title, className, children }: { tone: Tone; title?: string; className?: string; children: React.ReactNode }) {
  return <Badge title={title} className={cn('font-semibold tabular-nums', TONE[tone], className)}>{children}</Badge>;
}

const URGENCY: Record<Urgency | 'basics', { label: string; className: string }> = {
  now: { label: 'Fix now', className: 'bg-bad-bg text-bad' },
  next: { label: 'Fix next', className: 'bg-warn-bg text-warn' },
  later: { label: 'Fix later', className: 'bg-later-bg text-later' },
  none: { label: 'Nothing to do', className: 'bg-good-bg text-good' },
  // Fix-first's setup tier: small one-off fixes, not ranked by urgency.
  basics: { label: 'Basics', className: 'border bg-background text-muted-foreground' },
};

/** An urgency as a word in its colour: the tag on card answers and action items. */
export function UrgencyTag({ urgency, className }: { urgency: Urgency | 'basics'; className?: string }) {
  const u = URGENCY[urgency];
  return <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-label font-semibold whitespace-nowrap', u.className, className)}>{u.label}</span>;
}

/** The card's answer, directly under its title: how urgent it is, in words and colour, then the
 *  sentence. `secondary` lines answer for a separate part (dev-only packages) under the main one. */
export function ResultLine({ urgency, secondary, children }: { urgency: Urgency; secondary?: boolean; children: React.ReactNode }) {
  return (
    <p className={cn('flex flex-wrap items-baseline gap-x-2 gap-y-1 text-body', secondary ? 'font-normal' : 'font-semibold')}>
      <UrgencyTag urgency={urgency} />
      <span>{children}</span>
    </p>
  );
}

/** A styled tooltip: a bold title over a body whose line breaks are kept. */
export function Tip({ title, body, children }: { title: string; body: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="max-w-80 whitespace-pre-line"><b className="block">{title}</b>{body}</TooltipContent>
    </Tooltip>
  );
}

/** A fold under a chart or card: the table behind it, or more detail. */
export function Fold({ label = 'Table view', children }: { label?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Collapsible className="group/fold mt-2">
      <CollapsibleTrigger className="inline-flex cursor-pointer items-center gap-1 text-label text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]/fold:rotate-90" aria-hidden="true" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

// ---- legend ------------------------------------------------------------------------

export type SwatchKind = 'me' | 'med' | 'band' | 'dot' | 1 | 2 | 3 | 4;
export function Swatch({ kind }: { kind: SwatchKind }) {
  const base = 'mr-1.5 inline-block w-3.5 shrink-0';
  if (kind === 'me') return <i className={cn(base, 'h-[3px] bg-series-1')} />;
  if (kind === 'med') return <i className={cn(base, 'h-0 border-t-2 border-dashed border-band-line')} />;
  if (kind === 'band') return <i className={cn(base, 'h-2.5 rounded-sm border bg-band')} />;
  if (kind === 'dot') return <i className={cn(base, 'size-2.5 w-2.5 rounded-full bg-series-1')} />;
  return <i className={cn(base, 'h-[3px]')} style={{ background: `var(--cat-${kind})` }} />;
}

export function Legend({ items, className }: { items: [SwatchKind, React.ReactNode][]; className?: string }) {
  return (
    <div className={cn('mb-2 flex flex-wrap gap-x-4 gap-y-1 text-label text-muted-foreground', className)}>
      {items.map(([k, label], i) => <span key={i} className="inline-flex items-center"><Swatch kind={k} />{label}</span>)}
    </div>
  );
}

export const TEAM_LEGEND: [SwatchKind, string][] = [['med', 'Team median'], ['band', 'Middle half of the team']];
