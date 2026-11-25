import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addAll, buildModel, fileInput, FOLDER_MODULES, relationshipInput, symbolInput,
} from '../test-support/model-fixture.ts';
import {
  containerElementId, createModelBuilder, externalElementId, externalSystemId, libraryElementId, moduleElementId,
  ModelIntegrityError, rootModuleId, SYSTEM_ID,
} from './index.ts';
import type { ArchitectureFacts, ElementInput, RelationshipInput } from './index.ts';

const CART_FILE = fileInput('shop/Cart.php');
const CART_CLASS = symbolInput('shop/Cart.php', 'Shop\\Cart', { kind: 'class', parentId: CART_FILE.id });
const CART_ADD = symbolInput('shop/Cart.php', 'Shop\\Cart::add', { kind: 'method', parentId: CART_CLASS.id });
const CART_TOTAL = symbolInput('shop/Cart.php', 'Shop\\Cart::total', { kind: 'method', parentId: CART_CLASS.id });
const PRICE_FILE = fileInput('pricing/price.php');
const PRICE_FORMAT = symbolInput('pricing/price.php', 'format_price');
const PRICE_ROUND = symbolInput('pricing/price.php', 'round_price');

const SHOP_ELEMENTS: readonly ElementInput[] = [
  CART_FILE, CART_CLASS, CART_ADD, CART_TOTAL, PRICE_FILE, PRICE_FORMAT, PRICE_ROUND,
];
const SHOP_RELATIONSHIPS: readonly RelationshipInput[] = [
  relationshipInput(CART_ADD.id, CART_TOTAL.id, 'calls', 5),
  relationshipInput(CART_TOTAL.id, PRICE_FORMAT.id, 'calls', 8),
  relationshipInput(CART_TOTAL.id, PRICE_ROUND.id, 'calls', 9),
  relationshipInput(CART_ADD.id, PRICE_ROUND.id, 'calls', 6),
];

function buildShop(order: 'forward' | 'reversed' = 'forward') {
  const elements = order === 'forward' ? SHOP_ELEMENTS : [...SHOP_ELEMENTS].reverse();
  const relationships = order === 'forward' ? SHOP_RELATIONSHIPS : [...SHOP_RELATIONSHIPS].reverse();
  return buildModel((builder) => {
    addAll(builder, elements);
    for (const relationship of relationships) builder.addRelationship(relationship);
  });
}

const NO_FACTS: ArchitectureFacts = {
  containers: [], endpoints: [], endpointCalls: [], scripts: [], dataHandoffs: [], tableAccess: [], actors: [], services: [], externalGroups: [], firedEvents: [], heardEvents: [],
};

function buildTsImporting(specifier: string) {
  const file = fileInput('src/index.js');
  return buildModel((builder) => {
    builder.addElement(file);
    builder.addRelationship(relationshipInput(file.id, builder.ensureExternal('ts', specifier), 'imports'));
  });
}

function buildPriceUsingExternal() {
  return buildModel((builder) => {
    addAll(builder, [PRICE_FILE, PRICE_FORMAT]);
    const numberFormat = builder.ensureExternal('php', 'number_format_i18n');
    builder.addRelationship(relationshipInput(PRICE_FORMAT.id, numberFormat));
  });
}

describe('freezing is deterministic', () => {
  it('produces identical output regardless of insertion order', () => {
    const forward = buildShop('forward');

    const reversed = buildShop('reversed');

    assert.deepEqual(reversed.elements, forward.elements);
    assert.deepEqual(reversed.relationships, forward.relationships);
  });

  it('sorts elements by id', () => {
    const model = buildShop('reversed');

    const ids = model.elements.map((element) => element.id);

    assert.deepEqual(ids, [...ids].sort());
  });

  it('returns frozen elements', () => {
    const model = buildShop();

    assert.ok(model.elements.every((element) => Object.isFrozen(element)));
  });

  it('freezes nested data so detectors cannot alter what later detectors see', () => {
    const model = buildShop();

    assert.ok(Object.isFrozen(model.moduleRollups[0]?.relationshipIds) && Object.isFrozen(model.get(CART_FILE.id)?.location));
  });
});

describe('module assignment', () => {
  it('parents each file to the module for its top folder', () => {
    const model = buildShop();

    assert.equal(model.get(CART_FILE.id)?.parentId, moduleElementId('php', 'shop'));
  });

  it('resolves the module of a nested member through its ancestors', () => {
    const model = buildShop();

    assert.equal(model.moduleOf(CART_ADD.id), moduleElementId('php', 'shop'));
  });

  it('places a file at the repo root in the (root) module', () => {
    const rootFile = fileInput('plugin.php');

    const model = buildModel((builder) => builder.addElement(rootFile));

    assert.equal(model.moduleOf(rootFile.id), rootModuleId('php'));
  });

  it('lets a named group override the folder module', () => {
    const groups = { depth: 1, groups: [{ name: 'Pricing', include: ['pricing/**'] }] };

    const model = buildModel((builder) => addAll(builder, [PRICE_FILE]), groups);

    assert.equal(model.moduleOf(PRICE_FILE.id), moduleElementId('php', 'Pricing'));
  });

  it('sums file lines into the module element', () => {
    const model = buildModel((builder) => addAll(builder, [fileInput('shop/a.php', 30), fileInput('shop/b.php', 12)]));

    assert.equal(model.get(moduleElementId('php', 'shop'))?.metrics.lines, 42);
  });
});

describe('external elements', () => {
  it('returns the same id when the same external is ensured twice', () => {
    const builder = createModelBuilder();

    const first = builder.ensureExternal('php', 'WP_Query');
    const second = builder.ensureExternal('php', 'WP_Query');

    assert.equal(second, first);
  });

  it('groups a global PHP external into the global PHP library', () => {
    const model = buildPriceUsingExternal();

    assert.equal(model.moduleOf(externalElementId('php', 'number_format_i18n')), libraryElementId('php', '(global)'));
  });

  it('groups a namespaced PHP external by its top namespace', () => {
    const model = buildModel((builder) => {
      addAll(builder, [PRICE_FILE, PRICE_FORMAT]);
      builder.addRelationship(relationshipInput(PRICE_FORMAT.id, builder.ensureExternal('php', 'GuzzleHttp\\Client')));
    });

    assert.equal(model.moduleOf(externalElementId('php', 'GuzzleHttp\\Client')), libraryElementId('php', 'GuzzleHttp'));
  });

  it('groups an npm import by package', () => {
    const model = buildTsImporting('@wordpress/data');

    assert.equal(model.moduleOf(externalElementId('ts', '@wordpress/data')), libraryElementId('ts', '@wordpress/data'));
  });

  it('groups a non-package import into the non-source files library', () => {
    const model = buildTsImporting('src/style.css');

    assert.equal(model.moduleOf(externalElementId('ts', 'src/style.css')), libraryElementId('ts', '(files)'));
  });

  it('groups Node.js built-in modules into one library, with or without the node: prefix', () => {
    const homes = ['fs', 'node:path'].map((name) => buildTsImporting(name).moduleOf(externalElementId('ts', name)));

    assert.deepEqual(homes, [libraryElementId('ts', '(node)'), libraryElementId('ts', '(node)')]);
  });

  it('places a library in the container of the code that uses it', () => {
    const model = buildPriceUsingExternal();

    assert.equal(model.get(libraryElementId('php', '(global)'))?.parentId, containerElementId('php'));
  });

  it('moves an external into the external system its group names', () => {
    const builder = createModelBuilder();
    addAll(builder, [PRICE_FILE, PRICE_FORMAT]);
    builder.addRelationship(relationshipInput(PRICE_FORMAT.id, builder.ensureExternal('php', 'WP_Query')));

    const model = builder.freeze(FOLDER_MODULES, { architecture: { ...NO_FACTS, externalGroups: [{ language: 'php', prefix: '', as: { system: 'WordPress' } }] } });

    assert.deepEqual(
      [model.get(externalElementId('php', 'WP_Query'))?.parentId, model.get(externalSystemId('WordPress'))?.parentId],
      [externalSystemId('WordPress'), undefined],
    );
  });
});

describe('containers and the system', () => {
  it('puts files of each language in that language\'s fallback container', () => {
    const model = buildModel((builder) => addAll(builder, [fileInput('blocks/render.php'), fileInput('blocks/edit.js')]));

    assert.deepEqual(
      [model.containerOf(fileInput('blocks/render.php').id), model.containerOf(fileInput('blocks/edit.js').id)],
      [containerElementId('php'), containerElementId('ts')],
    );
  });

  it('parents every container to the system', () => {
    const model = buildShop();

    assert.equal(model.get(containerElementId('php'))?.parentId, SYSTEM_ID);
  });

  it('names the system from config', () => {
    const builder = createModelBuilder();

    const model = builder.freeze(FOLDER_MODULES, { system: { name: 'Acme Donations' } });

    assert.equal(model.get(SYSTEM_ID)?.name, 'Acme Donations');
  });

  it('sums lines up through module, container and system', () => {
    const model = buildModel((builder) => addAll(builder, [fileInput('shop/a.php', 30), fileInput('blocks/b.js', 12)]));

    assert.deepEqual(
      [model.get(containerElementId('php'))?.metrics.lines, model.get(SYSTEM_ID)?.metrics.lines],
      [30, 42],
    );
  });

  it('rolls cross-container relationships up to the container level', () => {
    const model = buildModel((builder) => {
      addAll(builder, [fileInput('blocks/b.js'), fileInput('shop/a.php')]);
      builder.addRelationship(relationshipInput(fileInput('blocks/b.js').id, fileInput('shop/a.php').id, 'calls-api'));
    });

    assert.deepEqual(
      model.containerRollups.map(({ from, to, count }) => ({ from, to, count })),
      [{ from: containerElementId('ts'), to: containerElementId('php'), count: 1 }],
    );
  });
});

describe('fan metrics', () => {
  it('counts distinct outside targets of a class subtree as its fan-out', () => {
    const model = buildShop();

    assert.equal(model.get(CART_CLASS.id)?.metrics.fanOut, 2);
  });

  it('excludes calls between members of the same class from the class fan-in', () => {
    const model = buildShop();

    assert.equal(model.get(CART_CLASS.id)?.metrics.fanIn, 0);
  });

  it('counts calls to several members of one class as one fan-out dependency', () => {
    const model = buildModel((builder) => {
      addAll(builder, [CART_FILE, CART_CLASS, CART_ADD, CART_TOTAL, PRICE_FILE, PRICE_FORMAT]);
      builder.addRelationship(relationshipInput(PRICE_FORMAT.id, CART_ADD.id, 'calls', 3));
      builder.addRelationship(relationshipInput(PRICE_FORMAT.id, CART_TOTAL.id, 'calls', 4));
    });

    assert.equal(model.get(PRICE_FORMAT.id)?.metrics.fanOut, 1);
  });

  it('does not count a method\'s own class in its fan-out when it calls a sibling', () => {
    const model = buildModel((builder) => {
      addAll(builder, [CART_FILE, CART_CLASS, CART_ADD, CART_TOTAL]);
      builder.addRelationship(relationshipInput(CART_TOTAL.id, CART_ADD.id, 'calls', 5));
    });

    assert.equal(model.get(CART_TOTAL.id)?.metrics.fanOut, 0);
  });

  it('keeps fan-in per member, so each called method still counts as used', () => {
    const model = buildModel((builder) => {
      addAll(builder, [CART_FILE, CART_CLASS, CART_ADD, CART_TOTAL, PRICE_FILE, PRICE_FORMAT]);
      builder.addRelationship(relationshipInput(PRICE_FORMAT.id, CART_ADD.id, 'calls', 3));
      builder.addRelationship(relationshipInput(PRICE_FORMAT.id, CART_TOTAL.id, 'calls', 4));
    });

    assert.deepEqual([model.get(CART_ADD.id)?.metrics.fanIn, model.get(CART_TOTAL.id)?.metrics.fanIn], [1, 1]);
  });

  it('counts distinct callers as fan-in', () => {
    const model = buildShop();

    assert.equal(model.get(PRICE_ROUND.id)?.metrics.fanIn, 2);
  });

  it('leaves an event reaching its listeners out of fan-in and fan-out, since firing it is not a dependency', () => {
    const model = buildModel((builder) => {
      addAll(builder, [CART_FILE, CART_CLASS, CART_ADD, PRICE_FILE, PRICE_FORMAT]);
      builder.addRelationship(relationshipInput(CART_ADD.id, PRICE_FORMAT.id, 'triggers'));
    });

    assert.deepEqual([model.get(CART_CLASS.id)?.metrics.fanOut, model.get(PRICE_FORMAT.id)?.metrics.fanIn], [0, 0]);
  });

  it('leaves external dependencies out of fan-out', () => {
    const model = buildPriceUsingExternal();

    assert.equal(model.get(PRICE_FORMAT.id)?.metrics.fanOut, 0);
  });

  it('still counts in-repo callers as fan-in of an external', () => {
    const model = buildPriceUsingExternal();

    assert.equal(model.get(externalElementId('php', 'number_format_i18n'))?.metrics.fanIn, 1);
  });

  it('defaults fan metrics to zero for an unconnected element', () => {
    const lonely = fileInput('misc/lonely.php');

    const model = buildModel((builder) => builder.addElement(lonely));

    assert.deepEqual(model.get(lonely.id)?.metrics, { lines: 10, fanIn: 0, fanOut: 0 });
  });
});

describe('dependency roll-ups', () => {
  it('totals cross-module relationships into one module roll-up', () => {
    const model = buildShop();

    assert.deepEqual(
      model.moduleRollups.map(({ from, to, count }) => ({ from, to, count })),
      [{ from: moduleElementId('php', 'shop'), to: moduleElementId('php', 'pricing'), count: 3 }],
    );
  });

  it('omits relationships inside a single file from file roll-ups', () => {
    const model = buildShop();

    assert.deepEqual(
      model.fileRollups.map(({ from, to, count }) => ({ from, to, count })),
      [{ from: CART_FILE.id, to: PRICE_FILE.id, count: 3 }],
    );
  });
});

describe('navigation', () => {
  it('lists the direct children of an element', () => {
    const model = buildShop();

    assert.deepEqual(model.children(CART_CLASS.id).map((child) => child.id), [CART_ADD.id, CART_TOTAL.id]);
  });

  it('lists outgoing relationships of an element', () => {
    const model = buildShop();

    assert.deepEqual(model.outgoing(CART_ADD.id).map((rel) => rel.to), [PRICE_ROUND.id, CART_TOTAL.id]);
  });

  it('lists incoming relationships of an element', () => {
    const model = buildShop();

    assert.deepEqual(model.incoming(PRICE_ROUND.id).map((rel) => rel.from), [CART_ADD.id, CART_TOTAL.id]);
  });

  it('returns an empty list for an element with no children', () => {
    const model = buildShop();

    assert.deepEqual(model.children(PRICE_ROUND.id), []);
  });
});

describe('element IDs', () => {
  it('keeps a file named like another file\'s symbol distinct', () => {
    const file = fileInput('src/a.ts');
    const symbol = symbolInput('src/a.ts', 'b.ts', { kind: 'class', parentId: file.id });
    const lookalike = fileInput('src/a.ts#b.ts');

    const model = buildModel((builder) => addAll(builder, [file, symbol, lookalike]));

    assert.equal(model.elements.filter((element) => ['file', 'class'].includes(element.kind)).length, 3);
  });
});

describe('integrity errors', () => {
  it('rejects a duplicate element id', () => {
    const builder = createModelBuilder();
    builder.addElement(CART_FILE);

    assert.throws(() => builder.addElement(CART_FILE), ModelIntegrityError);
  });

  it('rejects an element whose parent was never added', () => {
    const builder = createModelBuilder();
    builder.addElement(CART_CLASS);

    assert.throws(() => builder.freeze({ depth: 1, groups: [] }), /unknown parent/);
  });

  it('rejects a relationship pointing at an unknown element', () => {
    const builder = createModelBuilder();
    addAll(builder, [CART_FILE, CART_CLASS, CART_ADD]);
    builder.addRelationship(relationshipInput(CART_ADD.id, PRICE_FORMAT.id));

    assert.throws(() => builder.freeze({ depth: 1, groups: [] }), /unknown element/);
  });

  it('rejects changes after freeze', () => {
    const builder = createModelBuilder();
    builder.freeze({ depth: 1, groups: [] });

    assert.throws(() => builder.addElement(CART_FILE), /already frozen/);
  });

  it('rejects moduleOf for an unknown element', () => {
    const model = buildShop();

    const neverAdded = symbolInput('pricing/price.php', 'missing_function');

    assert.throws(() => model.moduleOf(neverAdded.id), ModelIntegrityError);
  });
});
