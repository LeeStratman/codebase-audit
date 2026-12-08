// The repository's complete action list: the Fix-first items, plus every card answer
// line tagged Fix now / next / later that no Fix-first item already covers (dev-only
// advisories, for example). Built once per repository page and shared through the
// repository context, so the summary lists it and each card links to its own items.
import type { Urgency } from '@/components/kit';
import { type FixItem, fixFirstItems, step } from '@/lib/grading';
import type { Summary } from '@/lib/store';

import { CODE_GROUPS } from './code-tab';
import type { CardResult } from './parts';

/** The list's groups, in order. Basics is Fix-first's setup tier. */
export type ActionTier = Exclude<Urgency, 'none'> | 'basics';
export const ACTION_TIERS: ActionTier[] = ['now', 'next', 'later', 'basics'];

export interface ActionItem {
  /** Stable, URL-safe address: "<rule>" for a Fix-first item, "<step>-answer" or "<step>-more-<n>"
   *  for a card line. Survives re-ranking. */
  id: string;
  /** 1-based position in the ranked list (#1, #2, …). */
  number: number;
  tier: ActionTier;
  /** The Fix-first title, or "<card title>: <the card's sentence>" for a card-derived item. */
  title: string;
  /** The card that holds the evidence (a step name), or null. */
  source: string | null;
  /** The Fix-first item behind it (why, where, first step, effort); null for a card-derived item. */
  fix: FixItem | null;
}

export interface ActionList {
  /** Ranked: now, next, later, basics; Fix-first items before card-derived ones within a tier. */
  items: ActionItem[];
  counts: Record<ActionTier, number>;
  /** Items left out because the repository has had no commits in a year (only now/next show). */
  hiddenAsIdle: number;
}

const PRIO_TIER: Record<FixItem['prio'], ActionTier> = { 1: 'now', 2: 'next', 3: 'later', 4: 'basics' };

/** A card's answer for this audit, or null when it has no result definition, didn't run, or can't answer. */
function cardResult(s: Summary, name: string, body: (typeof CODE_GROUPS)[number]['steps'][number][2]): CardResult | null {
  const r = s.results?.[name];
  if (!body.result || !r || (r.status && r.status !== 'ok')) return null;
  try {
    return body.result({ r, s });
  } catch (e) {
    console.warn('card result failed', name, e);
    return null;
  }
}

type Unnumbered = Omit<ActionItem, 'number'>;

/** The repository's complete action list: Fix-first items plus card answer lines no Fix-first item covers. */
export function actionList(s: Summary): ActionList {
  const fixes = fixFirstItems(s); // already ranked: priority, then weight
  const covered = new Set(fixes.map((f) => f.source).filter(Boolean));
  const fromFixes: Unnumbered[] = fixes.map((f) => ({ id: f.rule, tier: PRIO_TIER[f.prio], title: f.title, source: f.source, fix: f }));

  const fromCards: Unnumbered[] = [];
  for (const group of CODE_GROUPS) {
    for (const [name, title, body] of group.steps) {
      const res = cardResult(s, name, body);
      if (!res) continue;
      // A Fix-first item on this card already stands for its main answer; extra lines (dev-only
      // packages, major versions behind) are a separate part no rule ranks, so they always count.
      if (res.urgency !== 'none' && !covered.has(name)) {
        fromCards.push({ id: `${name}-answer`, tier: res.urgency, title: `${title}: ${res.sentence}`, source: name, fix: null });
      }
      (res.more || []).forEach((m, i) => {
        if (m.urgency !== 'none') fromCards.push({ id: `${name}-more-${i + 1}`, tier: m.urgency, title: `${title}: ${m.sentence}`, source: name, fix: null });
      });
    }
  }

  const ranked = ACTION_TIERS.flatMap((t) => [...fromFixes, ...fromCards].filter((x) => x.tier === t));
  // As before: a repository with no commits in a year shows only what's urgent.
  const idle = !(step(s, 'git_health')?.window_stats?.commits > 0) && s.ref !== 'working-tree';
  const shown = idle ? ranked.filter((x) => x.tier === 'now' || x.tier === 'next') : ranked;
  const items = shown.map((x, i) => ({ ...x, number: i + 1 }));
  const counts = Object.fromEntries(ACTION_TIERS.map((t) => [t, items.filter((x) => x.tier === t).length])) as Record<ActionTier, number>;
  return { items, counts, hiddenAsIdle: ranked.length - shown.length };
}
