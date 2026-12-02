import { FindingsList } from '@/components/findings-list';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { format } from '@/lib/router';

import { KIND, type RepoHealth, attentionList } from './model';

export function AttentionCard({ rows }: { rows: RepoHealth[] }) {
  const list = attentionList(rows);
  return (
    <Card className="gap-3 shadow-none">
      <CardHeader>
        <CardTitle className="text-base">
          Needs attention <span className="ml-1 text-xs font-normal text-muted-foreground">{list.length} of {rows.length} in use</span>
        </CardTitle>
        <CardDescription>Security exposures first, then failing grades, likely bugs and falling grades. Archived repositories are left out.</CardDescription>
      </CardHeader>
      <CardContent>
        <FindingsList
          limit={6}
          empty="Nothing urgent across the repositories in use."
          items={list.map((r) => ({
            id: r.name,
            severity: KIND[r.attention[0].kind].severity,
            title: r.name,
            where: r.tier,
            href: format({ view: 'repo', repo: r.name, tab: 'summary' }),
            body: (
              <ul className="list-disc pl-4 leading-relaxed marker:text-muted-foreground">
                {r.attention.map((a, i) => (
                  <li key={i}><a href={format(a.route)} className="text-link underline-offset-4 hover:underline">{a.text}</a></li>
                ))}
              </ul>
            ),
          }))}
        />
      </CardContent>
    </Card>
  );
}
