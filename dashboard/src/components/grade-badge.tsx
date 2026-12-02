import { cva } from 'class-variance-authority';

import { cn } from '@/lib/utils';

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

// The dashboard's A–F colours: green, pale green, amber, pale red, red.
const gradeVariants = cva(
  'inline-flex min-w-[26px] h-[22px] shrink-0 items-center justify-center rounded-md border border-transparent px-1.5 text-[13px] font-bold leading-none tabular-nums',
  {
    variants: {
      grade: {
        A: 'bg-good-bg text-good',
        B: 'bg-[color-mix(in_srgb,var(--good-bg)_55%,var(--card))] text-good border-[color-mix(in_srgb,var(--good)_25%,transparent)]',
        C: 'bg-warn-bg text-warn',
        D: 'bg-[color-mix(in_srgb,var(--bad-bg)_60%,var(--card))] text-bad border-[color-mix(in_srgb,var(--bad)_25%,transparent)]',
        F: 'bg-bad-bg text-bad border-[color-mix(in_srgb,var(--bad)_45%,transparent)]',
        none: 'bg-muted text-muted-foreground',
      },
    },
  },
);

export function GradeBadge({ grade, label, className }: { grade: Grade | null; label?: string; className?: string }) {
  const name = `${label ? `${label}: ` : ''}${grade ? `grade ${grade}` : 'not graded'}`;
  return (
    <span role="img" aria-label={name} title={name} className={cn(gradeVariants({ grade: grade ?? 'none' }), className)}>
      {grade ?? '—'}
    </span>
  );
}
