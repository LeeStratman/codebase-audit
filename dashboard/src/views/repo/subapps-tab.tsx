// The Sub-apps tab: for a repository that is several apps in one (an admin site
// whose tools each have their own folder), the report card again for each
// sub-app, rated on the code under its paths (lib/subapps.py).
import { Grid, Lead, Mono, Muted, Note, Section, num, pct } from '@/components/kit';
import { SimpleTable } from '@/components/simple-table';
import { codeLines, gpaLetter, reportCard, subAppCounts, subAppReportCard } from '@/lib/grading';
import type { Dataset, Summary } from '@/lib/store';
import { Dash, GpaCell, LetterTip, PersonGradeCell } from '@/views/team/person-sections';

import { useRepo } from './parts';

const SMELL_LABELS: Record<string, [string, string]> = {
  long_function: ['long function', 'long functions'], long_parameter_list: ['long parameter list', 'long parameter lists'],
  large_class: ['large class', 'large classes'], data_clump: ['data clump', 'data clumps'],
  mysterious_name: ['mysterious name', 'mysterious names'], change_coupling: ['change coupling', 'change couplings'],
};
const smellLabel = (k: string, n: number) => (SMELL_LABELS[k] ? SMELL_LABELS[k][n === 1 ? 0 : 1] : k);

export function SubAppsTab({ data }: { data: Dataset }) {
  const { s } = useRepo();
  const r = s.results?.subapps as Summary;
  const G: Record<string, number> = data.contributors?.grades || {};
  const apps = (r.apps || []) as Summary[];
  const cards = apps.map((app) => ({ app, rc: subAppReportCard(app, s) }));
  const total = apps.reduce((a, x) => a + codeLines(subAppCounts(x)), 0);
  const cats = cards[0]?.rc.cats || [];
  const repoRc = reportCard(s);
  const repoCats = cats.map((c) => repoRc.cats.find((x) => x.id === c.id));
  const repoScored = repoCats.filter((c) => c?.pts != null);
  const repoGpa = repoScored.length ? repoScored.reduce((a, c) => a + c!.pts!, 0) / repoScored.length : null;

  const rows: React.ReactNode[][] = cards.map(({ app, rc }) => {
    const c = subAppCounts(app);
    return [
      app.rest ? <Muted>{app.name}</Muted> : app.name,
      num(codeLines(c)), pct(total ? (100 * codeLines(c)) / total : null), num(c.test_lines || 0), <GpaCell rc={rc} />,
      ...rc.cats.map((cat) => <PersonGradeCell c={cat} who={app.name} />),
    ];
  });
  rows.push([
    <b>Whole repository</b>, num(total), '', num(r.lines?.test ?? 0), <GpaCell rc={{ gpa: repoGpa, overall: gpaLetter(repoGpa) }} />,
    ...repoCats.map((c) => (c?.pts == null ? <Dash /> : (
      <LetterTip letter={c.letter} title={`Whole repository: ${c.label}`} body="The repository’s own grade, every measure included (see the report card)." />
    ))),
  ]);

  const pathRows = apps.map((app) => {
    const sm = app.smells?.counts as Record<string, number> | undefined;
    const smells = sm ? Object.entries(sm).filter(([, n]) => n).map(([k, n]) => `${n} ${smellLabel(k, n)}`).join(', ') : '';
    return [
      app.name,
      app.rest ? <Muted>everything no sub-app claims</Muted> : <Mono className="[overflow-wrap:anywhere]">{(app.include as string[]).join(', ')}</Mono>,
      (app.tests as string[])?.length ? <Mono className="[overflow-wrap:anywhere]">{(app.tests as string[]).join(', ')}</Mono> : <Dash />,
      num(app.counts.php_lines || 0), num(app.counts.js_lines || 0), smells || <Dash />,
    ];
  });

  return (
    <Grid>
      <Section title="Report card by sub-app" wide>
        <Lead>
          The repository’s grades, split by sub-app. Each sub-app is graded on the code under its own paths, on the same scales as the repository’s
          report card, so a weak grade overall can be traced to the app it comes from. Hover a grade for the measures behind it.
        </Lead>
        <SimpleTable
          headers={['Sub-app', 'PHP/JS lines', 'Share', 'Test lines', 'Average', ...cats.map((c) => c.label)]}
          rows={rows}
          empty="No sub-app code found."
        />
        <Note>
          Findings from this audit, credited to the sub-app whose paths each file is under (first match wins; {r.rest} holds the rest). A rate needs
          at least {num(G.min_lines ?? 500)} lines of the code it covers ({num(G.min_functions ?? 10)} functions for complexity); a secret counts
          however little code there is. Code smells are found again within each sub-app, so a data clump or change coupling is one inside it.
          Average is the mean of the categories shown, so don’t compare it with the repository’s overall grade, which covers more categories. Not split
          by sub-app: {(r.not_split || []).join(', ')}. Sub-apps come from <Mono>{r.source}</Mono>.
        </Note>
      </Section>
      <Section title="What each sub-app covers" wide>
        <SimpleTable headers={['Sub-app', 'Paths', 'Tests', 'PHP lines', 'JS lines', 'Code smells']} rows={pathRows} text={[1, 2, 5]} wrap={[1, 2, 5]} />
      </Section>
    </Grid>
  );
}
