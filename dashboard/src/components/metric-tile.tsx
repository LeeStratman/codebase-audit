// A headline number: label (with its explainer), value coloured by band, and a
// line saying what it means. Wraps in a link when it leads somewhere.
import { ExplainButton } from '@/components/explain-button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

export type Band = 'good' | 'warn' | 'bad' | 'na';

const BAND_TEXT: Record<Band, string> = { good: 'text-good', warn: 'text-warn', bad: 'text-bad', na: '' };

type Props = {
  label: string;
  value: React.ReactNode;
  band?: Band;
  /** Beside the value: a GPA, a delta. */
  aside?: React.ReactNode;
  meaning?: React.ReactNode;
  /** A metric or category id with an explainer. */
  explain?: string;
  href?: string;
  children?: React.ReactNode;
};

export function MetricTile({ label, value, band = 'na', aside, meaning, explain, href, children }: Props) {
  const card = (
    <Card className={cn('h-full gap-0 px-3.5 py-3 shadow-none', href && 'transition-colors group-hover:border-foreground/30')}>
      <div className="flex items-center text-[12.5px] text-muted-foreground">
        {label}
        {explain && <ExplainButton id={explain} label={label} />}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2.5">
        <span className={cn('text-2xl font-semibold tabular-nums', BAND_TEXT[band])}>{value}</span>
        {aside}
      </div>
      {children}
      {meaning && <div className="mt-1 text-xs leading-snug text-muted-foreground">{meaning}</div>}
    </Card>
  );
  return href ? <a href={href} className="group block rounded-xl text-inherit">{card}</a> : card;
}
