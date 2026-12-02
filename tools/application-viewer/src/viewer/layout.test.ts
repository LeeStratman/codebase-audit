import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Element, ElementId } from '../core/model/index.ts';
import { createLayoutEngine, spacerEdges, straightArrows } from './layout.ts';
import type { DiagramLayout, PositionedNode } from './layout.ts';
import type { VisibleEdge, VisibleNode } from './visible-graph.ts';

function placed(id: string, x: number, y: number, width: number, height: number, children: PositionedNode[] = []): PositionedNode {
  const element: Element = { id: id as ElementId, kind: 'module', name: id, qualifiedName: id, metrics: { lines: 1, fanIn: 0, fanOut: 0 } };
  return { node: { element, expandable: false, expanded: false, children: [], members: [], framed: false }, x, y, width, height, children };
}

const ARROW: VisibleEdge = { id: 'a->b', from: 'a' as ElementId, to: 'b' as ElementId, count: 3, kinds: ['calls'], relationshipIds: [] };

function layoutOf(nodes: PositionedNode[]): DiagramLayout {
  return { nodes, edges: [], width: 1000, height: 1000 };
}

describe('straightArrows', () => {
  it('runs from the border of one box to the border of the other, along the line between their centres', () => {
    const layout = layoutOf([placed('a', 0, 0, 100, 40), placed('b', 300, 0, 100, 40)]);

    assert.deepEqual(straightArrows([ARROW], layout)[0]!.points, [{ x: 100, y: 20 }, { x: 300, y: 20 }]);
  });

  it('leaves through the top or bottom when the other box is mostly above or below', () => {
    const layout = layoutOf([placed('a', 0, 0, 100, 40), placed('b', 0, 200, 100, 40)]);

    assert.deepEqual(straightArrows([ARROW], layout)[0]!.points, [{ x: 50, y: 40 }, { x: 50, y: 200 }]);
  });

  it('finds boxes nested inside other boxes', () => {
    const layout = layoutOf([placed('m', 0, 0, 500, 100, [placed('a', 10, 30, 100, 40), placed('b', 300, 30, 100, 40)])]);

    assert.equal(straightArrows([ARROW], layout).length, 1);
  });

  it('skips an arrow whose end is not laid out', () => {
    assert.deepEqual(straightArrows([ARROW], layoutOf([placed('a', 0, 0, 100, 40)])), []);
  });

  it('captions the arrow as a laid-out arrow would be, placed at its middle', () => {
    const layout = layoutOf([placed('a', 0, 0, 100, 40), placed('b', 300, 0, 100, 40)]);

    assert.deepEqual(Object.keys(straightArrows([ARROW], layout)[0]!.caption), ['text']);
  });
});

function box(id: string, children: VisibleNode[] = []): VisibleNode {
  const element: Element = { id: id as ElementId, kind: children.length > 0 ? 'module' : 'file', name: id, qualifiedName: id, metrics: { lines: 1, fanIn: 0, fanOut: 0 } };
  return { element, expandable: children.length > 0, expanded: children.length > 0, children, members: [], framed: false };
}

function arrow(from: string, to: string): VisibleEdge {
  return { id: `${from}->${to}`, from: from as ElementId, to: to as ElementId, count: 1, kinds: ['calls'], relationshipIds: [] };
}

/** Boxes the size of a typical file box: a grid of n of them is about square at 3 columns per 9 */
const FILE_SIZE = () => ({ width: 140, height: 40 });

function files(count: number, prefix = 'f'): VisibleNode[] {
  return Array.from({ length: count }, (_, i) => box(`${prefix}${String(i).padStart(2, '0')}`));
}

describe('spacerEdges', () => {
  it('adds nothing when the boxes already fit in one row', () => {
    assert.deepEqual(spacerEdges(files(2), [], 1.6, FILE_SIZE), []);
  });

  it('stacks many unconnected boxes into rows, each box pointing at the one a row below it', () => {
    const spacers = spacerEdges(files(30), [], 1.6, FILE_SIZE);
    const columns = 30 - spacers.length;

    assert.ok(columns > 1 && columns < 30);
    assert.deepEqual([spacers[0]!.from, spacers[0]!.to], ['f00', `f${String(columns).padStart(2, '0')}`]);
  });

  it('makes rows narrower for a taller diagram area', () => {
    assert.ok(spacerEdges(files(30), [], 0.5, FILE_SIZE).length > spacerEdges(files(30), [], 2, FILE_SIZE).length);
  });

  it('keeps boxes linked by arrows next to each other in the order', () => {
    const spacers = spacerEdges(files(12), [arrow('f00', 'f11'), arrow('f11', 'f05')], 0.1, FILE_SIZE);

    assert.deepEqual(spacers.slice(0, 2).map((spacer) => [spacer.from, spacer.to]), [['f00', 'f05'], ['f05', 'f11']]);
  });

  it('links boxes through the arrows between what is inside them', () => {
    const roots = [box('a', [box('a1')]), box('b'), box('c', [box('c1')]), box('d')];
    const spacers = spacerEdges(roots, [arrow('a1', 'c1')], 0.1, FILE_SIZE);

    assert.deepEqual([spacers[0]!.from, spacers[0]!.to], ['a', 'c']);
  });

  it('stacks the boxes inside an open box among themselves', () => {
    const spacers = spacerEdges([box('m', files(30))], [], 1.6, FILE_SIZE);

    assert.ok(spacers.length > 0 && spacers.every((spacer) => spacer.from.startsWith('f') && spacer.to.startsWith('f')));
  });
});

describe('LayoutEngine.layout', () => {
  it('lays a module of many unconnected files out near the requested shape, not as one long row', async () => {
    const layout = await createLayoutEngine().layout({ roots: [box('m', files(40))], edges: [], boxOf: (id) => id }, () => 0, 1.6);

    assert.ok(layout.width / layout.height < 3, `aspect ratio ${layout.width / layout.height}`);
  });

  it('never draws a spacer', async () => {
    const graph = { roots: files(20), edges: [arrow('f00', 'f01')], boxOf: (id: ElementId) => id };
    const layout = await createLayoutEngine().layout(graph, () => 0, 1.6);

    assert.deepEqual(layout.edges.map((edge) => edge.edge.id), ['f00->f01']);
  });
});
