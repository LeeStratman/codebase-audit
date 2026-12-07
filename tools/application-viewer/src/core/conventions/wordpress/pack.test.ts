import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { UNKNOWN_SEGMENT } from '../../model/route-matching.ts';
import { at, block, call, concat, element, expression, fact, plugin, str } from '../test-support/facts.ts';
import type { CallSiteFact, ManifestFact, PackInput } from '../types.ts';
import { wordpressPack } from './pack.ts';
import {
  ADD_ACTION, ADD_FILTER, ADMIN_PAGES, API_FETCH, CAPABILITY_CHECKS, DB_DELTA, DB_READS, DB_WRITES, EVENT_FIRES, FETCH, LOCALIZE, REMOTE_REQUESTS, REST_ROUTE, SCRIPT_CALLS,
} from './patterns.ts';

const ACME = plugin('Acme Shop', 'acme/acme.php');
const FILES = ['acme/acme.php', 'acme/src/editor.js', 'acme/src/view.ts', 'acme/blocks/cart/index.js', 'acme/admin/settings.js']
  .map((path) => ({ path, language: path.endsWith('.php') ? 'php' as const : 'ts' as const }));

function interpret(calls: CallSiteFact[], manifests: ManifestFact[] = [ACME]) {
  const input: PackInput = { manifests, calls, files: FILES };
  return wordpressPack.interpret(input);
}

const dbRead = (method: string) => DB_READS.find((pattern) => pattern.callee.name === method)!;
const dbWrite = (method: string) => DB_WRITES.find((pattern) => pattern.callee.name === method)!;
const enqueue = SCRIPT_CALLS[0]!;
const addMenuPage = ADMIN_PAGES.find((page) => page.pattern.callee.name === 'add_menu_page')!;

describe('wordpressPack', () => {
  describe('applies to', () => {
    it('plugins, themes, blocks, and npm packages that depend on @wordpress/ packages', () => {
      const npm = (dependencies: string[]): ManifestFact => ({ kind: 'npm-package', path: 'package.json', name: 'x', dependencies, entries: [], workspaces: [], location: at('package.json') });

      assert.deepEqual(
        [[ACME], [block('b/block.json', [])], [npm(['@wordpress/scripts'])], [npm(['react'])], []].map((manifests) => wordpressPack.appliesTo(manifests)),
        [true, true, true, false, false],
      );
    });
  });

  describe('containers', () => {
    it('makes the plugin a server container rooted at its folder and names the system after it', () => {
      const facts = interpret([]);

      assert.deepEqual(facts.containers.map(({ key, type, root, technology }) => ({ key, type, root, technology })), [
        { key: 'acme-shop', type: 'server', root: 'acme', technology: 'PHP · WordPress plugin' },
      ]);
      assert.equal(facts.systemName, 'Acme Shop');
    });

    it('leaves the system unnamed when the repo holds more than one plugin', () => {
      const facts = interpret([], [ACME, plugin('Other', 'other/other.php')]);

      assert.equal(facts.systemName, undefined);
    });

    it('puts block.json editor and view scripts in editor and front-end containers', () => {
      const cart = block('acme/blocks/cart/block.json', [{ field: 'editorScript', ref: 'file:./index.js' }, { field: 'viewScript', ref: 'file:../../build/view.js' }]);

      const facts = interpret([], [ACME, cart]);

      assert.deepEqual(facts.containers.filter((container) => container.type !== 'server').map(({ key, entryFiles, technology }) => ({ key, entryFiles, technology })), [
        { key: 'acme-shop-editor', entryFiles: ['acme/blocks/cart/index.js'], technology: 'JavaScript' },
        { key: 'acme-shop-frontend', entryFiles: ['acme/src/view.ts'], technology: 'TypeScript' },
      ]);
    });

    it('places an enqueued script by the hook its callback is added to', () => {
      const callback = 'php:acme/acme.php#acme_admin_assets';
      const calls = [
        fact(ADD_ACTION, { 0: str('admin_enqueue_scripts'), 1: element(callback) }),
        fact(enqueue, { 0: str('acme-settings'), 1: call('plugins_url', str('admin/settings.js'), str('acme/acme.php')) }, 'acme/acme.php', callback),
      ];

      const facts = interpret(calls);

      assert.deepEqual(facts.containers.find((container) => container.type === 'browser-admin')?.entryFiles, ['acme/admin/settings.js']);
      assert.deepEqual(facts.scripts.map(({ handle, sourcePath, containerKey }) => ({ handle, sourcePath, containerKey })), [
        { handle: 'acme-settings', sourcePath: 'acme/admin/settings.js', containerKey: 'acme-shop-admin' },
      ]);
    });

    it('maps a built script URL back to its source file', () => {
      const calls = [fact(enqueue, { 0: str('acme-editor'), 1: concat(call('plugin_dir_url', str('acme/acme.php')), str('build/editor.js')) })];

      const facts = interpret(calls);

      assert.deepEqual(facts.scripts.map((script) => script.sourcePath), ['acme/src/editor.js']);
    });

    it('adds the WordPress database when $wpdb or dbDelta is used', () => {
      const facts = interpret([fact(dbRead('get_var'), { 0: str('SELECT COUNT(*) FROM wp_items') })]);

      assert.deepEqual(facts.containers.find((container) => container.type === 'database')?.key, 'wordpress-database');
    });
  });

  describe('REST endpoints', () => {
    it('joins namespace and route and reads methods, handler and public access', () => {
      const calls = [fact(REST_ROUTE, {
        0: str('/acme/v1/'), 1: str('/items/(?P<id>\\d+)'),
        '2.methods': expression('WP_REST_Server::EDITABLE'), '2.callback': element('php:acme/acme.php#update_item'),
        '2.permission_callback': str('__return_true'),
      })];

      const [endpoint] = interpret(calls).endpoints;

      assert.deepEqual(
        { route: endpoint!.route, methods: endpoint!.methods, handlerId: endpoint!.handlerId, public: endpoint!.public },
        { route: 'acme/v1/items/(?P<id>\\d+)', methods: ['POST', 'PUT', 'PATCH'], handlerId: 'php:acme/acme.php#update_item', public: true },
      );
    });

    it('reads every handler of a route registered as a list, ignoring keys such as schema', () => {
      const calls = [fact(REST_ROUTE, {
        0: str('acme/v1'), 1: str('items'),
        '2.0.methods': expression('\\WP_REST_Server::READABLE'), '2.0.callback': element('php:acme/acme.php#Api::list'),
        '2.1.methods': str('POST'), '2.1.permission_callback': str('__return_true'),
      })];

      const [endpoint] = interpret(calls).endpoints;

      assert.deepEqual({ methods: endpoint!.methods, handlerId: endpoint!.handlerId, public: endpoint!.public }, {
        methods: ['GET', 'POST'], handlerId: 'php:acme/acme.php#Api::list', public: true,
      });
    });

    it('defaults to GET and skips routes whose path is not known', () => {
      const calls = [
        fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('items'), '2.methods': str('GET, POST') }),
        fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('stats') }),
        fact(REST_ROUTE, { 0: expression('$this->namespace'), 1: str('hidden') }),
      ];

      assert.deepEqual(interpret(calls).endpoints.map(({ route, methods }) => ({ route, methods })), [
        { route: 'acme/v1/items', methods: ['GET', 'POST'] },
        { route: 'acme/v1/stats', methods: ['GET'] },
      ]);
    });

    it('reads apiFetch paths and /wp-json/ fetch URLs as REST calls, with unknown parts as placeholders', () => {
      const calls = [
        fact(API_FETCH[0]!, { '0.path': concat(str('/acme/v1/items/'), expression('id')), '0.method': str('post') }, 'acme/src/editor.js', 'ts:acme/src/editor.js'),
        fact(FETCH[0]!, { 0: str('https://example.com/wp-json/acme/v1/stats?x=1') }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
        fact(FETCH[0]!, { 0: str('https://api.example.com/items') }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
      ];

      assert.deepEqual(interpret(calls).endpointCalls.map(({ route, method }) => ({ route, method })), [
        { route: `/acme/v1/items/${UNKNOWN_SEGMENT}`, method: 'POST' },
        { route: '/acme/v1/stats', method: undefined },
      ]);
    });

    it('reads the path inside addQueryArgs()', () => {
      const calls = [fact(API_FETCH[0]!, { '0.path': call('addQueryArgs', str('/acme/v1/people'), expression('{ search }')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts')];

      assert.deepEqual(interpret(calls).endpointCalls.map((endpointCall) => endpointCall.route), ['/acme/v1/people']);
    });

    it('keeps a fetch with an unknown base only when it reaches a registered route', () => {
      const calls = [
        fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('items') }),
        fact(FETCH[0]!, { 0: concat(expression('acmeData.root'), str('acme/v1/items')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
        fact(FETCH[0]!, { 0: concat(expression('acmeData.root'), str('acme/v1/other')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
      ];

      assert.deepEqual(interpret(calls).endpointCalls.map((endpointCall) => endpointCall.route), [`${UNKNOWN_SEGMENT}acme/v1/items`]);
    });

    it('keeps an apiFetch call with an unknown base when it reaches a registered route', () => {
      const calls = [
        fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('items') }),
        fact(API_FETCH[0]!, { '0.path': concat(expression('base'), str('/acme/v1/items')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
        fact(API_FETCH[0]!, { '0.path': concat(expression('base'), str('/acme/v1/other')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
      ];

      assert.deepEqual(interpret(calls).endpointCalls.map((endpointCall) => endpointCall.route), [`${UNKNOWN_SEGMENT}/acme/v1/items`]);
    });

    it('keeps a call whose namespace is known only at run time when its tail reaches a registered route', () => {
      const calls = [
        fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('/internal/overview') }),
        fact(API_FETCH[0]!, { '0.path': concat(str('/'), expression('NAMESPACE'), str('/internal/overview')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
        fact(API_FETCH[0]!, { '0.path': concat(str('/'), expression('NAMESPACE'), str('/internal/missing')) }, 'acme/src/view.ts', 'ts:acme/src/view.ts'),
      ];

      assert.deepEqual(interpret(calls).endpointCalls.map((endpointCall) => endpointCall.route), [`/${UNKNOWN_SEGMENT}/internal/overview`]);
    });
  });

  describe('data', () => {
    it('records which table each $wpdb call reads or writes', () => {
      const calls = [
        fact(dbRead('get_results'), { 0: call('$wpdb->prepare', concat(str('SELECT * FROM '), expression('$wpdb->prefix'), str('items i JOIN wp_users u ON 1'))) }),
        fact(dbRead('query'), { 0: str('DELETE FROM wp_items WHERE 1') }),
        fact(dbWrite('insert'), { 0: concat(expression('$wpdb->prefix'), str('orders')) }),
        fact(dbWrite('update'), { 0: expression('$wpdb->posts') }),
        fact(DB_DELTA, { 0: str('CREATE TABLE wp_logs (id int)') }),
      ];

      assert.deepEqual(interpret(calls).tableAccess.map(({ table, access }) => `${access} ${table}`), [
        'read items', 'read users', 'write items', 'write orders', 'write posts', 'write logs',
      ]);
    });

    it('records data handed to scripts by wp_localize_script', () => {
      const calls = [fact(LOCALIZE, { 0: str('acme-editor'), 1: str('acmeData') })];

      assert.deepEqual(interpret(calls).dataHandoffs.map(({ handle, objectName }) => ({ handle, objectName })), [{ handle: 'acme-editor', objectName: 'acmeData' }]);
    });

    it('turns wp_remote_* URLs into services by host', () => {
      const calls = [fact(REMOTE_REQUESTS[0]!, { 0: str('https://api.stripe.com/v1/charges') }), fact(REMOTE_REQUESTS[1]!, { 0: expression('$url') })];

      assert.deepEqual(interpret(calls).services.map((service) => service.host), ['api.stripe.com']);
    });
  });

  describe('events', () => {
    it('asks analyzers for the calls that fire and listen for events', () => {
      const names = wordpressPack.callPatterns.map((pattern) => pattern.callee.name);

      assert.ok(['do_action', 'apply_filters', 'wp_schedule_event', 'add_action', 'add_filter'].every((name) => names.includes(name)));
    });

    it('reports where an event is fired and heard', () => {
      const facts = interpret([
        fact(EVENT_FIRES[0]!.pattern, { '0': str('acme_saved') }, 'acme/acme.php', 'php:acme/acme.php#save'),
        fact(ADD_FILTER, { '0': str('acme_saved'), '1': element('php:acme/acme.php#notify') }),
      ]);

      assert.deepEqual([facts.firedEvents.map((event) => event.hook), facts.heardEvents.map((event) => event.listenerId)], [['acme_saved'], ['php:acme/acme.php#notify']]);
    });
  });

  describe('people', () => {
    it('names the role behind a capability check or admin page', () => {
      const calls = [
        fact(CAPABILITY_CHECKS[0]!, { 0: str('manage_options') }),
        fact(CAPABILITY_CHECKS[0]!, { 0: str('edit_posts') }),
        fact(CAPABILITY_CHECKS[0]!, { 0: str('acme_custom') }),
        fact(addMenuPage.pattern, { 0: str('Acme'), 2: str('publish_posts') }),
      ];

      assert.deepEqual(interpret(calls).actors.map(({ name, containerKey }) => `${name} → ${containerKey}`), [
        'Administrator → acme-shop', 'Contributor → acme-shop', 'Logged-in user → acme-shop', 'Author → acme-shop',
      ]);
    });

    it('adds content authors for editor scripts and site visitors for front-end scripts and public routes', () => {
      const cart = block('acme/blocks/cart/block.json', [{ field: 'editorScript', ref: 'file:./index.js' }, { field: 'viewScript', ref: 'file:../../src/view.ts' }]);
      const calls = [fact(REST_ROUTE, { 0: str('acme/v1'), 1: str('items'), '2.permission_callback': str('__return_true') })];

      const facts = interpret(calls, [ACME, cart]);

      assert.deepEqual(facts.actors.map(({ name, containerKey }) => `${name} → ${containerKey}`), [
        'Content author → acme-shop-editor', 'Site visitor → acme-shop-frontend', 'Site visitor → acme-shop',
      ]);
    });
  });

  it('groups global PHP names and @wordpress/ packages under the WordPress external system', () => {
    assert.deepEqual(interpret([]).externalGroups, [
      { language: 'php', prefix: '', as: { system: 'WordPress' } },
      { language: 'ts', prefix: '@wordpress/', as: { system: 'WordPress' } },
    ]);
  });
});
