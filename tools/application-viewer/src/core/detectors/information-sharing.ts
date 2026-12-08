import type { CodeModel, RelationshipKind } from '../model/index.ts';
import type { CouplingUnitId, CouplingUnits } from './coupling-units.ts';
import { compositionRootIds } from './named-elements.ts';

/** Loosest to tightest: how much one class has to know about the other */
export const LINK_KINDS = ['names-type', 'event', 'calls', 'calls-route', 'creates', 'shares-data', 'inherits'] as const;
export type LinkKind = typeof LINK_KINDS[number];

/** a < b, so a pair has one key whichever way its links point */
export interface PairKey { a: CouplingUnitId; b: CouplingUnitId; }

export interface InformationSharing {
  pair: PairKey;
  /** how many links of each kind, both directions together */
  links: Partial<Record<LinkKind, number>>;
  tightest: LinkKind;
  /** for 'shares-data': the tables both read or write */
  sharedTables: string[];
}

/**
 * Relationship kinds as link kinds. Left out: links to containers, people and outside services, which join code to
 * things that are not classes. A REST route joins the code calling it to the class serving it ('calls-route', below).
 */
const LINK_OF: Partial<Record<RelationshipKind, LinkKind>> = {
  references: 'names-type', implements: 'names-type', imports: 'names-type',
  triggers: 'event', hooked: 'event',
  calls: 'calls',
  instantiates: 'creates',
  extends: 'inherits', 'uses-trait': 'inherits',
};

export function pairKey(x: CouplingUnitId, y: CouplingUnitId): PairKey {
  return x < y ? { a: x, b: y } : { a: y, b: x };
}

export function pairKeyString(pair: PairKey): string {
  return `${pair.a}\u0000${pair.b}`;
}

/**
 * For each pair of units linked in code, which kinds of link join them. Links inside one unit don't count, nor do a
 * composition root's own links: wiring everything together is its job (the same rule as cycles and fan-out).
 * Two units share data when both read or write the same named table; an access with no table name can't be matched.
 * Code calling a REST route is linked to the class whose callback serves it, and only that: a type the caller's
 * callers use for the response is not, since nothing checks that it matches what the route returns.
 */
export function classifyInformationSharing(
  model: CodeModel, units: CouplingUnits, compositionRoots: readonly string[],
): ReadonlyMap<string, InformationSharing> {
  const rootIds = compositionRootIds(model, compositionRoots);
  const found = new Map<string, InformationSharing>();
  const add = (x: CouplingUnitId, y: CouplingUnitId, kind: LinkKind, table?: string) => {
    if (x === y) return;
    const pair = pairKey(x, y);
    const key = pairKeyString(pair);
    const entry = found.get(key) ?? { pair, links: {}, tightest: kind, sharedTables: [] };
    entry.links[kind] = (entry.links[kind] ?? 0) + 1;
    if (LINK_KINDS.indexOf(kind) > LINK_KINDS.indexOf(entry.tightest)) entry.tightest = kind;
    if (table !== undefined && !entry.sharedTables.includes(table)) entry.sharedTables.push(table);
    found.set(key, entry);
  };

  const servedBy = new Map<string, Set<CouplingUnitId>>();
  for (const relationship of model.relationships) {
    if (relationship.kind !== 'handles') continue;
    const handler = units.unitOf(relationship.to);
    if (handler === undefined) continue;
    const serving = servedBy.get(relationship.from) ?? new Set();
    serving.add(handler);
    servedBy.set(relationship.from, serving);
  }

  const unitsOfTable = new Map<string, Set<CouplingUnitId>>();
  for (const relationship of model.relationships) {
    if (rootIds.has(relationship.from)) continue;
    const from = units.unitOf(relationship.from);
    if (from === undefined) continue;
    if (relationship.kind === 'reads-data' || relationship.kind === 'writes-data') {
      if (!relationship.detail) continue;
      const touching = unitsOfTable.get(relationship.detail) ?? new Set();
      touching.add(from);
      unitsOfTable.set(relationship.detail, touching);
      continue;
    }
    if (relationship.kind === 'calls-api') {
      for (const handler of servedBy.get(relationship.to) ?? []) add(from, handler, 'calls-route');
      continue;
    }
    const kind = LINK_OF[relationship.kind];
    const to = units.unitOf(relationship.to);
    if (kind !== undefined && to !== undefined) add(from, to, kind);
  }
  for (const [table, touching] of [...unitsOfTable].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
    const list = [...touching].sort();
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) add(list[i]!, list[j]!, 'shares-data', table);
  }
  return found;
}
