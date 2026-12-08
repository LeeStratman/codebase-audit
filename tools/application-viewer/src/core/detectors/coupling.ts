import type { CouplingUnitId } from './coupling-units.ts';
import { LINK_KINDS, pairKey, pairKeyString } from './information-sharing.ts';
import type { InformationSharing, LinkKind, PairKey } from './information-sharing.ts';
import type { HiddenCouplingIssue } from './types.ts';

/** What the audit left out of the history before the viewer saw it */
export interface HistorySkipped { sweeps: number; hubFiles: string[]; maxFilesPerCommit: number; hubShare: number; }

/** Which units each commit in the window changed */
export interface ClassChangeHistory {
  window: { since: string; until: string };
  /** each commit as the set of units it changed; commits that changed no analyzed unit are left out */
  commits: ReadonlySet<CouplingUnitId>[];
  changeCounts: ReadonlyMap<CouplingUnitId, number>;
  /** files declaring more than one class, each measured as one unit */
  sharedFiles: string[];
  skipped: HistorySkipped;
}

/** Where each unit is declared and how a message names it */
export interface UnitNaming {
  fileOf(unit: CouplingUnitId): string | undefined;
  describe(unit: CouplingUnitId): string;
}

/** Kept apart from Thresholds, so complexity-hotspot's `metric: keyof Thresholds` stays as it is */
export interface CouplingThresholds {
  /** times a pair changed together before it counts as changing together */
  minTogether: number;
  /** together ÷ the less-changed unit's changes, at or above which a pair changes together */
  minShare: number;
  /** a linked pair under this share is stable */
  stableMaxShare: number;
  /** both units changed at least this often before a pair can be called stable */
  stableMinChanges: number;
}

export const DEFAULT_COUPLING_THRESHOLDS: Readonly<CouplingThresholds> = Object.freeze({
  minTogether: 4, minShare: 0.75, stableMaxShare: 0.25, stableMinChanges: 4,
});

/** hidden: change together, no link in code. confirmed: change together, linked. stable: linked, rarely change together */
export type CouplingCategory = 'hidden' | 'confirmed' | 'stable';
const CATEGORY_ORDER: readonly CouplingCategory[] = ['hidden', 'confirmed', 'stable'];

export interface CoupledPair {
  pair: PairKey;
  category: CouplingCategory;
  together: number;
  /** together ÷ the less-changed unit's changes, 0–1 */
  share: number;
  /** null for hidden pairs */
  tightest: LinkKind | null;
  links: InformationSharing['links'];
}

export interface CoupledUnit {
  unitId: CouplingUnitId;
  changes: number;
  /** units it changes together with (hidden and confirmed pairs) */
  changePartners: number;
  /** units linked to it in code */
  codePartners: number;
  /** 1 = most coupled */
  rank: number;
}

export interface CouplingAnalysis {
  window: ClassChangeHistory['window'];
  commitsCounted: number;
  unitsCounted: number;
  counts: Record<CouplingCategory, number>;
  /** hidden, then confirmed, then stable; within each, most changes together first */
  pairs: CoupledPair[];
  /** most coupled first; only units with at least one partner */
  units: CoupledUnit[];
  /** the qualified name and file of every unit above, for readers that have no model (the audit) */
  unitNames: Record<CouplingUnitId, { name: string; file: string }>;
  sharedFiles: string[];
  skipped: HistorySkipped;
  thresholds: CouplingThresholds;
}

/**
 * Both measures for every pair of units, in three categories. Units that rarely changed are never called stable:
 * there is too little history to tell.
 */
export function analyzeCoupling(
  history: ClassChangeHistory,
  sharing: ReadonlyMap<string, InformationSharing>,
  thresholds: CouplingThresholds,
  naming: UnitNaming = { fileOf: () => undefined, describe: (unit) => unit },
): { analysis: CouplingAnalysis; issues: HiddenCouplingIssue[] } {
  const together = new Map<string, { pair: PairKey; count: number }>();
  for (const commit of history.commits) {
    const changed = [...commit].sort();
    for (let i = 0; i < changed.length; i++) {
      for (let j = i + 1; j < changed.length; j++) {
        const pair = pairKey(changed[i]!, changed[j]!);
        const key = pairKeyString(pair);
        const entry = together.get(key) ?? { pair, count: 0 };
        entry.count++;
        together.set(key, entry);
      }
    }
  }

  const changes = (unit: CouplingUnitId) => history.changeCounts.get(unit) ?? 0;
  const shareOf = (pair: PairKey, count: number) => {
    const fewer = Math.min(changes(pair.a), changes(pair.b));
    return fewer === 0 ? 0 : count / fewer;
  };
  const pairs: CoupledPair[] = [];
  for (const [key, { pair, count }] of together) {
    const share = shareOf(pair, count);
    if (count < thresholds.minTogether || share < thresholds.minShare) continue;
    const linked = sharing.get(key);
    pairs.push({ pair, category: linked ? 'confirmed' : 'hidden', together: count, share, tightest: linked?.tightest ?? null, links: linked?.links ?? {} });
  }
  for (const [key, linked] of sharing) {
    const { pair } = linked;
    if (Math.min(changes(pair.a), changes(pair.b)) < thresholds.stableMinChanges) continue;
    const count = together.get(key)?.count ?? 0;
    const share = shareOf(pair, count);
    if (share >= thresholds.stableMaxShare) continue;
    pairs.push({ pair, category: 'stable', together: count, share, tightest: linked.tightest, links: linked.links });
  }
  // Changing together: most often first. Stable: tightest link first, then the least shared history.
  pairs.sort((x, y) => CATEGORY_ORDER.indexOf(x.category) - CATEGORY_ORDER.indexOf(y.category)
    || (x.category === 'stable'
      ? LINK_KINDS.indexOf(y.tightest!) - LINK_KINDS.indexOf(x.tightest!) || x.share - y.share
      : y.together - x.together || y.share - x.share)
    || compare(pairKeyString(x.pair), pairKeyString(y.pair)));

  const changePartners = new Map<CouplingUnitId, number>();
  const codePartners = new Map<CouplingUnitId, number>();
  const bump = (counts: Map<CouplingUnitId, number>, unit: CouplingUnitId) => counts.set(unit, (counts.get(unit) ?? 0) + 1);
  for (const { pair, category } of pairs) {
    if (category === 'stable') continue;
    bump(changePartners, pair.a);
    bump(changePartners, pair.b);
  }
  for (const { pair } of sharing.values()) {
    bump(codePartners, pair.a);
    bump(codePartners, pair.b);
  }
  const unitIds = [...new Set([...changePartners.keys(), ...codePartners.keys()])];
  const units = unitIds
    .map((unitId) => ({ unitId, changes: changes(unitId), changePartners: changePartners.get(unitId) ?? 0, codePartners: codePartners.get(unitId) ?? 0, rank: 0 }))
    .sort((x, y) => y.changePartners - x.changePartners || y.codePartners - x.codePartners || y.changes - x.changes || compare(x.unitId, y.unitId));
  units.forEach((unit, position) => { unit.rank = position + 1; });

  const counts = { hidden: 0, confirmed: 0, stable: 0 };
  for (const { category } of pairs) counts[category]++;
  const issues = pairs.filter((pair) => pair.category === 'hidden').map(({ pair, together: count, share }): HiddenCouplingIssue => ({
    kind: 'hidden-coupling',
    id: `hidden-coupling:${pair.a}|${pair.b}`,
    elementIds: [pair.a, pair.b],
    together: count,
    share,
    message: `${naming.describe(pair.a)} and ${naming.describe(pair.b)} changed together in ${count} commits (${Math.round(share * 100)}% of the `
      + 'less-changed one\'s changes) with no link in code: they likely share an unwritten rule (a format, a name, an order)',
  }));

  return {
    analysis: {
      window: history.window,
      commitsCounted: history.commits.length,
      unitsCounted: history.changeCounts.size,
      counts,
      pairs,
      units,
      unitNames: Object.fromEntries(unitIds.sort(compare).map((unit) => [unit, { name: naming.describe(unit), file: naming.fileOf(unit) ?? '' }])),
      sharedFiles: history.sharedFiles,
      skipped: history.skipped,
      thresholds,
    },
    issues,
  };
}

function compare(x: string, y: string): number {
  return x < y ? -1 : x > y ? 1 : 0;
}
