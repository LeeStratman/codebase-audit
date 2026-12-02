// Knowledge risk: repositories one person carries, and areas only one person
// knows. A team risk, not a score.
import { Grid, Lead, Link, Mono, Section, Tiles, ToneBadge, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { step } from '@/lib/grading';
import { format } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';

export function KnowledgeTab({ data }: { data: Dataset }) {
  const contrib = data.contributors!;
  const areas: Summary[] = contrib.team.single_owner_areas;
  const repos = data.repos
    .filter((r) => !['archived', 'dormant'].includes(r.tier))
    .map((r) => ({ r, w: step(r.latest, 'git_health')?.window_stats as Summary | undefined }))
    .filter((x): x is { r: typeof x.r; w: Summary } => x.w?.commits > 0)
    .sort((a, b) => (a.w.bus_factor_lines ?? 9) - (b.w.bus_factor_lines ?? 9) || (b.w.top_author_commit_share_pct ?? 0) - (a.w.top_author_commit_share_pct ?? 0));
  const ones = repos.filter(({ w }) => w.bus_factor_lines === 1);
  const gotos = contrib.people.filter((p: Summary) => (p.knowledge_areas || []).length);

  return (
    <>
      <Tiles>
        <MetricTile label="Repositories one person carries" value={num(ones.length)} band={ones.length ? 'warn' : 'good'} meaning={`of ${repos.length} with commits in the last year`} />
        <MetricTile label="Areas only one person knows" value={num(areas.length)} band={areas.length ? 'warn' : 'good'} meaning="80%+ of changes in 24 months from one person" />
        <MetricTile label="People who are a go-to somewhere" value={num(gotos.length)} meaning="40%+ of a folder’s changes" />
      </Tiles>
      <Grid>
        <Section title="Repositories by how many people carry them">
          <Lead>Bus factor: the fewest people who wrote half the changed lines in the last year. 1 means one person’s absence stalls the repository.</Lead>
          <SimpleTable
            headers={['Repository', 'Bus factor', 'Top author’s share', 'Commits (12 mo)']}
            rows={repos.map(({ r, w }) => [
              <Link href={format({ view: 'repo', repo: r.name, tab: 'people' })}>{r.name}</Link>,
              <ToneBadge tone={w.bus_factor_lines === 1 ? 'warn' : w.bus_factor_lines >= 3 ? 'good' : 'info'}>{num(w.bus_factor_lines)}</ToneBadge>,
              pct(w.top_author_commit_share_pct), num(w.commits),
            ])}
            empty="No repository had commits in the last year."
          />
        </Section>
        <Section title="Areas only one person knows">
          <Lead>A team risk, not a score. Pair on these or write them down.</Lead>
          <SimpleTable
            headers={['Area', 'One person’s share', 'Lines changed (24 mo)']}
            rows={areas.map((a) => [<Mono>{a.area}</Mono>, pct(a.person_share_pct), num(a.lines)])}
          />
        </Section>
      </Grid>
    </>
  );
}
