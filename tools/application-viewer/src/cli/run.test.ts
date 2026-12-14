import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import type { ReportData } from '../adapters/renderer/types.ts';
import { fileElementId, symbolElementId } from '../core/model/index.ts';
import { CONFIG_FILE_NAME, ConfigError } from './config.ts';
import { DEFAULT_DEPENDENCIES, run } from './run.ts';
import type { RunDependencies, RunSummary } from './run.ts';

const FIXTURE = new URL('./test-fixtures/wp-plugin/', import.meta.url);

/** Stub viewer so these tests never depend on a prior `npm run build` */
const TEST_DEPENDENCIES: RunDependencies = {
  ...DEFAULT_DEPENDENCIES,
  loadViewerAssets: async () => ({ script: '/* viewer */', styles: '/* styles */' }),
  toolVersion: async () => '0.0.0-test',
};

async function copyOfFixture(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-run-'));
  await cp(FIXTURE, root, { recursive: true });
  return root;
}

async function reportDataAt(reportPath: string): Promise<ReportData> {
  const html = await readFile(reportPath, 'utf8');
  const json = html.match(/<script type="application\/json" id="report-data">(.*?)<\/script>/s)?.[1];
  assert.ok(json, 'report has no embedded data');
  return JSON.parse(json) as ReportData;
}

describe('run on a WordPress plugin', () => {
  let repoRoot: string;
  let summary: RunSummary;
  let data: ReportData;

  before(async () => {
    repoRoot = await copyOfFixture();
    summary = await run(repoRoot, TEST_DEPENDENCIES);
    data = await reportDataAt(summary.reportPath);
  });

  it('writes the report to the configured output path, creating its folder', () => {
    assert.equal(summary.reportPath, path.join(repoRoot, 'reports', 'map.html'));
  });

  it('derives the containers of a WordPress plugin from its header, block.json and database use', () => {
    const containers = data.elements.filter((element) => element.kind === 'container').map((container) => `${container.name} [${container.technology}]`);

    assert.deepEqual(containers, ['Fixture Shop [PHP · WordPress plugin]', 'Block editor scripts [JavaScript]', 'Front-end scripts [JavaScript]', 'WordPress database [MySQL]']);
  });

  it('derives the people, and the outside systems the plugin calls', () => {
    const outside = data.elements.filter((element) => element.kind === 'person' || element.kind === 'external-system').map((element) => element.name);

    assert.deepEqual(outside, ['api.stripe.com', 'Shop Hub', 'WordPress', 'Administrator', 'Content author', 'Site visitor']);
  });

  it('links the view script to the REST route it calls, and reports routes that do not match', () => {
    const containerArrows = data.containerRollups.map((rollup) => `${rollup.from} -> ${rollup.to}`);
    const unmatched = data.issues.filter((issue) => issue.kind === 'unmatched-endpoint').map((issue) => issue.message);

    assert.ok(containerArrows.includes('container:fixture-shop-frontend -> container:fixture-shop'));
    assert.deepEqual(unmatched, ['/shop/v1/wishlist is called but no register_rest_route() in the repo matches it']);
  });

  it('matches an awaited apiFetch call with type arguments to its route', () => {
    const callers = data.relationships.filter((rel) => rel.kind === 'calls-api' && rel.to === 'endpoint:shop/v1/stats').map((rel) => rel.from);

    assert.deepEqual(callers, [symbolElementId('ts', 'blocks/cart/stats.ts', 'loadStats')]);
  });

  it('matches a path passed into a wrapper to its route, drawn from the wrapper', () => {
    const callers = data.relationships.filter((rel) => rel.kind === 'calls-api' && rel.to.startsWith('endpoint:shop/v1/cart/')).map((rel) => rel.from);

    assert.ok(callers.includes(symbolElementId('ts', 'blocks/cart/stats.ts', 'read')));
  });

  it('draws a configured outside system calling the routes it names, so they are not reported', () => {
    const callers = data.relationships.filter((rel) => rel.kind === 'calls-api' && rel.to === 'endpoint:shop/v1/hub/orders').map((rel) => rel.from);

    assert.deepEqual(callers, ['extsys:shop-hub']);
  });

  it('registers one route per call of a helper whose path is built from its parameter', () => {
    const routes = data.elements.filter((element) => element.kind === 'endpoint' && element.name.includes('/hub/orders/')).map((element) => element.name);

    assert.deepEqual(routes, ['/shop/v1/hub/orders/cancel', '/shop/v1/hub/orders/refund']);
  });

  it('calls register() on each class in the plugin component list', () => {
    const calls = data.relationships.filter((rel) => rel.kind === 'calls' && rel.from === symbolElementId('php', 'my-plugin.php', 'Shop\\boot')).map((rel) => rel.to);

    assert.ok(calls.includes(symbolElementId('php', 'inc/notify/class-mailer.php', 'Shop\\Notify\\Mailer::register')));
  });

  it('links code firing an event, named by a class constant, to the code listening for it', () => {
    const triggers = data.relationships.filter((rel) => rel.kind === 'triggers' && rel.hookName === 'shop_cart_updated').map((rel) => `${rel.from} -> ${rel.to}`);

    assert.deepEqual(triggers, [`${symbolElementId('php', 'inc/class-cart.php', 'Shop\\Cart::add')} -> ${symbolElementId('php', 'inc/notify/class-mailer.php', 'Shop\\Notify\\Mailer::cart_updated')}`]);
  });

  it('shows a filter nothing listens for as its own event in the file that applies it', () => {
    const event = data.elements.find((element) => element.id === 'event:shop_cart_total');

    assert.equal(event?.parentId, fileElementId('php', 'inc/class-cart.php'));
  });

  it('does not count an event as a dependency when finding cycles', () => {
    const notifyCycles = data.issues.filter((issue) => issue.kind === 'cycle' && issue.message.includes('notify'));

    assert.deepEqual(notifyCycles, []);
  });

  it('analyzes PHP and JS files but skips vendor/ and minified bundles', () => {
    const files = data.elements.filter((element) => element.kind === 'file').map((file) => file.qualifiedName).sort();

    assert.deepEqual(files, [
      'blocks/cart/edit.js', 'blocks/cart/index.js', 'blocks/cart/stats.ts', 'blocks/cart/view.js', 'inc/class-cart.php', 'inc/notify/class-mailer.php', 'inc/pricing/class-price.php',
      'inc/rest.php', 'my-plugin.php', 'templates/cart.php',
    ]);
  });

  it('finds the cycle between the cart and pricing modules', () => {
    const moduleCycles = data.issues.filter((issue) => issue.kind === 'cycle' && issue.level === 'module');

    assert.deepEqual(moduleCycles.map((issue) => issue.message), ['Circular dependency between modules: inc → inc/pricing → inc']);
  });

  it('locates each link of a cycle on the line that writes it, naming the file it reaches', () => {
    const cycle = summary.issues.find((issue) => issue.kind === 'cycle' && issue.level === 'module');

    assert.ok(cycle && cycle.locations.length > 0, 'the module cycle has no locations');
    for (const link of cycle.locations) {
      assert.ok(link.startLine >= 1 && link.to && link.to !== link.path, `${link.path}:${link.startLine} → ${link.to}`);
    }
  });

  it('locates dead code at the element it names', () => {
    const helper = symbolElementId('php', 'inc/class-cart.php', 'Shop\\unused_helper');
    const dead = summary.issues.find((issue) => issue.kind === 'dead-code' && issue.elementId === helper);

    assert.deepEqual(dead?.locations.map(({ path: file, label }) => ({ file, label })), [{ file: 'inc/class-cart.php', label: 'Shop\\unused_helper' }]);
  });

  it('measures ACD over every analyzed file', () => {
    const { fileCount, acd, relativeAcd } = summary.dependencyMetrics;

    assert.equal(fileCount, 10);
    assert.ok(acd !== null && acd >= 1 && acd <= fileCount, `acd ${acd}`);
    assert.equal(relativeAcd, acd / fileCount);
  });

  it('reports the template calling the pricing module directly as a boundary violation', () => {
    assert.equal(summary.issueCounts['boundary-violation'], 1);
  });

  it('reports the unused helper as dead code', () => {
    const deadIds = data.issues.flatMap((issue) => (issue.kind === 'dead-code' ? [issue.elementId] : []));

    assert.ok(deadIds.includes(symbolElementId('php', 'inc/class-cart.php', 'Shop\\unused_helper')));
  });

  it('does not report a method called through a class-typed parameter as dead code', () => {
    const deadIds = data.issues.flatMap((issue) => (issue.kind === 'dead-code' ? [issue.elementId] : []));

    assert.ok(!deadIds.includes(symbolElementId('php', 'inc/class-cart.php', 'Shop\\Cart::add')));
  });

  it('does not report hook and shortcode callbacks as dead code', () => {
    const deadIds = data.issues.flatMap((issue) => (issue.kind === 'dead-code' ? [issue.elementId] : []));
    const callbacks = [symbolElementId('php', 'my-plugin.php', 'Shop\\register_cart'), symbolElementId('php', 'inc/class-cart.php', 'Shop\\Cart::render_total')];

    assert.deepEqual(callbacks.filter((id) => deadIds.includes(id)), []);
  });

  it('records the configured tool version and a config fingerprint, but no timestamp', () => {
    assert.deepEqual(Object.keys(data.run).sort(), ['configFingerprint', 'schemaVersion', 'toolVersion']);
  });
});

describe('run determinism and errors', () => {
  it('writes byte-identical reports for the same code and settings', async () => {
    const repoRoot = await copyOfFixture();

    const first = await readFile((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);
    const second = await readFile((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.ok(first.equals(second));
  });

  it('warns about a rule that names a module that does not exist', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ rules: [{ id: 'typo', from: 'tempaltes', mustNotDependOn: ['inc'] }] }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual(data.diagnostics.map((d) => d.message), ['Rule "typo" names module "tempaltes", which does not exist; the rule cannot match it']);
  });

  it('accepts an outside system\'s route glob written with a leading slash', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ system: { externalSystems: [{ name: 'Shop Hub', calls: ['/shop/v1/hub/**'] }] } }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual([data.diagnostics, data.relationships.filter((rel) => rel.from === 'extsys:shop-hub').length], [[], 3]);
  });

  it('warns about an outside system whose globs select no registered route', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ system: { externalSystems: [{ name: 'Shop Hub', calls: ['shop/v2/**'], callsRoutesIn: ['inc/hub/**'] }] } }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual(data.diagnostics.map((d) => d.message), [
      'system.externalSystems "Shop Hub" calls "shop/v2/**", but no registered route matches it; it has no effect',
      'system.externalSystems "Shop Hub" callsRoutesIn "inc/hub/**", but no registered route matches it; it has no effect',
    ]);
  });

  it('splits a folder deeper where a per-path depth says so', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ modules: { depth: 1, depths: { 'inc/pricing/**': 2 } } }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual(data.elements.filter((element) => element.kind === 'module' && element.name.startsWith('inc')).map((module) => module.name).sort(), ['inc', 'inc/pricing']);
  });

  it('warns about a module group that takes only some of a folder\'s files', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ modules: { depth: 2, groups: [{ name: 'Cart', include: ['inc/class-cart.php'] }] } }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual(data.diagnostics.map((d) => d.path), ['inc']);
  });

  it('keeps a method entry point out of dead code and warns about one that names nothing', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ entryPoints: ['my-plugin.php', 'templates/**', 'blocks/*/*.js', 'Price::attach', 'Price::atach'] }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.deepEqual([
      data.issues.some((issue) => issue.kind === 'dead-code' && issue.elementId === symbolElementId('php', 'inc/pricing/class-price.php', 'Shop\\Pricing\\Price::attach')),
      data.diagnostics.map((d) => d.message),
    ], [false, ['"entryPoints" names Price::atach, but no class, function or method has that name']]);
  });

  it('reads test files only for what they call: test-only code is labelled, and the tests leave no trace in the map', async () => {
    const repoRoot = await copyOfFixture();
    const config = JSON.parse(await readFile(path.join(repoRoot, CONFIG_FILE_NAME), 'utf8')) as Record<string, unknown>;
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ ...config, tests: ['tests/**'], entryPoints: [...config.entryPoints as string[], 'Weekly_Digest::run'] }));
    await mkdir(path.join(repoRoot, 'tests'));
    await writeFile(path.join(repoRoot, 'tests', 'HelperTest.php'), [
      '<?php', 'use PHPUnit\\Framework\\TestCase;', 'class HelperTest extends TestCase {',
      '\tpublic function test_helper(): void {', "\t\tadd_action( 'init', array( $this, 'test_helper' ) );", '\t\t\\Shop\\unused_helper();', '\t}', '}',
    ].join('\n'));
    const without = await reportDataAt((await run(await copyOfFixture(), TEST_DEPENDENCIES)).reportPath);

    const summary = await run(repoRoot, TEST_DEPENDENCIES);
    const data = await reportDataAt(summary.reportPath);

    assert.deepEqual(data.issues.filter((issue) => issue.kind === 'test-only' || issue.kind === 'dead-code').map((issue) => issue.message), [
      'method Shop\\Pricing\\Price::attach is never referenced',
      'function loadCart is never referenced',
      'function Shop\\unused_helper is used only by tests',
    ]);
    assert.deepEqual([data.elements, data.relationships, data.containerRollups], [without.elements, without.relationships, without.containerRollups]);
    assert.deepEqual(summary.unmatchedNames.map(({ setting, name }) => `${setting}: ${name}`), ['entryPoints: Weekly_Digest::run']);
  });

  it('closes no cycle through composition roots, their file\'s imports included, while still drawing their arrows', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ modules: { depth: 2 } }));
    const before = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ modules: { depth: 2 }, compositionRoots: ['Cart', 'unused_helper'] }));

    const data = await reportDataAt((await run(repoRoot, TEST_DEPENDENCIES)).reportPath);

    assert.ok(before.issues.some((issue) => issue.kind === 'cycle'), 'the fixture must have a cycle for this test to mean anything');
    assert.deepEqual([data.issues.filter((issue) => issue.kind === 'cycle'), data.relationships.length], [[], before.relationships.length]);
  });

  it('stops before analysis when the config is invalid', async () => {
    const repoRoot = await copyOfFixture();
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ outptu: 'x.html' }));

    await assert.rejects(run(repoRoot, TEST_DEPENDENCIES), ConfigError);
  });
});

describe('run on a folder with more files than expected', () => {
  it('warns that the folder may not be the intended project, and still writes the report', async () => {
    const warnings: string[] = [];

    const summary = await run(await copyOfFixture(), TEST_DEPENDENCIES, { warn: (text) => warnings.push(text), largeRepoFileCount: 2 });

    assert.deepEqual(
      { warned: warnings.length === 1 && warnings[0]!.startsWith('Found 10 source files under '), wrote: summary.reportPath.endsWith('map.html') },
      { warned: true, wrote: true },
    );
  });

  it('stays quiet below the limit', async () => {
    const warnings: string[] = [];

    await run(await copyOfFixture(), TEST_DEPENDENCIES, { warn: (text) => warnings.push(text) });

    assert.deepEqual(warnings, []);
  });
});

describe('run with a coverage file', () => {
  const CART = 'inc/class-cart.php';
  const UNUSED_HELPER = symbolElementId('php', CART, 'Shop\\unused_helper');

  async function runWithCoverage(coverage: string[], files: Record<string, string>) {
    const repoRoot = await copyOfFixture();
    const config = JSON.parse(await readFile(path.join(repoRoot, CONFIG_FILE_NAME), 'utf8')) as Record<string, unknown>;
    await writeFile(path.join(repoRoot, CONFIG_FILE_NAME), JSON.stringify({ ...config, coverage }));
    for (const [file, text] of Object.entries(files)) await writeFile(path.join(repoRoot, file), text);
    const summary = await run(repoRoot, TEST_DEPENDENCIES);
    return { summary, data: await reportDataAt(summary.reportPath) };
  }

  it('scores the functions the coverage covers and records which file it came from', async () => {
    const lcov = `SF:/ci/checkout/${CART}\nDA:22,0\nDA:23,0\nend_of_record\n`;

    const { summary, data } = await runWithCoverage(['lcov.info'], { 'lcov.info': lcov });

    const helper = data.elements.find((element) => element.id === UNUSED_HELPER);
    assert.deepEqual(
      { coverageUsed: summary.coverageUsed, sources: data.run.coverage?.map((source) => source.path), summarySources: summary.coverage.map((source) => source.path), lineCoverage: helper?.metrics.lineCoverage, crap: helper?.metrics.crap },
      { coverageUsed: true, sources: ['lcov.info'], summarySources: ['lcov.info'], lineCoverage: 0, crap: 2 },
    );
  });

  it('warns about a missing coverage file and still writes the report', async () => {
    const { summary, data } = await runWithCoverage(['missing.xml'], {});

    assert.deepEqual(
      { coverageUsed: summary.coverageUsed, warning: data.diagnostics.find((diagnostic) => diagnostic.path === 'missing.xml')?.message, summaryWarnings: summary.coverageDiagnostics.map((diagnostic) => diagnostic.message) },
      { coverageUsed: false, warning: 'Could not read this coverage file (ENOENT); CRAP scores were not computed from it', summaryWarnings: ['Could not read this coverage file (ENOENT); CRAP scores were not computed from it'] },
    );
  });
});
