import { type Grade, gradeVariants } from '@/components/grade-badge';
import { MetricTile } from '@/components/metric-tile';
import { gpaLetter } from '@/lib/grading';
import { format } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import { type RepoHealth, isOpen } from './model';

const GRADES: Grade[] = ['A', 'B', 'C', 'D', 'F'];
const BAND = { A: 'good', B: 'good', C: 'warn', D: 'bad', F: 'bad' } as const;

export function SummaryTiles({ rows, data }: { rows: RepoHealth[]; data: Dataset }) {
  const inUse = rows.filter((r) => r.tier !== 'archived');
  const graded = inUse.filter((r) => r.gpa != null);
  const avg = graded.length ? graded.reduce((a, r) => a + r.gpa!, 0) / graded.length : null;
  const avgLetter = gpaLetter(avg);
  const attention = inUse.filter((r) => r.attention.length).length;
  const up = inUse.filter((r) => r.change?.direction === 'up').length;
  const down = inUse.filter((r) => r.change?.direction === 'down').length;
  const leads = data.bugrisk ? (data.bugrisk.leads || []).filter((l) => l.confidence === 'high' && isOpen(l)).length : null;
  const dist = GRADES.map((g) => [g, graded.filter((r) => r.overall === g).length] as const);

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
      <MetricTile label="Need attention" value={attention} band={attention ? 'bad' : 'good'} meaning="security exposures, failing grades, likely bugs or falling grades" />
      <MetricTile
        label="Getting better / worse"
        value={<><span className="text-good">▲ {up}</span> <span className="text-bad">▼ {down}</span></>}
        meaning="code grade over about a year"
      />
      {leads != null && (
        <MetricTile
          label="Likely bugs, high confidence"
          value={leads.toLocaleString()}
          band={leads ? 'warn' : 'good'}
          meaning="open leads to check → Bugs"
          href={format({ view: 'bugs', filters: { sources: ['likely'], confidence: ['high'], status: ['open'] } })}
        />
      )}
    </div>
  );
}
