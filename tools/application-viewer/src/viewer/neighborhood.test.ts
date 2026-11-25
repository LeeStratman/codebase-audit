import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, moduleElementId, rootModuleId, SYSTEM_ID } from '../core/model/index.ts';
import type { ElementId } from '../core/model/index.ts';
import { neighborhoodOf } from './neighborhood.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import { buildVisibleGraph } from './visible-graph.ts';

const SHOP_MODULE = moduleElementId('php', 'shop');
const PRICING_MODULE = moduleElementId('php', 'pricing');

function setup(...expanded: ElementId[]) {
  const index = shopIndex();
  return { index, graph: buildVisibleGraph(index, new Set([SYSTEM_ID, containerElementId('php'), ...expanded]), { showExternal: false, showInterfaces: true }) };
}

const sorted = (ids: Iterable<string>) => [...ids].sort();
/** The system and container around every module, kept so kept modules are not drawn faded inside them */
const ENCLOSING = [SYSTEM_ID, containerElementId('php')];

describe('neighborhoodOf', () => {
  it('fades nothing when nothing is selected', () => {
    const { index, graph } = setup();

    assert.equal(neighborhoodOf(undefined, graph, index), undefined);
  });

  it('keeps a selected box, its arrows, and the boxes at their other ends', () => {
    const { index, graph } = setup();

    const kept = neighborhoodOf({ kind: 'element', id: PRICING_MODULE }, graph, index);

    assert.deepEqual(
      { nodes: sorted(kept!.nodes), edges: sorted(kept!.edges) },
      { nodes: sorted([...ENCLOSING, PRICING_MODULE, SHOP_MODULE]), edges: sorted([`${PRICING_MODULE}->${SHOP_MODULE}`, `${SHOP_MODULE}->${PRICING_MODULE}`]) },
    );
  });

  it('counts arrows from the contents of an open box as the box\'s own', () => {
    const { index, graph } = setup(SHOP_MODULE);

    const kept = neighborhoodOf({ kind: 'element', id: SHOP_MODULE }, graph, index);

    assert.deepEqual(sorted(kept!.nodes), sorted([...ENCLOSING, rootModuleId('php'), PRICING_MODULE, SHOP_MODULE, SHOP.cartFile.id]));
  });

  it('keeps the box around a neighbor so the neighbor is not drawn faded inside it', () => {
    const { index, graph } = setup(SHOP_MODULE);

    const kept = neighborhoodOf({ kind: 'element', id: PRICING_MODULE }, graph, index);

    assert.ok(kept!.nodes.has(SHOP_MODULE) && kept!.nodes.has(SHOP.cartFile.id));
  });

  it('keeps only a selected arrow and its two ends', () => {
    const { index, graph } = setup();
    const arrow = graph.edges.find((edge) => edge.from === rootModuleId('php'))!;

    const kept = neighborhoodOf({ kind: 'edge', edge: arrow }, graph, index);

    assert.deepEqual({ nodes: sorted(kept!.nodes), edges: [...kept!.edges] }, { nodes: sorted([...ENCLOSING, rootModuleId('php'), SHOP_MODULE]), edges: [arrow.id] });
  });
});
