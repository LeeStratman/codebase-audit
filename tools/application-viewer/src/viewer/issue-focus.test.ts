import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, moduleElementId, SYSTEM_ID } from '../core/model/index.ts';
import type { Issue } from '../core/detectors/index.ts';
import { containersToOpen, involvedElementIds, issueBadges } from './issue-focus.ts';
import { SHOP, shopIndex } from './test-support/report-fixture.ts';
import { buildVisibleGraph } from './visible-graph.ts';

function issueOfKind(kind: Issue['kind'], level?: 'module' | 'file'): Issue {
  const found = shopIndex().data.issues.find((issue) => issue.kind === kind && (level === undefined || (issue.kind === 'cycle' && issue.level === level)));
  assert.ok(found, `fixture has no ${kind} issue`);
  return found;
}

describe('issue focus', () => {
  it('opens the module, file and class around a dead method', () => {
    const index = shopIndex();

    assert.deepEqual(
      containersToOpen(issueOfKind('dead-code'), index),
      [SHOP.cart.id, SHOP.cartFile.id, moduleElementId('php', 'shop'), containerElementId('php'), SYSTEM_ID],
    );
  });

  it('involves every module in a module-level cycle', () => {
    const index = shopIndex();

    assert.deepEqual(involvedElementIds(issueOfKind('cycle', 'module'), index), [moduleElementId('php', 'pricing'), moduleElementId('php', 'shop')]);
  });

  it('counts each issue once on the collapsed box that contains it', () => {
    const index = shopIndex();
    const graph = buildVisibleGraph(index, new Set([SYSTEM_ID, containerElementId('php')]), { showExternal: true, showInterfaces: true });

    const shopBadges = issueBadges(graph, index.data.issues, index).get(moduleElementId('php', 'shop'));

    assert.deepEqual(Object.fromEntries(shopBadges ?? []), { cycle: 2, 'dead-code': 1 });
  });
});
