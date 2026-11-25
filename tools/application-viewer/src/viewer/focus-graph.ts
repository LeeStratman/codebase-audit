import type { ElementId } from '../core/model/index.ts';
import { connectionsOf } from './connections.ts';
import type { ReportIndex } from './report-index.ts';
import { buildVisibleGraph } from './visible-graph.ts';
import type { VisibilityOptions, VisibleGraph, VisibleNode } from './visible-graph.ts';

/**
 * The focused box and its direct neighbours at its own depth, each inside frames of what contains it. Only arrows
 * to or from the focused box are drawn; neighbours hidden by the visibility options stay out of the picture.
 * Nothing opens or closes here: going inside a box is a step.
 */
export function focusGraph(index: ReportIndex, focused: ElementId, visibility: VisibilityOptions): VisibleGraph {
  const { uses, usedBy } = connectionsOf(index, focused, visibility);
  const neighbours = [...uses, ...usedBy].filter((connection) => !connection.hidden).map((connection) => connection.peer.id);
  const graph = buildVisibleGraph(index, new Set(), { ...visibility, only: new Set([focused, ...neighbours]) });
  return { ...graph, roots: graph.roots.map(fixed), edges: graph.edges.filter((edge) => edge.from === focused || edge.to === focused) };
}

function fixed(node: VisibleNode): VisibleNode {
  return { ...node, expandable: false, children: node.children.map(fixed) };
}
