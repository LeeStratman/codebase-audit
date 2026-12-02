// What every part of the repository page shares: the repository and run it
// shows, file paths that open in the code viewer, the card for one audit step,
// and the small stat grid most step cards start with.
import { createContext, useContext } from 'react';

import { FileLink } from '@/components/file-link';
import { Note, Section } from '@/components/kit';
import { step } from '@/lib/grading';
import type { RepoRecord, Summary } from '@/lib/store';
import { cn } from '@/lib/utils';

export type RepoCtx = { repo: RepoRecord; s: Summary };
const Ctx = createContext<RepoCtx | null>(null);
export const RepoProvider = Ctx.Provider;
export const useRepo = () => useContext(Ctx)!;

/** A step's result when it ran; null when it was skipped, errored or is absent. */
export const ran = (s: Summary, name: string): Summary | null => step(s, name) ?? null;
/** An object's entries, largest value first. */
export const kv = (obj: Record<string, number> | undefined) => Object.entries(obj || {}).sort((a, b) => b[1] - a[1]);

/** A file in the audited code. `link: false` keeps it as text: files that may hold a
 *  secret (a key, .env, a hard-coded credential) are never opened on screen. */
export function Path({ file, line, link = true }: { file: string; line?: number | string | null; link?: boolean }) {
  const { repo, s } = useRepo();
  return <FileLink file={file} line={line ?? undefined} target={link ? repo.name : null} run={link ? s.run : null} />;
}

export type CardBody = (p: { r: Summary; s: Summary }) => React.ReactNode;

/** One audit step's card: its body when the step ran, otherwise why it didn't.
 *  The step's tool and note follow the body. */
export function StepCard({ name, title, wide, body: Body }: { name: string; title: string; wide?: boolean; body: CardBody }) {
  const { s } = useRepo();
  const r = s.results?.[name];
  let inner: React.ReactNode;
  if (!r) inner = <Skipped>Not run.</Skipped>;
  else if (r.status && r.status !== 'ok') inner = <Skipped>{r.status === 'skipped' ? 'Skipped' : 'Error'}: {r.reason || 'no reason given'}</Skipped>;
  else {
    inner = (
      <>
        <Body r={r} s={s} />
        {r.tool && <Note>{r.tool}</Note>}
        {r.note && <Note>{r.note}</Note>}
      </>
    );
  }
  return <Section id={`sec-${name}`} title={title} wide={wide} className="scroll-mt-4">{inner}</Section>;
}

export const Skipped = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground italic">{children}</p>;

/** A grid of small labelled numbers at the top of a card. */
export const Stats = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <dl className={cn('mb-1 grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-x-4 gap-y-2', className)}>{children}</dl>
);
export function Stat({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{children}</dd>
    </div>
  );
}
