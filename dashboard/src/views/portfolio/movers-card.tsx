import { GradeBadge } from '@/components/grade-badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { format } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { cn } from '@/lib/utils';

import { type Mover, type RepoHealth, catLabel, monthLabel, movers } from './model';

function Side({ list, rows, dir, title, empty }: { list: Mover[]; rows: RepoHealth[]; dir: 'up' | 'down'; title: string; empty: string }) {
  const mine = list.filter((m) => m.change.direction === dir).slice(0, 5);
  return (
    <div>
      <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      {mine.length ? (
        <ul className="divide-y text-[13.5px]">
          {mine.map((m) => (
            <li key={m.repo} className="py-2 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <a href={format({ view: 'repo', repo: m.repo, tab: 'history' })} className="font-medium text-link underline-offset-4 hover:underline">{m.repo}</a>
                <span className={cn('text-[12.5px] font-semibold tabular-nums', dir === 'up' ? 'text-good' : 'text-bad')}>
                  {dir === 'up' ? '▲' : '▼'} {Math.abs(m.change.gpaDelta).toFixed(2)}
                </span>
                <GradeBadge grade={rows.find((x) => x.name === m.repo)?.overall ?? null} label="now" size="sm" />
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {m.driver ? `mostly ${catLabel(m.driver).toLowerCase()}, ` : ''}since {monthLabel(m.change.since)}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-muted-foreground">{empty}</p>}
    </div>
  );
}

export function MoversCard({ rows, data }: { rows: RepoHealth[]; data: Dataset }) {
  const ms = movers(data, rows, 10);
  return (
    <Card className="gap-3 shadow-none">
      <CardHeader>
        <CardTitle className="text-base">What changed</CardTitle>
        <CardDescription>Code grade now compared with about a year ago (or the oldest snapshot).</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid gap-5 sm:grid-cols-2">
          <Side list={ms} rows={rows} dir="up" title="Getting better" empty="None moved up." />
          <Side list={ms} rows={rows} dir="down" title="Getting worse" empty="None moved down." />
        </div>
        {!ms.length && <p className="mt-2 text-xs text-muted-foreground">Run <code className="font-mono">bin/trend</code> to add past quarters.</p>}
      </CardContent>
    </Card>
  );
}
