import { ModelIntegrityError } from './types.ts';
import type { ElementId, ElementInput, RelationshipInput } from './types.ts';

export function assertValidStructure(
  elements: ReadonlyMap<ElementId, ElementInput>,
  relationships: readonly RelationshipInput[],
): void {
  for (const element of elements.values()) assertParentChainResolves(element, elements);
  for (const relationship of relationships) assertEndpointsExist(relationship, elements);
}

function assertParentChainResolves(element: ElementInput, elements: ReadonlyMap<ElementId, ElementInput>): void {
  const visited = new Set<ElementId>([element.id]);
  let parentId = element.parentId;
  while (parentId !== undefined) {
    const parent = elements.get(parentId);
    if (!parent) throw new ModelIntegrityError(`Element "${element.id}" has unknown parent "${parentId}"`);
    if (visited.has(parentId)) throw new ModelIntegrityError(`Element "${element.id}" has a cyclic parent chain`);
    visited.add(parentId);
    parentId = parent.parentId;
  }
}

function assertEndpointsExist(relationship: RelationshipInput, elements: ReadonlyMap<ElementId, ElementInput>): void {
  for (const endpoint of [relationship.from, relationship.to]) {
    if (!elements.has(endpoint)) {
      throw new ModelIntegrityError(
        `Relationship "${relationship.kind}" at ${relationship.location.path}:${relationship.location.startLine} references unknown element "${endpoint}"`,
      );
    }
  }
}
