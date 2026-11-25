import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moduleElementId } from '../model/index.ts';
import type { ModelBuilder, RelationshipKind } from '../model/index.ts';
import { detectionSettings } from '../test-support/detection-fixture.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { cycleDetector } from './cycles.ts';

/** One file per folder, each with one function `<folder>_fn` */
function functionIn(folder: string) {
  const file = fileInput(`${folder}/${folder}.php`);
  return { file, fn: symbolInput(file.qualifiedName, `${folder}_fn`) };
}

function buildCalls(calls: readonly [string, string][], kind: RelationshipKind = 'calls', events: readonly [string, string][] = []) {
  const folders = [...new Set([...calls, ...events].flat())];
  const fns = new Map(folders.map((folder) => [folder, functionIn(folder)]));
  return buildModel((builder: ModelBuilder) => {
    for (const { file, fn } of fns.values()) addAll(builder, [file, fn]);
    for (const [from, to] of calls) builder.addRelationship(relationshipInput(fns.get(from)!.fn.id, fns.get(to)!.fn.id, kind));
    for (const [from, to] of events) builder.addRelationship(relationshipInput(fns.get(from)!.fn.id, fns.get(to)!.fn.id, 'triggers'));
  });
}

function detect(calls: readonly [string, string][], events: readonly [string, string][] = []) {
  return cycleDetector.detect(buildCalls(calls, 'calls', events), detectionSettings());
}

describe('cycle detector', () => {
  it('does not close a loop through a composition root, which depends on everything by design', () => {
    const issues = cycleDetector.detect(buildCalls([['boot', 'admin'], ['admin', 'boot']]), detectionSettings({ compositionRoots: ['boot_fn'] }));

    assert.deepEqual(issues, []);
  });

  it('reports nothing for one-way dependencies', () => {
    assert.deepEqual(detect([['shop', 'pricing']]), []);
  });

  it('does not close a loop through an event, since firing code does not depend on its listeners', () => {
    assert.deepEqual(detect([['notify', 'shop']], [['shop', 'notify']]), []);
  });

  it('still reports a loop of calls that also carries an event', () => {
    assert.equal(detect([['shop', 'pricing'], ['pricing', 'shop']], [['shop', 'pricing']]).length, 2);
  });

  it('reports a module cycle starting from the lowest module id', () => {
    const issues = detect([['shop', 'pricing'], ['pricing', 'shop']]);

    const moduleCycle = issues.find((issue) => issue.kind === 'cycle' && issue.level === 'module');
    assert.deepEqual(moduleCycle?.kind === 'cycle' && moduleCycle.elementIds, [moduleElementId('php', 'pricing'), moduleElementId('php', 'shop')]);
  });

  it('reports the same loop at file level', () => {
    const issues = detect([['shop', 'pricing'], ['pricing', 'shop']]);

    assert.deepEqual(issues.map((issue) => issue.kind === 'cycle' && issue.level), ['module', 'file']);
  });

  it('includes every relationship along the loop', () => {
    const issues = detect([['shop', 'pricing'], ['pricing', 'shop']]);

    assert.equal(issues[0]?.kind === 'cycle' && issues[0].relationshipIds.length, 2);
  });

  it('names the loop in the message', () => {
    const [moduleCycle] = detect([['shop', 'pricing'], ['pricing', 'shop']]);

    assert.equal(moduleCycle?.message, 'Circular dependency between modules: pricing → shop → pricing');
  });

  it('notes the group size when the group is larger than the reported loop', () => {
    const [moduleCycle] = detect([['a', 'b'], ['b', 'a'], ['b', 'c'], ['c', 'b']]);

    assert.match(moduleCycle?.message ?? '', /part of a group of 3 mutually dependent modules/);
  });
});
