import { compareStrings } from '../core/model/ids.ts';
import type { ElementId, RelationshipId } from '../core/model/index.ts';
import type { ReportIndex } from './report-index.ts';
import type { Selection } from './view-state.ts';
import type { VisibleEdge, VisibleGraph, VisibleNode } from './visible-graph.ts';

/** How many arrows each closed box may keep before the rest are hidden; also the density that turns the budget on */
export const ARROWS_PER_BOX = 2;

/** The arrows a view lays out and the ones it leaves out; both keep the graph's order */
export interface ArrowBudget { drawn: VisibleEdge[]; hidden: VisibleEdge[]; }

/**
 * Arrows outside `inScope` (at the code level, those that don't touch the open module) are hidden first. Of the rest,
 * a dense view keeps every arrow that is part of an issue, plus each box's strongest arrows (by how many
 * relationships they combine); an arrow survives if it is among the strongest of either end, so every connected box
 * keeps one. Views with no more than ARROWS_PER_BOX arrows per closed box keep every arrow in scope. Issue arrows
 * are never hidden.
 */
export function arrowBudget(graph: VisibleGraph, issueRelationshipIds: ReadonlySet<RelationshipId>, inScope: (edge: VisibleEdge) => boolean = () => true): ArrowBudget {
  const isIssue = (edge: VisibleEdge) => edge.relationshipIds.some((id) => issueRelationshipIds.has(id));
  const scoped = graph.edges.filter((edge) => inScope(edge) || isIssue(edge));
  const kept = new Set(scoped.length <= ARROWS_PER_BOX * closedBoxCount(graph.roots) ? scoped.map((edge) => edge.id) : strongest(scoped, isIssue));
  return {
    drawn: graph.edges.filter((edge) => kept.has(edge.id)),
    hidden: graph.edges.filter((edge) => !kept.has(edge.id)),
  };
}

/** What one view lays out, and what it leaves out — counted whether or not Show all lays it out anyway */
export interface ViewProjection { laidOut: VisibleGraph; budget: ArrowBudget; leftOut: number; }

/**
 * From every arrow and box to what gets laid out. With a module open (`isInOpenModule`), arrows that don't touch it
 * are out of scope and boxes with no drawn arrow are left out; the budget thins the rest. `showAll` lays everything
 * out but keeps the counts, so the view can still say what Show all added.
 */
export function projectView(graph: VisibleGraph, issueRelationshipIds: ReadonlySet<RelationshipId>, isInOpenModule: ((id: ElementId) => boolean) | undefined, showAll: boolean): ViewProjection {
  const inScope = isInOpenModule && ((edge: VisibleEdge) => isInOpenModule(edge.from) || isInOpenModule(edge.to));
  const budget = arrowBudget(graph, issueRelationshipIds, inScope);
  const kept = isInOpenModule ? connectedRoots(graph.roots, budget.drawn, isInOpenModule) : { roots: graph.roots, leftOut: 0 };
  return { budget, leftOut: kept.leftOut, laidOut: showAll ? graph : { ...graph, roots: kept.roots, edges: budget.drawn } };
}

/** Hidden arrows of the selected box itself, or of the box a selected member is drawn in; none for an arrow selection */
export function revealedArrows(hidden: readonly VisibleEdge[], selection: Selection, index: ReportIndex): VisibleEdge[] {
  if (selection?.kind !== 'element') return [];
  const isSelectedBox = (end: ElementId) => index.ancestorsOrSelf(selection.id).includes(end);
  return hidden.filter((edge) => isSelectedBox(edge.from) || isSelectedBox(edge.to));
}

/**
 * The boxes worth laying out once the budget has chosen its arrows: everything for which `keepsAll` holds (the open
 * module's contents), every box a drawn arrow touches, and the open boxes around them. Closed boxes with no drawn
 * arrow are left out and counted, so a code-level view isn't widened by a row of unrelated modules.
 */
export function connectedRoots(roots: readonly VisibleNode[], drawn: readonly VisibleEdge[], keepsAll: (id: ElementId) => boolean): { roots: VisibleNode[]; leftOut: number } {
  const ends = new Set(drawn.flatMap((edge) => [edge.from, edge.to]));
  let leftOut = 0;
  const prune = (nodes: readonly VisibleNode[]): VisibleNode[] => nodes.flatMap((node) => {
    if (keepsAll(node.element.id) || ends.has(node.element.id)) return [node];
    if (!node.expanded || node.children.length === 0) {
      leftOut++;
      return [];
    }
    const children = prune(node.children);
    return children.length > 0 ? [{ ...node, children }] : [];
  });
  return { roots: prune(roots), leftOut };
}

function strongest(edges: readonly VisibleEdge[], isIssue: (edge: VisibleEdge) => boolean): Set<string> {
  const kept = new Set(edges.filter(isIssue).map((edge) => edge.id));
  for (const touching of edgesByBox(edges).values()) {
    for (const edge of [...touching].sort(strongestFirst).slice(0, ARROWS_PER_BOX)) kept.add(edge.id);
  }
  return kept;
}

function closedBoxCount(nodes: readonly VisibleNode[]): number {
  return nodes.reduce((count, node) => count + (node.expanded ? closedBoxCount(node.children) : 1), 0);
}

function edgesByBox(edges: readonly VisibleEdge[]): Map<ElementId, VisibleEdge[]> {
  const byBox = new Map<ElementId, VisibleEdge[]>();
  for (const edge of edges) {
    for (const box of [edge.from, edge.to]) byBox.set(box, [...byBox.get(box) ?? [], edge]);
  }
  return byBox;
}

function strongestFirst(a: VisibleEdge, b: VisibleEdge): number {
  return b.count - a.count || compareStrings(a.id, b.id);
}
