// The "?" beside a grade or number: what it means, its target and how it's
// measured, with a link to the Reference page. The words come from the Measure
// Glossary (src/lib/glossary.ts), the one source for them.
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { glossary } from '@/lib/glossary';
import { cn } from '@/lib/utils';

export function ExplainButton({ id, label, className }: { id: string; label: string; className?: string }) {
  if (!glossary.lookup({ id, density: 'line' })) return null;
  return (
    <Explainer id={id}>
      <button
        type="button"
        aria-label={`What ${label} means`}
        className={cn(
          'ml-1.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border bg-card align-middle text-[10px] font-semibold leading-none text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground',
          className,
        )}
      >
        ?
      </button>
    </Explainer>
  );
}

/** Opens the explainer for `id` from any trigger (a "?" button, a grade chip). */
export function Explainer({ id, children }: { id: string; children: React.ReactElement }) {
  const e = glossary.lookup({ id, density: 'full' });
  if (!e) return children;
  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="start" className="w-[min(360px,calc(100vw-16px))] text-[13px] leading-normal">
        <div className="font-semibold">{e.title}</div>
        <p className="mt-1 mb-2">{e.meaning}</p>
        {e.targets && (
          <>
            <Label>Targets</Label>
            <p className="mt-1 mb-2 whitespace-pre-line text-muted-foreground">{e.targets}</p>
          </>
        )}
        <Label>How it’s measured</Label>
        <p className="mt-1 mb-2">{e.method}</p>
        <a href={`#/reference/${encodeURIComponent(e.referenceAnchor ?? '')}`} className="font-medium text-link underline-offset-4 hover:underline">
          More in Reference →
        </a>
      </PopoverContent>
    </Popover>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => (
  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</div>
);
