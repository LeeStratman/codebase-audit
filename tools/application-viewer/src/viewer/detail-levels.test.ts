import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Element, ElementId } from '../core/model/index.ts';
import { detailChanges, detailLevelOf, detailLevels, groupLabelFontSize } from './detail-levels.ts';
import type { DetailLevel } from './detail-levels.ts';
import type { DiagramLayout, PositionedNode } from './layout.ts';

function placed(id: string, width: number, height: number, children: PositionedNode[] = []): PositionedNode {
  const element: Element = { id: id as ElementId, kind: 'module', name: id, qualifiedName: id, metrics: { lines: 1, fanIn: 0, fanOut: 0 } };
  return { node: { element, expandable: children.length > 0, expanded: children.length > 0, children: [], members: [], framed: false }, x: 0, y: 0, width, height, children };
}

function layoutOf(nodes: PositionedNode[]): DiagramLayout {
  return { nodes, edges: [], width: 1000, height: 1000 };
}

const BOX = { width: 160, height: 40, nameLength: 8 };

describe('detailLevelOf', () => {
  it('draws everything at a comfortable zoom', () => {
    assert.equal(detailLevelOf(BOX, 1), 'full');
  });

  it('keeps only the name once type lines and member rows are too small to read', () => {
    assert.equal(detailLevelOf(BOX, 0.6), 'name');
  });

  it('gives a box too small for its header one large label when the name still fits across it', () => {
    assert.equal(detailLevelOf({ width: 2000, height: 600, nameLength: 8 }, 0.2), 'group-label');
  });

  it('draws only the outline of a box too small on screen for any label', () => {
    assert.equal(detailLevelOf(BOX, 0.2), 'outline');
  });

  it('draws only the outline when a long name could not be read across the box', () => {
    assert.equal(detailLevelOf({ width: 400, height: 600, nameLength: 60 }, 0.2), 'outline');
  });
});

describe('groupLabelFontSize', () => {
  it('aims for the same size on screen at any zoom', () => {
    const big = { width: 10000, height: 10000, nameLength: 5 };

    assert.equal(groupLabelFontSize(big, 0.1) * 0.1, groupLabelFontSize(big, 0.2) * 0.2);
  });

  it('shrinks so a long name fits across the box', () => {
    assert.ok(groupLabelFontSize({ width: 400, height: 400, nameLength: 40 }, 0.25) < groupLabelFontSize({ width: 400, height: 400, nameLength: 4 }, 0.25));
  });
});

describe('detailLevels', () => {
  it('gives every laid-out box, nested ones included, a level', () => {
    const levels = detailLevels(layoutOf([placed('outer', 600, 400, [placed('inner', 160, 40)])]), 1);

    assert.deepEqual([...levels.keys()].sort(), ['inner', 'outer']);
  });

  it('draws an open box as an outline when boxes inside it carry their own labels, so labels never overlap', () => {
    const levels = detailLevels(layoutOf([placed('outer', 6000, 4000, [placed('inner', 2000, 600)])]), 0.2);

    assert.deepEqual([levels.get('outer' as ElementId), levels.get('inner' as ElementId)], ['outline', 'group-label']);
  });

  it('labels an open box whose contents are too small to label', () => {
    const levels = detailLevels(layoutOf([placed('outer', 2000, 600, [placed('inner', 160, 40)])]), 0.2);

    assert.deepEqual([levels.get('outer' as ElementId), levels.get('inner' as ElementId)], ['group-label', 'outline']);
  });
});

describe('detailChanges', () => {
  const at = (entries: [string, DetailLevel][]) => new Map(entries.map(([id, level]) => [id as ElementId, level]));

  it('lists only the boxes whose level differs', () => {
    assert.deepEqual([...detailChanges(at([['a', 'full'], ['b', 'name']]), at([['a', 'full'], ['b', 'outline']]))], [['b', 'outline']]);
  });

  it('lists every box when there was no earlier pass', () => {
    assert.equal(detailChanges(undefined, at([['a', 'full'], ['b', 'name']])).size, 2);
  });
});
