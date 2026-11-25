import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { endpointElementId } from '../model/index.ts';
import type { ElementInput } from '../model/index.ts';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { unmatchedEndpointDetector } from './unmatched-endpoints.ts';

const ROUTES = fileInput('inc/routes.php');
const EDITOR = fileInput('src/editor.js');
const SAVE = symbolInput('src/editor.js', 'save');

function endpoint(route: string, registered: boolean): ElementInput {
  const id = endpointElementId(registered ? route : `?${route}`);
  const parent = registered ? ROUTES : EDITOR;
  return { id, kind: 'endpoint', name: `/${route}`, qualifiedName: `/${route}`, parentId: parent.id, location: parent.location!, endpoint: { route, methods: [], registered }, metrics: { lines: 0 } };
}

const ITEMS = endpoint('acme/v1/items', true);
const STATS = endpoint('acme/v1/stats', true);
const MISSING = endpoint('acme/v1/missing', false);

function detect() {
  const model = buildModel((builder) => {
    addAll(builder, [ROUTES, EDITOR, SAVE, ITEMS, STATS, MISSING]);
    builder.addRelationship(relationshipInput(SAVE.id, ITEMS.id, 'calls-api'));
    builder.addRelationship(relationshipInput(SAVE.id, MISSING.id, 'calls-api'));
  });
  return unmatchedEndpointDetector.detect(model, detectionSettings());
}

describe('unmatched-endpoint detector', () => {
  it('reports a call to a route nothing registers, with the calls', () => {
    const issue = detect().find((found) => found.kind === 'unmatched-endpoint' && found.side === 'call-without-route');

    assert.equal(issue?.kind === 'unmatched-endpoint' && issue.elementId, MISSING.id);
    assert.equal(issue?.kind === 'unmatched-endpoint' && issue.relationshipIds.length, 1);
  });

  it('reports a registered route nothing calls, and not one that is called', () => {
    const uncalled = detect().filter((found) => found.kind === 'unmatched-endpoint' && found.side === 'route-without-call');

    assert.deepEqual(uncalled.map((found) => found.kind === 'unmatched-endpoint' && found.elementId), [STATS.id]);
  });
});
