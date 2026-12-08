import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, libraryElementId, moduleElementId, rootModuleId } from '../core/model/index.ts';
import type { Issue } from '../core/detectors/index.ts';
import type { Element, ElementId } from '../core/model/index.ts';
import { connectionsOf, peerKindsOf, sortConnections } from './connections.ts';
import type { Connection } from './connections.ts';
import { PRICEABLE, SHOP, shopIndex, shopWithInterfaceIndex } from './test-support/report-fixture.ts';

const SHOP_MODULE = moduleElementId('php', 'shop');
const PRICING_MODULE = moduleElementId('php', 'pricing');
const GLOBAL_LIBRARY = libraryElementId('php', '(global)');
const SHOWING_ALL = { showExternal: true, showInterfaces: true };

function peersOf(list: readonly Connection[]): ElementId[] {
  return list.map((connection) => connection.peer.id);
}

function connection(name: string, values: Partial<Pick<Connection, 'count'>> & { issueCount?: number; lines?: number }): Connection {
  const peer = { id: `test:${name}`, name, metrics: { lines: values.lines ?? 0 } } as unknown as Element;
  return { peer, direction: 'uses', kinds: ['calls'], count: values.count ?? 1, relationshipIds: [], issues: Array.from({ length: values.issueCount ?? 0 }, () => ({}) as Issue), hidden: false };
}

describe('peerKindsOf', () => {
  it('pairs a container with containers, people and external systems', () => {
    const container = shopIndex().element(containerElementId('php'))!;

    assert.deepEqual([...peerKindsOf(container)].sort(), ['container', 'external-system', 'person']);
  });

  it('pairs a method-holding class with classes and functions, not methods', () => {
    const kinds = peerKindsOf(shopIndex().element(SHOP.cart.id)!);

    assert.deepEqual([kinds.has('function'), kinds.has('class'), kinds.has('method')], [true, true, false]);
  });

  it('pairs a class with an event it fires that nothing listens for', () => {
    assert.ok(peerKindsOf(shopIndex().element(SHOP.cart.id)!).has('event'));
  });
});

describe('connectionsOf', () => {
  it('rolls a method up to its class at class depth', () => {
    const { uses, usedBy } = connectionsOf(shopIndex(), SHOP.cart.id, SHOWING_ALL);

    assert.deepEqual({ uses: peersOf(uses), usedBy: peersOf(usedBy) }, {
      uses: [GLOBAL_LIBRARY, SHOP.format.id],
      usedBy: [SHOP.boot.id, SHOP.format.id],
    });
  });

  it('shows neighbours of a file as files, with outside code as its library', () => {
    const { uses } = connectionsOf(shopIndex(), SHOP.cartFile.id, SHOWING_ALL);

    assert.deepEqual(peersOf(uses), [GLOBAL_LIBRARY, SHOP.priceFile.id]);
  });

  it('shows neighbours of a module as modules', () => {
    const { uses, usedBy } = connectionsOf(shopIndex(), SHOP_MODULE, SHOWING_ALL);

    assert.deepEqual({ uses: peersOf(uses), usedBy: peersOf(usedBy) }, {
      uses: [GLOBAL_LIBRARY, PRICING_MODULE],
      usedBy: [rootModuleId('php'), PRICING_MODULE],
    });
  });

  it('leaves out relationships with both ends inside the box', () => {
    const { uses, usedBy } = connectionsOf(shopIndex(), containerElementId('php'), SHOWING_ALL);

    assert.deepEqual([...uses, ...usedBy], []);
  });

  it('totals the kinds and relationships between the box and one neighbour', () => {
    const [toPricing] = connectionsOf(shopIndex(), SHOP.cart.id, SHOWING_ALL).uses.filter((row) => row.peer.id === SHOP.format.id);

    assert.deepEqual({ kinds: toPricing?.kinds, count: toPricing?.count, relationships: toPricing?.relationshipIds.length }, { kinds: ['calls'], count: 1, relationships: 1 });
  });

  it('lists the issues involving each neighbour', () => {
    const { uses } = connectionsOf(shopIndex(), SHOP.cartFile.id, SHOWING_ALL);

    assert.deepEqual(uses.map((row) => row.issues.map((issue) => issue.id)), [[], ['cycle:file:php:pricing/price.php']]);
  });

  it('flags outside code as hidden when outside code is not shown, and keeps it', () => {
    const { uses } = connectionsOf(shopIndex(), SHOP.cartFile.id, { showExternal: false, showInterfaces: true });

    assert.deepEqual(uses.map((row) => [row.peer.id, row.hidden]), [[GLOBAL_LIBRARY, true], [SHOP.priceFile.id, false]]);
  });

  it('flags an interface as hidden when interfaces are not shown', () => {
    const { uses } = connectionsOf(shopWithInterfaceIndex(), SHOP.cart.id, { showExternal: true, showInterfaces: false });

    assert.equal(uses.find((row) => row.peer.id === PRICEABLE.priceable.id)?.hidden, true);
  });

  it('flags a neighbour reached only through an interface as hidden when interfaces are not shown', () => {
    const { uses } = connectionsOf(shopWithInterfaceIndex(), SHOP.cartFile.id, { showExternal: true, showInterfaces: false });

    assert.equal(uses.find((row) => row.peer.id === PRICEABLE.file.id)?.hidden, true);
  });

  it('shows that neighbour when interfaces are shown', () => {
    const { uses } = connectionsOf(shopWithInterfaceIndex(), SHOP.cartFile.id, SHOWING_ALL);

    assert.equal(uses.find((row) => row.peer.id === PRICEABLE.file.id)?.hidden, false);
  });

  it('returns nothing for an unknown box', () => {
    assert.deepEqual(connectionsOf(shopIndex(), 'php:missing' as ElementId, SHOWING_ALL), { uses: [], usedBy: [] });
  });
});

describe('sortConnections', () => {
  const rows = [
    connection('beta', { count: 2, issueCount: 0, lines: 50 }),
    connection('alpha', { count: 2, issueCount: 3, lines: 10 }),
    connection('gamma', { count: 5, issueCount: 1, lines: 30 }),
  ];
  const names = (list: readonly Connection[]) => list.map((row) => row.peer.name);

  it('puts the most relationships first, ties by peer ID', () => {
    assert.deepEqual(names(sortConnections(rows, 'count')), ['gamma', 'alpha', 'beta']);
  });

  it('puts the most issues first', () => {
    assert.deepEqual(names(sortConnections(rows, 'issues')), ['alpha', 'gamma', 'beta']);
  });

  it('puts the largest first', () => {
    assert.deepEqual(names(sortConnections(rows, 'size')), ['beta', 'gamma', 'alpha']);
  });

  it('sorts by name A to Z', () => {
    assert.deepEqual(names(sortConnections(rows, 'name')), ['alpha', 'beta', 'gamma']);
  });

  it('leaves the given list unchanged', () => {
    sortConnections(rows, 'name');

    assert.deepEqual(names(rows), ['beta', 'alpha', 'gamma']);
  });
});
