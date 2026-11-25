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

/** ELK's layered algorithm: top-down UML-style layers, right-angled arrows, boxes nested inside their parents */
const ROOT_OPTIONS = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.edgeCoords': 'ROOT',
  'elk.layered.spacing.nodeNodeBetweenLayers': '48',
  'elk.spacing.nodeNode': '28',
  'elk.spacing.edgeNode': '16',
  'elk.edgeLabels.placement': 'CENTER',
  'elk.padding': '[top=24,left=24,bottom=24,right=24]',
};

export interface LayoutEngine {
  layout(graph: VisibleGraph, badgeCountOf: (id: ElementId) => number): Promise<DiagramLayout>;
}

export function createLayoutEngine(): LayoutEngine {
  const elk = new ELK();
  return {
    async layout(graph, badgeCountOf) {
      const nodesById = new Map<string, VisibleNode>();
      const root: ElkNode = {
        id: '__root__',
        layoutOptions: ROOT_OPTIONS,
        children: graph.roots.map((node) => toElkNode(node, badgeCountOf, nodesById)),
        edges: graph.edges.map(toElkEdge),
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
