import type { Element, ElementId, ElementKind, Relationship, RelationshipId, RelationshipKind } from '../core/model/index.ts';
import type { ReportIndex } from './report-index.ts';

/**
 * The system, containers, modules, files, libraries and external systems open into nested boxes; classes, interfaces
 * and traits open into a UML member list
 */
const CONTAINER_KINDS: ReadonlySet<ElementKind> = new Set(['system', 'container', 'module', 'file', 'library', 'external-system']);
const OUTSIDE_KINDS: ReadonlySet<ElementKind> = new Set(['library', 'external-system', 'external']);
const COMPARTMENT_KINDS: ReadonlySet<ElementKind> = new Set(['class', 'interface', 'trait']);
const MEMBER_KINDS: ReadonlySet<ElementKind> = new Set(['method', 'property']);

export interface VisibleNode {
  element: Element;
  expandable: boolean;
  expanded: boolean;
  children: VisibleNode[];
  /** methods and properties listed inside an expanded class box */
  members: Element[];
  /** drawn only to show where the boxes inside it live (see `VisibilityOptions.only`); never opened or closed by hand */
  framed: boolean;
}

/** One arrow on screen: every relationship between two visible boxes, combined */
export interface VisibleEdge {
  id: string;
  from: ElementId;
  to: ElementId;
  count: number;
  kinds: RelationshipKind[];
  relationshipIds: RelationshipId[];
}

export interface VisibilityOptions {
  /** library and external-system boxes and every arrow into them; hidden arrows stay in the data and in the details panel */
  showExternal: boolean;
  /**
   * Interface boxes and every arrow to or from them (implements, type hints, calls through an interface).
   * Interfaces are contracts many classes point at, so they crowd the map; the details panel still lists them.
   */
  showInterfaces: boolean;
  /** when set, only these elements are drawn, inside frames of their ancestors; the expansion applies to them alone */
  only?: ReadonlySet<ElementId>;
}

export interface VisibleGraph {
  roots: VisibleNode[];
  edges: VisibleEdge[];
  /** the box an element is drawn in: itself if visible, otherwise its closest visible ancestor */
  boxOf(id: ElementId): ElementId | undefined;
}

export function isExpandable(index: ReportIndex, element: Element, options: VisibilityOptions): boolean {
  if (CONTAINER_KINDS.has(element.kind)) return nestedChildren(index, element, options).length > 0;
  if (COMPARTMENT_KINDS.has(element.kind)) return index.children(element.id).length > 0;
  return false;
}

/**
 * Projects the model onto what the current expansion shows. Relationships are drawn between the boxes
 * their endpoints sit in; relationships inside one box, or between a box and its own contents, are not drawn.
 */
export function buildVisibleGraph(index: ReportIndex, expanded: ReadonlySet<ElementId>, options: VisibilityOptions): VisibleGraph {
  const visibleIds = new Set<ElementId>();
  const drawn = options.only && withAncestors(index, options.only);
  const isDrawn = (element: Element) => !drawn || drawn.has(element.id);
  const toNode = (element: Element): VisibleNode => {
    visibleIds.add(element.id);
    const framed = options.only !== undefined && !options.only.has(element.id);
    const expandable = !framed && (options.only ? COMPARTMENT_KINDS.has(element.kind) : true) && isExpandable(index, element, options);
    const isOpen = framed || (expandable && expanded.has(element.id));
    return {
      element,
      expandable,
      expanded: isOpen,
      children: isOpen && CONTAINER_KINDS.has(element.kind) ? nestedChildren(index, element, options).filter(isDrawn).map(toNode) : [],
      members: isOpen && !framed && COMPARTMENT_KINDS.has(element.kind) ? umlMemberOrder(index.children(element.id)) : [],
      framed,
    };
  };
  const roots = index.roots.filter((root) => (options.showExternal || !isExternal(index, root.id)) && isDrawn(root)).map(toNode);
  const boxOf = (id: ElementId) => index.ancestorsOrSelf(id).find((candidate) => visibleIds.has(candidate));
  const isArrowShown = (relationship: Relationship) => options.showInterfaces
    || (!isInInterface(index, relationship.from) && !isInInterface(index, relationship.to));
  return { roots, edges: combineEdges(index, boxOf, isArrowShown), boxOf };
}

function withAncestors(index: ReportIndex, ids: ReadonlySet<ElementId>): Set<ElementId> {
  return new Set([...ids].flatMap((id) => index.ancestorsOrSelf(id)));
}

/** True for library and external-system boxes and everything drawn inside them */
export function isExternal(index: ReportIndex, id: ElementId): boolean {
  return index.ancestorsOrSelf(id).some((ancestor) => OUTSIDE_KINDS.has(index.element(ancestor)!.kind));
}

/** True for an interface and for its methods and constants */
export function isInInterface(index: ReportIndex, id: ElementId): boolean {
  return index.ancestorsOrSelf(id).some((ancestor) => index.element(ancestor)?.kind === 'interface');
}

/** UML lists attributes before operations; each group keeps the model's ID order */
function umlMemberOrder(members: readonly Element[]): Element[] {
  return [...members.filter((m) => m.kind === 'property'), ...members.filter((m) => m.kind !== 'property')];
}

function nestedChildren(index: ReportIndex, element: Element, options: VisibilityOptions): Element[] {
  return index.children(element.id).filter((child) => !MEMBER_KINDS.has(child.kind)
    && (options.showInterfaces || child.kind !== 'interface')
    && (options.showExternal || !OUTSIDE_KINDS.has(child.kind)));
}

function combineEdges(index: ReportIndex, boxOf: (id: ElementId) => ElementId | undefined, drawn: (relationship: Relationship) => boolean): VisibleEdge[] {
  const edgesByKey = new Map<string, VisibleEdge>();
  for (const relationship of index.data.relationships) {
    if (!drawn(relationship)) continue;
    const from = boxOf(relationship.from);
    const to = boxOf(relationship.to);
    if (!from || !to || isSameOrNested(index, from, to)) continue;
    const id = `${from}->${to}`;
    const edge = edgesByKey.get(id) ?? { id, from, to, count: 0, kinds: [], relationshipIds: [] };
    edge.count++;
    edge.relationshipIds.push(relationship.id);
    if (!edge.kinds.includes(relationship.kind)) edge.kinds.push(relationship.kind);
    edgesByKey.set(id, edge);
  }
  return [...edgesByKey.values()];
}

function isSameOrNested(index: ReportIndex, a: ElementId, b: ElementId): boolean {
  return index.ancestorsOrSelf(a).includes(b) || index.ancestorsOrSelf(b).includes(a);
}
