// Every repository × category as grades, grouped by tier. Each grade links to
// the measures behind it.
import { Fragment } from 'react';

import { ExplainButton } from '@/components/explain-button';
import { GradeBadge } from '@/components/grade-badge';
import { TrendCell } from '@/components/trend-cell';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CATEGORIES, TIER_ORDER } from '@/lib/grading';
import { format } from '@/lib/router';
import type { Dataset } from '@/lib/store';
import { categoryRoute } from '@/views/repo/repo-page';

import { type RepoHealth, targetOf } from './model';

const sticky = 'sticky left-0 z-[1] bg-card';

export function GradeHeatmap({ rows, data }: { rows: RepoHealth[]; data: Dataset }) {
  const tiers = TIER_ORDER.filter((t) => rows.some((r) => r.tier === t));
  const cols = CATEGORIES.length + 3;
  return (
    <div className="rounded-xl border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={`${sticky} pl-3 text-label`}>Repository</TableHead>
            <TableHead className="text-center text-label">Overall<ExplainButton id="overall" label="Overall" /></TableHead>
            <TableHead className="text-label">Trend<ExplainButton id="trend" label="Trend" /></TableHead>
            {CATEGORIES.map((c) => (
              <TableHead key={c.id} className="px-1 text-center text-label">{c.label}<ExplainButton id={c.id} label={c.label} /></TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {tiers.map((tier) => {
            const list = rows.filter((r) => r.tier === tier);
            return (
              <Fragment key={tier}>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableHead colSpan={cols} className="h-8 pl-3 text-label uppercase tracking-wider text-muted-foreground">
                    {tier} <span className="ml-1 normal-case tracking-normal">{list.length}</span>
                  </TableHead>
                </TableRow>
                {list.map((r) => (
                  <TableRow key={r.name} className="group">
                    <TableCell className={`${sticky} pl-3 font-medium group-hover:bg-muted`}>
                      <a href={format({ view: 'repo', repo: r.name, tab: 'summary' })} className="text-link underline-offset-4 hover:underline">{r.name}</a>
                    </TableCell>
                    <TableCell className="text-center"><GradeBadge grade={r.overall} gpa={r.gpa} label={`${r.name} overall`} /></TableCell>
                    <TableCell><TrendCell target={targetOf(data, r.name)} /></TableCell>
                    {CATEGORIES.map((c) => {
                      const g = r.categories[c.id];
                      return (
                        <TableCell key={c.id} className="px-1 text-center">
                          {g
                            ? <GradeBadge grade={g} size="cell" label={`${r.name}, ${c.label}`} href={format(categoryRoute(r.name, c.id))} />
                            : <span title="Not graded" className="inline-flex h-[26px] w-[34px] items-center justify-center rounded-md bg-muted text-muted-foreground">·</span>}
                        </TableCell>
                      );
                    })}
                  </TableRow>
                ))}
              </Fragment>
            );
          })}
          {!tiers.length && (
            <TableRow><TableCell colSpan={cols} className="py-6 text-muted-foreground">No repositories match.</TableCell></TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
