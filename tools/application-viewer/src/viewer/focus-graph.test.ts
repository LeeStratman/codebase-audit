import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, libraryElementId, moduleElementId, SYSTEM_ID } from '../core/model/index.ts';
import type { ElementId } from '../core/model/index.ts';
import { focusGraph } from './focus-graph.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import type { VisibleNode } from './visible-graph.ts';

const SHOWING_ALL = { showExternal: true, showInterfaces: true };

function drawn(nodes: readonly VisibleNode[], framed: boolean): ElementId[] {
  return nodes.flatMap((node) => [...(node.framed === framed ? [node.element.id] : []), ...drawn(node.children, framed)]).sort();
}

describe('focusGraph', () => {
  it('draws the focused box and its neighbours at the same depth', () => {
    const graph = focusGraph(shopIndex(), SHOP.cartFile.id, SHOWING_ALL);

    assert.deepEqual(drawn(graph.roots, false), [libraryElementId('php', '(global)'), SHOP.cartFile.id, SHOP.plugin.id, SHOP.priceFile.id].sort());
  });

  it('frames the neighbours by the boxes that contain them', () => {
    const graph = focusGraph(shopIndex(), SHOP.cartFile.id, SHOWING_ALL);

    assert.ok([SYSTEM_ID, containerElementId('php'), moduleElementId('php', 'shop'), moduleElementId('php', 'pricing')].every((id) => drawn(graph.roots, true).includes(id)));
  });

  it('draws only arrows that touch the focused box', () => {
    const graph = focusGraph(shopIndex(), SHOP.priceFile.id, SHOWING_ALL);

    assert.deepEqual(graph.edges.map((edge) => [edge.from, edge.to]).sort(), [
      [SHOP.cartFile.id, SHOP.priceFile.id],
      [SHOP.priceFile.id, SHOP.cartFile.id],
    ].sort());
  });

  it('leaves out neighbours hidden by the visibility options', () => {
    const graph = focusGraph(shopIndex(), SHOP.cartFile.id, { showExternal: false, showInterfaces: true });

    assert.equal(drawn(graph.roots, false).includes(libraryElementId('php', '(global)')), false);
  });

  it('keeps the focused box closed, with nothing to open', () => {
    const graph = focusGraph(shopIndex(), SHOP.cart.id, SHOWING_ALL);
    const cart = graph.roots.flatMap(function find(node): VisibleNode[] { return node.element.id === SHOP.cart.id ? [node] : node.children.flatMap(find); })[0];

    assert.deepEqual({ expanded: cart?.expanded, expandable: cart?.expandable, members: cart?.members.length }, { expanded: false, expandable: false, members: 0 });
  });
});
