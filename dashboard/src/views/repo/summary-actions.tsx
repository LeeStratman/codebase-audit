// The summary's action list: how many items sit at each urgency, then every item as one
// line that opens to why, where and the first step, with a link to the card holding the
// findings. Replaces "Fix these first"; the items come from actionList() (Fix-first
// items plus card answers no rule covers).
import { ChevronRight } from 'lucide-react';
import { useEffect } from 'react';

import { Link, Note, Section, ToneBadge, UrgencyTag, plural } from '@/components/kit';
import { format } from '@/lib/router';
import type { Route } from '@/lib/router';

import { ACTION_TIERS, type ActionItem, type ActionList, type ActionTier } from './action-items';
import { CODE_GROUPS } from './code-tab';
import { Path, actionRoute, useRepo } from './parts';

const TIER_HELP: Record<ActionTier, string> = {
  now: 'A live security exposure. Fix before anything else.',
  next: 'Likely bugs, or nothing stopping broken code from shipping.',
  later: 'Code health that makes every change slower or riskier, and findings that can wait.',
  basics: 'Repository setup: small, one-off fixes.',
};
const EFFORT: Record<string, string> = { S: 'under an hour', M: 'about a day', L: 'several days; split it up' };

// Where each card lives, so "See the findings" opens the right tab: code-tab cards by
// step name, plus the few shown on other tabs.
const CARDS: Record<string, { title: string; tab: 'code' | 'live' | 'people' }> = {
  ...Object.fromEntries(CODE_GROUPS.flatMap((g) => g.steps.map(([name, title]) => [name, { title, tab: 'code' as const }]))),
  web: { title: 'Performance and accessibility (Lighthouse)', tab: 'live' },
  a11y: { title: 'Accessibility crawl', tab: 'live' },
  git_health: { title: 'Commit health', tab: 'people' },
};

const findingsRoute = (repo: string, source: string): Route => {
  const card = CARDS[source];
  // Only the code tab scrolls to a card by its address; the others open at the top.
  return { view: 'repo', repo, tab: card.tab, section: card.tab === 'code' ? source : undefined };
};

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

function Item({ it, repo, open }: { it: ActionItem; repo: string; open: boolean }) {
  const f = it.fix;
  const card = it.source ? CARDS[it.source] : null;
  return (
    <li id={`action-${it.id}`} className="scroll-mt-4 border-t first:border-t-0">
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none items-baseline gap-2 py-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-4 shrink-0 translate-y-0.5 self-start text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
          <span className="w-7 shrink-0 text-label text-muted-foreground tabular-nums">#{it.number}</span>
          <span className="min-w-0 flex-1 font-medium">{it.title}</span>
          <span className="hidden shrink-0 text-label text-muted-foreground sm:inline">
            {f ? <>{f.area} · <span title={EFFORT[f.effort]}>effort {f.effort}</span></> : 'From a card'}
          </span>
        </summary>
        <div className="mb-3 ml-[3.25rem] space-y-1.5 text-body">
          {f ? (
            <>
              <p className="text-muted-foreground">{f.why}</p>
              {f.where.length > 0 && (
                <ul className="list-disc pl-5 text-fine leading-relaxed">
                  {f.where.map((w, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">
                      <Path file={w.path} line={w.line} link={!w.notFile} />
                      {w.label && <span className="text-muted-foreground"> {w.label}</span>}
                      {w.hot && <> <ToneBadge tone="warn">{w.hot}</ToneBadge></>}
                    </li>
                  ))}
                </ul>
              )}
              <p><b>First step:</b> <Formatted text={f.fix} /></p>
              {f.unchecked && <p className="text-fine text-muted-foreground"><b>Not checked:</b> {f.unchecked}.</p>}
            </>
          ) : (
            <p className="text-muted-foreground">From the {card?.title} card&rsquo;s answer.</p>
          )}
          <p className="flex flex-wrap gap-x-4">
            {card && <Link href={format(findingsRoute(repo, it.source!))}>See the findings on {card.title} →</Link>}
            {f?.link && <Link href={f.link.href}>{f.link.text} →</Link>}
          </p>
        </div>
      </details>
    </li>
  );
}

/** Tier counts, then every item as one line that opens to its detail. `open` is the item id
 *  from the route's section (#/repo/<name>/summary/action-<id>): that item starts open and scrolled into view. */
export function ActionItemsSection({ list, open }: { list: ActionList; open?: string }) {
  const { repo } = useRepo();
  // After the shell has scrolled to the top for the new page.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => document.getElementById(`action-${open}`)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(id);
  }, [open]);

  const idleNote = list.hiddenAsIdle ? ` No commits in a year, so only Fix now and Fix next items are shown (${list.hiddenAsIdle} hidden).` : '';
  if (!list.items.length) {
    return (
      <Section id="actions" title="Action items" wide>
        <p className="text-fine text-muted-foreground">Nothing to do: no security exposures, likely bugs, delivery gaps or flagged findings.{idleNote}</p>
      </Section>
    );
  }
  const tiers = ACTION_TIERS.filter((t) => list.counts[t]);
  return (
    <Section id="actions" title="Action items" aside={`${list.items.length} ${plural(list.items.length, 'item')}, most urgent first`} wide>
      <p className="mb-2 flex flex-wrap gap-x-4 gap-y-1.5">
        {tiers.map((t) => (
          <a key={t} href={`#tier-${t}`} onClick={(e) => { e.preventDefault(); document.getElementById(`tier-${t}`)?.scrollIntoView({ block: 'start' }); }}
            className="inline-flex items-baseline gap-1.5 text-body font-semibold tabular-nums" title={TIER_HELP[t]}>
            <UrgencyTag urgency={t} /> {list.counts[t]}
          </a>
        ))}
      </p>
      {tiers.map((t) => (
        <div key={t} id={`tier-${t}`} className="mt-3 scroll-mt-4">
          <h3 className="mb-0.5 flex items-baseline gap-2 text-heading font-semibold">
            <UrgencyTag urgency={t} /> <span className="text-fine font-normal text-muted-foreground">{TIER_HELP[t]}</span>
          </h3>
          <ol>
            {list.items.filter((i) => i.tier === t).map((it) => <Item key={it.id} it={it} repo={repo.name} open={it.id === open} />)}
          </ol>
        </div>
      ))}
      <Note>
        Ranked by urgency, then by size, with code that changed often this year first. Built from this page&rsquo;s audit, the
        practices checks and the Likely bugs report, plus anything a card flags that no rule above covers.{idleNote}
      </Note>
    </Section>
  );
}

/** An item's address, for links from elsewhere (cards use actionRoute directly). */
export const actionHref = (repo: string, id: string) => format(actionRoute(repo, id));
