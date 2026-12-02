import type { ElementId } from '../core/model/index.ts';
import type { VisibleEdge, VisibleGraph } from './visible-graph.ts';

export type Selection = { kind: 'element'; id: ElementId } | { kind: 'edge'; edge: VisibleEdge } | undefined;

/**
 * How the view should move once a pending layout lands; `zoomTo` shows a box at a readable size (see PanZoom.showRegion),
 * moving there over a moment when `animate` is set
 */
export interface ViewRequest { fit: boolean; centerOn?: ElementId; zoomTo?: ElementId; animate?: boolean; }

/**
 * Arrows are rebuilt whenever boxes open or close, so an arrow selection is re-pointed at the arrow with the
 * same ID — or dropped when that arrow is no longer drawn.
 */
export function reconcileSelection(selection: Selection, graph: VisibleGraph): Selection {
  if (selection?.kind !== 'edge') return selection;
  const current = graph.edges.find((edge) => edge.id === selection.edge.id);
  return current ? { kind: 'edge', edge: current } : undefined;
}

/** A newer layout request replaces an older one still in flight, but must not lose its fit or centering */
export function mergeViewRequests(pending: ViewRequest | undefined, next: ViewRequest): ViewRequest {
  const centerOn = next.centerOn ?? pending?.centerOn;
  const zoomTo = next.zoomTo ?? pending?.zoomTo;
  const animate = next.zoomTo ? next.animate : pending?.animate;
  return { fit: (pending?.fit ?? false) || next.fit, ...(centerOn && { centerOn }), ...(zoomTo && { zoomTo }), ...(animate && { animate }) };
}
