import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileElementId, symbolElementId } from '../model/index.ts';
import type { CodeModel, ElementInput, ModelBuilder, RelationshipInput } from '../model/index.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { compareClusters } from './compare-clusters.ts';
import { DEFAULT_MIN_UNITS, detectModules } from './detect-modules.ts';

const OPTIONS = { minUnits: DEFAULT_MIN_UNITS };

function phpClass(path: string, name: string): ElementInput[] {
  return [fileInput(path), symbolInput(path, name, { kind: 'class', parentId: fileElementId('php', path) })];
}

function classId(path: string, name: string) {
  return symbolElementId('php', path, name);
}

function moduleFiles(name: string, count = 3): ElementInput[] {
  return Array.from({ length: count }, (_, index) => phpClass(`src/${name}/C${index}.php`, `${name}C${index}`)).flat();
}

function unit(name: string, index: number) {
  return classId(`src/${name}/C${index}.php`, `${name}C${index}`);
}

function comparisonOf(elements: readonly ElementInput[], relationships: readonly RelationshipInput[]) {
  const model: CodeModel = buildModel((builder: ModelBuilder) => {
    addAll(builder, elements);
    for (const relationship of relationships) builder.addRelationship(relationship);
  });
  return compareClusters(model, detectModules(model, [], [], OPTIONS), []);
}

/** `count` references from module `from`'s first class to module `to`'s first class */
function crossing(from: string, to: string, count: number): RelationshipInput[] {
  return Array.from({ length: count }, (_, index) => relationshipInput(unit(from, 0), unit(to, 0), 'calls', index + 1));
}

describe('compareClusters', () => {
  it('reports two modules the graph treats as one', () => {
    const found = comparisonOf([...moduleFiles('Billing'), ...moduleFiles('Invoices'), ...moduleFiles('Other')], [
      ...crossing('Billing', 'Invoices', 12),
      ...crossing('Billing', 'Other', 1),
    ]);

    assert.deepEqual(found.disagreements, [
      { kind: 'should-merge', moduleIds: ['mod:src/Billing', 'mod:src/Invoices'], edgesBetween: 12, edgesOutside: 1 },
    ]);
  });

  it('stays quiet about a pair that talks to the rest of the repository more', () => {
    const found = comparisonOf([...moduleFiles('Billing'), ...moduleFiles('Invoices'), ...moduleFiles('Other')], [
      ...crossing('Billing', 'Invoices', 10),
      ...crossing('Billing', 'Other', 8),
      ...crossing('Invoices', 'Other', 8),
    ]);

    assert.deepEqual(found.disagreements.filter((found_) => found_.kind === 'should-merge'), []);
  });

  it('says nothing about a single import between two modules', () => {
    const found = comparisonOf([...moduleFiles('Billing'), ...moduleFiles('Invoices')], crossing('Billing', 'Invoices', 2));

    assert.deepEqual(found.disagreements, [], 'two references is a dependency, not a merged module');
  });

  it('reports a module holding parts that never reference each other', () => {
    const found = comparisonOf(moduleFiles('Billing', 6), [
      relationshipInput(unit('Billing', 0), unit('Billing', 1)),
      relationshipInput(unit('Billing', 1), unit('Billing', 2)),
      relationshipInput(unit('Billing', 3), unit('Billing', 4)),
      relationshipInput(unit('Billing', 4), unit('Billing', 5)),
    ]);

    assert.deepEqual(found.disagreements, [{
      kind: 'should-split',
      moduleId: 'mod:src/Billing',
      parts: [
        [unit('Billing', 0), unit('Billing', 1), unit('Billing', 2)],
        [unit('Billing', 3), unit('Billing', 4), unit('Billing', 5)],
      ],
      edgesBetween: 0,
    }]);
  });

  it('does not call a part smaller than a module a split', () => {
    const found = comparisonOf(moduleFiles('Billing', 5), [
      relationshipInput(unit('Billing', 0), unit('Billing', 1)),
      relationshipInput(unit('Billing', 1), unit('Billing', 2)),
      relationshipInput(unit('Billing', 3), unit('Billing', 4)),
    ]);

    assert.deepEqual(found.disagreements, [], 'two classes on their own are loose ends, not a second module');
  });

  it('puts modules the graph merges in one cluster and leaves the rest alone', () => {
    const found = comparisonOf([...moduleFiles('Billing'), ...moduleFiles('Invoices'), ...moduleFiles('Other')], [
      ...crossing('Billing', 'Invoices', 12),
    ]);

    assert.deepEqual(found.clusters, [['mod:src/Billing', 'mod:src/Invoices'], ['mod:src/Other']]);
  });
});
