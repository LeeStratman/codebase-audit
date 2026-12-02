import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { containerElementId, libraryElementId, moduleElementId, SYSTEM_ID } from '../core/model/index.ts';
import { addAll, buildModel, fileInput, relationshipInput, symbolInput } from '../core/test-support/model-fixture.ts';
import { expansionForLevel, initialLevel, LARGE_MODULE_FILES, largeModuleStart, levelShowing, openClosingOthers, scopeLine, showsOutsideCode } from './levels.ts';
import { createReportIndex } from './report-index.ts';
import { reportDataFrom, SHOP, shopIndex } from './test-support/report-fixture.ts';

function indexOf(paths: readonly string[]) {
  return createReportIndex(reportDataFrom(buildModel((builder) => addAll(builder, paths.map((path) => fileInput(path))))));
}

describe('expansionForLevel', () => {
  it('opens nothing at the context level', () => {
    assert.deepEqual([...expansionForLevel(shopIndex(), 'context')], []);
  });

  it('opens only the system at the container level', () => {
    assert.deepEqual([...expansionForLevel(shopIndex(), 'container')], [SYSTEM_ID]);
  });

  it('opens the system and its containers at the component level', () => {
    assert.deepEqual([...expansionForLevel(shopIndex(), 'component')].sort(), [SYSTEM_ID, containerElementId('php')].sort());
  });

  it('opens only the container with the most files at the component level', () => {
    const opened = expansionForLevel(indexOf(['shop/a.php', 'shop/b.php', 'blocks/c.js']), 'component');

    assert.deepEqual([containerElementId('php'), containerElementId('ts')].map((id) => opened.has(id)), [true, false]);
  });

  it('opens the container around the selected box at the component level', () => {
    const index = indexOf(['shop/a.php', 'shop/b.php', 'blocks/c.js']);

    assert.ok(expansionForLevel(index, 'component', fileInput('blocks/c.js').id).has(containerElementId('ts')));
  });

  it('opens only the module with the most issues at the code level', () => {
    const opened = expansionForLevel(shopIndex(), 'code');

    assert.deepEqual([moduleElementId('php', 'shop'), moduleElementId('php', 'pricing')].map((id) => opened.has(id)), [true, false]);
  });

  it('opens only the module around the selected box at the code level', () => {
    const opened = expansionForLevel(shopIndex(), 'code', SHOP.cartFile.id);

    assert.deepEqual([moduleElementId('php', 'shop'), moduleElementId('php', 'pricing')].map((id) => opened.has(id)), [true, false]);
  });

  it('opens the module with the most issues inside the selected container at the code level', () => {
    const opened = expansionForLevel(shopIndex(), 'code', containerElementId('php'));

    assert.deepEqual([moduleElementId('php', 'shop'), moduleElementId('php', 'pricing')].map((id) => opened.has(id)), [true, false]);
  });

  it('keeps the component level open around the selected box', () => {
    const opened = expansionForLevel(shopIndex(), 'code', SHOP.cartFile.id);

    assert.deepEqual([SYSTEM_ID, containerElementId('php')].map((id) => opened.has(id)), [true, true]);
  });

  it('falls back to the module with the most issues when nothing at that depth is around the selected box', () => {
    const opened = expansionForLevel(shopIndex(), 'code', libraryElementId('php', '(global)'));

    assert.deepEqual([moduleElementId('php', 'shop'), moduleElementId('php', 'pricing')].map((id) => opened.has(id)), [true, false]);
  });
});

describe('openClosingOthers', () => {
  const SHOP_MODULE = moduleElementId('php', 'shop');
  const PRICING_MODULE = moduleElementId('php', 'pricing');

  it('closes the open module, and what is open inside it, when another opens at the code level', () => {
    const before = new Set([SYSTEM_ID, containerElementId('php'), SHOP_MODULE, SHOP.cartFile.id]);

    const after = openClosingOthers(shopIndex(), 'code', before, [PRICING_MODULE]);

    assert.deepEqual([...after].sort(), [SYSTEM_ID, containerElementId('php'), PRICING_MODULE].sort());
  });

  it('keeps several modules open when all of them are asked for, as an issue may need', () => {
    const after = openClosingOthers(shopIndex(), 'code', new Set([SYSTEM_ID]), [SHOP_MODULE, PRICING_MODULE]);

    assert.deepEqual([after.has(SHOP_MODULE), after.has(PRICING_MODULE)], [true, true]);
  });

  it('closes nothing at the container level', () => {
    const after = openClosingOthers(shopIndex(), 'container', new Set([SYSTEM_ID, SHOP_MODULE]), [PRICING_MODULE]);

    assert.equal(after.has(SHOP_MODULE), true);
  });
});

describe('scopeLine', () => {
  const opened = new Set([SYSTEM_ID, containerElementId('php'), moduleElementId('php', 'shop')]);
  const containerName = shopIndex().element(containerElementId('php'))!.name;

  it('names the open container and module', () => {
    assert.equal(scopeLine(shopIndex(), 'code', opened), `Showing ${containerName} › shop`);
  });

  it('counts the connections drawn when some are hidden', () => {
    assert.equal(scopeLine(shopIndex(), 'component', opened, { drawn: 38, total: 157 }), `Showing ${containerName} · 38 of 157 connections`);
  });

  it('says all connections are drawn when none are hidden', () => {
    assert.equal(scopeLine(shopIndex(), 'component', opened, { drawn: 157, total: 157 }), `Showing ${containerName} · all 157 connections`);
  });

  it('counts the unconnected boxes left out', () => {
    assert.equal(scopeLine(shopIndex(), 'code', opened, { drawn: 63, total: 251, leftOut: 14 }), `Showing ${containerName} › shop · 63 of 251 connections · 14 unconnected boxes left out`);
  });

  it('is empty at levels that open everything', () => {
    assert.equal(scopeLine(shopIndex(), 'container', opened), '');
  });
});

describe('showsOutsideCode', () => {
  it('shows outside code at the context and container levels only', () => {
    assert.deepEqual((['context', 'container', 'component', 'code'] as const).map(showsOutsideCode), [true, true, false, false]);
  });
});

describe('initialLevel', () => {
  it('starts at the container level when there are several containers but nothing around the system', () => {
    assert.equal(initialLevel(indexOf(['shop/a.php', 'blocks/b.js'])), 'container');
  });

  it('starts at the component level with one container and several modules', () => {
    assert.equal(initialLevel(indexOf(['shop/a.php', 'pricing/b.php'])), 'component');
  });

  it('starts at the code level when there is a single module', () => {
    assert.equal(initialLevel(indexOf(['shop/a.php'])), 'code');
  });
});

describe('largeModuleStart', () => {
  /** big/f0.php … one file over the limit, each declaring f0 …; f2 → f1 and f3 → f1, so f1 is the most connected */
  function bigModuleIndex() {
    const names = Array.from({ length: LARGE_MODULE_FILES + 1 }, (_, position) => `f${position}`);
    const files = names.map((name) => fileInput(`big/${name}.php`));
    const functions = names.map((name, position) => symbolInput(`big/${name}.php`, name, { parentId: files[position]!.id }));
    return createReportIndex(reportDataFrom(buildModel((builder) => {
      addAll(builder, [...files, ...functions]);
      builder.addRelationship(relationshipInput(functions[2]!.id, functions[1]!.id));
      builder.addRelationship(relationshipInput(functions[3]!.id, functions[1]!.id));
    })));
  }

  it('starts a module with more files than the limit at its most-connected file', () => {
    assert.equal(largeModuleStart(bigModuleIndex(), moduleElementId('php', 'big')), fileInput('big/f1.php').id);
  });

  it('leaves a module small enough to draw whole alone', () => {
    assert.equal(largeModuleStart(shopIndex(), moduleElementId('php', 'shop')), undefined);
  });
});

describe('levelShowing', () => {
  it('shows the system at the context level', () => {
    assert.equal(levelShowing(shopIndex(), SYSTEM_ID), 'context');
  });

  it('shows a container at the container level', () => {
    assert.equal(levelShowing(shopIndex(), containerElementId('php')), 'container');
  });

  it('shows a module at the component level', () => {
    assert.equal(levelShowing(shopIndex(), moduleElementId('php', 'shop')), 'component');
  });

  it('shows a file, and a class inside it, at the code level', () => {
    assert.deepEqual([levelShowing(shopIndex(), SHOP.cartFile.id), levelShowing(shopIndex(), SHOP.cart.id)], ['code', 'code']);
  });
});
