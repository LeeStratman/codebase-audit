import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { externalElementId, moduleElementId } from '../core/model/index.ts';
import { externalsUsedBy } from './report-index.ts';
import { shopIndex } from './test-support/report-fixture.ts';

const WP_QUERY = externalElementId('php', 'WP_Query');

describe('externalsUsedBy', () => {
  it('includes outside code used anywhere inside a module', () => {
    assert.deepEqual(externalsUsedBy(shopIndex(), moduleElementId('php', 'shop')).map((element) => element.id), [WP_QUERY]);
  });

  it('is empty for a module whose code uses nothing outside the repo', () => {
    assert.deepEqual(externalsUsedBy(shopIndex(), moduleElementId('php', 'pricing')), []);
  });
});
