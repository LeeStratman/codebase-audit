// "Fix these first": the short, ranked list of what to improve in one
// repository. The ranking is fixFirstItems (src/lib/grading/fix-first.ts); this
// draws it, the five most urgent first and the rest behind "Show all".
import { useState } from 'react';

import { Note, Section, ToneBadge, type Tone, plural } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { type FixItem, fixFirstItems, step } from '@/lib/grading';
import type { Summary } from '@/lib/store';

import { Path } from './parts';

const PRIORITY: Record<number, { label: string; tone: Tone | null; help: string }> = {
  1: { label: 'Now', tone: 'bad', help: 'A live security exposure. Fix before anything else.' },
  2: { label: 'Next', tone: 'warn', help: 'Likely bugs, or nothing stopping broken code from shipping.' },
  3: { label: 'Soon', tone: null, help: 'Code health that makes every change slower or riskier.' },
  4: { label: 'Basics', tone: null, help: 'Repository setup: small, one-off fixes.' },
};
const EFFORT: Record<string, string> = { S: 'under an hour', M: 'about a day', L: 'several days; split it up' };
const SHOW = 5;

/** Backticks in rule text become inline code. */
function Formatted({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, i) => (i % 2
        ? <code key={i} className="rounded border bg-muted px-1 font-mono text-[0.92em] [overflow-wrap:anywhere]">{part}</code>
        : part))}
    </>
  );
}

function Item({ it }: { it: FixItem }) {
  const p = PRIORITY[it.prio];
  return (
    <li className="border-t py-3 first:border-t-0 first:pt-1">
      <div className="flex flex-wrap items-baseline gap-2">
        {p.tone
          ? <ToneBadge tone={p.tone} title={p.help}>{p.label}</ToneBadge>
          : <ToneBadge tone="na" title={p.help} className="border border-border bg-background">{p.label}</ToneBadge>}
        <span className="text-label tracking-wide text-muted-foreground uppercase">{it.area}</span>
        <b>{it.title}</b>
        <span className="ml-auto text-fine text-muted-foreground" title={EFFORT[it.effort]}>effort {it.effort}</span>
      </div>
      <p className="mt-1.5 text-[13px] leading-normal text-muted-foreground">{it.why}</p>
      {it.where.length > 0 && (
        <ul className="mt-1.5 list-disc pl-5 text-fine leading-relaxed">
          {it.where.map((w, i) => (
            <li key={i} className="[overflow-wrap:anywhere]">
              <Path file={w.path} line={w.line} link={!w.notFile} />
              {w.label && <span className="text-muted-foreground"> {w.label}</span>}
              {w.hot && <> <ToneBadge tone="warn">{w.hot}</ToneBadge></>}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-[13px] leading-normal">
        <b>First step:</b> <Formatted text={it.fix} />
        {it.link && <> <a href={it.link.href} className="text-link underline-offset-4 hover:underline">{it.link.text} →</a></>}
      </p>
      {it.unchecked && <p className="mt-1 text-fine text-muted-foreground"><b>Not checked:</b> {it.unchecked}.</p>}
    </li>
  );
}

export function FixFirstSection({ s }: { s: Summary }) {
  const [all, setAll] = useState(false);
  const items = fixFirstItems(s);
  const idle = !(step(s, 'git_health')?.window_stats?.commits > 0) && s.ref !== 'working-tree';
  const list = idle ? items.filter((i) => i.prio <= 2) : items;
  const hidden = items.length - list.length;
  if (!list.length) {
    return (
      <Section title="Fix these first" wide>
        <p className="text-fine text-muted-foreground">
          Nothing stands out: no security exposures, likely bugs or delivery gaps found.
          {hidden ? ` ${hidden} lower-priority items are hidden because the repository has had no commits in a year.` : ''}
        </p>
      </Section>
    );
  }
  const shown = all ? list : list.slice(0, SHOW);
  return (
    <Section id="fixfirst" title="Fix these first" aside={`${list.length} ${plural(list.length, 'item')}, most urgent first`} wide>
      <ol>{shown.map((it, i) => <Item key={i} it={it} />)}</ol>
      {list.length > SHOW && (
        <Button variant="outline" size="sm" className="mt-2 w-fit text-link" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${list.length}`}
        </Button>
      )}
      <Note>
        Ranked by priority (Now: live security exposure; Next: likely bugs or nothing stopping broken code shipping; Soon: code health; Basics: setup),
        then by size, with code that changed often this year first. Built from this page’s audit, the practices checks and the Likely bugs report.
        {idle ? ` No commits in a year, so only Now and Next items are shown${hidden ? ` (${hidden} hidden)` : ''}.` : ''}
      </Note>
    </Section>
  );
}
