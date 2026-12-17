// The AI's plain-language review: overview, strengths, then findings by
// severity. The report card moved to the Grade Presenter
// (src/lib/grade-presenter.ts and src/components/grade-detail.tsx).
import { ChevronRight } from 'lucide-react';

import { SimpleTable } from '@/components/simple-table';
import { Fold, H3, Mono, Note, type Tone, ToneBadge, num, plural } from '@/components/kit';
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
    if (!list.length) return null;
    const findings = list.map((f, i) => <Finding key={i} f={f} open={key === 'fix_soon'} />);
    // Minor findings start folded: the review leads with what to fix.
    return key === 'minor'
      ? <Fold key={key} label={<><ToneBadge tone={tone}>{num(list.length)}</ToneBadge> {label}</>}>{findings}</Fold>
      : <div key={key}><H3><ToneBadge tone={tone}>{num(list.length)}</ToneBadge> {label}</H3>{findings}</div>;
  }).filter(Boolean);
  return (
    <>
      <p className="mb-1 max-w-[80ch] text-sm leading-relaxed">{r.overview}</p>
      {(r.strengths || []).length > 0 && (
        <Fold label={`Doing well (${num(r.strengths.length)})`}>
          <ul className="max-w-[80ch] list-disc pl-5 leading-normal">{(r.strengths as string[]).map((x, i) => <li key={i}>{x}</li>)}</ul>
        </Fold>
      )}
      {groups.length ? groups : <p className="text-fine text-muted-foreground">No findings.</p>}
      <Fold label={`Reviewed ${num(reviewed.length)} files the other steps flagged most${leftOut ? `; ${num(leftOut)} left out as too large` : ''}${dropped ? `; ${num(dropped)} findings dropped` : ''}`}>
        <SimpleTable headers={['File', 'Lines', 'Flagged by']} rows={reviewed.map((p) => [<Path file={p.file} />, num(p.lines), (p.signals || []).join(', ')])} text={[2]} />
      </Fold>
      <Note>{r.model} · ${num(r.cost_usd, 2)} · {num(r.duration_s)} s{(r.skills_used || []).length ? ` · skills: ${r.skills_used.join(', ')}` : ''}</Note>
    </>
  );
};

// ---- the architecture_review step: one review per app, in the report's order ----------

/** `text` ending in exactly one full stop. */
const sentence = (text: string) => `${text.trimEnd().replace(/\.+$/, '')}.`;

const VERDICTS: Record<string, { badge: string; sentence: string; tone: Tone }> = {
  drift: { badge: 'Drifted', sentence: 'Drifted from a sound design: restore it', tone: 'warn' },
  mismatch: { badge: 'Wrong pattern', sentence: 'The wrong pattern for what it does: replace it', tone: 'bad' },
  unclear: { badge: 'Unclear', sentence: 'No clear pattern yet', tone: 'info' },
};
const NOT_REVIEWED = { badge: 'Not reviewed', sentence: '', tone: 'na' as Tone };
const verdictOf = (sc: Summary) => (sc.status === 'ok' ? VERDICTS[sc.review.current.verdict] : null) ?? NOT_REVIEWED;
type Extra = [string, string | null | undefined][];

function Refs({ refs }: { refs: string[] }) {
  return (
    <span className="text-fine text-muted-foreground">
      {refs.map((ref, i) => {
        const at = ref.lastIndexOf(':');
        return <span key={i}>{i > 0 && ', '}<Path file={ref.slice(0, at)} line={ref.slice(at + 1)} /></span>;
      })}
    </span>
  );
}

function Claim({ c, title, extra = [] }: { c: Summary; title?: string; extra?: Extra }) {
  return (
    <Collapsible className="group/claim border-t py-2">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-1.5 text-left leading-normal">
        <ChevronRight className="mt-1 size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/claim:rotate-90" aria-hidden="true" />
        <strong>{title ?? c.title}</strong>
      </CollapsibleTrigger>
      <div className="ml-5"><Refs refs={c.refs || []} /></div>
      <CollapsibleContent className="ml-5 max-w-[80ch] space-y-1.5 pt-1.5 leading-normal">
        <p>{c.explanation}</p>
        {extra.filter(([, v]) => v).map(([label, v]) => <p key={label}><Label>{label}</Label> {v}</p>)}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Claims({ heading, list, extra }: { heading: string; list: Summary[]; extra?: (c: Summary) => Extra }) {
  if (!list.length) return null;
  return <div><H3>{heading}</H3>{list.map((c, i) => <Claim key={i} c={c} extra={extra?.(c)} />)}</div>;
}

function Direction({ d }: { d: Summary }) {
  const layers = (d.layers || []) as Summary[];
  const rules = (d.dependency_rules || []) as string[];
  const folders = (d.folders || []) as Summary[];
  return (
    <div>
      <H3>Recommended direction</H3>
      <p className="mb-2 max-w-[80ch] leading-normal"><strong>{sentence(d.style)}</strong> {d.rationale}</p>
      {layers.length > 0 && <SimpleTable headers={['Layer', 'Owns', 'Never owns']} rows={layers.map((l) => [l.name, l.owns, l.never_owns])} text={[1, 2]} wrap={[1, 2]} />}
      {rules.length > 0 && <ul className="mt-2 max-w-[80ch] list-disc pl-5 leading-normal">{rules.map((rule, i) => <li key={i}>{rule}</li>)}</ul>}
      {folders.length > 0 && (
        <Fold label="Target folders">
          <SimpleTable headers={['Folder', 'Role']} rows={folders.map((f) => [<Mono>{f.path}</Mono>, f.role])} text={[1]} wrap={[1]} />
        </Fold>
      )}
    </div>
  );
}

function FirstMoves({ moves }: { moves: Summary[] }) {
  if (!moves.length) return null;
  const after = (m: Summary) => ((m.depends_on || []).length ? `after move ${m.depends_on.join(', ')}` : '');
  const next = (m: Summary) => [m.next_skill ? `/lattice:${m.next_skill}` : '', after(m)].filter(Boolean).join(', ');
  return (
    <div>
      <H3>First moves</H3>
      {moves.map((m, i) => (
        <Claim key={i} c={m} title={`${i + 1}. ${m.title}`} extra={[['Why first', m.why_first], ['Done when', m.done_when], ['Next', next(m)]]} />
      ))}
    </div>
  );
}

function ScopeReview({ sc }: { sc: Summary }) {
  if (sc.status !== 'ok') return <p className="text-fine text-muted-foreground">Error: {sc.reason || 'no reason given'}</p>;
  const { overview, current: cur, direction, first_moves: moves } = sc.review;
  const verdict = verdictOf(sc);
  const dropped = (sc.dropped || []).length;
  return (
    <>
      <p className="mb-1 max-w-[80ch] text-sm leading-relaxed">{overview}</p>
      <p className="max-w-[80ch] leading-normal"><ToneBadge tone={verdict.tone}>{verdict.sentence}</ToneBadge> {sentence(cur.style)} {cur.rationale}</p>
      <Claims heading="Parts and what they own" list={cur.modules || []} extra={(m) => [['Should not own', m.should_not_own]]} />
      <Claims heading="Problems" list={cur.violations || []} extra={(v) => [['Why it matters', v.why_it_matters], ['Explains', v.measured_as]]} />
      <Claims heading="Leave alone" list={cur.healthy || []} />
      <Direction d={direction} />
      <FirstMoves moves={moves || []} />
      {dropped > 0 && <Note>{num(dropped)} {plural(dropped, 'claim')} dropped: no reference to real lines in this part.</Note>}
    </>
  );
}

function ScopeFold({ sc, open }: { sc: Summary; open: boolean }) {
  const verdict = verdictOf(sc);
  return (
    <Collapsible defaultOpen={open} className="group/scope border-t py-2">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 text-left">
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/scope:rotate-90" aria-hidden="true" />
        <strong>{sc.scope}</strong>
        <ToneBadge tone={sc.status === 'ok' ? verdict.tone : 'bad'}>{sc.status === 'ok' ? verdict.badge : 'Error'}</ToneBadge>
      </CollapsibleTrigger>
      <CollapsibleContent className="ml-5 pt-2"><ScopeReview sc={sc} /></CollapsibleContent>
    </Collapsible>
  );
}

export const ArchitectureReviewCard: CardBody = ({ r }) => {
  const scopes = (r.scopes || []) as Summary[];
  const inferred = scopes.filter((sc) => sc.team_context === 'inferred').map((sc) => sc.scope);
  const leftOut = (r.left_out || []) as string[];
  const noCode = (r.no_code || []) as string[];
  const meta = [
    r.scope_source === 'whole repository' ? 'Reviewed as one whole repository' : `Apps from ${r.scope_source}`,
    ...(leftOut.length ? [`left out (over max_apps): ${leftOut.join(', ')}`] : []),
    ...(noCode.length ? [`not reviewed, no production code: ${noCode.join(', ')}`] : []),
    ...(inferred.length ? [`team intent inferred for: ${inferred.join(', ')}`] : []),
    r.model, `$${num(r.cost_usd, 2)}`,
  ];
  return (
    <>
      {scopes.length === 1 ? <ScopeReview sc={scopes[0]} /> : scopes.map((sc, i) => <ScopeFold key={sc.scope} sc={sc} open={i === 0} />)}
      <Note>{meta.join(' · ')}</Note>
    </>
  );
};
