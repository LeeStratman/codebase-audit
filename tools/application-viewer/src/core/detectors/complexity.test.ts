import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementInput } from '../model/index.ts';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { complexityDetector } from './complexity.ts';

const PATH = 'inc/report.php';
const FILE = fileInput(PATH, 2_000);
const SETTINGS = detectionSettings({
  thresholds: { cyclomaticComplexity: 10, functionLines: 60, classLines: 500, fanOut: 2, crap: 30 },
});

function detectFor(elements: readonly ElementInput[], populate?: Parameters<typeof buildModel>[0]) {
  const model = buildModel((builder) => {
    addAll(builder, [FILE, ...elements]);
    populate?.(builder);
  });
  return complexityDetector.detect(model, SETTINGS);
}

describe('complexity detector', () => {
  it('flags a function whose cyclomatic complexity exceeds the threshold', () => {
    const tangled = symbolInput(PATH, 'build_report', { cyclomaticComplexity: 11 });

    const [issue] = detectFor([tangled]);

    assert.deepEqual(
      issue?.kind === 'complexity-hotspot' && { metric: issue.metric, value: issue.value, threshold: issue.threshold },
      { metric: 'cyclomaticComplexity', value: 11, threshold: 10 },
    );
  });

  it('does not flag a value equal to the threshold', () => {
    const borderline = symbolInput(PATH, 'build_report', { cyclomaticComplexity: 10 });

    assert.deepEqual(detectFor([borderline]), []);
  });

  it('applies the function length threshold to methods', () => {
    const longMethod = symbolInput(PATH, 'Report::render', { kind: 'method', lines: 61 });

    assert.deepEqual(detectFor([longMethod]).map((issue) => issue.id), ['complexity-hotspot:functionLines:php:inc/report.php#Report::render']);
  });

  it('applies the class length threshold to classes', () => {
    const bigClass = symbolInput(PATH, 'Report', { kind: 'class', lines: 501 });

    assert.equal(detectFor([bigClass])[0]?.message, 'Report has a length of 501 (threshold 500)');
  });

  it('does not apply length thresholds to files', () => {
    assert.deepEqual(detectFor([]), []);
  });

  it('flags a function that depends on more elements than the fan-out threshold', () => {
    const hub = symbolInput(PATH, 'hub');
    const targets = ['a', 'b', 'c'].map((name) => symbolInput(PATH, name));

    const issues = detectFor([hub, ...targets], (builder) => {
      for (const target of targets) builder.addRelationship(relationshipInput(hub.id, target.id));
    });

    assert.deepEqual(issues.map((issue) => issue.id), ['complexity-hotspot:fanOut:php:inc/report.php#hub']);
  });

  it('does not flag the fan-out of a composition root or its members', () => {
    const plugin = symbolInput(PATH, 'Plugin', { kind: 'class' });
    const registerAll = symbolInput(PATH, 'Plugin::register_all', { kind: 'method', parentId: plugin.id });
    const targets = ['a', 'b', 'c'].map((name) => symbolInput(PATH, name));
    const model = buildModel((builder) => {
      addAll(builder, [FILE, plugin, registerAll, ...targets]);
      for (const target of targets) builder.addRelationship(relationshipInput(registerAll.id, target.id));
    });

    const issues = complexityDetector.detect(model, { ...SETTINGS, compositionRoots: ['Plugin'] });

    assert.deepEqual(issues, []);
  });
});
