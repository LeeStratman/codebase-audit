import { isDependency } from './dependency-kinds.ts';
import type { Hierarchy } from './hierarchy.ts';
import type { ElementId, ElementKind, Relationship } from './types.ts';

export interface FanCounts { fanIn: number; fanOut: number; }

const TYPE_KINDS: ReadonlySet<ElementKind> = new Set(['class', 'interface', 'trait']);

/**
 * Fan-out of an element = distinct in-repo elements its subtree depends on, outside that subtree, with a member
 * counted as its class (or interface, trait): calling five methods of one class is one dependency, and calling a
 * method of one's own class is none.
 * Fan-in is the mirror, but per element, so a method called from anywhere is never mistaken for unused.
 * So a class's fan-out includes its methods' calls, but not calls between its own methods.
 * External counterparts are left out: hotspot warnings should point at coupling the developer can change.
 * Relationships that are not dependencies (an event reaching its listeners) are left out too.
 */
export function computeFanCounts(
  relationships: readonly Relationship[],
  hierarchy: Hierarchy,
  isExternal: (id: ElementId) => boolean,
): ReadonlyMap<ElementId, FanCounts> {
  const outgoing = new Map<ElementId, Set<ElementId>>();
  const incoming = new Map<ElementId, Set<ElementId>>();

  for (const { from, to, kind } of relationships) {
    if (!isDependency(kind)) continue;
    const fromChain = hierarchy.ancestorsOrSelf(from);
    const toChain = hierarchy.ancestorsOrSelf(to);
    const counterpart = hierarchy.enclosingOfKind(to, TYPE_KINDS) ?? to;
    if (!isExternal(to) && !fromChain.includes(counterpart)) addAcrossBoundary(outgoing, fromChain, new Set(toChain), counterpart);
    if (!isExternal(from)) addAcrossBoundary(incoming, toChain, new Set(fromChain), from);
  }

  const ids = new Set([...outgoing.keys(), ...incoming.keys()]);
  return new Map([...ids].map((id) => [id, {
    fanIn: incoming.get(id)?.size ?? 0,
    fanOut: outgoing.get(id)?.size ?? 0,
  }]));
}

function addAcrossBoundary(
  counts: Map<ElementId, Set<ElementId>>,
  ownerChain: readonly ElementId[],
  otherChain: ReadonlySet<ElementId>,
  counterpart: ElementId,
): void {
  for (const owner of ownerChain) {
    if (otherChain.has(owner)) continue;
    let counterparts = counts.get(owner);
    if (!counterparts) counts.set(owner, counterparts = new Set());
    counterparts.add(counterpart);
  }
}
