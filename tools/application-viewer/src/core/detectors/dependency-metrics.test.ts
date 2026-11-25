import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ModelBuilder, RelationshipKind } from '../model/index.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { dependencyMetrics } from './dependency-metrics.ts';

/** One file per folder with one function `<folder>_fn`; `alone` folders get a file with no references */
function buildCalls(calls: readonly [string, string][], { kind = 'calls', alone = [] }: { kind?: RelationshipKind; alone?: readonly string[] } = {}) {
  const folders = [...new Set([...calls.flat(), ...alone])];
  const fns = new Map(folders.map((folder) => {
    const file = fileInput(`${folder}/${folder}.php`);
    return [folder, { file, fn: symbolInput(file.qualifiedName, `${folder}_fn`) }];
  }));
  return buildModel((builder: ModelBuilder) => {
    for (const { file, fn } of fns.values()) addAll(builder, [file, fn]);
    for (const [from, to] of calls) builder.addRelationship(relationshipInput(fns.get(from)!.fn.id, fns.get(to)!.fn.id, kind));
  });
}

describe('dependency metrics', () => {
  it('has no score when there are no code files', () => {
    assert.deepEqual(dependencyMetrics(buildCalls([]), []), { fileCount: 0, acd: null, relativeAcd: null });
  });

  it('counts each file as depending on itself, so independent files score 1', () => {
    assert.deepEqual(dependencyMetrics(buildCalls([], { alone: ['a', 'b'] }), []), { fileCount: 2, acd: 1, relativeAcd: 0.5 });
  });

  it('counts indirect dependencies along a chain', () => {
    // a reaches 3 (a, b, c), b reaches 2, c reaches 1: 6 / 3 files
    assert.deepEqual(dependencyMetrics(buildCalls([['a', 'b'], ['b', 'c']]), []), { fileCount: 3, acd: 2, relativeAcd: 2 / 3 });
  });

  it('counts every file in a cycle as reaching the whole cycle', () => {
    assert.equal(dependencyMetrics(buildCalls([['a', 'b'], ['b', 'a']]), []).acd, 2);
  });

  it('includes files with no dependencies in the count', () => {
    // a reaches 2, b 1, c 1: 4 / 3 files
    assert.deepEqual(dependencyMetrics(buildCalls([['a', 'b']], { alone: ['c'] }), []), { fileCount: 3, acd: 4 / 3, relativeAcd: 4 / 9 });
  });

  it('does not count an event as a dependency, as the cycle detector does not', () => {
    assert.equal(dependencyMetrics(buildCalls([['a', 'b']], { kind: 'triggers' }), []).acd, 1);
  });

  it('leaves out a composition root\'s wiring, as the cycle detector does', () => {
    assert.equal(dependencyMetrics(buildCalls([['boot', 'a'], ['boot', 'b']]), ['boot_fn']).acd, 1);
  });
});
