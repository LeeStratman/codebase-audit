import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api';
import type { ElementId } from '../core/model/index.ts';
import { captionSize, edgeCaption } from './edge-caption.ts';
import { GEOMETRY, headerHeight, headerWidth, leafSize } from './node-geometry.ts';
import type { VisibleEdge, VisibleGraph, VisibleNode } from './visible-graph.ts';

export interface Point { x: number; y: number; }

/** Absolute diagram coordinates */
export interface PositionedNode { node: VisibleNode; x: number; y: number; width: number; height: number; children: PositionedNode[]; }
/** `caption` holds the top-left corner ELK reserved for the arrow's label, when it placed one */
export interface PositionedEdge { edge: VisibleEdge; points: Point[]; caption: { text: string; x?: number; y?: number }; }
export interface DiagramLayout { nodes: PositionedNode[]; edges: PositionedEdge[]; width: number; height: number; }

const LAYER_SPACING = 48;
const NODE_SPACING = 28;

/** ELK's layered algorithm: top-down UML-style layers, right-angled arrows, boxes nested inside their parents */
const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.edgeCoords': 'ROOT',
  'elk.layered.spacing.nodeNodeBetweenLayers': String(LAYER_SPACING),
  'elk.spacing.nodeNode': String(NODE_SPACING),
  'elk.spacing.edgeNode': '16',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.padding': '[top=24,left=24,bottom=24,right=24]',
};

export interface LayoutEngine {
  /** `aspectRatio`: the diagram area's width ÷ height, which the layout aims to match */
  layout(graph: VisibleGraph, badgeCountOf: (id: ElementId) => number, aspectRatio: number): Promise<DiagramLayout>;
}

/** An invisible arrow that only shapes the layout; never drawn */
export interface SpacerEdge { id: string; from: ElementId; to: ElementId; }

export function createLayoutEngine(): LayoutEngine {
  const elk = new ELK();
  return {
    async layout(graph, badgeCountOf, aspectRatio) {
      const nodesById = new Map<string, VisibleNode>();
      const sizeOf = (node: VisibleNode) => estimatedSize(node, badgeCountOf(node.element.id));
      const spacers = spacerEdges(graph.roots, graph.edges, aspectRatio, sizeOf);
      const root: ElkNode = {
        id: '__root__',
        layoutOptions: ROOT_OPTIONS,
        children: graph.roots.map((node) => toElkNode(node, badgeCountOf, nodesById)),
        edges: [...graph.edges.map(toElkEdge), ...spacers.map(({ id, from, to }) => ({ id, sources: [from], targets: [to] }))],
      };
      const result = await elk.layout(root);
      return {
        nodes: (result.children ?? []).map((child) => positioned(child, { x: 0, y: 0 }, nodesById)),
        edges: positionedEdges(result.edges ?? [], graph.edges),
        width: result.width ?? 0,
        height: result.height ?? 0,
      };
    },
  };
}

/**
 * ELK's layered algorithm puts every box no arrow orders into the same layer, so a module of 40 loosely connected files
 * becomes one row many screens wide; with nested boxes ELK ignores its own aspect-ratio and wrapping options. Spacer
 * arrows instead stack each box's contents into rows about `aspectRatio` wide: in an order that keeps connected boxes
 * next to each other, the box at position i points at the one at i + columns. The arrows ELK routes are unaffected.
 */
export function spacerEdges(roots: readonly VisibleNode[], edges: readonly VisibleEdge[], aspectRatio: number, sizeOf: (node: VisibleNode) => { width: number; height: number }): SpacerEdge[] {
  const parentOf = new Map<ElementId, ElementId | undefined>();
  const record = (nodes: readonly VisibleNode[], parent: ElementId | undefined) => nodes.forEach((node) => { parentOf.set(node.element.id, parent); record(node.children, node.element.id); });
  record(roots, undefined);
  const links = siblingLinks(edges, parentOf);
  const spacers: SpacerEdge[] = [];
  const stack = (siblings: readonly VisibleNode[]) => {
    const columns = columnCount(siblings, aspectRatio, sizeOf);
    const ordered = connectedOrder(siblings.map((node) => node.element.id), links);
    for (let i = 0; i + columns < ordered.length; i++) {
      spacers.push({ id: `__spacer__:${ordered[i]}->${ordered[i + columns]}`, from: ordered[i]!, to: ordered[i + columns]! });
    }
    siblings.forEach((node) => stack(node.children));
  };
  stack(roots);
  return spacers;
}

/** How many boxes fit side by side for a grid of these boxes, with their spacing, to come out about `aspectRatio` wide */
function columnCount(siblings: readonly VisibleNode[], aspectRatio: number, sizeOf: (node: VisibleNode) => { width: number; height: number }): number {
  if (siblings.length === 0) return 1;
  const cellShape = siblings.reduce((sum, node) => {
    const { width, height } = sizeOf(node);
    return sum + (height + LAYER_SPACING) / (width + NODE_SPACING);
  }, 0) / siblings.length;
  return Math.max(1, Math.ceil(Math.sqrt(siblings.length * aspectRatio * cellShape)));
}

/** For each arrow, the two boxes that hold its ends side by side inside the same parent */
function siblingLinks(edges: readonly VisibleEdge[], parentOf: ReadonlyMap<ElementId, ElementId | undefined>): [ElementId, ElementId][] {
  const chainOf = (id: ElementId) => {
    const chain: ElementId[] = [];
    for (let current: ElementId | undefined = id; current !== undefined; current = parentOf.get(current)) chain.unshift(current);
    return chain;
  };
  return edges.flatMap((edge) => {
    const from = chainOf(edge.from);
    const to = chainOf(edge.to);
    let depth = 0;
    while (depth < from.length && depth < to.length && from[depth] === to[depth]) depth++;
    const a = from[depth];
    const b = to[depth];
    return a !== undefined && b !== undefined ? [[a, b] as [ElementId, ElementId]] : [];
  });
}

/** Boxes linked by arrows, directly or through each other, stay together: largest group first, each in its given order */
function connectedOrder(ids: readonly ElementId[], links: readonly [ElementId, ElementId][]): ElementId[] {
  const group = new Map(ids.map((id) => [id, id]));
  const find = (id: ElementId): ElementId => { const up = group.get(id)!; return up === id ? id : find(up); };
  for (const [a, b] of links) if (group.has(a) && group.has(b)) group.set(find(a), find(b));
  const members = new Map<ElementId, ElementId[]>();
  for (const id of ids) {
    const root = find(id);
    if (members.has(root)) members.get(root)!.push(id);
    else members.set(root, [id]);
  }
  // Map keeps insertion order, so groups of equal size stay in the order their first box was given
  return [...members.values()].sort((a, b) => b.length - a.length).flat();
}

/** A closed box's real size; an open box is sized by ELK around its contents, so only its header is known up front */
function estimatedSize(node: VisibleNode, badges: number): { width: number; height: number } {
  return node.children.length === 0 ? leafSize(node, badges) : { width: headerWidth(node, badges), height: headerHeight(node.element) };
}

/**
 * Arrows drawn over a finished layout without moving any box: straight from border to border, aimed at the boxes'
 * centres. Arrows with an end that is not laid out are skipped.
 */
export function straightArrows(edges: readonly VisibleEdge[], layout: DiagramLayout): PositionedEdge[] {
  const boxes = new Map<ElementId, PositionedNode>();
  const collect = (nodes: readonly PositionedNode[]) => nodes.forEach((node) => { boxes.set(node.node.element.id, node); collect(node.children); });
  collect(layout.nodes);
  return edges.flatMap((edge) => {
    const from = boxes.get(edge.from);
    const to = boxes.get(edge.to);
    if (!from || !to) return [];
    return [{ edge, points: [borderToward(from, centreOf(to)), borderToward(to, centreOf(from))], caption: { text: edgeCaption(edge) } }];
  });
}

function centreOf(box: PositionedNode): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Where the line from the box's centre toward `target` leaves the box */
function borderToward(box: PositionedNode, target: Point): Point {
  const centre = centreOf(box);
  const dx = target.x - centre.x;
  const dy = target.y - centre.y;
  if (dx === 0 && dy === 0) return centre;
  const scale = Math.min(dx === 0 ? Infinity : box.width / 2 / Math.abs(dx), dy === 0 ? Infinity : box.height / 2 / Math.abs(dy));
  return { x: centre.x + dx * scale, y: centre.y + dy * scale };
}

function toElkNode(node: VisibleNode, badgeCountOf: (id: ElementId) => number, nodesById: Map<string, VisibleNode>): ElkNode {
  nodesById.set(node.element.id, node);
  const badges = badgeCountOf(node.element.id);
  if (node.children.length === 0) return { id: node.element.id, ...leafSize(node, badges) };
  const inset = GEOMETRY.containerInset;
  return {
    id: node.element.id,
    layoutOptions: {
      'elk.padding': `[top=${headerHeight(node.element) + inset},left=${inset},bottom=${inset},right=${inset}]`,
      'elk.nodeSize.constraints': '[MINIMUM_SIZE]',
      // Written (height, width): with direction DOWN and INCLUDE_CHILDREN, ELK transposes a compound node's minimum size
      'elk.nodeSize.minimum': `(${headerHeight(node.element)}, ${headerWidth(node, badges)})`,
    },
    children: node.children.map((child) => toElkNode(child, badgeCountOf, nodesById)),
  };
}

function toElkEdge(edge: VisibleEdge): ElkExtendedEdge {
  const text = edgeCaption(edge);
  return { id: edge.id, sources: [edge.from], targets: [edge.to], labels: [{ id: `${edge.id}#label`, text, ...captionSize(text) }] };
}

/** ELK places shapes relative to their parent; the diagram draws everything in absolute coordinates */
function positioned(elkNode: ElkNode, offset: Point, nodesById: ReadonlyMap<string, VisibleNode>): PositionedNode {
  const x = offset.x + (elkNode.x ?? 0);
  const y = offset.y + (elkNode.y ?? 0);
  return {
    node: nodesById.get(elkNode.id)!,
    x, y,
    width: elkNode.width ?? 0,
    height: elkNode.height ?? 0,
    children: (elkNode.children ?? []).map((child) => positioned(child, { x, y }, nodesById)),
  };
}

function positionedEdges(elkEdges: readonly ElkExtendedEdge[], edges: readonly VisibleEdge[]): PositionedEdge[] {
  const edgesById = new Map(edges.map((edge) => [edge.id, edge]));
  return elkEdges.flatMap((elkEdge) => {
    const edge = edgesById.get(elkEdge.id);
    const section = elkEdge.sections?.[0];
    if (!edge || !section) return [];
    const label = elkEdge.labels?.[0];
    const caption = { text: edgeCaption(edge), ...(label?.x !== undefined && label.y !== undefined && { x: label.x, y: label.y }) };
    return [{ edge, points: [section.startPoint, ...(section.bendPoints ?? []), section.endPoint], caption }];
  });
}
