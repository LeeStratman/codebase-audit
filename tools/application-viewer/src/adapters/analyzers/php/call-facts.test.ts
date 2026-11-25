import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { CallPattern } from '../../../core/conventions/index.ts';
import { fileElementId, symbolElementId } from '../../../core/model/index.ts';
import { analyzeWith, sourceFiles } from '../test-support/analyze.ts';
import type { LanguageAnalyzer } from '../types.ts';
import { createPhpAnalyzer } from './php-analyzer.ts';

let analyzer: LanguageAnalyzer;
before(async () => { analyzer = await createPhpAnalyzer(); });

const REST_ROUTE: CallPattern = { language: 'php', callee: { name: 'register_rest_route' }, args: ['0', '1', '2.methods', '2.callback'] };
const ENQUEUE: CallPattern = { language: 'php', callee: { name: 'wp_enqueue_script' }, args: ['0', '1'] };
const GET_RESULTS: CallPattern = { language: 'php', callee: { name: 'get_results', receiver: '$wpdb' }, args: ['0'] };

async function callsIn(code: string, patterns: CallPattern[], path = 'inc/api.php') {
  return (await analyzeWith(analyzer, sourceFiles('php', { [path]: `<?php\n${code}` }), patterns)).calls;
}

describe('PHP call-site facts', () => {
  it('reports a matching global function call with its literal arguments', async () => {
    const [call] = await callsIn(`register_rest_route( 'acme/v1', '/items', [ 'methods' => 'GET' ] );`, [REST_ROUTE]);

    assert.deepEqual(call?.args, {
      '0': { kind: 'string', value: 'acme/v1' },
      '1': { kind: 'string', value: '/items' },
      '2.methods': { kind: 'string', value: 'GET' },
    });
  });

  it('matches a namespaced call that falls back to the global function', async () => {
    const calls = await callsIn(`namespace Acme;\nregister_rest_route( 'acme/v1', '/x' );`, [REST_ROUTE]);

    assert.equal(calls.length, 1);
  });

  it('ignores calls no pattern asks for', async () => {
    assert.deepEqual(await callsIn(`add_action( 'init', 'boot' );`, [REST_ROUTE]), []);
  });

  it('attributes the call to the function around it', async () => {
    const [call] = await callsIn(`function routes() { register_rest_route( 'a/v1', '/b' ); }`, [REST_ROUTE]);

    assert.equal(call?.callerId, symbolElementId('php', 'inc/api.php', 'routes'));
  });

  it('folds same-file constants, class constants and concatenation', async () => {
    const [call] = await callsIn(`const NS = 'acme/v1';\nclass Api { const BASE = '/items'; function r() { register_rest_route( NS, self::BASE . '/(?P<id>\\\\d+)' ); } }`, [REST_ROUTE]);

    assert.deepEqual([call?.args['0'], call?.args['1']], [{ kind: 'string', value: 'acme/v1' }, { kind: 'string', value: '/items/(?P<id>\\d+)' }]);
  });

  it('folds class constants and define()d constants declared in other files, through use imports and chains', async () => {
    const files = sourceFiles('php', {
      'acme.php': `<?php\ndefine( 'ACME_FILE', __FILE__ );`,
      'inc/links.php': `<?php\nnamespace Acme\\Support;\nclass Links { const REST_NAMESPACE = 'acme/v1'; }`,
      'inc/routes.php': `<?php\nnamespace Acme\\Rest;\nuse Acme\\Support\\Links;\nclass Routes { const NS = Links::REST_NAMESPACE; }`,
      'inc/api.php': `<?php\nnamespace Acme\\Rest;\nclass Api { function r() { register_rest_route( Routes::NS, '/items' ); wp_enqueue_script( 'a', plugins_url( 'build/a.js', ACME_FILE ) ); } }`,
    });

    const { calls } = await analyzeWith(analyzer, files, [REST_ROUTE, ENQUEUE]);

    assert.deepEqual([calls.find((call) => call.pattern === REST_ROUTE)?.args['0'], calls.find((call) => call.pattern === ENQUEUE)?.args['1']], [
      { kind: 'string', value: 'acme/v1' },
      { kind: 'call', callee: 'plugins_url', args: [{ kind: 'string', value: 'build/a.js' }, { kind: 'string', value: 'acme.php' }] },
    ]);
  });

  it('folds a class constant named NAMESPACE, which the grammar cannot parse as written', async () => {
    const files = sourceFiles('php', {
      'inc/routes.php': `<?php\nnamespace Acme;\nclass Routes {\n\tconst NAMESPACE = 'acme/v1';\n\tpublic static function register() { register_rest_route( self::NAMESPACE, '/items' ); }\n}`,
    });

    const { calls, diagnostics } = await analyzeWith(analyzer, files, [REST_ROUTE]);

    assert.deepEqual({ namespace: calls[0]?.args['0'], line: calls[0]?.location.startLine, diagnostics }, {
      namespace: { kind: 'string', value: 'acme/v1' }, line: 5, diagnostics: [],
    });
  });

  it('leaves a constant that refers to itself unknown', async () => {
    const [call] = await callsIn(`class A { const X = B::Y; }\nclass B { const Y = A::X; }\nregister_rest_route( A::X, '/b' );`, [REST_ROUTE]);

    assert.equal(call?.args['0']?.kind, 'expression');
  });

  it('resolves an in-repo callback to its element', async () => {
    const [call] = await callsIn(`class Api { function get() {} function r() { register_rest_route( 'a/v1', '/b', [ 'callback' => [ $this, 'get' ] ] ); } }`, [REST_ROUTE]);

    assert.deepEqual(call?.args['2.callback'], { kind: 'element', id: symbolElementId('php', 'inc/api.php', 'Api::get') });
  });

  it('describes a nested call and __FILE__ without interpreting them', async () => {
    const [call] = await callsIn(`wp_enqueue_script( 'acme', plugins_url( 'build/index.js', __FILE__ ) );`, [ENQUEUE], 'acme.php');

    assert.deepEqual(call?.args['1'], { kind: 'call', callee: 'plugins_url', args: [{ kind: 'string', value: 'build/index.js' }, { kind: 'string', value: 'acme.php' }] });
  });

  it('keeps the literal parts of an interpolated string', async () => {
    const [call] = await callsIn(`function q() { global $wpdb; $wpdb->get_results( "SELECT * FROM {$wpdb->prefix}acme_items" ); }`, [GET_RESULTS]);

    assert.deepEqual(call?.args['0'], { kind: 'concat', parts: [
      { kind: 'string', value: 'SELECT * FROM ' }, { kind: 'expression', text: '$wpdb->prefix' }, { kind: 'string', value: 'acme_items' },
    ] });
  });

  it('matches a method called on the named receiver only', async () => {
    const calls = await callsIn(`$wpdb->get_results( 'a' ); $other->get_results( 'b' );`, [GET_RESULTS]);

    assert.deepEqual(calls.map((call) => call.callerId), [fileElementId('php', 'inc/api.php')]);
  });
});

describe('PHP call-site facts bound one step away', () => {
  const SCHEDULE: CallPattern = { language: 'php', callee: { name: 'wp_schedule_event' }, args: ['2'] };

  it("fills an interpolated route from each caller's argument", async () => {
    const calls = await callsIn(`class Rest {
  static function routes() {
    self::pair( 'owners' );
    self::pair( 'proofers' );
  }
  private static function pair( string $holders ) { register_rest_route( 'a/v1', "/bulk/{$holders}/move" ); }
}`, [REST_ROUTE]);

    assert.deepEqual(calls.map((call) => call.args['1']), [{ kind: 'string', value: '/bulk/owners/move' }, { kind: 'string', value: '/bulk/proofers/move' }]);
  });

  it('fills a promoted constructor property from each new', async () => {
    const calls = await callsIn(`final class Cron_Event {
  function __construct( private string $hook ) {}
  function ensure_scheduled() { wp_schedule_event( time(), 'daily', $this->hook ); }
}
class Digest { static function cron_event() { return new Cron_Event( 'acme_digest' ); } }`, [SCHEDULE]);

    assert.deepEqual(calls.map((call) => call.args['2']), [{ kind: 'string', value: 'acme_digest' }]);
  });

  it('folds self::CONST passed to new, where self is still the enclosing class', async () => {
    const calls = await callsIn(`final class Cron_Event {
  function __construct( private string $hook ) {}
  function ensure_scheduled() { wp_schedule_event( time(), 'daily', $this->hook ); }
}
class Digest { const HOOK = 'acme_digest'; static function cron_event() { return new Cron_Event( self::HOOK ); } }`, [SCHEDULE]);

    assert.deepEqual(calls.map((call) => call.args['2']), [{ kind: 'string', value: 'acme_digest' }]);
  });

  it("inlines a helper's returned namespace", async () => {
    const [call] = await callsIn(`class Api { static function ns() { return 'acme/v1'; } function r() { register_rest_route( self::ns(), '/items' ); } }`, [REST_ROUTE]);

    assert.deepEqual(call?.args['0'], { kind: 'string', value: 'acme/v1' });
  });

  it('keeps a parameter as written when nothing in the repo calls the function', async () => {
    const [call] = await callsIn(`function routes( $ns ) { register_rest_route( $ns, '/items' ); }`, [REST_ROUTE]);

    assert.deepEqual(call?.args['0'], { kind: 'expression', text: '$ns' });
  });

  it("does not fill an anonymous class method's parameter from the enclosing method's callers", async () => {
    const calls = await callsIn(`class A {
  static function boot() { self::outer( '/from-outer-caller' ); }
  static function outer( $a ) { return new class { function inner( $x ) { register_rest_route( 'n/v1', $x ); } }; }
}`, [REST_ROUTE]);

    assert.deepEqual(calls.map((call) => call.args['1']), [{ kind: 'expression', text: '$x' }]);
  });
});
