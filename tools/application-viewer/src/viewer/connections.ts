import { compareStrings } from '../core/model/ids.ts';
import type { Issue } from '../core/detectors/index.ts';
import type { Element, ElementId, ElementKind, Relationship, RelationshipId, RelationshipKind } from '../core/model/index.ts';
import { involvedElementIds } from './issue-focus.ts';
import type { ReportIndex } from './report-index.ts';
import { isExternal, isInInterface } from './visible-graph.ts';
import type { VisibilityOptions } from './visible-graph.ts';

export type Direction = 'uses' | 'used-by';
export type ConnectionSort = 'count' | 'issues' | 'size' | 'name';

/** Everything between a box and one neighbour in one direction */
export interface Connection {
  peer: Element;
  direction: Direction;
  /** sorted */
  kinds: RelationshipKind[];
  count: number;
  relationshipIds: RelationshipId[];
  /** issues involving the neighbour or anything in it, not only these relationships */
  issues: readonly Issue[];
  /** every arrow to the neighbour is hidden by Show outside code or Show interfaces (a file reached only through an interface, say) */
  hidden: boolean;
}

export interface Connections { uses: Connection[]; usedBy: Connection[]; }

const CONTEXT_PEERS: ReadonlySet<ElementKind> = new Set(['system', 'person', 'external-system']);
const CONTAINER_PEERS: ReadonlySet<ElementKind> = new Set(['container', 'person', 'external-system']);
const MODULE_PEERS: ReadonlySet<ElementKind> = new Set(['module', 'library', 'external-system']);
const FILE_PEERS: ReadonlySet<ElementKind> = new Set(['file', 'library', 'external-system']);
/** A method or property rolls up to its class; outside code to its library */
const SYMBOL_PEERS: ReadonlySet<ElementKind> = new Set(['class', 'interface', 'trait', 'function', 'endpoint', 'event', 'library', 'external-system']);

/** The kinds a box's neighbours are shown as: boxes at its own depth, and outside code at the nearest depth it has */
export function peerKindsOf(element: Element): ReadonlySet<ElementKind> {
  switch (element.kind) {
    case 'system': case 'person': case 'external-system': return CONTEXT_PEERS;
    case 'container': return CONTAINER_PEERS;
    case 'module': case 'library': return MODULE_PEERS;
    case 'file': return FILE_PEERS;
    default: return SYMBOL_PEERS;
  }
}

/**
 * Every relationship with exactly one end inside the box, grouped by the element at the other end's nearest
 * enclosing peer (or that element itself when nothing around it is at the box's depth). In peer ID order;
 * neighbours whose arrows the visibility options hide are flagged, never dropped.
 */
export function connectionsOf(index: ReportIndex, id: ElementId, visibility: VisibilityOptions): Connections {
  const box = index.element(id);
  if (!box) return { uses: [], usedBy: [] };
  const peerKinds = peerKindsOf(box);
  const isInside = (other: ElementId) => index.ancestorsOrSelf(other).includes(id);
  const aroundBox = new Set(index.ancestorsOrSelf(id));
  const issues = issuesByElement(index);
  const groups = new Map<string, Connection>();
  for (const relationship of index.data.relationships) {
    const fromInside = isInside(relationship.from);
    if (fromInside === isInside(relationship.to)) continue;
    const peer = peerOf(index, fromInside ? relationship.to : relationship.from, peerKinds);
    if (!peer || aroundBox.has(peer.id)) continue;
    const direction: Direction = fromInside ? 'uses' : 'used-by';
    const key = `${direction} ${peer.id}`;
    let connection = groups.get(key);
    if (!connection) {
      connection = { peer, direction, kinds: [], count: 0, relationshipIds: [], issues: issues.get(peer.id) ?? [], hidden: true };
      groups.set(key, connection);
    }
    connection.hidden &&= isArrowHidden(index, relationship, visibility);
    if (!connection.kinds.includes(relationship.kind)) connection.kinds.push(relationship.kind);
    connection.count++;
    connection.relationshipIds.push(relationship.id);
  }
  const all = [...groups.values()].sort((a, b) => compareStrings(a.peer.id, b.peer.id));
  for (const connection of all) connection.kinds.sort(compareStrings);
  return { uses: all.filter((connection) => connection.direction === 'uses'), usedBy: all.filter((connection) => connection.direction === 'used-by') };
}

/** Stable: count, issues and size largest first, name A–Z; ties by peer ID */
export function sortConnections(list: readonly Connection[], by: ConnectionSort): Connection[] {
  const primary: Record<ConnectionSort, (a: Connection, b: Connection) => number> = {
    count: (a, b) => b.count - a.count,
    issues: (a, b) => b.issues.length - a.issues.length,
    size: (a, b) => b.peer.metrics.lines - a.peer.metrics.lines,
    name: (a, b) => compareStrings(a.peer.name, b.peer.name),
  };
  return [...list].sort((a, b) => primary[by](a, b) || compareStrings(a.peer.id, b.peer.id));
}

function peerOf(index: ReportIndex, id: ElementId, peerKinds: ReadonlySet<ElementKind>): Element | undefined {
  const peerId = index.ancestorsOrSelf(id).find((ancestor) => peerKinds.has(index.element(ancestor)!.kind)) ?? id;
  return index.element(peerId);
}

function isArrowHidden(index: ReportIndex, relationship: Relationship, visibility: VisibilityOptions): boolean {
  const ends = [relationship.from, relationship.to];
  return (!visibility.showExternal && ends.some((id) => isExternal(index, id))) || (!visibility.showInterfaces && ends.some((id) => isInInterface(index, id)));
}

/** Per element: the issues involving it or anything inside it (each issue once per element, in report order) */
function issuesByElement(index: ReportIndex): Map<ElementId, Issue[]> {
  const found = new Map<ElementId, Issue[]>();
  for (const issue of index.data.issues) {
    const involved = new Set(involvedElementIds(issue, index).flatMap((id) => index.ancestorsOrSelf(id)));
    for (const id of involved) found.set(id, [...(found.get(id) ?? []), issue]);
  }
  return found;
}
