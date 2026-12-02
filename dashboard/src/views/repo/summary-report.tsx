// Two parts of the Summary tab: the report card with every measure behind
// each grade and its target, and the AI's plain-language review.
import { ChevronRight } from 'lucide-react';

import { GradeBadge, toGrade } from '@/components/grade-badge';
import { SimpleTable } from '@/components/simple-table';
import { Fold, H3, Muted, Note, Section, Tip, type Tone, ToneBadge, num } from '@/components/kit';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { type CategoryGrade, LETTERS, type Measure, type ReportCard, gradeTarget, reportCard } from '@/lib/grading';
import type { Summary } from '@/lib/store';

import { type CardBody, Path } from './parts';

const cmp = (m: Measure) => (m.scale.dir === 'low' ? '≤' : '≥');

export function ReportCard({ s }: { s: Summary }) {
  const rc = reportCard(s) as ReportCard & { cats: CategoryGrade[] };
  return (
    <Section title={<>Report card <GradeBadge grade={toGrade(rc.overall)} label="Overall" size="sm" className="ml-1.5 align-[1px]" /></>}
      aside={rc.gpa == null ? '' : `GPA ${rc.gpa.toFixed(2)} of 4`} wide>
      <div className="grid gap-3.5 sm:grid-cols-[repeat(auto-fit,minmax(300px,1fr))]">
        {rc.cats.map((c) => (
          <div key={c.id} className="min-w-0 rounded-lg border px-3 py-2.5">
            <div className="mb-1.5 flex items-start gap-2.5">
              <GradeBadge grade={toGrade(c.letter)} label={c.label} />
              <div><b>{c.label}</b><div className="text-xs text-muted-foreground">{c.what}</div></div>
            </div>
            {c.measures.length ? (
              <table className="w-full text-[12.5px]">
                <tbody>
                  {c.measures.map((m, i) => (
                    <tr key={i} className="border-t">
                      <td className="px-1 py-1 text-left">
                        <Tip
                          title={m.label}
                          body={`${c.label}. Target for an A: ${gradeTarget(m)}; B ${cmp(m)} ${m.fmt(m.scale.t[1])}; C ${cmp(m)} ${m.fmt(m.scale.t[2])}; D ${cmp(m)} ${m.fmt(m.scale.t[3])}; otherwise F.`}
                        >
                          <span tabIndex={0} className="cursor-help underline decoration-muted-foreground/40 decoration-dotted underline-offset-2">{m.label}</span>
                        </Tip>
                      </td>
                      <td className="px-1 py-1 text-right whitespace-nowrap tabular-nums">{m.value == null ? '—' : m.fmt(m.value)}</td>
                      <td className="px-1 py-1 text-right">{m.pts == null ? <Muted>n/a</Muted> : <GradeBadge grade={LETTERS[m.pts]} size="sm" label={m.label} />}</td>
                      <td className="px-1 py-1 text-right whitespace-nowrap text-muted-foreground">A: {gradeTarget(m)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="text-xs text-muted-foreground">{c.notGraded || 'Not measured in this audit.'}</p>}
          </div>
        ))}
      </div>
      <Note>
        Grades use this audit's own targets (in dashboard/src/lib/grading/model.ts), not an industry standard. A category averages its measures (Correctness
        weights each by the lines it covers, so PHPStan counts for the PHP and ESLint and tsc share the JS/TS); in Security, secrets and vulnerable
        libraries or dependencies also cap the grade, and in Delivery a production deploy that doesn't wait on checks fails it. Overall averages the
        categories (A 4, B 3, C 2, D 1, F 0). — means the step didn't apply or didn't run.
      </Note>
    </Section>
  );
}

// ---- the narrative step: overview, strengths, then findings by severity ----------

const GROUPS: [string, string, Tone][] = [['fix_soon', 'Fix soon', 'bad'], ['worth_improving', 'Worth improving', 'warn'], ['minor', 'Minor', 'info']];
const Label = ({ children }: { children: React.ReactNode }) => (
  <span className="mr-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</span>
);

function Finding({ f, open }: { f: Summary; open: boolean }) {
  const lines = f.line_end && f.line_end !== f.line_start ? `${f.line_start}–${f.line_end}` : f.line_start;
  return (
    <Collapsible defaultOpen={open} className="group/nv border-t py-2">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-1.5 text-left leading-normal">
        <ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/nv:rotate-90" aria-hidden="true" />
        <strong>{f.title}</strong>
      </CollapsibleTrigger>
      <div className="ml-5 text-xs text-muted-foreground"><Path file={f.file} line={lines} /> · {f.principle}</div>
      <CollapsibleContent className="ml-5 max-w-[80ch] space-y-1.5 pt-1.5 leading-normal">
        <p>{f.problem}</p>
        <p><Label>Why it matters</Label> {f.why_it_matters}</p>
        <p><Label>Fix</Label> {f.suggested_fix}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

export const NarrativeCard: CardBody = ({ r }) => {
  const reviewed = (r.files_reviewed || []) as Summary[];
  const leftOut = (r.files_left_out || []).length;
  const dropped = (r.findings_dropped || []).length;
  const groups = GROUPS.map(([key, label, tone]) => {
    const list = ((r.findings || []) as Summary[]).filter((f) => f.severity === key);
    return list.length ? (
      <div key={key}>
        <H3><ToneBadge tone={tone}>{num(list.length)}</ToneBadge> {label}</H3>
        {list.map((f, i) => <Finding key={i} f={f} open={key === 'fix_soon'} />)}
      </div>
    ) : null;
  }).filter(Boolean);
  return (
    <>
      <p className="mb-1 max-w-[80ch] text-sm leading-relaxed">{r.overview}</p>
      {(r.strengths || []).length > 0 && (
        <>
          <H3>Doing well</H3>
          <ul className="max-w-[80ch] list-disc pl-5 leading-normal">{(r.strengths as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul>
        </>
      )}
      {groups.length ? groups : <p className="text-xs text-muted-foreground">No findings.</p>}
      <Fold label={`Reviewed ${num(reviewed.length)} files the other steps flagged most${leftOut ? `; ${num(leftOut)} left out as too large` : ''}${dropped ? `; ${num(dropped)} findings dropped` : ''}`}>
        <SimpleTable headers={['File', 'Lines', 'Flagged by']} rows={reviewed.map((p) => [<Path file={p.file} />, num(p.lines), (p.signals || []).join(', ')])} text={[2]} />
      </Fold>
      <Note>{r.model} · ${num(r.cost_usd, 2)} · {num(r.duration_s)} s{(r.skills_used || []).length ? ` · skills: ${r.skills_used.join(', ')}` : ''}</Note>
    </>
  );
};
