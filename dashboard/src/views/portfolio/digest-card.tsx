// The portfolio's two digest cards, drawn from one Digest: what needs attention
// and what changed. Each carries its own count, so nothing above restates it.
import { FindingsList } from '@/components/findings-list';
import { GradeBadge } from '@/components/grade-badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { format } from '@/lib/router';
import { cn } from '@/lib/utils';

import type { Digest, MoverEntry } from './digest';
import { KIND, monthLabel } from './model';

function Side({ list, dir, title, empty }: { list: MoverEntry[]; dir: 'up' | 'down'; title: string; empty: string }) {
  return (
    <div>
      <h3 className="mb-1.5 text-label font-semibold uppercase tracking-wide text-muted-foreground">
        {title} <span className="ml-0.5 font-normal normal-case tracking-normal">{list.length}</span>
      </h3>
      {list.length ? (
        <ul className="divide-y text-[13.5px]">
          {list.slice(0, 5).map((m) => (
            <li key={m.repo} className="py-2 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <a href={format(m.route)} className="font-medium text-link underline-offset-4 hover:underline">{m.repo}</a>
                <span className={cn('text-fine font-semibold tabular-nums', dir === 'up' ? 'text-good' : 'text-bad')}>
                  {dir === 'up' ? '▲' : '▼'} {Math.abs(m.gpaDelta).toFixed(2)}
                </span>
                <GradeBadge grade={m.overall} label="now" size="sm" />
              </div>
              <div className="mt-0.5 text-fine text-muted-foreground">
                {m.driver ? `mostly ${m.driver.toLowerCase()}, ` : ''}since {monthLabel(m.since)}
              </div>
            </li>
          ))}
        </ul>
      ) : <p className="text-fine text-muted-foreground">{empty}</p>}
    </div>
  );
}

export function DigestCards({ digest }: { digest: Digest }) {
  const { attention, movers, inUse } = digest;
  return (
    <div className="mb-7 grid items-start gap-4 lg:grid-cols-2">
      <Card className="gap-3 shadow-none">
        <CardHeader>
          <CardTitle className="text-base">
            Needs attention <span className="ml-1 text-fine font-normal text-muted-foreground">{attention.count} of {inUse} in use</span>
          </CardTitle>
          <CardDescription>
            Security exposures first, then failing grades, likely bugs and falling grades. Archived repositories are left out.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FindingsList
            limit={6}
            empty="Nothing urgent across the repositories in use."
            items={attention.entries.map((e) => ({
              id: e.repo,
              severity: KIND[e.reasons[0].kind].severity,
              title: e.repo,
              where: e.tier,
              href: format(e.route),
              body: (
                <ul className="list-disc pl-4 leading-relaxed marker:text-muted-foreground">
                  {e.reasons.map((a, i) => (
                    <li key={i}><a href={format(a.route)} className="text-link underline-offset-4 hover:underline">{a.text}</a></li>
                  ))}
                </ul>
              ),
            }))}
          />
        </CardContent>
      </Card>

      <Card className="gap-3 shadow-none">
        <CardHeader>
          <CardTitle className="text-base">What changed</CardTitle>
          <CardDescription>Code grade now compared with about a year ago (or the oldest snapshot).</CardDescription>
        </CardHeader>
        <CardContent>
          {movers.available ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <Side list={movers.up} dir="up" title="Getting better" empty="None moved up." />
              <Side list={movers.down} dir="down" title="Getting worse" empty="None moved down." />
            </div>
          ) : (
            <p className="text-fine text-muted-foreground">
              No past quarters to compare with. <code className="font-mono">{movers.hint}</code>
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
