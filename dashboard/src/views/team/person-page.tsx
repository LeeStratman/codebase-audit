// One contributor's profile, private to them and their manager: their figures
// against the anonymous team band, grades on the code they wrote, and every
// change and defect behind the numbers, so each attribution can be checked.
import { BandChart } from '@/components/charts';
import { Callout, Fold, Grid, Mono, Muted, Note, Section, Tiles, num, pct, plural } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { PageHeader } from '@/components/page-header';
import { SimpleTable } from '@/components/simple-table';
import type { Route } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';

import { Contributions, PersonGrades, Quality, ReportCard } from './person-sections';

function ShippedIn({ r }: { r: Summary | null | undefined }) {
  if (!r) return <Muted>—</Muted>;
  return <><Mono>{r.repo}</Mono><br />{r.date}{r.rfc && <><br /><Muted>{r.rfc}</Muted></>}</>;
}

function Epics({ features }: { features: Summary[] }) {
  if (!features.length) return <p className="text-fine text-muted-foreground">No completed Jira issues linked to this person’s commits.</p>;
  return (
    <div className="divide-y">
      {features.map((g, k) => (
        <div key={g.epic || `none-${k}`} className="py-1">
          <Fold label={
            <span className="text-[13px] text-foreground">
              <b>{g.epic ? <>{g.epic_summary || g.epic} <Mono className="font-normal text-muted-foreground">{g.epic}</Mono></> : 'No epic'}</b>{' '}
              <Muted>{num(g.count)} {plural(g.count, 'issue')} · latest {g.latest || '—'}</Muted>
            </span>
          }>
            <ul className="space-y-0.5 pb-1 pl-5 text-[13px]">
              {(g.issues as Summary[]).map((i) => (
                <li key={i.key}><Mono>{i.key}</Mono> {i.summary} <Muted>{i.type} · {i.resolved || ''}</Muted></li>
              ))}
              {g.count > g.issues.length && <li className="text-muted-foreground">and {num(g.count - g.issues.length)} more</li>}
            </ul>
          </Fold>
        </div>
      ))}
    </div>
  );
}

export function PersonPage({ p, data, route }: { p: Summary; data: Dataset; route: Extract<Route, { view: 'team' }> }) {
  const contrib = data.contributors!;
  const team = contrib.team;
  const bands = team.bands || {};
  const rate = p.production_defect_rate_per_100_changes;
  const code = p.code;
  const quarters: Summary[] = p.by_quarter;
  const defects: Summary[] = p.defects || [];
  return (
    <>
      <PageHeader title={p.name}>{p.status} · first commit {p.first_commit || '—'} · latest {p.last_commit || '—'}</PageHeader>
      <Callout>
        Private to {p.name} and their manager. Every attribution can be disputed: bug attribution is an estimate, and a fix often lands in code someone else
        last touched.
      </Callout>
      <Tiles>
        <MetricTile label="Changes" value={num(p.changes)} meaning="merged feature branches + days of direct commits" />
        <MetricTile label="Production defects attributed" value={num(p.production_defects_attributed, 2)} meaning="shared bugs split by lines" />
        <MetricTile label="Defects per 100 changes" value={rate == null ? '—' : num(rate, 1)} meaning="context matters: risky code yields more" />
        <MetricTile label="Issues resolved (weighted)" value={num(p.issues_resolved_weighted, 1)} meaning="severity 3/2/1, split across contributors" />
        <MetricTile label="Production bugs fixed" value={num(p.production_bugs_fixed)} band="good" meaning={`${num(p.production_bugs_fixed_in_others_code)} in code others wrote`} />
      </Tiles>
      <Grid>
        <Section title="Knowledge areas">
          <SimpleTable
            headers={['Area', 'Share of changes', 'Lines changed']}
            rows={(p.knowledge_areas as Summary[]).map((a) => [<Mono>{a.area}</Mono>, pct(a.share_pct), num(a.lines)])}
            empty="No area where this person made 40% or more of the changes in the last 24 months."
          />
          <Note>Where this person is a go-to: 40% or more of the changed lines in a folder over the last 24 months.</Note>
        </Section>
        <BandChart
          title="Issues resolved per quarter (weighted)" who={p.name}
          series={quarters.map((q) => ({ quarter: q.quarter, value: q.issues_resolved_weighted }))} band={bands.issues_resolved_weighted || []}
          note={`Team band: everyone active that quarter, former colleagues included; quarters with fewer than ${team.band_min_people} active people have none.`}
        />
        <BandChart
          title="Production defects per 100 changes (rolling 4 quarters)" who={p.name} digits={1}
          series={quarters.map((q) => ({ quarter: q.quarter, value: q.defects_per_100_changes_4q }))} band={bands.defects_per_100_changes_4q || []}
          note="Lower is better. Rolling four quarters, by when the defect was introduced; recent quarters rise as bugs are found later."
        />
        {code && (
          <Section title="Code contribution">
            <SimpleTable
              headers={['Measure', 'Lines', 'Share of team']}
              rows={[['In production today', num(code.lines_in_production), pct(code.share_of_production_pct)], ['Added, all time', num(code.lines_added), pct(code.share_of_added_pct)]]}
            />
            <SimpleTable className="mt-3" headers={['Repository', 'Lines in production']} rows={(code.top_repos as Summary[]).map((r) => [r.repo, num(r.lines)])} />
            <Note>Whitespace, formatting, merge and bulk-import commits excluded. Volume, not quality.</Note>
          </Section>
        )}
        <Section title="By quarter">
          <SimpleTable
            headers={['Quarter', 'Changes', 'Defects introduced', 'Issues resolved (weighted)']}
            rows={quarters.slice().reverse().map((q) => [q.quarter, num(q.changes), num(q.defects_introduced, 2), num(q.issues_resolved_weighted, 1)])}
          />
        </Section>
        <PersonGrades p={p} data={data} route={route} />
        <ReportCard p={p} />
        <Quality p={p} team={team} />
        <Contributions p={p} />
        <Section title="Work delivered, by epic" wide>
          <Epics features={p.features || []} />
          <Note>Completed Jira issues whose key appears in this person’s commits or branches, grouped under their epic.</Note>
        </Section>
        <Section title={`Production defects traced to this person’s changes (${num(defects.length)})`} wide>
          <SimpleTable
            headers={['Bug', 'Summary', 'Shipped in', 'Reported', 'Share', 'Fixed by', 'Traced to']}
            rows={defects.map((d) => [
              <Mono>{d.key}</Mono>, d.summary, <ShippedIn r={d.shipped_in} />, d.reported, num(d.share, 2),
              (d.fixed_by as string[]).map((x, i) => <div key={i}>{x}</div>),
              (d.traced_to as Summary[]).map((c, i) => <div key={i} className="py-0.5"><Mono>{c.repo} {c.sha}</Mono> {c.date}<br />{c.subject}</div>),
            ])}
            text={[1, 5, 6]} wrap={[1, 5, 6]} empty="None attributed."
          />
          <Note>To dispute one, check the traced commit against the fix. If the fix was wrong to blame, mark the bug in data/triage.json.</Note>
        </Section>
      </Grid>
    </>
  );
}
