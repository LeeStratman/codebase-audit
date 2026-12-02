import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createItemFinder } from './item-finder.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';

describe('ItemFinder.find', () => {
  it('finds a box by its name, whatever the case', () => {
    assert.deepEqual(createItemFinder(shopIndex()).find('cart', 1).map((match) => match.id), [SHOP.cart.id]);
  });

  it('ranks an exact name before names that only start with or contain the query', () => {
    const names = createItemFinder(shopIndex()).find('Cart', 10).map((match) => match.name);

    assert.equal(names[0], 'Cart');
    assert.ok(names.includes('Cart.php'));
  });

  it('goes to the class a method is listed in', () => {
    const match = createItemFinder(shopIndex()).find('unused', 1)[0]!;

    assert.deepEqual([match.id, match.target], [SHOP.cartUnused.id, SHOP.cart.id]);
  });

  it('says where a match lives, from the root down to its parent', () => {
    const match = createItemFinder(shopIndex()).find('unused', 1)[0]!;

    assert.match(match.path, / › Cart\.php › Cart$/);
  });

  it('returns nothing for a blank query', () => {
    assert.deepEqual(createItemFinder(shopIndex()).find('   ', 10), []);
  });

  it('returns no more than the limit', () => {
    assert.equal(createItemFinder(shopIndex()).find('a', 2).length, 2);
  });

  it('returns nothing when no name matches', () => {
    assert.deepEqual(createItemFinder(shopIndex()).find('no-such-box', 10), []);
  });
});
