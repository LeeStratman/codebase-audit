import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { externalElementId, fileElementId, symbolElementId } from '../../../core/model/index.ts';
import { analyzeWith, elementIdsOfKind, relationshipsOfKind, sourceFiles } from '../test-support/analyze.ts';
import type { LanguageAnalyzer } from '../types.ts';
import { createPhpAnalyzer } from './php-analyzer.ts';

let analyzer: LanguageAnalyzer;
before(async () => { analyzer = await createPhpAnalyzer(); });

function analyze(contents: Record<string, string>) {
  return analyzeWith(analyzer, sourceFiles('php', contents));
}

function phpId(path: string, qualifiedName: string) {
  return symbolElementId('php', path, qualifiedName);
}

const REPO = `<?php
namespace App\\Data;
class Repo {
  public static function find() {}
  protected function boot() {}
}
`;

describe('PHP analyzer: code lines', () => {
  const ROUTES = `<?php
/**
 * Registers the routes.
 */
class Routes {

  // one route per action
  public function register() {
    register_rest_route( 'shop/v1', '/orders', array(
      'methods'  => 'GET',
      'args'     => array(
        'page' => array( 'type' => 'integer' ),
      ),
    ) );
  }

  public function guarded() {
    return array(
      'callback' => function () {
        return 1;
      },
    );
  }
}
`;

  function linesOf(model: Awaited<ReturnType<typeof analyze>>['model'], name: string) {
    return model.get(phpId('inc/routes.php', name))?.metrics.lines;
  }

  it('leaves comments and blank lines out of a file and a class', async () => {
    const { model } = await analyze({ 'inc/routes.php': ROUTES });

    assert.deepEqual([model.get(fileElementId('php', 'inc/routes.php'))?.metrics.lines, linesOf(model, 'Routes')], [18, 17]);
  });

  it('counts one line per entry of an array that only declares data', async () => {
    const { model } = await analyze({ 'inc/routes.php': ROUTES });

    assert.equal(linesOf(model, 'Routes::register'), 6);
  });

  it('counts an array holding a closure in full', async () => {
    const { model } = await analyze({ 'inc/routes.php': ROUTES });

    assert.equal(linesOf(model, 'Routes::guarded'), 7);
  });
});

describe('PHP analyzer: declarations', () => {
  it('qualifies classes with their namespace', async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO });

    assert.deepEqual(elementIdsOfKind(model, 'class'), [phpId('inc/Repo.php', 'App\\Data\\Repo')]);
  });

  it('records the namespace a file declares on the file', async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO, 'functions.php': `<?php function theme_setup() {}` });

    assert.deepEqual([model.get(fileElementId('php', 'inc/Repo.php'))?.namespace, model.get(fileElementId('php', 'functions.php'))?.namespace], ['App\\Data', undefined]);
  });

  it('records the first of several namespaces in one file', async () => {
    const { model } = await analyze({ 'inc/multi.php': `<?php namespace A { function f() {} } namespace B { function f() {} }` });

    assert.equal(model.get(fileElementId('php', 'inc/multi.php'))?.namespace, 'A');
  });

  it('declares methods and properties with their visibility', async () => {
    const { model } = await analyze({ 'inc/Cart.php': `<?php class Cart { private $total = 0; protected function add() {} function sum() {} }` });

    const members = model.children(phpId('inc/Cart.php', 'Cart')).map((m) => `${m.kind} ${m.name} ${m.visibility}`);
    assert.deepEqual(members, ['property $total private', 'method add protected', 'method sum public']);
  });

  it('declares a function wrapped in a function_exists guard', async () => {
    const { model } = await analyze({ 'functions.php': `<?php if ( ! function_exists( 'theme_setup' ) ) { function theme_setup() {} }` });

    assert.deepEqual(elementIdsOfKind(model, 'function'), [phpId('functions.php', 'theme_setup')]);
  });

  it('applies each braced namespace to its own body', async () => {
    const { model } = await analyze({ 'inc/multi.php': `<?php namespace A { function f() {} } namespace B { function f() {} }` });

    assert.deepEqual(elementIdsOfKind(model, 'function'), [phpId('inc/multi.php', 'A\\f'), phpId('inc/multi.php', 'B\\f')]);
  });

  it('declares interfaces and traits, and models enums as classes', async () => {
    const { model } = await analyze({ 'inc/types.php': `<?php interface Saves {} trait Logs {} enum Suit: string { case H = 'h'; }` });

    assert.deepEqual(
      model.elements.filter((e) => e.location?.path === 'inc/types.php' && e.kind !== 'file').map((e) => `${e.kind} ${e.name}`),
      ['trait Logs', 'interface Saves', 'class Suit'],
    );
  });

  it('counts elseif, short-circuit operators, ternaries, match arms and switch cases in complexity', async () => {
    const { model } = await analyze({
      'inc/branchy.php': `<?php function branchy($a, $b) {
        if ($a && $b) {} elseif ($a) {}
        $x = $a ? 1 : 2;
        $y = match($a) { 1 => 'one', default => 'other' };
        switch ($b) { case 1: break; default: break; }
      }`,
    });

    assert.equal(model.get(phpId('inc/branchy.php', 'branchy'))?.metrics.cyclomaticComplexity, 7);
  });

  it('parses an HTML template without diagnostics', async () => {
    const { diagnostics } = await analyze({ 'templates/single.php': `<article><?php the_title(); ?></article>\n<?php if ( have_posts() ) : ?><p>x</p><?php endif; ?>\n` });

    assert.deepEqual(diagnostics, []);
  });
});

describe('PHP analyzer: name resolution', () => {
  it('resolves a class through a use alias', async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO, 'inc/Cart.php': `<?php namespace App\\Shop; use App\\Data\\Repo as Base; class Cart extends Base {}` });

    assert.deepEqual(relationshipsOfKind(model, 'extends'), [`${phpId('inc/Cart.php', 'App\\Shop\\Cart')} -> ${phpId('inc/Repo.php', 'App\\Data\\Repo')}`]);
  });

  it('records a use statement as an import', async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO, 'inc/Cart.php': `<?php namespace App\\Shop; use App\\Data\\Repo;` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), [`php:inc/Cart.php -> ${phpId('inc/Repo.php', 'App\\Data\\Repo')}`]);
  });

  it('falls back to a global function when the namespaced one does not exist', async () => {
    const { model } = await analyze({ 'helpers.php': `<?php function helper() {}`, 'inc/a.php': `<?php namespace App; function run() { helper(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`${phpId('inc/a.php', 'App\\run')} -> ${phpId('helpers.php', 'helper')}`]);
  });

  it('resolves a function imported with use function', async () => {
    const { model } = await analyze({ 'inc/util.php': `<?php namespace App\\Util; function format() {}`, 'inc/a.php': `<?php use function App\\Util\\format as fmt; fmt();` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`php:inc/a.php -> ${phpId('inc/util.php', 'App\\Util\\format')}`]);
  });

  it('matches function names case-insensitively', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php function helper() {} HELPER();` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`php:inc/a.php -> ${phpId('inc/a.php', 'helper')}`]);
  });

  it('records an unknown class as an external by its fully qualified name', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php namespace App; function run() { return new \\WP_Query(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'instantiates'), [`${phpId('inc/a.php', 'App\\run')} -> ext:php#WP_Query`]);
  });
});

describe('PHP analyzer: method calls', () => {
  const CHILD = `<?php
namespace App\\Shop;
use App\\Data\\Repo;
trait Logs { public function log() {} }
class Cart extends Repo {
  use Logs;
  public function run() { $this->total(); $this->boot(); $this->log(); self::make(); parent::boot(); Repo::find(); }
  public function total() {}
  public static function make() {}
}
`;
  const CART = (member: string) => phpId('inc/Cart.php', `App\\Shop\\${member}`);
  const callsFromRun = async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO, 'inc/Cart.php': CHILD });
    return relationshipsOfKind(model, 'calls').filter((line) => line.startsWith(`${CART('Cart::run')} `));
  };

  it('resolves $this->method() to the class\'s own method', async () => {
    assert.ok((await callsFromRun()).includes(`${CART('Cart::run')} -> ${CART('Cart::total')}`));
  });

  it('resolves $this->method() to a method inherited from the parent class', async () => {
    assert.ok((await callsFromRun()).includes(`${CART('Cart::run')} -> ${phpId('inc/Repo.php', 'App\\Data\\Repo::boot')}`));
  });

  it('resolves $this->method() to a method provided by a trait', async () => {
    assert.ok((await callsFromRun()).includes(`${CART('Cart::run')} -> ${CART('Logs::log')}`));
  });

  it('resolves self:: to the enclosing class', async () => {
    assert.ok((await callsFromRun()).includes(`${CART('Cart::run')} -> ${CART('Cart::make')}`));
  });

  it('resolves a static call on another class', async () => {
    assert.ok((await callsFromRun()).includes(`${CART('Cart::run')} -> ${phpId('inc/Repo.php', 'App\\Data\\Repo::find')}`));
  });

  it('resolves a method called directly on a new instance', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php class Report { function build() {} } function run() { (new Report())->build(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`${phpId('inc/a.php', 'run')} -> ${phpId('inc/a.php', 'Report::build')}`]);
  });

  it('does not guess the target of a call through an untyped variable', async () => {
    const { model } = await analyze({ 'inc/Repo.php': REPO, 'inc/a.php': `<?php function run($repo) { $repo->boot(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('records implements and uses-trait', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php interface Saves {} trait Logs {} class Cart implements Saves { use Logs; }` });

    assert.deepEqual(
      [...relationshipsOfKind(model, 'implements'), ...relationshipsOfKind(model, 'uses-trait')],
      [`${phpId('inc/a.php', 'Cart')} -> ${phpId('inc/a.php', 'Saves')}`, `${phpId('inc/a.php', 'Cart')} -> ${phpId('inc/a.php', 'Logs')}`],
    );
  });
});

describe('PHP analyzer: WordPress hooks', () => {
  const hooked = async (source: string) => {
    const { model } = await analyze({ 'plugin.php': source });
    return model.relationships.filter((rel) => rel.kind === 'hooked').map((rel) => `${rel.hookName}: ${rel.to}`);
  };

  it('links a string callback to the function and records the hook name', async () => {
    assert.deepEqual(await hooked(`<?php function setup() {} add_action( 'init', 'setup' );`), [`init: ${phpId('plugin.php', 'setup')}`]);
  });

  it('links a [$this, method] callback to the enclosing class method', async () => {
    const source = `<?php class Plugin { function boot() { add_filter( 'the_content', [ $this, 'filter' ] ); } function filter() {} }`;

    assert.deepEqual(await hooked(source), [`the_content: ${phpId('plugin.php', 'Plugin::filter')}`]);
  });

  it('links [Cls::class, method], [\'Cls\', method] and \'Cls::method\' callbacks', async () => {
    const source = `<?php class Assets { static function enqueue() {} }
      add_action( 'a', [ Assets::class, 'enqueue' ] );
      add_action( 'b', array( 'Assets', 'enqueue' ) );
      add_action( 'c', 'Assets::enqueue' );`;

    const target = phpId('plugin.php', 'Assets::enqueue');
    assert.deepEqual(await hooked(source), [`a: ${target}`, `b: ${target}`, `c: ${target}`]);
  });

  it('uses the shortcode tag as the hook name', async () => {
    assert.deepEqual(await hooked(`<?php function render_box() {} add_shortcode( 'box', 'render_box' );`), [`box: ${phpId('plugin.php', 'render_box')}`]);
  });

  it('records no hook link for a closure callback', async () => {
    assert.deepEqual(await hooked(`<?php add_action( 'init', function () {} );`), []);
  });
});

describe('PHP analyzer: references', () => {
  const refs = async (source: string) => {
    const { model } = await analyze({ 'inc/a.php': source });
    return relationshipsOfKind(model, 'references');
  };
  const id = (name: string) => phpId('inc/a.php', name);

  it('records parameter and return type hints as references', async () => {
    const lines = await refs(`<?php class Order {} class Repo {} function load(Repo $repo): ?Order { return null; }`);

    assert.deepEqual(lines, [`${id('load')} -> ${id('Order')}`, `${id('load')} -> ${id('Repo')}`]);
  });

  it('records X::class and X::CONSTANT as references', async () => {
    const lines = await refs(`<?php class Status { const OPEN = 1; } function run() { $a = Status::class; $b = Status::OPEN; }`);

    assert.deepEqual(lines, [`${id('run')} -> ${id('Status')}`, `${id('run')} -> ${id('Status')}`]);
  });

  it('records the class tested by instanceof as a reference', async () => {
    assert.deepEqual(await refs(`<?php class Order {} function is_order($x) { return $x instanceof Order; }`), [`${id('is_order')} -> ${id('Order')}`]);
  });

  it('records in-repo callbacks passed to any function as references', async () => {
    const lines = await refs(`<?php function format_row($r) {}
      class Table { function sort($rows) { usort($rows, [$this, 'compare']); return array_map('format_row', $rows); } function compare($a, $b) {} }`);

    assert.deepEqual(lines, [`${id('Table::sort')} -> ${id('Table::compare')}`, `${id('Table::sort')} -> ${id('format_row')}`]);
  });

  it('ignores string arguments that are not declared functions', async () => {
    assert.deepEqual(await refs(`<?php function log_it() { error_log('format_row'); }`), []);
  });

  it('records a Slim route handler written as Cls::class . \':method\' through the file\'s use imports', async () => {
    const { model } = await analyze({
      'src/Controllers/Orders.php': `<?php namespace App\\Controllers; class Orders { function list() {} function show() {} }`,
      'src/routes.php': `<?php use App\\Controllers\\Orders; function routes($app) { $app->get('/orders', Orders::class . ':list'); $app->get('/order', Orders::class . '::show'); }`,
    });

    assert.deepEqual(relationshipsOfKind(model, 'references'), [
      `${phpId('src/routes.php', 'routes')} -> ${phpId('src/Controllers/Orders.php', 'App\\Controllers\\Orders')}`,
      `${phpId('src/routes.php', 'routes')} -> ${phpId('src/Controllers/Orders.php', 'App\\Controllers\\Orders')}`,
      `${phpId('src/routes.php', 'routes')} -> ${phpId('src/Controllers/Orders.php', 'App\\Controllers\\Orders::list')}`,
      `${phpId('src/routes.php', 'routes')} -> ${phpId('src/Controllers/Orders.php', 'App\\Controllers\\Orders::show')}`,
    ]);
  });

  it('records a Slim route handler written as a \'Cls:method\' string', async () => {
    const lines = await refs(`<?php class Orders { function list() {} } function routes($app) { $app->get('/orders', 'Orders:list'); }`);

    assert.deepEqual(lines, [`${id('routes')} -> ${id('Orders::list')}`]);
  });

  it('ignores colon strings that name no in-repo method', async () => {
    assert.deepEqual(await refs(`<?php class Orders { function list() {} } function go() { header('Location:list'); log('Orders:missing'); }`), []);
  });
});

describe('PHP analyzer: review fixes', () => {
  const fanIn = async (source: string, qualifiedName: string) => {
    const { model } = await analyze({ 'inc/a.php': source });
    return model.get(phpId('inc/a.php', qualifiedName))?.metrics.fanIn;
  };

  it('resolves $this->m() to the parent class method before an interface declaration', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php interface I { function m(); } class P { function m() {} } class C extends P implements I { function go() { $this->m(); } }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`${phpId('inc/a.php', 'C::go')} -> ${phpId('inc/a.php', 'P::m')}`]);
  });

  it('links a REST route callback given inside an options array', async () => {
    const source = `<?php class Api { function reg() { register_rest_route( 'ns', '/x', [ 'methods' => 'GET', 'callback' => [ $this, 'get_items' ] ] ); } function get_items() {} }`;

    assert.equal(await fanIn(source, 'Api::get_items'), 1);
  });

  it('resolves a hook callback built with __NAMESPACE__', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php namespace Theme; function setup() {} add_action( 'after_setup_theme', __NAMESPACE__ . '\\setup' );` });

    assert.deepEqual(model.relationships.filter((rel) => rel.kind === 'hooked').map((rel) => rel.to), [phpId('inc/a.php', 'Theme\\setup')]);
  });

  it('links callbacks passed to method calls and constructors', async () => {
    const source = `<?php function helper() {} class A { function boot($loader) { $loader->add_action( 'init', [ $this, 'on_init' ] ); new Thing( 'helper' ); } function on_init() {} }`;

    assert.deepEqual([await fanIn(source, 'A::on_init'), await fanIn(source, 'helper')], [1, 1]);
  });

  it('links named-argument and legacy &$this hook callbacks', async () => {
    const source = `<?php class P { function boot() { add_action( hook_name: 'init', callback: [ $this, 'a' ] ); add_action( 'wp', array( &$this, 'b' ) ); } function a() {} function b() {} }`;

    assert.deepEqual([await fanIn(source, 'P::a'), await fanIn(source, 'P::b')], [1, 1]);
  });

  it('keeps a function and a class with the same name apart', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php class Foo { function m() {} } function Foo() {} Foo();` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`php:inc/a.php -> ${phpId('inc/a.php', 'Foo()')}`]);
  });

  it('does not attribute $this inside an anonymous class to the enclosing class', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php class A { function make() { return new class { function go() { $this->helper(); } function helper() {} }; } function helper() {} }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('merges external names that differ only in letter case', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php function a() { new WP_Query(); } function b() { new wp_query(); }` });

    assert.deepEqual(model.elements.filter((e) => e.kind === 'external').map((e) => e.id), ['ext:php#WP_Query']);
  });
});

describe('PHP analyzer: robustness', () => {
  it('reports a syntax error with its line', async () => {
    const { diagnostics } = await analyze({ 'inc/broken.php': `<?php\nfunction ok() {}\nfunction broken( {\n` });

    assert.equal(diagnostics[0]?.line, 3);
  });

  it('resolves duplicate declarations to the first file by path, whatever the input order', async () => {
    const files = {
      'b/helpers.php': `<?php function shared() {}`,
      'a/helpers.php': `<?php function shared() {}`,
      'main.php': `<?php shared();`,
    };

    const { model } = await analyze(files);

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`php:main.php -> ${phpId('a/helpers.php', 'shared')}`]);
  });

  it('treats a static property holding the class\'s own instance as the enclosing class in a callback', async () => {
    const source = `<?php class P {
      static $_this; static $other;
      function __construct() { self::$_this = $this; add_action( 'init', array( self::$_this, 'boot' ) ); add_action( 'wp', array( self::$other, 'skip' ) ); }
      function boot() {} function skip() {} }`;
    const { model } = await analyze({ 'p.php': source });

    assert.deepEqual(relationshipsOfKind(model, 'hooked').filter((r) => r.includes('#P::')), ['php:p.php#P::__construct -> php:p.php#P::boot']);
  });

  it('reads the class from a static property\'s default when nothing reassigns it', async () => {
    const source = `<?php namespace App; class Menu {
      public static $_this = '\\\\App\\\\Menu'; static $cls = Menu::class; static $moved = '\\\\App\\\\Menu';
      static function boot() { add_action( 'a', array( self::$_this, 'render' ) ); add_action( 'b', array( self::$cls, 'scripts' ) ); add_action( 'c', array( self::$moved, 'skip' ) ); self::$moved = get_class(); }
      static function render() {} static function scripts() {} static function skip() {} }`;
    const { model } = await analyze({ 'menu.php': source });

    assert.deepEqual(relationshipsOfKind(model, 'hooked').filter((r) => r.includes('Menu::')).map((r) => r.split('::').at(-1)), ['render', 'scripts']);
  });

  it('resolves a duplicated name to the copy sharing the most folders with the caller', async () => {
    const { model } = await analyze({
      'themes/old/functions.php': `<?php function setup() {} class Menu { function render() {} }`,
      'themes/new/functions.php': `<?php function setup() {} class Menu { function render() {} }`,
      'themes/new/inc/nav.php': `<?php class Nav extends Menu {} function nav() { setup(); }`,
    });

    assert.deepEqual(relationshipsOfKind(model, 'calls').filter((r) => !r.includes('ext:')), ['php:themes/new/inc/nav.php#nav() -> php:themes/new/functions.php#setup']);
    assert.deepEqual(relationshipsOfKind(model, 'extends'), [`${phpId('themes/new/inc/nav.php', 'Nav')} -> ${phpId('themes/new/functions.php', 'Menu')}`]);
  });
});

describe('PHP analyzer: calls through typed variables', () => {
  const LOGGER = `<?php
namespace App;
interface Logger { public function log($m); }
class FileLogger implements Logger { public function log($m) {} public function flush() {} }
`;
  const id = (name: string) => phpId('inc/logger.php', `App\\${name}`);

  async function callsFrom(code: string, caller: string): Promise<string[]> {
    const { model } = await analyze({ 'inc/logger.php': LOGGER, 'inc/use.php': `<?php\nnamespace App;\n${code}` });
    return relationshipsOfKind(model, 'calls').filter((line) => line.startsWith(`${phpId('inc/use.php', caller)} `)).map((line) => line.split(' -> ')[1]!);
  }

  it('traces a call through a class-typed parameter to the method of that type', async () => {
    assert.deepEqual(await callsFrom('function run(Logger $log) { $log->log("x"); }', 'App\\run'), [id('Logger::log')]);
  });

  it('accepts nullable hints: ?Logger and Logger|null', async () => {
    const calls = await callsFrom('function a(?FileLogger $l) { $l->flush(); } function b(FileLogger|null $l) { $l->flush(); }', 'App\\a');

    assert.deepEqual(calls, [id('FileLogger::flush')]);
  });

  it('does not guess a type for union or untyped parameters', async () => {
    assert.deepEqual(await callsFrom('function run(Logger|FileLogger $a, $b) { $a->log(1); $b->log(1); }', 'App\\run'), []);
  });

  it('traces calls through a typed property and a promoted constructor parameter', async () => {
    const code = `class Job {
      private Logger $log;
      public function __construct(private FileLogger $file) {}
      public function run() { $this->log->log(1); $this->file?->flush(); }
    }`;

    assert.deepEqual((await callsFrom(code, 'App\\Job::run')).sort(), [id('FileLogger::flush'), id('Logger::log')]);
  });

  it('traces calls through an untyped property the constructor fills with new X() or a typed parameter', async () => {
    const code = `class Job {
      private $log;
      protected $file;
      public function __construct(FileLogger $file) { $this->log = new Logger(); $this->file = $file; }
      public function run() { $this->log->log(1); $this->file->flush(); }
    }`;

    assert.deepEqual((await callsFrom(code, 'App\\Job::run')).sort(), [id('FileLogger::flush'), id('Logger::log')]);
  });

  it('keeps a declared property type over what the constructor assigns, and ignores untyped and anonymous-class assignments', async () => {
    const code = `class Job {
      private Logger $log;
      private $file;
      private $other;
      public function __construct($file) {
        $this->log = new FileLogger();
        $this->file = $file;
        $helper = new class { public $other; function __construct() { $this->other = new Logger(); } };
      }
      public function run() { $this->log->log(1); $this->file->flush(); $this->other->log(2); }
    }`;

    assert.deepEqual(await callsFrom(code, 'App\\Job::run'), [id('Logger::log')]);
  });

  it('finds a typed property declared on a parent class', async () => {
    const code = 'class Base { protected FileLogger $file; } class Job extends Base { public function run() { $this->file->flush(); } }';

    assert.deepEqual(await callsFrom(code, 'App\\Job::run'), [id('FileLogger::flush')]);
  });

  it('lets arrow functions see enclosing parameters, and closures only what they capture', async () => {
    const code = 'function run(FileLogger $l) { $a = fn() => $l->flush(); $b = function () { $l->flush(); }; $c = function () use ($l) { $l->log(1); }; }';

    assert.deepEqual(await callsFrom(code, 'App\\run'), [id('FileLogger::flush'), id('FileLogger::log')]);
  });

  it('does not carry a parameter type into a different function', async () => {
    assert.deepEqual(await callsFrom('function a(FileLogger $l) {} function b($l) { $l->flush(); }', 'App\\b'), []);
  });
});

describe('PHP analyzer: PHP built-ins', () => {
  const FILE = 'inc/Report.php';
  const SOURCE = `<?php
namespace App;
class Report extends \\Exception implements \\JsonSerializable {
  function build() {
    $rows = array_map('trim', explode(',', 'a,b'));
    $when = new \\DateTimeImmutable();
    get_option('report');
    return new \\WP_Query(count($rows));
  }
  function jsonSerialize(): mixed { return []; }
}
`;

  it('leaves out calls to PHP functions and classes, but keeps WordPress and library ones', async () => {
    const { model } = await analyze({ [FILE]: SOURCE });

    assert.deepEqual(elementIdsOfKind(model, 'external').sort(), [
      externalElementId('php', 'Exception'),
      externalElementId('php', 'JsonSerializable'),
      externalElementId('php', 'WP_Query'),
      externalElementId('php', 'get_option'),
    ].sort());
  });

  it('keeps a built-in class or interface as a supertype', async () => {
    const { model } = await analyze({ [FILE]: SOURCE });

    assert.deepEqual(
      [...relationshipsOfKind(model, 'extends'), ...relationshipsOfKind(model, 'implements')],
      [`${phpId(FILE, 'App\\Report')} -> ${externalElementId('php', 'Exception')}`, `${phpId(FILE, 'App\\Report')} -> ${externalElementId('php', 'JsonSerializable')}`],
    );
  });

  it('still prefers an in-repo function that shares a built-in name', async () => {
    const { model } = await analyze({ 'inc/polyfill.php': `<?php function str_contains($a, $b) {} function run() { str_contains('a', 'b'); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), [`${phpId('inc/polyfill.php', 'run')} -> ${phpId('inc/polyfill.php', 'str_contains')}`]);
  });

  it('leaves out isset and empty, which are language constructs written like calls', async () => {
    const { model } = await analyze({ 'inc/a.php': `<?php function check($a) { return isset($a['x']) && ! empty($a['y']) && Empty($a); }` });

    assert.deepEqual(elementIdsOfKind(model, 'external'), []);
  });
});

describe('PHP analyzer: registry dispatch', () => {
  const COMPONENTS = `<?php
namespace App;
interface Has_Registration { static function register(): void; }
class Notes implements Has_Registration { static function register(): void {} }
class Admin implements Has_Registration { static function register(): void {} }
class Plain {}
class Rest_Components { const LIST = [ Admin::class ]; }
`;

  function callsFrom(model: Awaited<ReturnType<typeof analyze>>['model'], from: string): string[] {
    return relationshipsOfKind(model, 'calls').filter((line) => line.startsWith(`${from} ->`)).sort();
  }

  it('calls the method on each class a constant list names, spreads included, skipping classes without it', async () => {
    const { model } = await analyze({
      'inc/components.php': COMPONENTS,
      'inc/plugin.php': `<?php
namespace App;
class Plugin {
  private const COMPONENTS = [ Notes::class, Plain::class, ...Rest_Components::LIST ];
  static function boot(): void {
    foreach ( self::COMPONENTS as $component ) {
      if ( is_a( $component, Has_Registration::class, true ) ) { $component::register(); }
    }
  }
}`,
    });

    assert.deepEqual(callsFrom(model, phpId('inc/plugin.php', 'App\\Plugin::boot')), [
      `${phpId('inc/plugin.php', 'App\\Plugin::boot')} -> ${phpId('inc/components.php', 'App\\Admin::register')}`,
      `${phpId('inc/plugin.php', 'App\\Plugin::boot')} -> ${phpId('inc/components.php', 'App\\Notes::register')}`,
    ]);
  });

  it('binds a list passed in by every caller, and one a helper returns from array_merge', async () => {
    const { model } = await analyze({
      'inc/components.php': COMPONENTS,
      'inc/plugin.php': `<?php
namespace App;
class Plugin {
  private const EARLY = [ Notes::class ];
  private const LATE = [ Admin::class ];
  static function boot(): void { self::register_all( self::EARLY ); self::register_all( self::LATE ); }
  private static function register_all( array $components ): void { foreach ( $components as $component ) { $component::register(); } }
  static function activate(): void { foreach ( self::all() as $component ) { $component::register(); } }
  private static function all(): array { return array_merge( self::EARLY, self::LATE ); }
}`,
    });

    const registers = [phpId('inc/components.php', 'App\\Admin::register'), phpId('inc/components.php', 'App\\Notes::register')];
    const registered = (from: string) => callsFrom(model, phpId('inc/plugin.php', `App\\Plugin::${from}`)).filter((line) => line.endsWith('::register'));
    assert.deepEqual(
      [registered('register_all'), registered('activate')],
      ['register_all', 'activate'].map((from) => registers.map((to) => `${phpId('inc/plugin.php', `App\\Plugin::${from}`)} -> ${to}`)),
    );
  });

  it('draws nothing when the list is not known', async () => {
    const { model } = await analyze({
      'inc/components.php': COMPONENTS,
      'inc/plugin.php': `<?php\nnamespace App;\nclass Plugin { static function boot( array $found ): void { foreach ( $found as $c ) { $c::register(); } } }`,
    });

    assert.deepEqual(callsFrom(model, phpId('inc/plugin.php', 'App\\Plugin::boot')), []);
  });
});

describe('PHP analyzer: values bound from call sites', () => {
  /** `self::class` also references the class itself; these tests are about the methods */
  function methodReferences(model: Awaited<ReturnType<typeof analyze>>['model']): string[] {
    return relationshipsOfKind(model, 'references').filter((line) => line.split(' -> ')[1]!.includes('::')).sort();
  }

  it('resolves a callback method named by a parameter from each call site', async () => {
    const { model } = await analyze({ 'inc/rest.php': `<?php
class Rest {
  static function routes() { self::pair( 'get_owners' ); self::pair( 'get_proofers' ); }
  private static function pair( string $read ) { register_rest_route( 'a/v1', '/x', [ 'callback' => [ self::class, $read ] ] ); }
  static function get_owners() {}
  static function get_proofers() {}
}` });

    assert.deepEqual(methodReferences(model), [
      `${phpId('inc/rest.php', 'Rest::pair')} -> ${phpId('inc/rest.php', 'Rest::get_owners')}`,
      `${phpId('inc/rest.php', 'Rest::pair')} -> ${phpId('inc/rest.php', 'Rest::get_proofers')}`,
    ]);
  });

  it('does not read [ self::CONST, $m ] as a callable: only X::class names a class', async () => {
    const { model } = await analyze({ 'inc/b.php': `<?php
class B {
  const FOO = 'x';
  static function boot() { self::check( 'register' ); }
  static function check( $m ) { return in_array( $m, [ self::FOO, $m ], true ); }
  static function register() {}
}` });

    assert.deepEqual(methodReferences(model), []);
  });

  it('does not bind a parameter the function reassigns', async () => {
    const { model } = await analyze({ 'inc/rest.php': `<?php
class Rest {
  static function routes() { self::pair( 'get_owners' ); }
  private static function pair( string $read ) { $read = 'other'; usort( $a, [ self::class, $read ] ); }
  static function get_owners() {}
}` });

    assert.deepEqual(methodReferences(model), []);
  });

  it('counts a [ self::class, method ] array written outside any call as a use', async () => {
    const { model } = await analyze({ 'inc/health.php': `<?php
class Health {
  static function tests( array $tests ): array { $tests['direct']['x'] = [ 'test' => [ self::class, 'run_test' ] ]; return $tests; }
  static function run_test() {}
}` });

    assert.deepEqual(methodReferences(model), [`${phpId('inc/health.php', 'Health::tests')} -> ${phpId('inc/health.php', 'Health::run_test')}`]);
  });
});

describe('PHP analyzer: declared return types', () => {
  it('traces a method called on what a typed static method returns', async () => {
    const { model } = await analyze({ 'inc/digest.php': `<?php
namespace App;
final class Cron_Event { function next_run_label(): string { return ''; } }
class Digest { static function cron_event(): ?Cron_Event { return new Cron_Event(); } }
class Page { function render() { echo Digest::cron_event()->next_run_label(); } }` });

    assert.ok(relationshipsOfKind(model, 'calls').includes(`${phpId('inc/digest.php', 'App\\Page::render')} -> ${phpId('inc/digest.php', 'App\\Cron_Event::next_run_label')}`));
  });

  it('traces a method called on a local variable assigned once from a typed call', async () => {
    const { model } = await analyze({ 'inc/digest.php': `<?php
namespace App;
final class Cron_Event { function next_run_phrase(): string { return ''; } }
class Check {
  static function cron_event(): Cron_Event { return new Cron_Event(); }
  static function phrase(): string { $event = self::cron_event(); return $event->next_run_phrase(); }
}` });

    assert.ok(relationshipsOfKind(model, 'calls').includes(`${phpId('inc/digest.php', 'App\\Check::phrase')} -> ${phpId('inc/digest.php', 'App\\Cron_Event::next_run_phrase')}`));
  });

  it('does not type a local variable assigned more than once', async () => {
    const { model } = await analyze({ 'inc/digest.php': `<?php
namespace App;
final class Cron_Event { function next_run_phrase(): string { return ''; } }
class Check {
  static function cron_event(): Cron_Event { return new Cron_Event(); }
  static function phrase( $other ): string { $event = self::cron_event(); $event = $other; return $event->next_run_phrase(); }
}` });

    assert.ok(!relationshipsOfKind(model, 'calls').some((line) => line.endsWith('next_run_phrase')));
  });
});
