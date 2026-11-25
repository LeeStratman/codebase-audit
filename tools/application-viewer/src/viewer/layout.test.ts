import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Element, ElementId } from '../core/model/index.ts';
import { straightArrows } from './layout.ts';
import type { DiagramLayout, PositionedNode } from './layout.ts';
import type { VisibleEdge } from './visible-graph.ts';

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
