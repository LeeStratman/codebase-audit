// Contributors: team-wide figures and the way into each profile. Each person's
// numbers are on their own page, drawn against an anonymous team band; code
// contribution here is the one side-by-side view (Compare has the rest).
import { ChartTableCard, HBar } from '@/components/charts';
import { Grid, Link, Muted, Note, Section, Tiles, ToneBadge, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { format } from '@/lib/router';
import type { Contributors, Summary } from '@/lib/store';

export const personHref = (name: string) => format({ view: 'team', tab: 'contributors', person: name });

type Band = { median: number; p25: number; p75: number; n: number } | undefined;

function TeamQualityCard({ t }: { t: Summary }) {
  const qb = t.quality_bands;
  if (!qb) return null;
  const row = (label: string, b: Band) => [label, b ? num(b.median, 2) : '—', b ? `${num(b.p25, 2)}–${num(b.p75, 2)}` : '—', b ? num(b.n) : '—'];
  return (
    <Section title="Code quality, team">
      <SimpleTable
        headers={['Weighted findings', 'Median', 'Middle half', 'People']}
        rows={[
          row('In code people wrote, per 1,000 lines', qb.current.total),
          row('Added per 1,000 lines changed', qb.delta.added_per_1k),
          row('Removed per 1,000 lines changed', qb.delta.removed_per_1k),
          row('Retired by deleting files, per 1,000 lines changed', qb.delta.retired_per_1k),
        ]}
      />
      <Note>The band each profile is drawn against. Everyone with 2,000+ lines in production, or 10+ measured changes, former colleagues included. No names.</Note>
    </Section>
  );
}

function CodeCard({ cc }: { cc: Summary | undefined }) {
  if (!cc || !cc.rows.length) return null;
  const rows: Summary[] = cc.rows;
  const max = Math.max(...rows.map((r) => r.share_of_production_pct || 0)) || 1;
  return (
    <Section title="Code contribution" wide>
      <SimpleTable
        headers={['Contributor', 'Lines in production today', 'Share', '', 'Lines added (all time)', 'Share', 'Main repositories']}
        rows={rows.map((r) => {
          const former = r.people != null;
          return [
            former ? <>{r.name} <Muted>({num(r.people)} people)</Muted></> : <Link href={personHref(r.name)}>{r.name}</Link>,
            num(r.lines_in_production), pct(r.share_of_production_pct), <HBar value={r.share_of_production_pct} max={max} former={former} />,
            num(r.lines_added), pct(r.share_of_added_pct), r.top_repos.slice(0, 3).map((x: Summary) => x.repo).join(', '),
          ];
        })}
        text={[6]} wrap={[6]}
      />
      <Note>
        In production today: {num(cc.lines_in_production)} non-blank lines of code credited by blame to the last substantive change; whitespace-only,
        formatting, merge and bulk-import commits are skipped, and {num(cc.imported_or_generated_lines)} lines from imports and first commits are credited
        to no one. Lines added: every other commit, vendor and build paths excluded. Volume says nothing about difficulty or quality: read it next to
        defects and issues resolved. Former team members are combined.
      </Note>
    </Section>
  );
}

export function ContributorsTab({ contrib }: { contrib: Contributors }) {
  const t = contrib.team;
  const s = contrib.scope;
  const bugs: Record<string, number> = t.production_bugs || {};
  const counted = Object.entries(bugs).filter(([k]) => !k.includes('not counted')).reduce((a, [, v]) => a + v, 0);
  const tracked: Summary[] = t.tracked_work;
  const latestYear = Math.max(...tracked.map((r) => Number(r.year)));
  const trackedNow = tracked.filter((r) => Number(r.year) === latestYear && r.feature_changes >= 3).sort((a, b) => a.pct - b.pct);
  const recentQ: Summary[] = t.defects_and_changes_by_quarter.slice(-12);
  const without = Object.entries(t.people_without_profiles || {}).map(([k, v]) => `${v} ${k}`).join(', ');
  const bugClasses = Object.entries(bugs).sort((a, b) => b[1] - a[1]);
  const candidates = contrib.triage?.candidates?.length ?? 0;
  const per100 = (q: Summary) => (q.changes ? Math.round((1000 * q.defects_introduced) / q.changes) / 10 : null);

  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">
        {num(s.targets.length)} repositories since {s.first_commit} · {num(s.jira_issues)} Jira issues ({s.jira_projects.join(', ')}) · generated{' '}
        {new Date(contrib.generated).toLocaleString()}
      </p>
      <Tiles>
        <MetricTile label="Production bugs counted" value={num(counted)} meaning="confirmed + likely + triaged, all systems" />
        <MetricTile label="Fixed in these repositories" value={num(s.szz['with a linked fix'])} meaning="a commit or branch carries the bug’s key" />
        <MetricTile label="Attributed to a change" value={num(s.szz.attributed)} meaning="SZZ found the introducing commit" />
        <MetricTile label="No fix found here" value={num(s.szz['no linked fix (suggestions made)'])} band="warn" meaning="another system, or the fix had no Jira key" />
        <MetricTile
          label="Candidates to triage" value={num(candidates)} band={candidates ? 'warn' : 'good'} meaning="review them in Bugs →"
          href={format({ view: 'bugs', filters: { sources: ['triage'] } })}
        />
      </Tiles>
      <Grid>
        <Section title="Profiles">
          {contrib.people.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {contrib.people.map((p) => (
                <li key={p.name}>
                  <a href={personHref(p.name)} className="inline-block rounded-full border px-3 py-1 text-[13px] text-link hover:bg-accent">{p.name}</a>
                </li>
              ))}
            </ul>
          ) : <p className="text-fine text-muted-foreground">No active contributors.</p>}
          {without && <Note>No profile (team figures only): {without}. Override in data/people.json.</Note>}
          <Note>Or see every current contributor <Link href={format({ view: 'team', tab: 'compare' })}>side by side</Link>.</Note>
        </Section>
        <ChartTableCard
          title="Production bugs by class"
          explanation="Confirmed and likely bugs count toward defect figures; candidates wait for a decision in Bugs."
          chart={{ kind: 'bar', series: [{ name: 'Issues', points: bugClasses.map(([k, v]) => ({ x: k, y: v })) }] }}
          table={{ columns: ['Class', 'Issues'], rows: bugClasses.map(([k, v]) => [k, v]) }}
        />
        <ChartTableCard
          title="Defects introduced per 100 changes, by quarter"
          explanation="By the quarter the defect was introduced. Recent quarters rise as bugs are found later."
          chart={{ kind: 'line', unit: 'per 100 changes', series: [{ name: 'Defects per 100 changes', points: recentQ.map((q) => ({ x: q.quarter, y: per100(q) })) }] }}
          table={{
            columns: ['Quarter', 'Changes', 'Defects introduced', 'Per 100 changes'],
            rows: recentQ.slice().reverse().map((q) => [q.quarter, q.changes, Math.round(10 * q.defects_introduced) / 10, per100(q)]),
          }}
        />
        <Section title={`Tracked work, ${latestYear}`}>
          <SimpleTable
            headers={['Repository', 'Changes', 'With Jira key', 'Share']}
            rows={trackedNow.map((r) => [r.target, num(r.feature_changes), num(r.with_jira_key), <ToneBadge tone={r.pct >= 80 ? 'good' : r.pct >= 50 ? 'warn' : 'bad'}>{pct(r.pct)}</ToneBadge>])}
          />
          <Note>Feature-sized changes (20+ lines) with a Jira key in a commit or branch. Repositories with 3+ changes.</Note>
        </Section>
        <TeamQualityCard t={t} />
        <CodeCard cc={t.code_contribution} />
        <Section title="How these are measured" wide>
          <ul className="list-disc space-y-1 pl-5 text-fine leading-relaxed text-muted-foreground">
            {(contrib.notes as string[]).map((n, i) => <li key={i}>{n}</li>)}
          </ul>
        </Section>
      </Grid>
    </>
  );
}
