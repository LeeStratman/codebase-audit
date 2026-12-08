import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementInput, ModelBuilder, RelationshipKind } from '../model/index.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import { structureFacts } from './structure-facts.ts';
import type { MmiDescription } from './types.ts';

const NONE: MmiDescription = { domainModules: [], layers: [], patterns: [] };

/** A file holding one class; `path` like "billing/InvoiceService.php" */
function classIn(path: string, lines = 10): { file: ElementInput; cls: ElementInput } {
  const file = fileInput(path, lines + 2);
  const name = path.split('/').at(-1)!.replace(/\.php$/, '');
  return { file, cls: symbolInput(path, name, { kind: 'class', lines }) };
}

function model(classes: Record<string, { file: ElementInput; cls: ElementInput }>, links: [string, string, RelationshipKind?][] = [], extra: ElementInput[] = []) {
  return buildModel((builder: ModelBuilder) => {
    for (const { file, cls } of Object.values(classes)) addAll(builder, [file, cls]);
    addAll(builder, extra);
    for (const [from, to, kind] of links) builder.addRelationship(relationshipInput(classes[from]!.cls.id, classes[to]!.cls.id, kind ?? 'calls'));
  });
}

describe('structure facts', () => {
  it('assigns each class to its domain module, layer and pattern, and counts their lines', () => {
    const classes = { invoice: classIn('billing/InvoiceService.php', 30), repo: classIn('billing/InvoiceRepository.php', 20) };
    const facts = structureFacts(model(classes), {
      domainModules: [{ name: 'Billing', include: ['billing/**'] }],
      layers: [{ name: 'Services', include: ['**/*Service.php'] }, { name: 'Data', include: ['**/*Repository.php'] }],
      patterns: [{ name: 'Repository', match: { nameSuffix: ['Repository'] } }],
    }, []);

    const invoice = facts.units.find((unit) => unit.path === 'billing/InvoiceService.php');
    assert.deepEqual([invoice?.domainModule, invoice?.layer, invoice?.pattern], ['Billing', 'Services', undefined]);
    assert.deepEqual(facts.domainModules, [{ name: 'Billing', lines: 50, units: 2 }]);
    assert.deepEqual(facts.patterns, [{ name: 'Repository', lines: 20, units: 1 }]);
    assert.equal(facts.totalLines, 50);
  });

  it('counts a file that declares no class as a unit of its own', () => {
    const facts = structureFacts(model({}, [], [fileInput('inc/helpers.php', 40)]), NONE, []);

    assert.deepEqual(facts.units.map((unit) => [unit.kind, unit.lines, unit.package]), [['file', 40, 'inc']]);
  });

  it('flags references into a module that miss its interface, and all of them when it declares none', () => {
    const classes = { shop: classIn('shop/Cart.php'), api: classIn('billing/BillingApi.php'), internal: classIn('billing/Ledger.php'), mail: classIn('mail/Mailer.php') };
    const links: [string, string][] = [['shop', 'api'], ['shop', 'internal'], ['shop', 'mail']];
    const facts = structureFacts(model(classes, links), {
      ...NONE,
      domainModules: [
        { name: 'Shop', include: ['shop/**'] },
        { name: 'Billing', include: ['billing/**'], interface: ['billing/BillingApi.php'] },
        { name: 'Mail', include: ['mail/**'] },
      ],
    }, []);

    assert.deepEqual([facts.boundaries.interface.crossing, facts.boundaries.interface.violating], [3, 2]);
  });

  it('checks a layer against its interface only when it declares one', () => {
    const classes = { page: classIn('ui/Page.php'), api: classIn('svc/OrdersApi.php'), orders: classIn('svc/Orders.php'), table: classIn('db/Table.php') };
    const links: [string, string][] = [['page', 'api'], ['page', 'orders'], ['orders', 'table']];
    const facts = structureFacts(model(classes, links), {
      ...NONE,
      layers: [
        { name: 'UI', include: ['ui/**'] },
        { name: 'Service', include: ['svc/**'], interface: ['svc/OrdersApi.php'] },
        { name: 'Data', include: ['db/**'] },
      ],
    }, []);

    assert.deepEqual([facts.boundaries.interface.crossing, facts.boundaries.interface.violating], [2, 1]);
    assert.deepEqual(facts.boundaries.interface.worst.map((pair) => [pair.from, pair.to]), [['UI', 'Service']]);
  });

  it('flags references that go up the layers, and with strict layering ones that skip a layer', () => {
    const classes = { ui: classIn('ui/Page.php'), svc: classIn('svc/Orders.php'), db: classIn('db/Table.php') };
    const layers = [{ name: 'UI', include: ['ui/**'] }, { name: 'Service', include: ['svc/**'] }, { name: 'Data', include: ['db/**'] }];
    const links: [string, string][] = [['ui', 'svc'], ['ui', 'db'], ['db', 'svc']];

    const relaxed = structureFacts(model(classes, links), { ...NONE, layers }, []).boundaries.layering;
    const strict = structureFacts(model(classes, links), { ...NONE, layers, layering: 'strict' }, []).boundaries.layering;

    assert.deepEqual([relaxed.crossing, relaxed.violating], [3, 1]);
    assert.deepEqual(relaxed.worst.map((pair) => [pair.from, pair.to]), [['Data', 'Service']]);
    assert.equal(strict.violating, 2);
  });

  it('flags every reference between domain modules declared as peers, in either direction', () => {
    const classes = { a: classIn('urls/Builder.php'), b: classIn('funds/Fund.php'), c: classIn('ui/Page.php') };
    const description: MmiDescription = {
      ...NONE,
      domainModules: [{ name: 'URLs', include: ['urls/**'] }, { name: 'Funds', include: ['funds/**'] }],
      layers: [{ name: 'UI', include: ['ui/**'] }, { name: 'Code', include: ['urls/**', 'funds/**'] }],
      domainLayering: 'peers',
    };
    const facts = structureFacts(model(classes, [['a', 'b'], ['b', 'a'], ['c', 'a']]), description, []);

    assert.deepEqual([facts.boundaries.domainLayering.crossing, facts.boundaries.domainLayering.violating], [2, 2]);
    assert.equal(facts.boundaries.layering.violating, 0, 'peers apply to domain modules only, not to layers');
  });

  it('finds a pattern through a parent class further up', () => {
    const base = classIn('core/Controller.php');
    const mid = classIn('core/AdminController.php');
    const leaf = classIn('admin/Settings.php');
    const facts = structureFacts(model({ base, mid, leaf }, [['leaf', 'mid', 'extends'], ['mid', 'base', 'extends']]), {
      ...NONE, patterns: [{ name: 'Controller', match: { extends: ['Controller'] } }],
    }, []);

    assert.equal(facts.units.find((unit) => unit.path === 'admin/Settings.php')?.pattern, 'Controller');
  });

  it('lists the files and packages in each cycle', () => {
    const classes = { a: classIn('shop/Cart.php'), b: classIn('billing/Invoice.php'), c: classIn('mail/Mailer.php') };
    const facts = structureFacts(model(classes, [['a', 'b'], ['b', 'a'], ['b', 'c']]), NONE, []);

    assert.deepEqual(facts.cycles.file.map((group) => group.members), [['billing/Invoice.php', 'shop/Cart.php']]);
    assert.deepEqual(facts.cycles.package.map((group) => group.members), [['billing', 'shop']]);
    assert.equal(facts.fileCount, 3);
  });

  it('leaves out a composition root, whose job is to depend on everything', () => {
    const classes = { boot: classIn('app/Plugin.php'), ui: classIn('ui/Page.php') };
    const layers = [{ name: 'UI', include: ['ui/**'] }, { name: 'App', include: ['app/**'] }];
    const facts = structureFacts(model(classes, [['boot', 'ui']]), { ...NONE, layers }, ['Plugin']);

    assert.equal(facts.boundaries.layering.crossing, 0);
  });

  it('gives a file-level import to the one class the file declares', () => {
    const ui = classIn('ui/Page.php');
    const db = classIn('db/Table.php');
    const facts = structureFacts(buildModel((builder) => {
      addAll(builder, [ui.file, ui.cls, db.file, db.cls]);
      builder.addRelationship(relationshipInput(db.file.id, ui.cls.id, 'imports'));
    }), { ...NONE, layers: [{ name: 'UI', include: ['ui/**'] }, { name: 'Data', include: ['db/**'] }] }, []);

    assert.deepEqual([facts.boundaries.layering.crossing, facts.boundaries.layering.violating], [1, 1]);
  });
});
