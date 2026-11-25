import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { symbolInput } from '../test-support/model-fixture.ts';
import { coverageMetrics } from './coverage-metrics.ts';

const complexFunction = symbolInput('inc/report.php', 'build_report', { cyclomaticComplexity: 10 });

describe('coverageMetrics', () => {
  it('scores an untested function as complexity² + complexity', () => {
    assert.deepEqual(coverageMetrics(complexFunction, () => ({ coverable: 4, covered: 0 })), { lineCoverage: 0, crap: 110 });
  });

  it('scores a fully tested function as its complexity', () => {
    assert.deepEqual(coverageMetrics(complexFunction, () => ({ coverable: 4, covered: 4 })), { lineCoverage: 1, crap: 10 });
  });

  it('scores partial coverage by the cube of what is untested', () => {
    assert.deepEqual(coverageMetrics(complexFunction, () => ({ coverable: 4, covered: 2 })), { lineCoverage: 0.5, crap: 22.5 });
  });

  it('gives no score when the coverage data does not cover the function', () => {
    assert.deepEqual(
      [coverageMetrics(complexFunction, () => undefined), coverageMetrics(complexFunction, () => ({ coverable: 0, covered: 0 })), coverageMetrics(complexFunction, undefined)],
      [{}, {}, {}],
    );
  });

  it('gives no score to elements without a complexity, such as classes', () => {
    const type = symbolInput('inc/report.php', 'Report', { kind: 'class' });

    assert.deepEqual(coverageMetrics(type, () => ({ coverable: 4, covered: 0 })), {});
  });
});
