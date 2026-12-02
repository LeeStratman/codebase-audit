import { cn } from '@/lib/utils';

export function Kbd({ className, ...props }: React.ComponentProps<'kbd'>) {
  return (
    <kbd
      aria-hidden="true"
      className={cn('pointer-events-none inline-flex h-5 select-none items-center rounded border bg-muted px-1.5 font-mono text-[11px] text-muted-foreground', className)}
      {...props}
    />
  );
}
