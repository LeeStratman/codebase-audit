import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, libraryElementId } from '../core/model/index.ts';
import { GEOMETRY, leafSize, memberLabel, stereotypeOf } from './node-geometry.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import type { VisibleNode } from './visible-graph.ts';

function cartNode(members: VisibleNode['members']): VisibleNode {
  const cart = shopIndex().element(SHOP.cart.id)!;
  return { element: cart, expandable: true, expanded: members.length > 0, children: [], members, framed: false };
}

describe('node geometry', () => {
  it('writes members in UML notation', () => {
    const method = shopIndex().element(SHOP.cartAdd.id)!;

    assert.equal(memberLabel({ ...method, visibility: 'protected' }), '# add()');
  });

  it('grows a class box by one row per listed member', () => {
    const index = shopIndex();
    const members = [index.element(SHOP.cartAdd.id)!, index.element(SHOP.cartUnused.id)!];

    const growth = leafSize(cartNode(members), 0).height - leafSize(cartNode([]), 0).height;

    assert.equal(growth, 2 * GEOMETRY.memberRowHeight + 2 * GEOMETRY.compartmentPadding);
  });

  it('widens a box by one badge width per issue badge', () => {
    const longNamed: VisibleNode = { ...cartNode([]), element: { ...cartNode([]).element, name: 'ShoppingCartRepositoryFactory' } };

    const growth = leafSize(longNamed, 3).width - leafSize(longNamed, 0).width;

    assert.equal(growth, 3 * GEOMETRY.badgeWidth);
  });

  it('labels a container with its C4 type and technology', () => {
    assert.equal(stereotypeOf(shopIndex().element(containerElementId('php'))!), '[Container · PHP]');
  });

  it('labels a library with its packaging', () => {
    assert.equal(stereotypeOf(shopIndex().element(libraryElementId('php', '(global)'))!), '[Library · PHP]');
  });

  it('keeps UML stereotypes at the code level', () => {
    assert.equal(stereotypeOf({ ...shopIndex().element(SHOP.cart.id)!, kind: 'interface' }), '«interface»');
  });

  it('marks an event nothing listens for with an «event» stereotype', () => {
    assert.equal(stereotypeOf({ ...shopIndex().element(SHOP.cart.id)!, kind: 'event' }), '«event»');
  });
});
