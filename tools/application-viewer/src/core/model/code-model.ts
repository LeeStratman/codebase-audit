import type { Hierarchy } from './hierarchy.ts';
import { ROLLUP_LEVELS } from './rollups.ts';
import { ModelIntegrityError } from './types.ts';
import type { CodeModel, DependencyRollup, Element, ElementId, ElementKind, Relationship } from './types.ts';

export interface CodeModelParts {
  elements: readonly Element[];
  relationships: readonly Relationship[];
  moduleRollups: readonly DependencyRollup[];
  fileRollups: readonly DependencyRollup[];
  containerRollups: readonly DependencyRollup[];
  contextRollups: readonly DependencyRollup[];
  hierarchy: Hierarchy;
}

const CONTAINER = new Set<ElementKind>(['container']);

const NONE: readonly never[] = Object.freeze([]);

/** Expects elements and relationships already sorted by ID; per-element lists inherit that order */
export function createCodeModel(parts: CodeModelParts): CodeModel {
  const elementsById = new Map(parts.elements.map((element) => [element.id, element]));
  const childrenByParent = groupBy(parts.elements, (element) => element.parentId);
  const outgoingByElement = groupBy(parts.relationships, (relationship) => relationship.from);
  const incomingByElement = groupBy(parts.relationships, (relationship) => relationship.to);

  return Object.freeze({
    elements: Object.freeze(parts.elements),
    relationships: Object.freeze(parts.relationships),
    moduleRollups: Object.freeze(parts.moduleRollups),
    fileRollups: Object.freeze(parts.fileRollups),
    containerRollups: Object.freeze(parts.containerRollups),
    contextRollups: Object.freeze(parts.contextRollups),
    get: (id: ElementId) => elementsById.get(id),
    children: (id: ElementId) => childrenByParent.get(id) ?? NONE,
    outgoing: (id: ElementId) => outgoingByElement.get(id) ?? NONE,
    incoming: (id: ElementId) => incomingByElement.get(id) ?? NONE,
    moduleOf: (id: ElementId) => enclosing(id, ROLLUP_LEVELS.module, 'module', elementsById, parts.hierarchy),
    containerOf: (id: ElementId) => enclosing(id, CONTAINER, 'container', elementsById, parts.hierarchy),
  });
}

function enclosing(
  id: ElementId, kinds: ReadonlySet<ElementKind>, label: string,
  elementsById: ReadonlyMap<ElementId, Element>, hierarchy: Hierarchy,
): ElementId {
  if (!elementsById.has(id)) throw new ModelIntegrityError(`Unknown element "${id}"`);
  const enclosingId = hierarchy.enclosingOfKind(id, kinds);
  if (enclosingId === undefined) throw new ModelIntegrityError(`Element "${id}" is not inside any ${label}`);
  return enclosingId;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => ElementId | undefined): ReadonlyMap<ElementId, readonly T[]> {
  const groups = new Map<ElementId, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    let group = groups.get(key);
    if (!group) groups.set(key, group = []);
    group.push(item);
  }
  for (const group of groups.values()) Object.freeze(group);
  return groups;
}
