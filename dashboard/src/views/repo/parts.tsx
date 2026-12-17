// What every part of the repository page shares: the repository and run it
// shows, file paths that open in the code viewer, the card for one audit step,
// and the small stat grid most step cards start with.
import { createContext, useContext } from 'react';

import { FileLink } from '@/components/file-link';
import { Fold, Link, ResultLine, Section, UrgencyTag, type Urgency } from '@/components/kit';
import { TableCap } from '@/components/simple-table';
import { format } from '@/lib/router';
import { step } from '@/lib/grading';
import type { RepoRecord, Summary } from '@/lib/store';

import type { ActionItem, ActionList } from './action-items';
import { cn } from '@/lib/utils';

// actions: built once by RepoPage, read by the summary's action list and by every card frame.
export type RepoCtx = { repo: RepoRecord; s: Summary; actions: ActionList };
const Ctx = createContext<RepoCtx | null>(null);
export const RepoProvider = Ctx.Provider;
export const useRepo = () => useContext(Ctx)!;

/** A step's result when it ran; null when it was skipped, errored or is absent. */
export const ran = (s: Summary, name: string): Summary | null => step(s, name) ?? null;
/** A finite number in a result record (records are untyped JSON). */
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** An object's entries, largest value first. */
export const kv = (obj: Record<string, number> | undefined) => Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);

/** A file in the audited code. `link: false` keeps it as text: files that may hold a
 *  secret (a key, .env, a hard-coded credential) are never opened on screen. */
export function Path({ file, line, link = true, note }: { file: string; line?: number | string | null; link?: boolean; note?: string }) {
  const { repo, s } = useRepo();
  return <FileLink file={file} line={line ?? undefined} target={link ? repo.name : null} run={link ? s.run : null} note={note} />;
}

/** A card's answer to "what did this check find?" */
export interface CardResult {
  /** One plain sentence, e.g. "No secrets in git history". */
  sentence: string;
  urgency: Urgency;
  /** True: the frame leaves the body out and drops `explanations`. */
  allClear: boolean;
  /** Notes about the findings (e.g. the rotation warning). The footer shows them only when !allClear. */
  explanations?: React.ReactNode[];
  /** Answers about a separate part, each on its own tagged line under the main one
   *  (e.g. dev-only packages under production), so a clean main answer stays green. */
  more?: { sentence: string; urgency: Urgency }[];
}

/** Returns null when the record can't support an answer (fields missing or malformed);
 *  the frame then treats the card as having no result definition. */
export type CardResultFn = (p: { r: Summary; s: Summary }) => CardResult | null;

/** The card's "what this measures" text, shown in the footer instead of the body. */
export type CardAboutFn = (p: { r: Summary; s: Summary }) => React.ReactNode;

/** A step card's body, plus an optional result definition that puts the answer first
 *  and an optional about text for the footer. */
export type CardBody = ((p: { r: Summary; s: Summary }) => React.ReactNode) & { result?: CardResultFn; about?: CardAboutFn };

/** skipped: not run, skipped or errored. all-clear: the answer says nothing was found.
 *  quiet: nothing to do and nothing on the action list, so the detail folds. normal: the rest. */
export type CardState = 'skipped' | 'all-clear' | 'quiet' | 'normal';
export function cardState(r: Summary | undefined, result: CardResult | null, onList: ActionItem[]): CardState {
  if (!r || (r.status && r.status !== 'ok')) return 'skipped';
  if (result?.allClear) return 'all-clear';
  if (result?.urgency === 'none' && !onList.length) return 'quiet';
  return 'normal';
}

/** Rows a table inside a card shows before "Show all". */
export const CARD_TABLE_CAP = 5;

/** One audit step's card: why it didn't run, or its answer (when the card has a
 *  result definition), its body (left out when all clear, folded when quiet),
 *  then a footer: what the card measures, explanations, the step's tool and its note.
 *  Tables in the body show CARD_TABLE_CAP rows before "Show all". */
export function StepCard({ name, title, wide, body: Body }: { name: string; title: string; wide?: boolean; body: CardBody }) {
  const { repo, s, actions } = useRepo();
  const r = s.results?.[name];
  const onList = actions.items.filter((i) => i.source === name);
  const result = r && (!r.status || r.status === 'ok') ? Body.result?.({ r, s }) ?? null : null;
  const state = cardState(r, result, onList);
  let inner: React.ReactNode;
  if (!r) inner = <Skipped>Not run.</Skipped>;
  else if (state === 'skipped') inner = <Skipped>{r.status === 'skipped' ? 'Skipped' : 'Error'}: {r.reason || 'no reason given'}</Skipped>;
  else {
    const footer = [Body.about?.({ r, s }), ...(state !== 'all-clear' ? result?.explanations || [] : []), r.tool, r.note].filter(Boolean);
    const body = <TableCap.Provider value={CARD_TABLE_CAP}><Body r={r} s={s} /></TableCap.Provider>;
    inner = (
      <>
        {(result || onList.length > 0) && (
          <div className="mb-3 space-y-1.5">
            {result && <ResultLine urgency={result.urgency}>{result.sentence}</ResultLine>}
            {(result?.more || []).map((m, i) => <ResultLine key={i} urgency={m.urgency} secondary>{m.sentence}</ResultLine>)}
            <CardActionMarker repo={repo.name} items={onList} />
          </div>
        )}
        {state === 'normal' && body}
        {state === 'quiet' && <Fold label="Details">{body}</Fold>}
        <CardFooter items={footer} />
      </>
    );
  }
  return <Section id={`sec-${name}`} title={title} wide={wide} className="scroll-mt-4">{inner}</Section>;
}

/** The route to an action item on the summary tab: it opens there, scrolled into view. */
export const actionRoute = (repo: string, id: string) => ({ view: 'repo' as const, repo, tab: 'summary' as const, section: `action-${id}` });

/** Under a card's answers: where its findings sit on the summary's action list, each linking there.
 *  A Fix-first item shows its title; a line taken from this card's own answers needs only its number. */
function CardActionMarker({ repo, items }: { repo: string; items: ActionItem[] }) {
  if (!items.length) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-fine text-muted-foreground">
      <span>On the action list:</span>
      {items.map((i) => (
        <span key={i.id} className="inline-flex items-baseline gap-1.5">
          <UrgencyTag urgency={i.tier} className="px-1 py-0 font-normal" />
          <Link href={format(actionRoute(repo, i.id))}>#{i.number}{i.fix ? ` ${i.fix.title}` : ''}</Link>
        </span>
      ))}
    </p>
  );
}

/** The card's explanations, set apart from its data, one per line. */
function CardFooter({ items }: { items: React.ReactNode[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-3 max-w-[110ch] space-y-1.5 border-t pt-3 text-fine text-muted-foreground">
      {items.map((item, i) => <p key={i}>{item}</p>)}
    </div>
  );
}

export const Skipped = ({ children }: { children: React.ReactNode }) => <p className="text-body text-muted-foreground italic">{children}</p>;

/** A grid of small labelled numbers at the top of a card. */
export const Stats = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <dl className={cn('mb-1 grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-x-4 gap-y-2', className)}>{children}</dl>
);
export function Stat({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-label text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{children}</dd>
    </div>
  );
}
