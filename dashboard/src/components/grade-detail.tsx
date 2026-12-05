// The measures behind a grade, on demand: every measure with its value, its
// target for an A and what it means. One rendering, opened from any grade.
import { GradeBadge } from '@/components/grade-badge';
import { Muted, Note, Tip } from '@/components/kit';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { CategoryDetail, GradeDetail, GradeDetailError, MeasureRow } from '@/lib/grade-presenter';
import { cn } from '@/lib/utils';

type Shown = GradeDetail | GradeDetailError;

const isError = (d: Shown): d is GradeDetailError => 'error' in d;

/** The glossary text for a measure, as a tooltip body. */
function tipBody(r: MeasureRow): string | null {
  if (!r.glossary) return null;
  return [r.glossary.meaning, r.glossary.targets, r.glossary.method].filter(Boolean).join('\n\n');
}

function Row({ r }: { r: MeasureRow }) {
  const body = tipBody(r);
  return (
    <tr className="border-t">
      <td className="px-1 py-1 text-left">
        {body
          ? (
            <Tip title={r.glossary!.title} body={body}>
              <span tabIndex={0} className="cursor-help underline decoration-muted-foreground/40 decoration-dotted underline-offset-2">{r.label}</span>
            </Tip>
          )
          : r.label}
      </td>
      <td className="px-1 py-1 text-right whitespace-nowrap tabular-nums">
        {r.value}
        {r.note && <div className="text-[11px] font-normal whitespace-normal text-muted-foreground">{r.note}</div>}
      </td>
      <td className="px-1 py-1 text-right">{r.letter == null ? <Muted>n/a</Muted> : <GradeBadge grade={r.letter} size="sm" label={r.label} />}</td>
      <td className="px-1 py-1 text-right whitespace-nowrap text-muted-foreground">A: {r.target}</td>
    </tr>
  );
}

function Category({ c, highlight }: { c: CategoryDetail; highlight: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-lg border px-3 py-2.5', highlight && 'border-foreground/40 bg-muted/40')}>
      <div className="mb-1.5 flex items-start gap-2.5">
        <GradeBadge grade={c.letter} label={c.label} />
        <div><b>{c.label}</b><div className="text-xs text-muted-foreground">{c.what}</div></div>
      </div>
      {c.rows.length
        ? <table className="w-full text-[12.5px]"><tbody>{c.rows.map((r, i) => <Row key={i} r={r} />)}</tbody></table>
        : <p className="text-xs text-muted-foreground">{c.notGraded || 'Not measured in this audit.'}</p>}
    </div>
  );
}

const ERRORS: Record<GradeDetailError['error'], (e: GradeDetailError) => string> = {
  'ungraded-category': (e) => `“${(e as { category: string }).category}” isn’t a graded category in this audit.`,
  'no-person-grades': (e) => {
    const { person, repo } = e as { person: string; repo: string };
    return `No graded code for ${person} in ${repo}.`;
  },
};

export function GradeDetailDialog({ shown, onClose, heading = 'Every measure behind the grade', footnote }: {
  shown: Shown | null;
  onClose: () => void;
  heading?: string;
  /** Replaces the grading note under the measures. */
  footnote?: React.ReactNode;
}) {
  return (
    <Dialog open={!!shown} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[min(980px,calc(100vw-2rem))]">
        {shown && isError(shown) ? (
          <>
            <DialogHeader>
              <DialogTitle>Nothing to show</DialogTitle>
              <DialogDescription>{ERRORS[shown.error](shown)}</DialogDescription>
            </DialogHeader>
          </>
        ) : shown ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2.5">
                <GradeBadge grade={shown.overall} gpa={shown.gpa} label="Overall" />
                {heading}
              </DialogTitle>
              <DialogDescription>
                {shown.gpa == null ? 'Not enough measured to grade.' : `Overall ${shown.overall}, GPA ${shown.gpa.toFixed(2)} of 4.`}
                {' '}Each measure with its value and the target for an A. Hover a name for what it means.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3.5 sm:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
              {[...shown.categories].sort((a, b) => Number(b.id === shown.open) - Number(a.id === shown.open))
                .map((c) => <Category key={c.id} c={c} highlight={c.id === shown.open} />)}
            </div>
            {footnote ?? (
            <Note>
              Grades use this audit’s own targets (in dashboard/src/lib/grading/model.ts), not an industry standard. A category averages its measures
              (Correctness weights each by the lines it covers, so PHPStan counts for the PHP and ESLint and tsc share the JS/TS); in Security, secrets
              and vulnerable libraries or dependencies also cap the grade, and in Delivery a production deploy that doesn’t wait on checks fails it.
              Overall averages the categories (A 4, B 3, C 2, D 1, F 0). — means the step didn’t apply or didn’t run.
            </Note>
            )}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
