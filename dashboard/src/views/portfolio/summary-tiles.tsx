// The portfolio's headline numbers: how many repositories, how they grade, and
// how many high-confidence leads wait. What needs attention and what moved are
// the Attention Digest's cards below, counts and names together, so nothing is
// restated here.
import { type Grade, gradeVariants } from '@/components/grade-badge';
import { MetricTile } from '@/components/metric-tile';
import { gpaLetter } from '@/lib/grading';
import { leadCount } from '@/lib/lead-count';
import { format } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import type { RepoHealth } from './model';

const GRADES: Grade[] = ['A', 'B', 'C', 'D', 'F'];
const BAND = { A: 'good', B: 'good', C: 'warn', D: 'bad', F: 'bad' } as const;

export function SummaryTiles({ rows, data }: { rows: RepoHealth[]; data: Dataset }) {
  const inUse = rows.filter((r) => r.tier !== 'archived');
  const graded = inUse.filter((r) => r.gpa != null);
  const avg = graded.length ? graded.reduce((a, r) => a + r.gpa!, 0) / graded.length : null;
  const avgLetter = gpaLetter(avg);
  const dist = GRADES.map((g) => [g, graded.filter((r) => r.overall === g).length] as const);
  const leads = leadCount.tally({ sources: ['likely'], confidence: ['high'], status: ['open'] }, data);

  return (
    <div className="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] sm:gap-3">
      <MetricTile label="Repositories in use" value={inUse.length.toLocaleString()} meaning={`${rows.length - inUse.length} archived, shown for reference`} />
      <MetricTile
        label="Average grade"
        value={avgLetter}
        band={avgLetter === '—' ? 'na' : BAND[avgLetter]}
        aside={<span className="text-xs text-muted-foreground">GPA {avg == null ? '—' : avg.toFixed(2)}</span>}
      >
        <div role="img" aria-label={dist.map(([g, n]) => `${n} ${g}`).join(', ')} className="mt-2 flex gap-0.5 overflow-hidden rounded text-[10.5px] font-semibold">
          {dist.map(([g, n]) => n > 0 && (
            <span key={g} style={{ flex: n }} title={`${n} graded ${g}`} className={cn(gradeVariants({ grade: g }), 'h-auto rounded-none py-px font-semibold whitespace-nowrap')}>
              {n > 1 ? `${g} ${n}` : g}
            </span>
          ))}
        </div>
      </MetricTile>
      {leads.available && (
        <MetricTile
          label="Likely bugs, high confidence"
          value={leads.count.toLocaleString()}
          band={leads.count ? 'warn' : 'good'}
          meaning="open leads to check → Bugs"
          href={format({ view: 'bugs', filters: { sources: ['likely'], confidence: ['high'], status: ['open'] } })}
        />
      )}
    </div>
  );
}
