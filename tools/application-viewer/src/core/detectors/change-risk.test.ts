import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createModelBuilder } from '../model/index.ts';
import type { CoverageLookup } from '../model/index.ts';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, fileInput, FOLDER_MODULES, symbolInput } from '../test-support/model-fixture.ts';
import { changeRiskDetector } from './change-risk.ts';

const PATH = 'inc/report.php';

function detectWith(coverage: CoverageLookup | undefined, threshold = 30) {
  const builder = createModelBuilder();
  addAll(builder, [fileInput(PATH, 200), symbolInput(PATH, 'build_report', { cyclomaticComplexity: 8 })]);
  return changeRiskDetector.detect(builder.freeze(FOLDER_MODULES, coverage ? { coverage } : {}), detectionSettings({ thresholds: { ...detectionSettings().thresholds, crap: threshold } }));
}

describe('change-risk detector', () => {
  it('flags a complex function with little test coverage', () => {
    const [issue] = detectWith(() => ({ coverable: 10, covered: 1 }));

    assert.equal(issue?.message, 'build_report has a CRAP score of 54.66 (complexity 8, 10% of lines tested; threshold 30)');
  });

  it('leaves the same function alone once it is well tested', () => {
    assert.deepEqual(detectWith(() => ({ coverable: 10, covered: 9 })), []);
  });

  it('reports nothing without coverage data, rather than treating everything as untested', () => {
    assert.deepEqual(detectWith(undefined), []);
  });
});
