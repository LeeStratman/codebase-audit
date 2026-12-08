import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileElementId } from '../model/index.ts';
import type { CodeModel, ElementInput, ModelBuilder } from '../model/index.ts';
import type { ManifestFact } from '../conventions/index.ts';
import { addAll, buildModel, fileInput, symbolInput } from '../test-support/model-fixture.ts';
import { DEFAULT_MIN_UNITS, detectModules } from './detect-modules.ts';

const OPTIONS = { minUnits: DEFAULT_MIN_UNITS };

function classesIn(folder: string, names: readonly string[], namespace?: string): ElementInput[] {
  return names.flatMap((name) => {
    const path = `${folder}/${name}.php`;
    const file = { ...fileInput(path), ...(namespace !== undefined && { namespace }) };
    return [file, symbolInput(path, `${namespace ?? ''}${name}`, { kind: 'class', parentId: fileElementId('php', path) })];
  });
}

function modelOf(elements: readonly ElementInput[]): CodeModel {
  return buildModel((builder: ModelBuilder) => addAll(builder, elements));
}

function composer(autoload: { standard: 'psr-4' | 'psr-0'; prefix: string; paths: string[] }[], path = 'composer.json'): ManifestFact {
  return { kind: 'composer-package', path, name: 'acme/app', requires: [], autoload, locked: [], location: { path, startLine: 1, endLine: 1 } };
}

function npm(workspaces: readonly string[], path = 'package.json'): ManifestFact {
  return { kind: 'npm-package', path, name: 'acme', dependencies: [], entries: [], workspaces: [...workspaces], location: { path, startLine: 1, endLine: 1 } };
}

describe('detectModules', () => {
  it('takes the repository at its word when it declares its own modules', () => {
    const model = modelOf([...classesIn('src/Billing', ['Invoice', 'Money']), ...classesIn('src/Http', ['Router'])]);

    const found = detectModules(model, [], [{ name: 'Billing', include: ['src/Billing/**'] }], OPTIONS);

    assert.deepEqual(found.map((module) => [module.name, module.units, module.evidence]), [
      ['Billing', 2, { from: 'declaration', name: 'Billing' }],
    ]);
  });

  it('roots a declared module at the folder its include globs share', () => {
    const model = modelOf([...classesIn('src/Billing', ['Invoice']), ...classesIn('src/Billing/Tax', ['Rate'])]);

    const found = detectModules(model, [], [
      { name: 'Billing', include: ['src/Billing/**'] },
      { name: 'Split', include: ['src/Billing/*.php', 'src/Billing/Tax/**'] },
      { name: 'Everything', include: ['**/*.php'] },
    ], OPTIONS);

    assert.deepEqual(found.map((module) => [module.name, module.root]), [
      ['Billing', 'src/Billing'], ['Split', 'src/Billing'], ['Everything', '.'],
    ], 'the root is a folder, never the module\'s name');
  });

  it('makes a module of each folder one level below a composer autoload path', () => {
    const model = modelOf([
      ...classesIn('src/Billing', ['Invoice', 'Money', 'Ledger']),
      ...classesIn('src/Http', ['Router', 'Request', 'Response']),
    ]);

    const found = detectModules(model, [composer([{ standard: 'psr-4', prefix: 'App\\', paths: ['src/'] }]), npm([])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.name), ['Billing', 'Http']);
    assert.deepEqual(found.map((module) => module.root), ['src/Billing', 'src/Http']);
  });

  it('names a module by the namespace its files agree on', () => {
    const model = modelOf(classesIn('src/Billing', ['Invoice', 'Money', 'Ledger'], 'App\\Billing\\'));

    const [found] = detectModules(model, [composer([{ standard: 'psr-4', prefix: 'App\\', paths: ['src/'] }])], [], OPTIONS);

    assert.deepEqual(found!.evidence, { from: 'namespace', prefix: 'App\\Billing\\' });
  });

  it('leaves a folder too small to be a module out, rather than forcing it into one', () => {
    const model = modelOf([
      ...classesIn('src/Billing', ['Invoice', 'Money', 'Ledger']),
      ...classesIn('src/Util', ['Clock']),
    ]);

    const found = detectModules(model, [composer([{ standard: 'psr-4', prefix: 'App\\', paths: ['src/'] }])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.name), ['Billing']);
  });

  it('makes a module of the anchor itself when the code sits directly in it', () => {
    const model = modelOf(classesIn('includes', ['Plugin', 'Admin', 'Settings']));

    const found = detectModules(model, [], [], OPTIONS);

    assert.deepEqual(found.map((module) => [module.name, module.units]), [['includes', 3]]);
  });

  it('leaves a package\u2019s loose top-level files out once modules sit below it', () => {
    const model = modelOf([
      ...classesIn('src/Billing', ['Invoice', 'Money', 'Ledger']),
      ...classesIn('src', ['Config', 'Bootstrap', 'Container']),
    ]);

    const found = detectModules(model, [composer([{ standard: 'psr-4', prefix: 'App\\', paths: ['src/'] }])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.root), ['src/Billing'],
      'src is a container once Billing is a module, so its own three files belong to none');
  });

  it('keeps a source folder\u2019s own files in its module even once a subfolder qualifies', () => {
    const model = modelOf([
      ...classesIn('components/ui', ['Button', 'Dialog', 'Select']),
      ...classesIn('components', ['MovieCard', 'WatchlistRow', 'GenreFilter']),
    ]);

    const found = detectModules(model, [], [], OPTIONS);

    assert.deepEqual(found.map((module) => [module.root, module.units]), [['components', 3], ['components/ui', 3]],
      'components is a module in its own right, not a container holding only ui');
  });

  it('descends through a folder that only contains another folder', () => {
    const model = modelOf([
      ...classesIn('src/Billing', ['Invoice', 'Money', 'Ledger']),
      ...classesIn('src/Http', ['Router', 'Request', 'Response']),
    ]);

    const found = detectModules(model, [], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.name), ['Billing', 'Http'], 'src holds no code of its own, so it is not the module');
  });

  it('does not make a module of the repository when a manifest sits at its root', () => {
    const model = modelOf([
      ...classesIn('src/Billing', ['Invoice', 'Money', 'Ledger']),
      ...classesIn('src/Http', ['Router', 'Request', 'Response']),
      ...classesIn('scripts/migrate', ['Up', 'Down', 'Seed']),
    ]);

    const found = detectModules(model, [npm([])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.root), ['scripts/migrate', 'src/Billing', 'src/Http'],
      'the root names the repository, so its source folders anchor and the modules sit below them');
  });

  it('treats each package workspace as its own anchor', () => {
    const model = modelOf([
      ...classesIn('packages/ui/src', ['Button', 'Card', 'Modal']),
      ...classesIn('packages/api/src', ['Client', 'Token', 'Retry']),
    ]);

    const found = detectModules(model, [npm(['packages/*'])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.root), ['packages/api/src', 'packages/ui/src']);
    assert.deepEqual(found.map((module) => module.evidence.from), ['manifest', 'manifest']);
  });

  it('says which is which when two modules share a folder name', () => {
    const model = modelOf([
      ...classesIn('packages/ui/Http', ['A', 'B', 'C']),
      ...classesIn('packages/api/Http', ['D', 'E', 'F']),
    ]);

    const found = detectModules(model, [npm(['packages/*'])], [], OPTIONS);

    assert.deepEqual(found.map((module) => module.name), ['packages/api/Http', 'packages/ui/Http']);
  });

  it('finds nothing in a repository with no folder big enough', () => {
    assert.deepEqual(detectModules(modelOf(classesIn('src', ['Only'])), [], [], OPTIONS), []);
  });

  it('counts every unit and line it claims', () => {
    const model = modelOf(classesIn('includes', ['Plugin', 'Admin', 'Settings']));

    const [found] = detectModules(model, [], [], OPTIONS);

    assert.equal(found!.units, 3);
    assert.equal(found!.lines, 30, 'three classes of ten lines each');
    assert.equal(found!.memberIds.length, 3);
  });
});
