// The "?" beside a grade or number: what it means, its target and how it's
// measured, with a link to the Reference page.
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export function ExplainButton({ id, label, className }: { id: string; label: string; className?: string }) {
  const e = Kit.explain(id);
  if (!e) return null;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`What ${label} means`}
        className={cn(
          'ml-1.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full border bg-card align-middle text-[10px] font-semibold leading-none text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground',
          className,
        )}
      >
        ?
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(360px,calc(100vw-16px))] text-[13px] leading-normal">
        <div className="font-semibold">{e.title}</div>
        <p className="mt-1 mb-2">{e.meaning}</p>
        {e.threshold && (
          <>
            <Label>Targets</Label>
            <p className="mt-1 mb-2 whitespace-pre-line text-muted-foreground">{e.threshold}</p>
          </>
        )}
        <Label>How it’s measured</Label>
        <p className="mt-1 mb-2">{e.howMeasured}</p>
        <a href={`#/reference/${encodeURIComponent(e.referenceAnchor)}`} className="font-medium text-link underline-offset-4 hover:underline">
          More in Reference →
        </a>
      </PopoverContent>
    </Popover>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => (
  <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{children}</div>
);
