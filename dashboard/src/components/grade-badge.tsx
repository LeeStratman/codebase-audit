import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

export type Grade = 'A' | 'B' | 'C' | 'D' | 'F';

// The dashboard's A–F colours: green, pale green, amber, pale red, red.
export const gradeVariants = cva(
  'inline-flex shrink-0 items-center justify-center rounded-md border border-transparent font-bold leading-none tabular-nums',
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
      size: {
        sm: 'h-5 min-w-[22px] px-1 text-[11px]',
        default: 'h-[22px] min-w-[26px] px-1.5 text-[13px]',
        cell: 'h-[26px] w-[34px] text-[13px]',
      },
    },
    defaultVariants: { size: 'default' },
  },
);

type Props = {
  grade: Grade | null;
  /** What is graded, for the accessible name: "wfaa-forms, Security". */
  label?: string;
  gpa?: number | null;
  /** Renders a link to the evidence behind the grade. */
  href?: string;
  className?: string;
} & Pick<VariantProps<typeof gradeVariants>, 'size'>;

export function GradeBadge({ grade, label, gpa, href, size, className }: Props) {
  const name = `${label ? `${label}: ` : ''}${grade ? `grade ${grade}` : 'not graded'}${gpa != null ? `, GPA ${gpa.toFixed(2)}` : ''}`;
  const cls = cn(gradeVariants({ grade: grade ?? 'none', size }), href && 'hover:brightness-95 hover:ring-1 hover:ring-current', className);
  if (href) return <a href={href} aria-label={name} title={name} className={cls}>{grade ?? '·'}</a>;
  return <span role="img" aria-label={name} title={name} className={cls}>{grade ?? '—'}</span>;
}
