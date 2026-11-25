import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { boundaryDetector } from './boundaries.ts';

const TEMPLATE_FILE = fileInput('templates/single.php');
const TEMPLATE_FN = symbolInput('templates/single.php', 'render_single');
const DB_FILE = fileInput('db/queries.php');
const DB_QUERY = symbolInput('db/queries.php', 'query_posts_raw');
const DB_COUNT = symbolInput('db/queries.php', 'count_posts_raw');

const TEMPLATES_MUST_NOT_USE_DB = { id: 'no-db-in-templates', from: 'templates', mustNotDependOn: ['db'] };

function buildTemplateCallingDb() {
  return buildModel((builder) => {
    addAll(builder, [TEMPLATE_FILE, TEMPLATE_FN, DB_FILE, DB_QUERY, DB_COUNT]);
    builder.addRelationship(relationshipInput(TEMPLATE_FN.id, DB_QUERY.id, 'calls', 12));
    builder.addRelationship(relationshipInput(TEMPLATE_FN.id, DB_COUNT.id, 'calls', 14));
  });
}

describe('boundary detector', () => {
  it('does not report a composition root reaching across a boundary', () => {
    const issues = boundaryDetector.detect(buildTemplateCallingDb(), detectionSettings({ rules: [TEMPLATES_MUST_NOT_USE_DB], compositionRoots: ['render_single'] }));

    assert.deepEqual(issues, []);
  });

  it('does not treat firing an event the other module listens for as depending on it', () => {
    const model = buildModel((builder) => {
      addAll(builder, [TEMPLATE_FILE, TEMPLATE_FN, DB_FILE, DB_QUERY]);
      builder.addRelationship(relationshipInput(TEMPLATE_FN.id, DB_QUERY.id, 'triggers', 12));
    });

    assert.deepEqual(boundaryDetector.detect(model, detectionSettings({ rules: [TEMPLATES_MUST_NOT_USE_DB] })), []);
  });

  it('reports only the real dependencies in a roll-up that also carries an event', () => {
    const model = buildModel((builder) => {
      addAll(builder, [TEMPLATE_FILE, TEMPLATE_FN, DB_FILE, DB_QUERY, DB_COUNT]);
      builder.addRelationship(relationshipInput(TEMPLATE_FN.id, DB_QUERY.id, 'triggers', 12));
      builder.addRelationship(relationshipInput(TEMPLATE_FN.id, DB_COUNT.id, 'calls', 14));
    });

    assert.equal(boundaryDetector.detect(model, detectionSettings({ rules: [TEMPLATES_MUST_NOT_USE_DB] })).length, 1);
  });

  it('reports one violation per relationship crossing a forbidden boundary', () => {
    const issues = boundaryDetector.detect(buildTemplateCallingDb(), detectionSettings({ rules: [TEMPLATES_MUST_NOT_USE_DB] }));

    assert.equal(issues.length, 2);
  });

  it('describes the rule, modules and source location', () => {
    const [first] = boundaryDetector.detect(buildTemplateCallingDb(), detectionSettings({ rules: [TEMPLATES_MUST_NOT_USE_DB] }));

    assert.equal(first?.message, 'Rule "no-db-in-templates": templates must not depend on db (calls at templates/single.php:14)');
  });

  it('ignores dependencies in the allowed direction', () => {
    const dbMustNotUseTemplates = { id: 'reverse', from: 'db', mustNotDependOn: ['templates'] };

    const issues = boundaryDetector.detect(buildTemplateCallingDb(), detectionSettings({ rules: [dbMustNotUseTemplates] }));

    assert.deepEqual(issues, []);
  });

  it('reports nothing when no rules are declared', () => {
    assert.deepEqual(boundaryDetector.detect(buildTemplateCallingDb(), detectionSettings()), []);
  });
});
