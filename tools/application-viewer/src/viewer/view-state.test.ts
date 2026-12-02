import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, moduleElementId, SYSTEM_ID } from '../core/model/index.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import { mergeViewRequests, reconcileSelection } from './view-state.ts';
import { buildVisibleGraph } from './visible-graph.ts';

const SHOP_MODULE = moduleElementId('php', 'shop');
const PRICING_MODULE = moduleElementId('php', 'pricing');

describe('reconcileSelection', () => {
  it('drops an arrow selection once that arrow is no longer drawn', () => {
    const index = shopIndex();
    const collapsed = buildVisibleGraph(index, new Set([SYSTEM_ID, containerElementId('php')]), { showExternal: true, showInterfaces: true });
    const arrow = collapsed.edges.find((edge) => edge.from === SHOP_MODULE && edge.to === PRICING_MODULE)!;

    const afterOpening = reconcileSelection({ kind: 'edge', edge: arrow }, buildVisibleGraph(index, new Set([SHOP_MODULE]), { showExternal: true, showInterfaces: true }));

    assert.equal(afterOpening, undefined);
  });

  it('keeps an element selection untouched', () => {
    const selection = { kind: 'element', id: SHOP.cart.id } as const;

    assert.equal(reconcileSelection(selection, buildVisibleGraph(shopIndex(), new Set(), { showExternal: true, showInterfaces: true })), selection);
  });
});

describe('mergeViewRequests', () => {
  it('keeps a pending fit when a newer request does not ask for one', () => {
    assert.deepEqual(mergeViewRequests({ fit: true }, { fit: false }), { fit: true });
  });

  it('keeps a pending center target unless the newer request has its own', () => {
    assert.deepEqual(mergeViewRequests({ fit: false, centerOn: SHOP.cart.id }, { fit: false }), { fit: false, centerOn: SHOP.cart.id });
  });

  it('keeps a pending zoom target unless the newer request has its own', () => {
    assert.deepEqual(mergeViewRequests({ fit: false, zoomTo: SHOP_MODULE }, { fit: false }), { fit: false, zoomTo: SHOP_MODULE });
  });

  it('keeps a pending animated zoom animated unless the newer request has its own target', () => {
    assert.deepEqual(mergeViewRequests({ fit: false, zoomTo: SHOP_MODULE, animate: true }, { fit: false }), { fit: false, zoomTo: SHOP_MODULE, animate: true });
  });

  it('takes whether to animate from the request whose zoom target wins', () => {
    assert.deepEqual(mergeViewRequests({ fit: false, zoomTo: SHOP_MODULE, animate: true }, { fit: false, zoomTo: PRICING_MODULE }), { fit: false, zoomTo: PRICING_MODULE });
  });
});
