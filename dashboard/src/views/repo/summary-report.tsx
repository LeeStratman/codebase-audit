// The AI's plain-language review: overview, strengths, then findings by
// severity. The report card moved to the Grade Presenter
// (src/lib/grade-presenter.ts and src/components/grade-detail.tsx).
import { ChevronRight } from 'lucide-react';

import { SimpleTable } from '@/components/simple-table';
import { Fold, H3, Note, type Tone, ToneBadge, num } from '@/components/kit';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { Summary } from '@/lib/store';

import { type CardBody, Path } from './parts';

// ---- the narrative step: overview, strengths, then findings by severity ----------

const GROUPS: [string, string, Tone][] = [['fix_soon', 'Fix soon', 'bad'], ['worth_improving', 'Worth improving', 'warn'], ['minor', 'Minor', 'info']];
const Label = ({ children }: { children: React.ReactNode }) => (
  <span className="mr-1 text-label font-semibold tracking-wide text-muted-foreground uppercase">{children}</span>
);

function Finding({ f, open }: { f: Summary; open: boolean }) {
  const lines = f.line_end && f.line_end !== f.line_start ? `${f.line_start}–${f.line_end}` : f.line_start;
  return (
    <Collapsible defaultOpen={open} className="group/nv border-t py-2">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-1.5 text-left leading-normal">
        <ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/nv:rotate-90" aria-hidden="true" />
        <strong>{f.title}</strong>
      </CollapsibleTrigger>
      <div className="ml-5 text-fine text-muted-foreground"><Path file={f.file} line={lines} /> · {f.principle}</div>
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
      {groups.length ? groups : <p className="text-fine text-muted-foreground">No findings.</p>}
      <Fold label={`Reviewed ${num(reviewed.length)} files the other steps flagged most${leftOut ? `; ${num(leftOut)} left out as too large` : ''}${dropped ? `; ${num(dropped)} findings dropped` : ''}`}>
        <SimpleTable headers={['File', 'Lines', 'Flagged by']} rows={reviewed.map((p) => [<Path file={p.file} />, num(p.lines), (p.signals || []).join(', ')])} text={[2]} />
      </Fold>
      <Note>{r.model} · ${num(r.cost_usd, 2)} · {num(r.duration_s)} s{(r.skills_used || []).length ? ` · skills: ${r.skills_used.join(', ')}` : ''}</Note>
    </>
  );
};
