import type { ElementId } from '../core/model/index.ts';
import type { ReportIndex } from './report-index.ts';
import type { Selection } from './view-state.ts';
import type { VisibleGraph, VisibleNode } from './visible-graph.ts';

/**
 * What stays at full strength while something is selected; everything else fades so its connections stand out.
 * Boxes keep their places, so the picture of the codebase does not shift under the reader.
 */
export interface Neighborhood { nodes: ReadonlySet<ElementId>; edges: ReadonlySet<string>; }

/**
 * A selected box: itself and what is inside it, every arrow in or out of it, and the boxes at the other end.
 * A selected arrow: the arrow and its two ends. Boxes around a kept box are kept too, so it is not drawn faded.
 */
export function neighborhoodOf(selection: Selection, graph: VisibleGraph, index: ReportIndex): Neighborhood | undefined {
  if (!selection) return undefined;
  const nodes = new Set<ElementId>();
  const keepWithAncestors = (id: ElementId) => { for (const ancestor of index.ancestorsOrSelf(id)) nodes.add(ancestor); };
  if (selection.kind === 'edge') {
    keepWithAncestors(selection.edge.from);
    keepWithAncestors(selection.edge.to);
    return { nodes, edges: new Set([selection.edge.id]) };
  }
  const box = graph.boxOf(selection.id);
  if (!box) return undefined;
  const isInside = (id: ElementId) => index.ancestorsOrSelf(id).includes(box);
  const edges = graph.edges.filter((edge) => isInside(edge.from) || isInside(edge.to));
  keepWithAncestors(box);
  for (const id of visibleIds(graph.roots)) if (isInside(id)) nodes.add(id);
  for (const edge of edges) { keepWithAncestors(edge.from); keepWithAncestors(edge.to); }
  return { nodes, edges: new Set(edges.map((edge) => edge.id)) };
}

function visibleIds(nodes: readonly VisibleNode[]): ElementId[] {
  return nodes.flatMap((node) => [node.element.id, ...visibleIds(node.children)]);
}
