// What every part of the repository page shares: the repository and run it
// shows, file paths that open in the code viewer, the card for one audit step,
// and the small stat grid most step cards start with.
import { createContext, useContext } from 'react';

import { FileLink } from '@/components/file-link';
import { ResultLine, type ResultTone, Section } from '@/components/kit';
import { step } from '@/lib/grading';
import type { RepoRecord, Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

export type RepoCtx = { repo: RepoRecord; s: Summary };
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
export function Path({ file, line, link = true }: { file: string; line?: number | string | null; link?: boolean }) {
  const { repo, s } = useRepo();
  return <FileLink file={file} line={line ?? undefined} target={link ? repo.name : null} run={link ? s.run : null} />;
}

/** A card's answer to "what did this check find?" */
export interface CardResult {
  /** One plain sentence, e.g. "No secrets in git history". */
  sentence: string;
  tone: ResultTone;
  /** True: the frame leaves the body out and drops `explanations`. */
  allClear: boolean;
  /** Notes about the findings (e.g. the rotation warning). The footer shows them only when !allClear. */
  explanations?: React.ReactNode[];
}

/** Returns null when the record can't support an answer (fields missing or malformed);
 *  the frame then treats the card as having no result definition. */
export type CardResultFn = (p: { r: Summary; s: Summary }) => CardResult | null;

/** A step card's body, plus an optional result definition that puts the answer first. */
export type CardBody = ((p: { r: Summary; s: Summary }) => React.ReactNode) & { result?: CardResultFn };

/** One audit step's card: why it didn't run, or its answer (when the card has a
 *  result definition), its body (left out when all clear), then a footer of
 *  explanations, the step's tool and its note. */
export function StepCard({ name, title, wide, body: Body }: { name: string; title: string; wide?: boolean; body: CardBody }) {
  const { s } = useRepo();
  const r = s.results?.[name];
  let inner: React.ReactNode;
  if (!r) inner = <Skipped>Not run.</Skipped>;
  else if (r.status && r.status !== 'ok') inner = <Skipped>{r.status === 'skipped' ? 'Skipped' : 'Error'}: {r.reason || 'no reason given'}</Skipped>;
  else {
    const result = Body.result?.({ r, s }) ?? null;
    const footer = [...(result && !result.allClear ? result.explanations || [] : []), r.tool, r.note].filter(Boolean);
    inner = (
      <>
        {result && <ResultLine tone={result.tone}>{result.sentence}</ResultLine>}
        {!result?.allClear && <Body r={r} s={s} />}
        <CardFooter items={footer} />
      </>
    );
  }
  return <Section id={`sec-${name}`} title={title} wide={wide} className="scroll-mt-4">{inner}</Section>;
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
