import { cva, type VariantProps } from 'class-variance-authority';

import { Explainer } from '@/components/explain-button';
import { glossary } from '@/lib/glossary';
import type { Grade } from '@/lib/grading';
import { cn } from '@/lib/utils';

export type { Grade };
export const toGrade = (g: unknown): Grade | null => (['A', 'B', 'C', 'D', 'F'].includes(g as string) ? (g as Grade) : null);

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
        lg: 'h-10 min-w-10 rounded-[10px] px-1.5 text-xl',
        xl: 'h-14 min-w-14 rounded-xl px-2 text-[28px]',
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
  /** A metric or category id: the badge opens what it means. */
  explain?: string;
  className?: string;
} & Pick<VariantProps<typeof gradeVariants>, 'size'>;

export function GradeBadge({ grade, label, gpa, href, explain, size, className }: Props) {
  const name = `${label ? `${label}: ` : ''}${grade ? `grade ${grade}` : 'not graded'}${gpa != null ? `, GPA ${gpa.toFixed(2)}` : ''}`;
  const cls = cn(gradeVariants({ grade: grade ?? 'none', size }), href && 'hover:brightness-95 hover:ring-1 hover:ring-current', className);
  if (explain && glossary.lookup({ id: explain, density: 'line' })) {
    return (
      <Explainer id={explain}>
        <button type="button" aria-label={`${name}. What this means`} title={name} className={cn(cls, 'cursor-pointer hover:brightness-95 hover:ring-1 hover:ring-current')}>
          {grade ?? '—'}
        </button>
      </Explainer>
    );
  }
  if (href) return <a href={href} aria-label={name} title={name} className={cls}>{grade ?? '·'}</a>;
  return <span role="img" aria-label={name} title={name} className={cls}>{grade ?? '—'}</span>;
}
