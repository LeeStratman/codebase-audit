import type { ReportData } from '../adapters/renderer/types.ts';
import { compareStrings } from '../core/model/ids.ts';
import type { Element, ElementId, ElementKind, Relationship, RelationshipId } from '../core/model/index.ts';

const NONE: readonly never[] = [];

/** C4 reading order for the top-level boxes: the system, the people who use it, then the systems around it */
const ROOT_ORDER: readonly ElementKind[] = ['system', 'person', 'external-system'];

/** Read-only lookups over the embedded report data */
export interface ReportIndex {
  readonly data: ReportData;
  /** elements with no parent: the system, then people, then external systems (each by ID) */
  readonly roots: readonly Element[];
  element(id: ElementId): Element | undefined;
  children(id: ElementId): readonly Element[];
  /** the element itself first, then each parent up to its root */
  ancestorsOrSelf(id: ElementId): readonly ElementId[];
  relationship(id: RelationshipId): Relationship | undefined;
  outgoing(id: ElementId): readonly Relationship[];
  incoming(id: ElementId): readonly Relationship[];
}

export function createReportIndex(data: ReportData): ReportIndex {
  const elementsById = new Map(data.elements.map((element) => [element.id, element]));
  const relationshipsById = new Map(data.relationships.map((relationship) => [relationship.id, relationship]));
  const childrenByParent = groupBy(data.elements, (element) => element.parentId);
  const outgoingByElement = groupBy(data.relationships, (relationship) => relationship.from);
  const incomingByElement = groupBy(data.relationships, (relationship) => relationship.to);
  const roots = data.elements.filter((element) => element.parentId === undefined);

  return {
    data,
    roots: ROOT_ORDER.flatMap((kind) => roots.filter((root) => root.kind === kind)),
    element: (id) => elementsById.get(id),
    children: (id) => childrenByParent.get(id) ?? NONE,
    ancestorsOrSelf: (id) => {
      const chain: ElementId[] = [];
      for (let current = elementsById.get(id); current; current = current.parentId === undefined ? undefined : elementsById.get(current.parentId)) {
        chain.push(current.id);
      }
      return chain;
    },
    relationship: (id) => relationshipsById.get(id),
    outgoing: (id) => outgoingByElement.get(id) ?? NONE,
    incoming: (id) => incomingByElement.get(id) ?? NONE,
  };
}

/** Each outside-the-repo element that the element, or anything inside it, depends on — once, by name */
export function externalsUsedBy(index: ReportIndex, id: ElementId): Element[] {
  const used = new Map<ElementId, Element>();
  for (const relationship of index.data.relationships) {
    const target = index.element(relationship.to);
    if (target?.kind !== 'external' || used.has(target.id)) continue;
    if (index.ancestorsOrSelf(relationship.from).includes(id)) used.set(target.id, target);
  }
  return [...used.values()].sort((a, b) => compareStrings(a.qualifiedName, b.qualifiedName));
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => ElementId | undefined): Map<ElementId, T[]> {
  const groups = new Map<ElementId, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return groups;
}
