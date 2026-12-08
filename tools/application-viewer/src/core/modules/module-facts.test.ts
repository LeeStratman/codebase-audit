import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileElementId, symbolElementId } from '../model/index.ts';
import type { CodeModel, ElementInput, ModelBuilder, RelationshipInput } from '../model/index.ts';
import { addAll, architectureFacts, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { DEFAULT_MIN_UNITS, detectModules } from './detect-modules.ts';
import { moduleFacts } from './module-facts.ts';
import { resolveSurfaces } from './resolve-surfaces.ts';
import type { ModuleFact } from './types.ts';

const OPTIONS = { minUnits: DEFAULT_MIN_UNITS };

function phpClass(path: string, name: string): ElementInput[] {
  return [fileInput(path), symbolInput(path, name, { kind: 'class', parentId: fileElementId('php', path) })];
}

function classId(path: string, name: string) {
  return symbolElementId('php', path, name);
}

/** A module at src/<name> with a public face and one class in a subfolder */
function moduleFiles(name: string): ElementInput[] {
  return [
    ...phpClass(`src/${name}/Face.php`, `${name}Face`),
    ...phpClass(`src/${name}/Second.php`, `${name}Second`),
    ...phpClass(`src/${name}/Third.php`, `${name}Third`),
    ...phpClass(`src/${name}/Internal/Hidden.php`, `${name}Hidden`),
  ];
}

function factsOf(elements: readonly ElementInput[], relationships: readonly RelationshipInput[] = [], compositionRoots: readonly string[] = []) {
  const model: CodeModel = buildModel((builder: ModelBuilder) => {
    addAll(builder, elements);
    for (const relationship of relationships) builder.addRelationship(relationship);
  });
  const candidates = detectModules(model, [], [], OPTIONS);
  const surfaces = resolveSurfaces(model, candidates, architectureFacts(), []);
  const facts = moduleFacts(model, candidates, surfaces, compositionRoots);
  return { facts, byName: new Map(facts.modules.map((module: ModuleFact) => [module.name, module])) };
}

describe('moduleFacts', () => {
  it('tells a reference that lands on the surface from one that reaches an internal', () => {
    const { byName, facts } = factsOf([...moduleFiles('Billing'), ...moduleFiles('Http')], [
      relationshipInput(classId('src/Http/Face.php', 'HttpFace'), classId('src/Billing/Face.php', 'BillingFace'), 'calls', 7),
      relationshipInput(classId('src/Http/Face.php', 'HttpFace'), classId('src/Billing/Internal/Hidden.php', 'BillingHidden'), 'calls', 9),
    ]);

    assert.deepEqual(byName.get('Billing')!.inbound, { onSurface: 1, onInternals: 1 });
    assert.deepEqual(byName.get('Http')!.outbound, { onSurface: 1, onInternals: 1, inCycle: 0, breaking: 1 });
    assert.deepEqual(facts.breaks.map((found) => [found.fromModuleId, found.toModuleId, found.location.startLine]), [
      ['mod:src/Http', 'mod:src/Billing', 9],
    ], 'the break names the line to go and look at');
  });

  it('counts a reference inside a module as its own business', () => {
    const { byName } = factsOf(moduleFiles('Billing'), [
      relationshipInput(classId('src/Billing/Face.php', 'BillingFace'), classId('src/Billing/Internal/Hidden.php', 'BillingHidden')),
    ]);

    assert.equal(byName.get('Billing')!.internal.references, 1);
    assert.deepEqual(byName.get('Billing')!.inbound, { onSurface: 0, onInternals: 0 });
  });

  it('leaves a composition root’s wiring out: connecting everything is its job', () => {
    const wiring = [
      relationshipInput(classId('src/Boot/Face.php', 'BootFace'), classId('src/Billing/Internal/Hidden.php', 'BillingHidden')),
    ];
    const elements = [...moduleFiles('Billing'), ...moduleFiles('Boot')];

    assert.equal(factsOf(elements, wiring).byName.get('Billing')!.inbound.onInternals, 1);
    assert.equal(factsOf(elements, wiring, ['BootFace']).byName.get('Billing')!.inbound.onInternals, 0);
  });

  it('names the modules a module cannot be separated from', () => {
    const { byName } = factsOf([...moduleFiles('Billing'), ...moduleFiles('Http')], [
      relationshipInput(classId('src/Http/Face.php', 'HttpFace'), classId('src/Billing/Face.php', 'BillingFace')),
      relationshipInput(classId('src/Billing/Second.php', 'BillingSecond'), classId('src/Http/Face.php', 'HttpFace')),
    ]);

    assert.deepEqual(byName.get('Billing')!.cycleWith, ['mod:src/Http']);
    assert.equal(byName.get('Billing')!.outbound.inCycle, 1);
    assert.equal(byName.get('Billing')!.outbound.breaking, 1, 'a reference into a module it is tangled with breaks containment, public or not');
    assert.equal(byName.get('Billing')!.outbound.onInternals, 0, 'and it landed on that module\u2019s surface');
  });

  it('marks a module of nothing but interfaces and type aliases as all contract', () => {
    const elements = ['A', 'B', 'C'].flatMap((name) => {
      const path = `src/types/${name}.ts`;
      return [fileInput(path), symbolInput(path, name, { kind: 'interface', parentId: fileElementId('ts', path) })];
    });
    const { byName } = factsOf([...elements, fileInput('src/types/helpers.ts')]);

    assert.equal(byName.get('types')!.contractsOnly, true, 'a file of type aliases leaves no element of its own, and is not implementation');
  });

  it('does not call a module with code beside its interfaces all contract', () => {
    const elements = ['A', 'B'].flatMap((name) => {
      const path = `src/mixed/${name}.ts`;
      return [fileInput(path), symbolInput(path, name, { kind: 'interface', parentId: fileElementId('ts', path) })];
    });
    const { byName } = factsOf([...elements, ...phpClass('src/mixed/Service.php', 'Service')]);

    assert.equal(byName.get('mixed')!.contractsOnly, false);
  });

  it('counts the lines that belong to no module', () => {
    const { facts } = factsOf([...moduleFiles('Billing'), ...phpClass('src/stray.php', 'Stray')]);

    assert.equal(facts.totals.modules, 1);
    assert.equal(facts.totals.unassignedLines, 10, 'one class of ten lines sits outside every module');
    assert.equal(facts.totals.lines, 50);
  });

  it('counts the surface it found and why each entry is on it', () => {
    const { byName } = factsOf(moduleFiles('Billing'));
    const billing = byName.get('Billing')!;

    assert.equal(billing.surface.units, 3);
    assert.deepEqual(billing.unitKinds, { class: 4 });
    assert.equal(billing.contractsOnly, false);
    assert.deepEqual(billing.surface.reasons, { 'public-type': 3 });
    assert.equal(billing.internal.lines, 10);
  });

  it('says what kinds the units on the surface are, which the module\u2019s own kinds do not', () => {
    const contract = 'src/Billing/Internal/Contract.php';
    const { byName } = factsOf([
      ...moduleFiles('Billing'),
      fileInput(contract),
      symbolInput(contract, 'BillingContract', { kind: 'interface', parentId: fileElementId('php', contract) }),
    ]);
    const billing = byName.get('Billing')!;

    assert.deepEqual(billing.unitKinds, { class: 4, interface: 1 });
    assert.equal(billing.surface.units, 4, 'the three at its root, and the interface wherever it sits');
    assert.deepEqual(billing.surface.unitKinds, { class: 3, interface: 1 },
      'a published contract offers no implementation, so the split says how much of the surface can be called');
  });
});
