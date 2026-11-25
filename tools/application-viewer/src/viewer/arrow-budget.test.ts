import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moduleElementId } from '../core/model/index.ts';
import type { Element, ElementId, RelationshipId } from '../core/model/index.ts';
import { arrowBudget, connectedRoots, projectView, revealedArrows } from './arrow-budget.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import type { VisibleEdge, VisibleGraph, VisibleNode } from './visible-graph.ts';

function box(id: string): VisibleNode {
  const element: Element = { id: id as ElementId, kind: 'module', name: id, qualifiedName: id, metrics: { lines: 1, fanIn: 0, fanOut: 0 } };
  return { element, expandable: false, expanded: false, children: [], members: [], framed: false };
}

function arrow(from: string, to: string, count: number): VisibleEdge {
  return { id: `${from}->${to}`, from: from as ElementId, to: to as ElementId, count, kinds: ['calls'], relationshipIds: [`${from}->${to}:r` as RelationshipId] };
}

function graphOf(boxes: readonly string[], edges: VisibleEdge[]): VisibleGraph {
  return { roots: boxes.map(box), edges, boxOf: (id) => id };
}

/** 4 closed boxes, 9 arrows: over the limit of 8 */
const DENSE = graphOf(['a', 'b', 'c', 'd'], [
  arrow('a', 'b', 10), arrow('a', 'c', 9), arrow('a', 'd', 1), arrow('b', 'c', 1), arrow('b', 'd', 1),
  arrow('c', 'd', 8), arrow('d', 'a', 1), arrow('c', 'a', 1), arrow('d', 'b', 1),
]);

const ids = (edges: readonly VisibleEdge[]) => edges.map((edge) => edge.id);

describe('arrowBudget', () => {
  it('leaves a view with no more than two arrows per closed box whole', () => {
    const graph = graphOf(['a', 'b', 'c'], [arrow('a', 'b', 1), arrow('b', 'c', 1), arrow('c', 'a', 1)]);

    assert.deepEqual(arrowBudget(graph, new Set()), { drawn: graph.edges, hidden: [] });
  });

  it('keeps each box\'s two strongest arrows in a dense view, ties broken by arrow ID', () => {
    const budget = arrowBudget(DENSE, new Set());

    assert.deepEqual([ids(budget.drawn), ids(budget.hidden)], [
      ['a->b', 'a->c', 'a->d', 'b->c', 'c->d'],
      ['b->d', 'd->a', 'c->a', 'd->b'],
    ]);
  });

  it('always keeps an arrow that is part of an issue', () => {
    const budget = arrowBudget(DENSE, new Set(['d->b:r' as RelationshipId]));

    assert.ok(ids(budget.drawn).includes('d->b'));
  });

  it('hides arrows outside the scope first, keeping issue arrows, then budgets the rest', () => {
    const graph = graphOf(['a', 'b', 'c', 'd'], [arrow('a', 'b', 5), arrow('c', 'd', 9), arrow('d', 'c', 1)]);
    const touchesA = (edge: VisibleEdge) => edge.from === 'a' || edge.to === 'a';

    const budget = arrowBudget(graph, new Set(['d->c:r' as RelationshipId]), touchesA);

    assert.deepEqual([ids(budget.drawn), ids(budget.hidden)], [['a->b', 'd->c'], ['c->d']]);
  });

  it('counts only closed boxes, not the open boxes around them', () => {
    const open = { ...box('m'), expanded: true, children: ['a', 'b', 'c', 'd'].map(box) };

    assert.equal(arrowBudget({ ...DENSE, roots: [open] }, new Set()).hidden.length, 4);
  });
});

describe('revealedArrows', () => {
  const index = shopIndex();
  const hidden = [arrow(SHOP.cartFile.id, SHOP.priceFile.id, 1), arrow(SHOP.plugin.id, SHOP.priceFile.id, 1)];

  it('reveals the hidden arrows of the selected box', () => {
    assert.deepEqual(ids(revealedArrows(hidden, { kind: 'element', id: SHOP.cartFile.id }, index)), [`${SHOP.cartFile.id}->${SHOP.priceFile.id}`]);
  });

  it('reveals the arrows of the box a selected member is drawn in', () => {
    assert.equal(revealedArrows(hidden, { kind: 'element', id: SHOP.cartAdd.id }, index).length, 1);
  });

  it('reveals nothing for an open box whose contents are drawn, since each of them can be selected', () => {
    assert.deepEqual(revealedArrows(hidden, { kind: 'element', id: moduleElementId('php', 'shop') }, index), []);
  });

  it('reveals nothing for an arrow selection or no selection', () => {
    assert.deepEqual([revealedArrows(hidden, { kind: 'edge', edge: hidden[0]! }, index), revealedArrows(hidden, undefined, index)], [[], []]);
  });
});

describe('connectedRoots', () => {
  const open = (id: string, children: VisibleNode[]) => ({ ...box(id), expanded: true, children });
  const names = (nodes: readonly VisibleNode[]): string[] => nodes.flatMap((node) => [node.element.id, ...names(node.children)]);

  it('keeps the open module whole, the boxes drawn arrows touch and the boxes around them, and counts the rest', () => {
    const roots = [open('system', [open('module', [box('f1'), box('f2')]), box('linked'), box('unlinked')]), box('person')];

    const result = connectedRoots(roots, [arrow('f1', 'linked', 1)], (id) => id === 'module');

    assert.deepEqual([names(result.roots), result.leftOut], [['system', 'module', 'f1', 'f2', 'linked'], 2]);
  });

  it('drops an open box once nothing inside it is kept', () => {
    const result = connectedRoots([open('other', [box('x')])], [], () => false);

    assert.deepEqual([result.roots, result.leftOut], [[], 1]);
  });
});

describe('projectView', () => {
  const open = (id: string, children: VisibleNode[]) => ({ ...box(id), expanded: true, children });
  const rootIds = (graph: VisibleGraph) => graph.roots.map((node) => node.element.id);
  /** an open module whose file uses x, and a box with no arrows at all: hidden is empty, one box is left out */
  const GRAPH: VisibleGraph = { roots: [open('module', [box('f1')]), box('x'), box('iso')], edges: [arrow('f1', 'x', 1)], boxOf: (id) => id };
  const isInModule = (id: ElementId) => id === 'module' || id === 'f1';

  it('lays out only the connected boxes and the drawn arrows', () => {
    const view = projectView(GRAPH, new Set(), isInModule, false);

    assert.deepEqual([rootIds(view.laidOut), view.leftOut], [['module', 'x'], 1]);
  });

  it('still reports what Show all brings back, so the reader can turn it off again', () => {
    const view = projectView(GRAPH, new Set(), isInModule, true);

    assert.deepEqual([rootIds(view.laidOut), view.leftOut], [['module', 'x', 'iso'], 1]);
  });

  it('leaves every box in place when no module is open', () => {
    assert.deepEqual(projectView(GRAPH, new Set(), undefined, false).leftOut, 0);
  });
});
