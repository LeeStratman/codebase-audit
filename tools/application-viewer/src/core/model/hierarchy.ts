import type { ElementId, ElementKind } from './types.ts';

interface HierarchyNode { id: ElementId; kind: ElementKind; parentId?: ElementId; }

export interface Hierarchy {
  /** The element itself first, then each parent up to the top (the system, a person or an external system) */
  ancestorsOrSelf(id: ElementId): readonly ElementId[];
  /** The element itself or its closest ancestor whose kind is one of `kinds` */
  enclosingOfKind(id: ElementId, kinds: ReadonlySet<ElementKind>): ElementId | undefined;
}

export function createHierarchy(nodes: readonly HierarchyNode[]): Hierarchy {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const chains = new Map<ElementId, readonly ElementId[]>();

  function ancestorsOrSelf(id: ElementId): readonly ElementId[] {
    const cached = chains.get(id);
    if (cached) return cached;
    const parentId = nodesById.get(id)?.parentId;
    const chain = parentId === undefined ? [id] : [id, ...ancestorsOrSelf(parentId)];
    chains.set(id, chain);
    return chain;
  }

  function enclosingOfKind(id: ElementId, kinds: ReadonlySet<ElementKind>): ElementId | undefined {
    return ancestorsOrSelf(id).find((ancestorId) => kinds.has(nodesById.get(ancestorId)!.kind));
  }

  return { ancestorsOrSelf, enclosingOfKind };
}
