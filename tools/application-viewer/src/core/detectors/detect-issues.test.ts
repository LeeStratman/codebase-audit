import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { detectIssues } from './index.ts';

const SHOP_FILE = fileInput('shop/cart.php');
const SHOP_FN = symbolInput('shop/cart.php', 'cart_total', { cyclomaticComplexity: 15 });
const PRICING_FILE = fileInput('pricing/price.php');
const PRICING_FN = symbolInput('pricing/price.php', 'format_price');
const PRICING_UNUSED = symbolInput('pricing/price.php', 'legacy_price');

function buildProblemModel() {
  return buildModel((builder) => {
    addAll(builder, [SHOP_FILE, SHOP_FN, PRICING_FILE, PRICING_FN, PRICING_UNUSED]);
    builder.addRelationship(relationshipInput(SHOP_FN.id, PRICING_FN.id));
    builder.addRelationship(relationshipInput(PRICING_FN.id, SHOP_FN.id));
  });
}

describe('detectIssues', () => {
  it('combines every detector and sorts by kind, then id', () => {
    const rules = [{ id: 'shop-independent', from: 'shop', mustNotDependOn: ['pricing'] }];

    const issues = detectIssues(buildProblemModel(), detectionSettings({ rules }));

    assert.deepEqual(issues.map((issue) => issue.kind), [
      'boundary-violation', 'complexity-hotspot', 'cycle', 'cycle', 'dead-code',
    ]);
  });

  it('returns identical results on repeated runs', () => {
    const first = detectIssues(buildProblemModel(), detectionSettings());

    const second = detectIssues(buildProblemModel(), detectionSettings());

    assert.deepEqual(second, first);
  });
});
