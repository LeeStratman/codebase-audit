// The People & releases tab: who works on the repository and how it ships,
// who owns its code, each contributor's grades and positions here, and commit
// health.
import { GradeDetailDialog } from '@/components/grade-detail';
import { Fold, Grid, Lead, Link, Mono, Muted, Note, Section, Tiles, Tip, ToneBadge, num, pct } from '@/components/kit';
import { MetricTile } from '@/components/metric-tile';
import { SimpleTable } from '@/components/simple-table';
import { glossary } from '@/lib/glossary';
import { type PersonDetailAddress, personDetail, repoPersonFromRoute, repoPersonToRoute } from '@/lib/grade-presenter';
import { codeLines, gpaLetter, personReportCard, reportCard } from '@/lib/grading';
import { format, replace } from '@/lib/router';
import type { Dataset, Summary } from '@/lib/store';
import { ReleaseTable } from '@/views/team/delivery-tab';
import { Dash, GpaCell, LetterTip, POSITION, PersonGradeCell } from '@/views/team/person-sections';

import { useState } from 'react';

import { GitCard } from './cards/git';
import { OwnershipMap } from './ownership-map';
import { StepCard, useRepo } from './parts';
import type { RepoRoute } from './repo-page';

const personHref = (name: string) => format({ view: 'team', tab: 'contributors', person: name });
const days = (v: number | null | undefined) => (v == null ? '—' : `${num(v)} ${v === 1 ? 'day' : 'days'}`);

const PERSON_SPLIT_NOTE = 'Not split by person: dependency and copied-in library advisories, the maintainability index of classes and code smells (they belong to the repository, not to lines someone wrote), and Delivery.';

// ---- report card by contributor: the repository's own grades, split by who wrote the code

function GradesCard({ pr, data, route }: { pr: Summary; data: Dataset; route: RepoRoute }) {
  const { repo, s } = useRepo();
  // The measures open at their own address, as they do on a profile.
  const [open, setOpen] = useState<PersonDetailAddress | null>(() => repoPersonFromRoute(route));
  const shown = open ? personDetail(open, data, glossary) : null;
  const openDetail = (a: PersonDetailAddress) => { setOpen(a); replace(repoPersonToRoute(a)); };
  const closeDetail = () => { setOpen(null); replace({ view: 'repo', repo: route.repo, tab: 'people' }); };
  const contrib = data.contributors!;
  if (!pr.grades?.length) return null;
  const shown_rows = (pr.grades as Summary[]).filter((r) => codeLines(r.counts) || r.counts.secrets);
  if (!shown_rows.length) return null;
  const total = shown_rows.reduce((a, r) => a + codeLines(r.counts), 0);
  const cards = shown_rows.map((r) => ({ r, rc: personReportCard(r.counts, s) }));
  const cats = cards[0].rc.cats;
  const repoRc = reportCard(s);
  const repoCats = cats.map((c) => repoRc.cats.find((x) => x.id === c.id));
  const repoScored = repoCats.filter((c) => c?.pts != null);
  const repoGpa = repoScored.length ? repoScored.reduce((a, c) => a + c!.pts!, 0) / repoScored.length : null;
  const G = contrib.grades || {};
  const imported = G.imported;
  const who = (r: Summary) => (r.name === imported ? 'Imported or generated' : r.people ? 'Former team members' : r.name);
  const display = (name: string) => who(shown_rows.find((r) => r.name === name) ?? { name });
  const nameCell = (r: Summary) => (r.name === imported ? <Muted>Imported or generated (no author)</Muted>
    : r.people ? <>Former team members <Muted>({num(r.people)})</Muted></>
      : contrib.people.some((x) => x.name === r.name) ? <Link href={personHref(r.name)}>{r.name}</Link> : r.name);
  const rows: React.ReactNode[][] = cards.map(({ r, rc }) => [
    nameCell(r), num(codeLines(r.counts)), pct(total ? (100 * codeLines(r.counts)) / total : null), <GpaCell rc={rc} />,
    ...rc.cats.map((c) => <PersonGradeCell c={c} who={who(r)} onOpen={() => openDetail({ person: r.name, repo: repo.name })} />),
  ]);
  rows.push([
    <b>Whole repository</b>, num(total), '', <GpaCell rc={{ gpa: repoGpa, overall: gpaLetter(repoGpa) }} />,
    ...repoCats.map((c) => (c?.pts == null ? <Dash /> : (
      <LetterTip letter={c.letter} title={`Whole repository: ${c.label}`} body="The repository’s own grade, every measure included (see the report card)." />
    ))),
  ]);
  return (
    <Section title="Report card by contributor" wide>
      <Lead>
        The repository’s grades, split by who wrote the code. Each person is graded on the code they own here today, on the same scales as the
        repository’s report card. One person’s F next to someone else’s A shows where a grade comes from.
      </Lead>
      <SimpleTable headers={['Contributor', 'PHP/JS lines', 'Share', 'Average', ...cats.map((c) => c.label)]} rows={rows} empty="No code credited." />
      <Note>
        Findings from the latest audit, credited by git blame (whitespace, formatting, merge and bulk-import commits skipped) to whoever last changed the
        line in substance; each rate uses that person’s own PHP and JS/TS lines in the files the audit measured. A grade needs at least{' '}
        {num(G.min_lines ?? 500)} lines of the code a measure covers ({num(G.min_functions ?? 10)} functions for complexity); a secret counts however
        little code someone owns. Click a grade to see its measures. Average is the mean of the categories shown, so don’t compare it with the
        repository’s overall grade, which covers more categories. {PERSON_SPLIT_NOTE} Blame shows who last touched a line, not who designed the code:
        read this next to the per-change figures, which show whether each change left the code better or worse.
      </Note>
      <GradeDetailDialog
        shown={shown}
        onClose={closeDetail}
        heading={open ? `${display(open.person)} in ${repo.name}` : undefined}
        footnote={(
          <Note>
            Graded on the code this contributor owns in {repo.name} today (git blame), on the repository’s own scales. A measure needs enough of the code
            it covers before it is graded. {PERSON_SPLIT_NOTE}
          </Note>
        )}
      />
    </Section>
  );
}

// ---- per-repository contributor report card: positions, not grades

const PCT_MEASURES = ['rework', 'cleanup', 'tests', 'traceability'];
const SHORT: Record<string, string> = {
  code_findings: 'Findings in their code',
  change_added: 'Findings added per change',
  change_removed: 'Existing findings removed per change',
  change_retired: 'Findings retired by deleting',
  defect_rate: 'Defects per 100 changes',
  rework: 'Rework',
  cleanup: 'Cleaned up by others',
  tests: 'Changes touching tests',
  traceability: 'Changes with a Jira key',
};

function ContributorCard({ pr, data }: { pr: Summary; data: Dataset }) {
  const spec: Summary[] | undefined = data.contributors!.repo_report_card?.measures;
  if (!spec || !pr.report_card?.length) return null;
  const fmt = (id: string, v: number | null | undefined) => (v == null ? '—' : PCT_MEASURES.includes(id) ? pct(v) : num(v, 1));
  const head = ['Contributor', ...spec.map((m) => {
    const body = `${m.label}. ${m.better === 'low' ? 'Lower' : 'Higher'} is better.${m.band
      ? ` Median ${fmt(m.id, m.band.median)}, middle half ${fmt(m.id, m.band.p25)}–${fmt(m.id, m.band.p75)} across ${m.band.n} person-repository pairs.`
      : ' Too few people to compare.'}`;
    return <Tip title={SHORT[m.id]} body={body}><span tabIndex={0} className="cursor-help underline decoration-dotted underline-offset-2">{SHORT[m.id]}</span></Tip>;
  })];
  const rows = (pr.report_card as Summary[]).map((c) => [
    <Link href={personHref(c.name)}>{c.name}</Link>,
    ...(c.measures as Summary[]).map((m) => {
      if (m.value == null) return <Dash />;
      const [tone, text] = POSITION[m.position] || ['na', 'Too few people to compare'];
      return <ToneBadge tone={tone} title={text}>{fmt(m.id, m.value)}</ToneBadge>;
    }),
  ]);
  const bands = spec.map((m) => [
    SHORT[m.id], m.band ? <>{fmt(m.id, m.band.median)} <Muted>({fmt(m.id, m.band.p25)}–{fmt(m.id, m.band.p75)})</Muted></> : '—', m.better === 'low' ? 'Lower' : 'Higher',
  ]);
  return (
    <Section title="Contributor report card, this repository" wide>
      <div className="mb-2 flex flex-wrap gap-x-3.5 gap-y-1 text-fine text-muted-foreground">
        <span><ToneBadge tone="good">value</ToneBadge> better than most</span>
        <span><ToneBadge tone="na">value</ToneBadge> within the middle half</span>
        <span><ToneBadge tone="warn">value</ToneBadge> room to grow</span>
      </div>
      <SimpleTable headers={head} rows={rows} />
      <Fold label="Team reference: median and middle half for each measure">
        <SimpleTable headers={['Measure', 'Median (middle half)', 'Better']} rows={bands} />
      </Fold>
      <Note>
        Each measure counts only this person's work in this repository, and is placed against the middle half of every person-repository pair with enough
        data (former colleagues included, not shown). A dash means too little work here to measure. The last 12 months for rework, cleanup by others,
        tests and Jira keys; current code for findings; 24 months for per-change findings. Hover a heading for its definition. Positions, not grades: read
        it alongside the work itself.
      </Note>
    </Section>
  );
}

// ---- the project section: tiles, contributors, ownership, grades, knowledge, defects, releases

const SectionHead = ({ children }: { children: React.ReactNode }) => <h2 className="mt-2 mb-3 text-[17px] font-semibold">{children}</h2>;

function ProjectSection({ pr, data, route }: { pr: Summary; data: Dataset; route: RepoRoute }) {
  const { repo } = useRepo();
  const contrib = data.contributors!;
  const r = pr.releases;
  const cq = pr.change_quality;
  const list: Summary[] = pr.contributors;
  const active = list.filter((c) => c.changes_12m && !c.people).length;
  const contributors = list.map((c) => [
    c.people ? <>{c.name} <Muted>({num(c.people)})</Muted></> : contrib.people.some((x) => x.name === c.name) ? <Link href={personHref(c.name)}>{c.name}</Link> : c.name,
    num(c.changes_12m), pct(c.share_of_changes_pct), num(c.lines_in_production), pct(c.share_of_production_pct), c.last_change || '—',
  ]);
  const areas = (pr.knowledge_areas as Summary[]).map((a) => [
    <Mono>{a.area}</Mono>, num(a.lines), a.owners.length ? a.owners.map((o: Summary) => `${o.name} ${pct(o.share_pct)}`).join(', ') : <Muted>Shared</Muted>,
  ]);
  const opt = (v: number | null | undefined) => (v == null ? '—' : num(v, 1));
  return (
    <>
      <SectionHead>Contributors and releases</SectionHead>
      <Tiles>
        <MetricTile label="Active contributors" value={num(active)} band={active <= 1 ? 'warn' : 'na'} meaning="a change in the last 12 months" />
        <MetricTile label="Releases, 12 months" value={r ? num(r.releases_12m) : '—'} meaning={r ? `last ${r.last_release || '—'}` : 'no production branch found'} />
        <MetricTile
          label="Change failure rate" value={r && r.change_failure_pct != null ? pct(r.change_failure_pct) : '—'} band={r && r.failed_12m ? 'warn' : 'na'}
          meaning={r ? `all time ${num(r.failed_all_time)} of ${num(r.releases_all_time)}` : undefined}
        />
        <MetricTile label="Lead time" value={r && r.median_lead_time_days != null ? `${num(r.median_lead_time_days)} days` : '—'} meaning="median, commit to production" />
        <MetricTile
          label="Time to restore"
          value={r && r.median_restore_days != null ? days(r.median_restore_days)
            : r && r.median_restore_days_all_time != null ? <span className="text-muted-foreground">{days(r.median_restore_days_all_time)}</span> : '—'}
          meaning={!r ? undefined : r.restores_12m ? `median of ${num(r.restores_12m)} fixes, 12 months` : r.restores_all_time ? `all time, ${num(r.restores_all_time)} fixes` : 'no traced fix released'}
        />
        <MetricTile
          label="Findings added per 1,000 lines changed" value={opt(cq.added_per_1k)}
          meaning={`removed ${opt(cq.removed_per_1k)} · retired ${opt(cq.retired_per_1k)} ·${num(cq.lines_changed)} lines measured`}
        />
        <MetricTile label="Production bugs fixed here" value={num(pr.defects.length)} meaning="traced by SZZ" />
      </Tiles>
      <Grid className="mb-5">
        <Section title="Who works on this" wide>
          <SimpleTable headers={['Contributor', 'Changes (12 mo)', 'Share', 'Lines in production', 'Share', 'Last change']} rows={contributors} empty="No contributors found." />
          <Note>Former team members are combined. Lines in production: blame at the production branch, whitespace and formatting skipped, imports excluded.</Note>
        </Section>
        <OwnershipMap target={repo.name} pr={pr} />
        <GradesCard pr={pr} data={data} route={route} />
        <ContributorCard pr={pr} data={data} />
        <Section title="Who knows what">
          <SimpleTable headers={['Folder', 'Lines changed (24 mo)', 'Knowledge owner (40%+)']} rows={areas} empty="Not enough recent change to say." />
          <Note>A folder with one owner is a risk if that person is away.</Note>
        </Section>
        <Section title="Production defects traced here">
          <SimpleTable
            headers={['Bug', 'Summary', 'Shipped', 'Reported']}
            rows={(pr.defects as Summary[]).slice(0, 15).map((d) => [<Mono>{d.key}</Mono>, d.summary, d.shipped || '—', d.reported])}
            text={[1]} wrap={[1]} empty="None traced."
          />
          <Note>No names here; each person sees their own on their profile.</Note>
        </Section>
        <Section title="Recent releases" wide>
          <ReleaseTable list={(pr.recent_releases as Summary[]).map((x) => ({ ...x, defects: x.defects.map((b: Summary) => ({ ...b, people: [] })) }))} />
        </Section>
      </Grid>
    </>
  );
}

export function PeopleTab({ route, data }: { route: RepoRoute; data: Dataset }) {
  const { repo } = useRepo();
  const pr = data.contributors?.projects?.[repo.name] as Summary | undefined;
  return (
    <>
      {pr && <ProjectSection pr={pr} data={data} route={route} />}
      <SectionHead>Commit health</SectionHead>
      <Grid>
        <StepCard name="git_health" title="Commit health" body={GitCard} wide />
      </Grid>
    </>
  );
}
