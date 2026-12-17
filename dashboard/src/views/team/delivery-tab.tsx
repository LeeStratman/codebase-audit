// Delivery: the four DORA keys, releases by repository and quarter, time to
// restore, and the release log. A release is a day of changes landing on a
// repository's production branch.
import { useState } from 'react';

import { ChartTableCard } from '@/components/charts';
import { Callout, Grid, Link, Mono, Muted, Note, Section, Tiles, ToneBadge, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { format } from '@/lib/router';
import type { Contributors, Summary } from '@/lib/store';

const ALL = '__all__';
// The release log's filters, kept across visits to the tab, as before.
const logFilter = { repo: '', failedOnly: false };
const repoLink = (repo: string) => <Link href={format({ view: 'repo', repo, tab: 'summary' })}>{repo}</Link>;
const days = (v: number | null | undefined) => (v == null ? '—' : `${num(v)} ${v === 1 ? 'day' : 'days'}`);
const rate = (f: number, n: number) => (n ? Math.round((1000 * f) / n) / 10 : null);

function FailBadge({ v }: { v: number | null | undefined }) {
  if (v == null) return <>—</>;
  return <ToneBadge tone={v === 0 ? 'good' : v <= 15 ? 'warn' : 'bad'}>{pct(v)}</ToneBadge>;
}

function RestoreCell({ r }: { r: Summary }) {
  if (r.median_restore_days != null) return <>{num(r.median_restore_days)} <Muted>({num(r.restores_12m)})</Muted></>;
  if (r.median_restore_days_all_time != null) return <Muted>{num(r.median_restore_days_all_time)} ({num(r.restores_all_time)}, all time)</Muted>;
  return <>—</>;
}

/** The production bugs a release shipped, with who wrote the traced lines. */
export function ReleaseDefects({ r }: { r: Summary }) {
  if (!r.defects.length) return <Muted>None traced</Muted>;
  return (
    <>
      {r.defects.map((b: Summary) => (
        <div key={b.key} className="py-0.5">
          <Mono>{b.key}</Mono> {b.summary}
          <div className="text-fine text-muted-foreground">
            reported {b.reported}{b.days_to_report != null && `, ${num(b.days_to_report)} days after release`}
            {b.people.length ? ' · ' : ''}
            {b.people.map((x: Summary) => `${x.name} ${pct(Math.round(100 * x.share))}`).join(', ')}
          </div>
        </div>
      ))}
    </>
  );
}

/** Releases, newest first as given; the first `limit` (default 20) before "Show all". */
export function ReleaseTable({ list, limit = 20 }: { list: Summary[]; limit?: number | null }) {
  return (
    <SimpleTable
      headers={['Released', 'Repository', 'RFC', 'Commits', 'Lead time (days)', 'Defects shipped']}
      rows={list.map((r) => [r.date, repoLink(r.repo), <Mono>{r.rfc || '—'}</Mono>, num(r.commits), num(r.lead_time_days), <ReleaseDefects r={r} />])}
      text={[2, 5]} wrap={[2, 5]} empty="No releases match." limit={limit}
    />
  );
}

function DoraPanel({ D, allTime }: { D: Summary; allTime: { n: number; f: number } }) {
  const cfrAll = rate(allTime.f, allTime.n);
  return (
    <Section title="DORA metrics" aside={`last ${num(D.window_months)} months, all repositories`} wide className="mb-5">
      <Tiles>
        <MetricTile label="Deployment frequency" value={`${num(D.deployment_frequency_per_month, 1)} / month`} meaning={`${num(D.deployments)} releases across ${num(D.active_repos)} repositories`} />
        <MetricTile label="Lead time for changes" value={days(D.lead_time_days)} meaning="median release, commit to production" />
        <MetricTile
          label="Change failure rate" value={D.change_failure_pct == null ? '—' : pct(D.change_failure_pct)} band={D.failed_deployments ? 'warn' : 'na'}
          meaning={`${num(D.failed_deployments)} of ${num(D.deployments)} · all time ${cfrAll == null ? '—' : pct(cfrAll)}`}
        />
        <MetricTile
          label="Time to restore"
          value={D.time_to_restore_days != null ? days(D.time_to_restore_days)
            : D.time_to_restore_days_all_time != null ? <span className="text-muted-foreground">{days(D.time_to_restore_days_all_time)}</span> : '—'}
          meaning={D.restores ? `median of ${num(D.restores)} fixes` : `no traced fix in ${num(D.window_months)} months · all time, ${num(D.restores_all_time)} fixes`}
        />
      </Tiles>
      <Note className="mt-0">
        Deployments are release days on each production branch (git first-parent history), not deploy events. Change failure rate and time to restore
        count only production bugs SZZ can trace to code, so both rest on a small sample. Time to restore runs from the Jira report to the release that
        shipped the fix.
      </Note>
    </Section>
  );
}

export function DeliveryTab({ contrib }: { contrib: Contributors }) {
  const R = contrib.releases as Summary | undefined;
  const [repo, setRepo] = useState(logFilter.repo);
  const [failedOnly, setFailedOnly] = useState(logFilter.failedOnly);
  if (!R) {
    return <Callout>No release data yet. Run <code className="font-mono">bin/contributors analyze</code>, then refresh.</Callout>;
  }
  const summary: Summary[] = R.summary;
  const recent = summary.reduce<{ n: number; f: number }>((a, r) => ({ n: a.n + r.releases_12m, f: a.f + r.failed_12m }), { n: 0, f: 0 });
  const allTime = summary.reduce<{ n: number; f: number }>((a, r) => ({ n: a.n + r.releases_all_time, f: a.f + r.failed_all_time }), { n: 0, f: 0 });
  const leads = summary.map((r) => r.median_lead_time_days).filter((v): v is number => v != null).sort((a, b) => a - b);
  const list = (R.list as Summary[]).filter((r) => (!repo || r.repo === repo) && (!failedOnly || r.defects.length));
  const repos = [...new Set((R.list as Summary[]).map((r) => r.repo as string))].sort();
  const quarters: Summary[] = R.by_quarter.slice(-12);

  return (
    <>
      <p className="mb-3 max-w-[85ch] text-sm text-muted-foreground">
        A release is a day of changes landing on a repository’s production branch. Each production bug that SZZ traces to a commit is traced on to the
        release that first shipped it.
      </p>
      <Callout>
        Change failure rates here are a floor. Only bugs whose fix carries a Jira key can be traced to code, and recent releases have had less time for
        bugs to surface.
      </Callout>
      {R.dora && <DoraPanel D={R.dora} allTime={allTime} />}
      <Tiles>
        <MetricTile label="Releases, last 12 months" value={num(recent.n)} meaning={`${num(summary.filter((r) => r.releases_12m).length)} repositories`} />
        <MetricTile label="Shipped a traced defect" value={num(recent.f)} band={recent.f ? 'warn' : 'good'} meaning="last 12 months" />
        <MetricTile label="Change failure rate, all time" value={allTime.n ? pct(rate(allTime.f, allTime.n)) : '—'} meaning={`${num(allTime.f)} of ${num(allTime.n)} releases`} />
        <MetricTile label="Median lead time" value={leads.length ? `${num(leads[Math.floor(leads.length / 2)])} days` : '—'} meaning="commit to production, median repository" />
      </Tiles>
      <Grid>
        <Section title="By repository" wide>
          <SimpleTable
            headers={['Repository', 'Releases (12 mo)', 'Failed (12 mo)', 'Failure rate (12 mo)', 'Lead time (days)', 'Time to restore (days)', 'Last release', 'Failure rate, all time']}
            rows={summary.filter((r) => r.releases_all_time)
              .sort((a, b) => b.releases_12m - a.releases_12m || b.releases_all_time - a.releases_all_time)
              .map((r) => [
                repoLink(r.repo), num(r.releases_12m), num(r.failed_12m), <FailBadge v={r.change_failure_pct} />,
                num(r.median_lead_time_days), <RestoreCell r={r} />, r.last_release || '—',
                <><FailBadge v={r.releases_all_time ? rate(r.failed_all_time, r.releases_all_time) : null} /> <Muted>{num(r.failed_all_time)} of {num(r.releases_all_time)}</Muted></>,
              ])}
          />
          <Note>Time to restore: median of the last 12 months, or all time in grey when no fix shipped in the last 12 months.</Note>
        </Section>
        {R.dora && (
          <Section title="Time to restore" wide>
            <SimpleTable
              headers={['Fix released', 'Repository', 'Bug', 'Reported', 'Days to restore']}
              rows={(R.dora.restore_list as Summary[]).map((x) => [x.fixed, repoLink(x.repo), <><Mono>{x.key}</Mono> {x.summary}</>, x.reported, num(x.days)])}
              text={[2]} wrap={[2]} empty="No traced production bug has a released fix yet."
            />
            <Note>Days from the Jira report to the first release on that repository that shipped the fix commit. Fixes released before the bug was reported are left out.</Note>
          </Section>
        )}
        <ChartTableCard
          title="Releases by quarter"
          explanation="Each bar is a quarter’s releases; the red part shipped a defect we could trace. Recent quarters look cleaner than they are: bugs surface months later."
          chart={{
            kind: 'stacked-bar', unit: 'releases', series: [
              { name: 'Clean', points: quarters.map((q) => ({ x: q.quarter, y: q.releases - q.failed })) },
              { name: 'Shipped a defect', points: quarters.map((q) => ({ x: q.quarter, y: q.failed })) },
            ],
          }}
          table={{
            columns: ['Quarter', 'Releases', 'Shipped a defect', 'Failure rate'],
            rows: quarters.slice().reverse().map((q) => [q.quarter, q.releases, q.failed, q.change_failure_pct == null ? null : `${q.change_failure_pct}%`]),
          }}
        />
        <Section title="Release log" wide>
          <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            <Select value={repo || ALL} onValueChange={(v) => setRepo((logFilter.repo = v === ALL ? '' : v))}>
              <SelectTrigger size="sm" aria-label="Repository" className="w-full sm:w-56"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All repositories</SelectItem>
                {repos.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
              </SelectContent>
            </Select>
            <Label className="text-[13px] font-normal">
              <Checkbox checked={failedOnly} onCheckedChange={(v) => setFailedOnly((logFilter.failedOnly = v === true))} />
              Only releases that shipped a defect
            </Label>
          </div>
          <ReleaseTable list={list} />
          <Note>
            The last 12 months, plus older releases that shipped a traced defect. People are named by share of the traced lines; former colleagues are
            combined. Lead time: median days from a release’s commits to the release.
          </Note>
        </Section>
      </Grid>
    </>
  );
}
