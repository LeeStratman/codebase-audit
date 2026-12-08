// The compact standing: how one repository is, stated once. The GPA in a
// sentence, then each category with the measure holding it back. A grade opens
// the measures behind it; a category name goes to its evidence.
import { GradeBadge } from '@/components/grade-badge';
import { Link, ToneBadge } from '@/components/kit';
import { Card } from '@/components/ui/card';
import { type GradeDetailAddress, type Standing, toRoute } from '@/lib/grade-presenter';
import { format } from '@/lib/router';

type Props = {
  standing: Standing;
  /** Opens the measures without leaving the page; the address bar still follows. */
  onOpen: (address: GradeDetailAddress) => void;
  /** Where a category's evidence lives, by category id. */
  evidenceHref: (categoryId: string) => string;
};

/** A real link, so it can be copied or opened in a new tab, that opens in place on a plain click. */
function OpenDetail({ address, title, onOpen, className, children }: {
  address: GradeDetailAddress; title: string; onOpen: Props['onOpen']; className?: string; children: React.ReactNode;
}) {
  return (
    <a
      href={format(toRoute(address))}
      title={title}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onOpen(address);
      }}
    >
      {children}
    </a>
  );
}

export function GradeStanding({ standing: s, onOpen, evidenceHref }: Props) {
  return (
    <Card className="min-w-0 gap-0 px-5 py-4 shadow-none">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">Report card</h2>
        <p className="text-[13px] text-muted-foreground">
          {s.gpa == null ? 'Not enough measured to grade.' : `GPA ${s.gpa.toFixed(2)} of 4.`}
          {s.strongest && s.weakest ? ` Strongest in ${s.strongest.toLowerCase()}, weakest in ${s.weakest.toLowerCase()}.` : ''}
        </p>
      </div>
      <ul className="grid gap-x-4.5 gap-y-0.5 sm:grid-cols-[repeat(auto-fill,minmax(260px,1fr))]">
        {s.categories.map((c) => (
          <li key={c.id} className="flex items-start gap-2.5 border-t py-2">
            <OpenDetail
              address={c.detail}
              title={`${c.label}: the measures behind this grade`}
              onOpen={onOpen}
              className="mt-px shrink-0 rounded-md hover:brightness-95 hover:ring-1 hover:ring-current"
            >
              <GradeBadge grade={c.letter} label={c.label} />
            </OpenDetail>
            <div className="min-w-0">
              <Link href={evidenceHref(c.id)}><b>{c.label}</b></Link>
              {c.cappedBy && <> <ToneBadge tone="warn" title={`Held down by: ${c.cappedBy}`}>capped</ToneBadge></>}
              <div className="text-fine text-muted-foreground">{c.weakest}</div>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-fine">
        <OpenDetail
          address={s.detail}
          title="Every measure behind every grade"
          onOpen={onOpen}
          className="text-link underline-offset-4 hover:underline"
        >
          Every measure behind the grade, with its target →
        </OpenDetail>
      </p>
    </Card>
  );
}
