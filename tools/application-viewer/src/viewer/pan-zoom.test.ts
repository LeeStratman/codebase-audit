import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeAlong } from './pan-zoom.ts';

describe('placeAlong', () => {
  it('centres a region that fits on screen at the given scale', () => {
    assert.equal(placeAlong(100, 200, 1000, 1), 300);
  });

  it('puts the start of a region too large to fit at the margin, so it is read from the beginning', () => {
    assert.equal(placeAlong(100, 2000, 1000, 1), 24 - 100);
  });

  it('accounts for the scale on both the region and its offset', () => {
    assert.equal(placeAlong(100, 200, 1000, 2), (1000 - 400) / 2 - 200);
  });
});
