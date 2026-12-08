import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileElementId, symbolElementId } from '../model/index.ts';
import type { ArchitectureFacts, CodeModel, ElementId, ElementInput, ModelBuilder, RelationshipInput } from '../model/index.ts';
import type { StructureUnit } from '../structure/types.ts';
import { addAll, architectureFacts, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { DEFAULT_MIN_UNITS, detectModules } from './detect-modules.ts';
import { resolveSurfaces } from './resolve-surfaces.ts';
import type { SurfaceEntry } from './types.ts';

const OPTIONS = { minUnits: DEFAULT_MIN_UNITS };
const LOCATION = { path: 'x', startLine: 1, endLine: 1 };

function phpClass(path: string, name: string): ElementInput[] {
  return [fileInput(path), symbolInput(path, name, { kind: 'class', parentId: fileElementId('php', path) })];
}

function modelOf(elements: readonly ElementInput[], relationships: readonly RelationshipInput[] = []): CodeModel {
  return buildModel((builder: ModelBuilder) => {
    addAll(builder, elements);
    for (const relationship of relationships) builder.addRelationship(relationship);
  });
}

function surfaceOf(
  elements: readonly ElementInput[],
  architecture: ArchitectureFacts = architectureFacts(),
  declared: readonly StructureUnit[] = [],
  declaredEntryFiles: readonly string[] = [],
  relationships: readonly RelationshipInput[] = [],
): { names: string[]; entries: readonly SurfaceEntry[]; surfaceLines: number; internalLines: number } {
  const model = modelOf(elements, relationships);
  const candidates = detectModules(model, [], declared, OPTIONS);
  const [surface] = resolveSurfaces(model, candidates, architecture, declared, declaredEntryFiles);
  return {
    names: surface!.entries.map((entry) => `${model.get(entry.elementId)!.name}:${entry.reason}`).sort(),
    entries: surface!.entries,
    surfaceLines: surface!.surfaceLines,
    internalLines: surface!.internalLines,
  };
}

describe('resolveSurfaces', () => {
  it('puts a PHP type at the module root on the surface and keeps a subfolder behind it', () => {
    const found = surfaceOf([
      ...phpClass('src/Billing/Invoice.php', 'Invoice'),
      ...phpClass('src/Billing/Money.php', 'Money'),
      ...phpClass('src/Billing/Ledger.php', 'Ledger'),
      ...phpClass('src/Billing/Internal/Db.php', 'Db'),
    ]);

    assert.deepEqual(found.names, ['Invoice:public-type', 'Ledger:public-type', 'Money:public-type']);
    assert.equal(found.surfaceLines, 30);
    assert.equal(found.internalLines, 10, 'the subfolder class is implementation');
  });

  it('puts an interface on the surface wherever it sits', () => {
    const path = 'src/Billing/Internal/PaymentGateway.php';
    const found = surfaceOf([
      ...phpClass('src/Billing/Invoice.php', 'Invoice'),
      ...phpClass('src/Billing/Money.php', 'Money'),
      ...phpClass('src/Billing/Ledger.php', 'Ledger'),
      fileInput(path),
      symbolInput(path, 'PaymentGateway', { kind: 'interface', parentId: fileElementId('php', path) }),
    ]);

    assert.ok(found.names.includes('PaymentGateway:public-type'), 'a published contract is public wherever it is declared');
  });

  it('publishes a surface type’s public members and hides what it keeps private', () => {
    const path = 'src/Billing/Invoice.php';
    const invoiceId = symbolElementId('php', path, 'Invoice');
    const found = surfaceOf([
      ...phpClass('src/Billing/Money.php', 'Money'),
      ...phpClass('src/Billing/Ledger.php', 'Ledger'),
      fileInput(path),
      symbolInput(path, 'Invoice', { kind: 'class', parentId: fileElementId('php', path) }),
      { ...symbolInput(path, 'Invoice::total', { kind: 'method', parentId: invoiceId }), visibility: 'public' },
      { ...symbolInput(path, 'Invoice::recalculate', { kind: 'method', parentId: invoiceId }), visibility: 'private' },
    ]);

    assert.ok(found.names.includes('total:public-member'));
    assert.ok(!found.names.some((name) => name.startsWith('recalculate')), 'a private method is not offered to anyone');
  });

  it('puts an exported TS declaration on the surface and leaves an unexported one behind', () => {
    const root = 'src/ui/Button.ts';
    const inner = 'src/ui/internal/measure.ts';
    const found = surfaceOf([
      fileInput(root),
      { ...symbolInput(root, 'Button', { kind: 'class', parentId: fileElementId('ts', root) }), exportedAs: 'Button' },
      fileInput('src/ui/Card.ts'),
      { ...symbolInput('src/ui/Card.ts', 'Card', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Card.ts') }), exportedAs: 'Card' },
      fileInput('src/ui/Modal.ts'),
      symbolInput('src/ui/Modal.ts', 'Modal', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Modal.ts') }),
      fileInput(inner),
      { ...symbolInput(inner, 'measure', { kind: 'function', parentId: fileElementId('ts', inner) }), exportedAs: 'measure' },
    ]);

    assert.deepEqual(found.names, ['Button:export', 'Card:export', 'Modal:public-type']);
  });

  it('leaves an unexported TS interface behind: no other file can name it', () => {
    const inner = 'src/ui/internal/Tooltip.tsx';
    const found = surfaceOf([
      fileInput('src/ui/Button.ts'),
      { ...symbolInput('src/ui/Button.ts', 'Button', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Button.ts') }), exportedAs: 'Button' },
      fileInput('src/ui/Card.ts'),
      { ...symbolInput('src/ui/Card.ts', 'Card', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Card.ts') }), exportedAs: 'Card' },
      fileInput('src/ui/Modal.ts'),
      { ...symbolInput('src/ui/Modal.ts', 'Modal', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Modal.ts') }), exportedAs: 'Modal' },
      fileInput(inner),
      symbolInput(inner, 'TooltipProps', { kind: 'interface', parentId: fileElementId('ts', inner) }),
    ]);

    assert.ok(!found.names.some((name) => name.startsWith('TooltipProps')),
      'a prop type the file keeps to itself is implementation, not the module\u2019s contract');
  });

  it('keeps an exported TS interface a barrel republishes on the surface', () => {
    const inner = 'src/ui/internal/Tooltip.tsx';
    const found = surfaceOf([
      fileInput('src/ui/Button.ts'),
      { ...symbolInput('src/ui/Button.ts', 'Button', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Button.ts') }), exportedAs: 'Button' },
      fileInput('src/ui/Card.ts'),
      { ...symbolInput('src/ui/Card.ts', 'Card', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Card.ts') }), exportedAs: 'Card' },
      fileInput('src/ui/Modal.ts'),
      { ...symbolInput('src/ui/Modal.ts', 'Modal', { kind: 'class', parentId: fileElementId('ts', 'src/ui/Modal.ts') }), exportedAs: 'Modal' },
      fileInput(inner),
      { ...symbolInput(inner, 'TooltipProps', { kind: 'interface', parentId: fileElementId('ts', inner) }),
        exportedAs: 'TooltipProps', published: true },
    ]);

    assert.ok(found.names.includes('TooltipProps:export'), 'a contract the module republishes is part of what it offers');
  });

  it('keeps a subfolder export off the surface when no barrel republishes it', () => {
    const barrelled = 'src/ui/internal/Tooltip.ts';
    const found = surfaceOf([
      ...phpClass('src/ui/A.php', 'A'),
      ...phpClass('src/ui/B.php', 'B'),
      ...phpClass('src/ui/C.php', 'C'),
      fileInput('src/ui/index.ts'),
      fileInput(barrelled),
      { ...symbolInput(barrelled, 'Tooltip', { kind: 'class', parentId: fileElementId('ts', barrelled) }), exportedAs: 'Tooltip' },
    ]);

    assert.ok(!found.names.includes('Tooltip:export'), 'inside a module a name has to be exported to be used at all');
  });

  it('puts a declaration a barrel republishes on the surface however deep it sits', () => {
    const barrelled = 'src/ui/internal/Tooltip.ts';
    const found = surfaceOf([
      ...phpClass('src/ui/A.php', 'A'),
      ...phpClass('src/ui/B.php', 'B'),
      ...phpClass('src/ui/C.php', 'C'),
      fileInput('src/ui/index.ts'),
      fileInput(barrelled),
      {
        ...symbolInput(barrelled, 'Tooltip', { kind: 'class', parentId: fileElementId('ts', barrelled) }),
        exportedAs: 'Tooltip', published: true,
      },
    ]);

    assert.ok(found.names.includes('Tooltip:export'), 'the barrel offers it by name, so outside code reaches it');
  });

  it('puts the module’s own barrel on its surface and keeps a deeper one behind it', () => {
    const found = surfaceOf([
      ...phpClass('src/ui/A.php', 'A'),
      ...phpClass('src/ui/B.php', 'B'),
      ...phpClass('src/ui/C.php', 'C'),
      fileInput('src/ui/index.ts'),
      fileInput('src/ui/internal/index.ts'),
    ]);

    assert.ok(found.names.includes('index.ts:export'), 'the root barrel exists to be imported from outside');
    assert.equal(found.names.filter((name) => name === 'index.ts:export').length, 1,
      'the subfolder barrel is that folder’s face, not the module’s');
  });

  it('puts a file on the surface when a barrel publishes the functions it declares', () => {
    const dates = 'src/date-utils/format.ts';
    const found = surfaceOf([
      fileInput('src/date-utils/index.ts'),
      fileInput(dates),
      {
        ...symbolInput(dates, 'formatMatchTime', { kind: 'function', parentId: fileElementId('ts', dates) }),
        exportedAs: 'formatMatchTime', published: true,
      },
      fileInput('src/date-utils/parse.ts'),
    ]);

    assert.ok(found.names.includes('format.ts:export'),
      'the file is the unit when it declares no type, so publishing its functions puts it on the surface');
  });

  it('puts the root barrel on the surface even when it declares a type of its own', () => {
    const barrel = 'src/types/index.ts';
    const found = surfaceOf([
      ...phpClass('src/types/A.php', 'A'),
      ...phpClass('src/types/B.php', 'B'),
      ...phpClass('src/types/C.php', 'C'),
      fileInput(barrel),
      symbolInput(barrel, 'QueryOptions', { kind: 'interface', parentId: fileElementId('ts', barrel) }),
    ]);

    assert.ok(found.names.includes('index.ts:export'),
      'declaring an interface makes the barrel no longer a unit, and it is still the module’s face');
  });

  it('puts a file the package manifest declares as a way in on the surface', () => {
    const subpath = 'src/ui/types/index.ts';
    const found = surfaceOf([
      ...phpClass('src/ui/A.php', 'A'),
      ...phpClass('src/ui/B.php', 'B'),
      ...phpClass('src/ui/C.php', 'C'),
      fileInput(subpath),
      fileInput('src/ui/internal/helper.ts'),
    ], architectureFacts(), [], [subpath]);

    assert.ok(found.names.includes('index.ts:entry-file'),
      'an exports subpath is as published as the package’s own name, so reaching it is not reaching past');
    assert.ok(!found.names.includes('helper.ts:entry-file'), 'a file the manifest does not offer stays behind the boundary');
  });

  it('publishes a method a surface type inherits from a base it keeps to itself', () => {
    const basePath = 'src/repo/internal/BaseRepo.php';
    const baseId = symbolElementId('php', basePath, 'BaseRepo');
    const found = surfaceOf([
      ...phpClass('src/repo/Repo.php', 'Repo'),
      ...phpClass('src/repo/Other.php', 'Other'),
      ...phpClass('src/repo/Third.php', 'Third'),
      fileInput(basePath),
      symbolInput(basePath, 'BaseRepo', { kind: 'class', parentId: fileElementId('php', basePath) }),
      { ...symbolInput(basePath, 'BaseRepo::findById', { kind: 'method', parentId: baseId }), visibility: 'public' },
      { ...symbolInput(basePath, 'BaseRepo::connect', { kind: 'method', parentId: baseId }), visibility: 'private' },
    ], architectureFacts(), [], [], [
      relationshipInput(symbolElementId('php', 'src/repo/Repo.php', 'Repo'), baseId, 'extends'),
    ]);

    assert.ok(found.names.includes('findById:public-member'),
      'calling it through the published class is not reaching past the boundary');
    assert.ok(!found.names.some((name) => name.startsWith('connect')), 'what the base keeps private stays hidden');
  });

  it('puts a hook callback on the surface even when its type is implementation', () => {
    const path = 'src/Billing/Internal/Listener.php';
    const listenerId = symbolElementId('php', path, 'Listener');
    const architecture = architectureFacts({ heardEvents: [{ hook: 'init', listenerId, location: LOCATION }] });
    const found = surfaceOf([
      ...phpClass('src/Billing/Invoice.php', 'Invoice'),
      ...phpClass('src/Billing/Money.php', 'Money'),
      ...phpClass('src/Billing/Ledger.php', 'Ledger'),
      fileInput(path),
      symbolInput(path, 'Listener', { kind: 'class', parentId: fileElementId('php', path) }),
    ], architecture);

    assert.ok(found.names.includes('Listener:hook-callback'), 'the framework reaches it, so it is reachable');
  });

  it('puts a type at a declared module\'s root on the surface', () => {
    const declared: StructureUnit[] = [{ name: 'Billing', include: ['src/Billing/**'] }];
    const found = surfaceOf([
      ...phpClass('src/Billing/Invoice.php', 'Invoice'),
      ...phpClass('src/Billing/Money.php', 'Money'),
      ...phpClass('src/Billing/Internal/Db.php', 'Db'),
    ], architectureFacts(), declared);

    assert.deepEqual(found.names, ['Invoice:public-type', 'Money:public-type'], 'a declared module keeps the placement convention');
  });

  it('takes a declared interface glob at its word', () => {
    const declared: StructureUnit[] = [{ name: 'Billing', include: ['src/Billing/**'], interface: ['src/Billing/Api/**'] }];
    const found = surfaceOf([
      ...phpClass('src/Billing/Api/Facade.php', 'Facade'),
      ...phpClass('src/Billing/Invoice.php', 'Invoice'),
      ...phpClass('src/Billing/Money.php', 'Money'),
    ], architectureFacts(), declared);

    assert.deepEqual(found.names, ['Facade:declared-interface'], 'the declaration overrides the convention');
  });

  it('gives a module of plain script files no surface at all', () => {
    const found = surfaceOf([fileInput('includes/setup.php'), fileInput('includes/menu.php'), fileInput('includes/ajax.php')]);

    assert.deepEqual(found.names, [], 'procedural code declares nothing callable, which is the finding');
    assert.equal(found.internalLines, 30);
  });
});
