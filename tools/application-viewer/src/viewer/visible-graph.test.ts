import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, externalElementId, libraryElementId, moduleElementId, rootModuleId, SYSTEM_ID } from '../core/model/index.ts';
import type { ElementId } from '../core/model/index.ts';
import { PRICEABLE, SHOP, shopIndex, shopWithInterfaceIndex } from './test-support/report-fixture.ts';
import { buildVisibleGraph, isExternal, isInInterface } from './visible-graph.ts';
import type { VisibleNode } from './visible-graph.ts';

const SHOP_MODULE = moduleElementId('php', 'shop');
const PRICING_MODULE = moduleElementId('php', 'pricing');
const ROOT_MODULE = rootModuleId('php');
const PHP_CONTAINER = containerElementId('php');
const GLOBAL_LIBRARY = libraryElementId('php', '(global)');
const WP_QUERY = externalElementId('php', 'WP_Query');
/** The component level: the system and its container open, so modules are the boxes */
const COMPONENT_LEVEL: readonly ElementId[] = [SYSTEM_ID, PHP_CONTAINER];

function graphWith(...expanded: ElementId[]) {
  return buildVisibleGraph(shopIndex(), new Set([...COMPONENT_LEVEL, ...expanded]), { showExternal: true, showInterfaces: true });
}

function graphWithoutExternal(...expanded: ElementId[]) {
  return buildVisibleGraph(shopIndex(), new Set([...COMPONENT_LEVEL, ...expanded]), { showExternal: false, showInterfaces: true });
}

function containerChildren(graph: ReturnType<typeof graphWith>): ElementId[] {
  return findNode(graph.roots, PHP_CONTAINER)!.children.map((node) => node.element.id).sort();
}

function linesOf(graph: ReturnType<typeof graphWith>): string[] {
  return graph.edges.map((edge) => `${edge.from} -> ${edge.to} (${edge.count})`);
}

function edgeLines(...expanded: ElementId[]): string[] {
  return linesOf(graphWith(...expanded));
}

function findNode(nodes: readonly VisibleNode[], id: ElementId): VisibleNode | undefined {
  for (const node of nodes) {
    if (node.element.id === id) return node;
    const nested = findNode(node.children, id);
    if (nested) return nested;
  }
  return undefined;
}

describe('buildVisibleGraph', () => {
  it('starts from the system box alone', () => {
    const graph = buildVisibleGraph(shopIndex(), new Set(), { showExternal: true, showInterfaces: true });

    assert.deepEqual(graph.roots.map((node) => node.element.id), [SYSTEM_ID]);
  });

  it('shows every module and library collapsed inside an open container', () => {
    assert.deepEqual(containerChildren(graphWith()), [ROOT_MODULE, GLOBAL_LIBRARY, PRICING_MODULE, SHOP_MODULE].sort());
  });

  it('combines relationships between collapsed modules into one arrow each way', () => {
    assert.deepEqual(edgeLines(), [
      `${ROOT_MODULE} -> ${SHOP_MODULE} (1)`,
      `${PRICING_MODULE} -> ${SHOP_MODULE} (1)`,
      `${SHOP_MODULE} -> ${GLOBAL_LIBRARY} (1)`,
      `${SHOP_MODULE} -> ${PRICING_MODULE} (1)`,
    ]);
  });

  it('shows the files of an expanded module as nested boxes', () => {
    const shop = findNode(graphWith(SHOP_MODULE).roots, SHOP_MODULE);

    assert.deepEqual(shop?.children.map((node) => node.element.id), [SHOP.cartFile.id]);
  });

  it('lists methods inside an expanded class instead of nesting them as boxes', () => {
    const cart = findNode(graphWith(SHOP_MODULE, SHOP.cartFile.id, SHOP.cart.id).roots, SHOP.cart.id);

    assert.deepEqual(
      { members: cart?.members.map((member) => member.id), children: cart?.children.length },
      { members: [SHOP.cartAdd.id, SHOP.cartUnused.id], children: 0 },
    );
  });

  it('draws arrows from the innermost visible box', () => {
    assert.ok(edgeLines(SHOP_MODULE).includes(`${SHOP.cartFile.id} -> ${PRICING_MODULE} (1)`));
  });

  it('does not draw an arrow between a box and its own contents', () => {
    const graph = graphWith(SHOP_MODULE);

    assert.ok(graph.edges.every((edge) => edge.from !== SHOP_MODULE || edge.to !== SHOP.cartFile.id));
  });

  it('maps a hidden element to its closest visible ancestor', () => {
    assert.equal(graphWith(SHOP_MODULE).boxOf(SHOP.cartAdd.id), SHOP.cartFile.id);
  });

  it('ignores expansion of an element that has nothing inside it', () => {
    const format = findNode(graphWith(PRICING_MODULE, SHOP.priceFile.id, SHOP.format.id).roots, SHOP.format.id);

    assert.deepEqual({ expandable: format?.expandable, expanded: format?.expanded }, { expandable: false, expanded: false });
  });

  it('leaves out library boxes when outside code is hidden', () => {
    assert.deepEqual(containerChildren(graphWithoutExternal(GLOBAL_LIBRARY)), [ROOT_MODULE, PRICING_MODULE, SHOP_MODULE].sort());
  });

  it('draws no arrows into external code when it is hidden', () => {
    assert.deepEqual(linesOf(graphWithoutExternal(SHOP_MODULE)), [
      `${ROOT_MODULE} -> ${SHOP.cartFile.id} (1)`,
      `${PRICING_MODULE} -> ${SHOP.cartFile.id} (1)`,
      `${SHOP.cartFile.id} -> ${PRICING_MODULE} (1)`,
    ]);
  });
});

describe('buildVisibleGraph with interfaces hidden', () => {
  const hidingInterfaces = (...expanded: ElementId[]) =>
    buildVisibleGraph(shopWithInterfaceIndex(), new Set([...COMPONENT_LEVEL, ...expanded]), { showExternal: false, showInterfaces: false });

  it('draws no arrows to interfaces or their methods', () => {
    assert.deepEqual(linesOf(hidingInterfaces(SHOP_MODULE)), [`${ROOT_MODULE} -> ${SHOP.cartFile.id} (1)`]);
  });

  it('draws them when interfaces are shown', () => {
    const graph = buildVisibleGraph(shopWithInterfaceIndex(), new Set([...COMPONENT_LEVEL, SHOP_MODULE]), { showExternal: false, showInterfaces: true });

    assert.deepEqual(linesOf(graph), [
      `${ROOT_MODULE} -> ${SHOP.cartFile.id} (1)`,
      `${PRICING_MODULE} -> ${PRICEABLE.file.id} (1)`,
      `${SHOP.cartFile.id} -> ${PRICEABLE.file.id} (1)`,
    ]);
  });

  it('leaves the interface box out of its expanded file', () => {
    const file = findNode(hidingInterfaces(SHOP_MODULE, PRICEABLE.file.id).roots, PRICEABLE.file.id);

    assert.deepEqual({ expandable: file?.expandable, children: file?.children.length }, { expandable: false, children: 0 });
  });

  it('keeps every relationship in the data for the details panel', () => {
    assert.equal(shopWithInterfaceIndex().incoming(PRICEABLE.priceable.id).length, 1);
  });
});

describe('buildVisibleGraph with only', () => {
  function graphOnly(only: ElementId[], ...expanded: ElementId[]) {
    return buildVisibleGraph(shopIndex(), new Set(expanded), { showExternal: true, showInterfaces: true, only: new Set(only) });
  }

  it('draws only the chosen boxes inside frames of their ancestors', () => {
    const graph = graphOnly([SHOP.cartFile.id, SHOP.format.id]);

    assert.deepEqual(containerChildren(graph), [PRICING_MODULE, SHOP_MODULE]);
  });

  it('marks ancestors as framed and the chosen boxes as not', () => {
    const graph = graphOnly([SHOP.cartFile.id]);

    assert.deepEqual([SYSTEM_ID, PHP_CONTAINER, SHOP_MODULE, SHOP.cartFile.id].map((id) => findNode(graph.roots, id)?.framed), [true, true, true, false]);
  });

  it('keeps frames open and not expandable whatever the expansion says', () => {
    const frame = findNode(graphOnly([SHOP.cartFile.id]).roots, SHOP_MODULE);

    assert.deepEqual({ expanded: frame?.expanded, expandable: frame?.expandable }, { expanded: true, expandable: false });
  });

  it('keeps a chosen file closed even when it is in the expansion', () => {
    const file = findNode(graphOnly([SHOP.cartFile.id], SHOP.cartFile.id).roots, SHOP.cartFile.id);

    assert.deepEqual({ expanded: file?.expanded, children: file?.children.length }, { expanded: false, children: 0 });
  });

  it('lists the members of a chosen class when it is expanded', () => {
    const cart = findNode(graphOnly([SHOP.cart.id], SHOP.cart.id).roots, SHOP.cart.id);

    assert.deepEqual(cart?.members.map((member) => member.id).sort(), [SHOP.cartAdd.id, SHOP.cartUnused.id].sort());
  });

  it('draws arrows between the chosen boxes only', () => {
    const graph = graphOnly([SHOP.cartFile.id, SHOP.priceFile.id]);

    assert.deepEqual(linesOf(graph).sort(), [
      `${SHOP.cartFile.id} -> ${SHOP.priceFile.id} (1)`,
      `${SHOP.priceFile.id} -> ${SHOP.cartFile.id} (1)`,
    ].sort());
  });
});

describe('isInInterface', () => {
  it('is true for an interface and its methods only', () => {
    const index = shopWithInterfaceIndex();

    assert.deepEqual([PRICEABLE.priceable.id, PRICEABLE.price.id, SHOP.cart.id].map((id) => isInInterface(index, id)), [true, true, false]);
  });
});

describe('isExternal', () => {
  it('is true for a library box and for what it contains', () => {
    const index = shopIndex();

    assert.deepEqual([GLOBAL_LIBRARY, WP_QUERY, SHOP.cart.id].map((id) => isExternal(index, id)), [true, true, false]);
  });
});
