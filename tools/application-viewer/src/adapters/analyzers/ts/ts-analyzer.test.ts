import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { fileElementId, symbolElementId } from '../../../core/model/index.ts';
import type { LanguageAnalyzer } from '../types.ts';
import { analyzeWith, elementIdsOfKind, relationshipsOfKind, sourceFiles } from '../test-support/analyze.ts';
import { createTsAnalyzer } from './ts-analyzer.ts';
import type { TsAnalyzerOptions } from './ts-analyzer.ts';

let analyzer: LanguageAnalyzer;
before(async () => { analyzer = await createTsAnalyzer(); });

function tsId(path: string, qualifiedName: string) {
  return symbolElementId('ts', path, qualifiedName);
}

function analyze(contents: Record<string, string>) {
  return analyzeWith(analyzer, sourceFiles('ts', contents));
}

const UTIL = `export function helper(x: number) {
  return x > 1 && x < 5 ? 1 : 2;
}
export const double = (n) => n * 2;
export default class Base { run() {} }
`;

describe('TS analyzer: code lines', () => {
  const FIELDS = `// Table fields
export function fields() {
  /* labels only */
  return [
    { id: 'title', label: 'Title' },
    {
      id: 'status',
      label: 'Status',
    },
  ];
}

export function render() {
  return \`
    <p>hello</p>

  \`;
}
`;

  it('counts one line per entry of a literal that only declares data, leaving comments out', async () => {
    const { model } = await analyze({ 'src/fields.ts': FIELDS });

    assert.equal(model.get(tsId('src/fields.ts', 'fields'))?.metrics.lines, 6);
  });

  it('counts every line of a multi-line string that has text on it', async () => {
    const { model } = await analyze({ 'src/fields.ts': FIELDS });

    assert.equal(model.get(tsId('src/fields.ts', 'render'))?.metrics.lines, 5);
  });
});

describe('TS analyzer: declarations', () => {
  it('declares a function with its line span and cyclomatic complexity', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL });

    assert.deepEqual(model.get(tsId('src/util.ts', 'helper'))?.metrics, { lines: 3, cyclomaticComplexity: 3, fanIn: 0, fanOut: 0 });
  });

  it('declares a const arrow function as a function', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL });

    assert.equal(model.get(tsId('src/util.ts', 'double'))?.kind, 'function');
  });

  it('declares class methods and properties with their visibility', async () => {
    const { model } = await analyze({
      'src/store.ts': `class Store { private cache = 1; protected load() {} #secret() {} save = () => {}; }`,
    });

    const members = model.children(tsId('src/store.ts', 'Store')).map((m) => `${m.kind} ${m.name} ${m.visibility}`);
    assert.deepEqual(members, ['method #secret private', 'property cache private', 'method load protected', 'method save public']);
  });

  it('declares a getter and setter pair as one member', async () => {
    const { model } = await analyze({ 'src/box.ts': `class Box { get size() { return 1; } set size(v) {} }` });

    assert.deepEqual(elementIdsOfKind(model, 'method'), ['ts:src/box.ts#Box.size']);
  });

  it('declares interfaces', async () => {
    const { model } = await analyze({ 'src/types.ts': `export interface Shape { area(): number }` });

    assert.deepEqual(elementIdsOfKind(model, 'interface'), ['ts:src/types.ts#Shape']);
  });

  it('names an anonymous default export "default"', async () => {
    const { model } = await analyze({ 'src/block.js': `export default function () { return 1; }` });

    assert.deepEqual(elementIdsOfKind(model, 'function'), ['ts:src/block.js#default']);
  });
});

describe('TS analyzer: imports', () => {
  it('links a named import to the exported declaration', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import { helper } from './util';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ts:src/util.ts#helper']);
  });

  it('links a default import to the default-exported declaration', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import Base from './util.js';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ts:src/util.ts#Base']);
  });

  it('follows an export alias back to the local declaration', async () => {
    const { model } = await analyze({
      'src/lib.ts': `function inner() {}\nexport { inner as outer };`,
      'src/app.ts': `import { outer } from './lib';`,
    });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ts:src/lib.ts#inner']);
  });

  it('links a default export of an identifier to that declaration', async () => {
    const { model } = await analyze({
      'src/lib.ts': `function main() {}\nexport default main;`,
      'src/app.ts': `import start from './lib';`,
    });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ts:src/lib.ts#main']);
  });

  it('links a namespace import to the whole file', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import * as util from './util';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ts:src/util.ts']);
  });

  it('links a top-level require to the whole file', async () => {
    const { model } = await analyze({ 'src/util.js': `module.exports = {};`, 'src/app.js': `const util = require('./util');` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.js -> ts:src/util.js']);
  });

  it('records a package import as an external named by package', async () => {
    const { model } = await analyze({ 'src/app.ts': `import { select } from '@wordpress/data/store';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ext:ts#@wordpress/data']);
  });

  it('records an import of a non-source file as an external named by path', async () => {
    const { model } = await analyze({ 'src/app.ts': `import './style.scss';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.ts -> ext:ts#src/style.scss']);
  });

  it('links a named re-export to the re-exported declaration', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/index.ts': `export { helper } from './util';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/index.ts -> ts:src/util.ts#helper']);
  });

  it('follows an export * barrel to the declaration', async () => {
    const { model } = await analyze({
      'src/util.ts': UTIL,
      'src/index.ts': `export * from './util';`,
      'src/app.ts': `import { helper } from './index';`,
    });

    assert.ok(relationshipsOfKind(model, 'imports').includes('ts:src/app.ts -> ts:src/util.ts#helper'));
  });

  it('follows a renaming re-export barrel to the declaration', async () => {
    const { model } = await analyze({
      'src/util.ts': UTIL,
      'src/index.ts': `export { helper as assist } from './util';`,
      'src/app.ts': `import { assist } from './index';`,
    });

    assert.ok(relationshipsOfKind(model, 'imports').includes('ts:src/app.ts -> ts:src/util.ts#helper'));
  });

  it('stops at barrels that re-export each other', async () => {
    const { model } = await analyze({
      'src/a.ts': `export * from './b';`,
      'src/b.ts': `export * from './a';`,
      'src/app.ts': `import { missing } from './a';`,
    });

    assert.ok(relationshipsOfKind(model, 'imports').includes('ts:src/app.ts -> ts:src/a.ts'));
  });

  it('links a star re-export to the whole file', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/index.ts': `export * from './util';` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/index.ts -> ts:src/util.ts']);
  });
});

describe('TS analyzer: calls and inheritance', () => {
  it('links a call to a function declared in the same file', async () => {
    const { model } = await analyze({ 'src/a.ts': `function a() { b(); }\nfunction b() {}` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/a.ts#a -> ts:src/a.ts#b']);
  });

  it('links an awaited call with type arguments to the function it calls', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import { helper } from './util';\nasync function run() { await helper<number>(1); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/app.ts#run -> ts:src/util.ts#helper']);
  });

  it('links a call to an imported function', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import { helper } from './util';\nfunction run() { helper(1); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/app.ts#run -> ts:src/util.ts#helper']);
  });

  it('links a call through a namespace import to the exported function', async () => {
    const { model } = await analyze({ 'src/util.ts': UTIL, 'src/app.ts': `import * as util from './util';\nfunction run() { util.double(2); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/app.ts#run -> ts:src/util.ts#double']);
  });

  it('links this.method() to the method of the enclosing class', async () => {
    const { model } = await analyze({ 'src/c.ts': `class C { a() { this.b(); } b() {} }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/c.ts#C.a -> ts:src/c.ts#C.b']);
  });

  it('links a static call to the class method', async () => {
    const { model } = await analyze({ 'src/c.ts': `class C { static make() {} }\nfunction run() { C.make(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/c.ts#run -> ts:src/c.ts#C.make']);
  });

  it('links a method called directly on a new instance', async () => {
    const { model } = await analyze({ 'src/c.ts': `class Search { run() {} }\nfunction go() { new Search().run(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/c.ts#go -> ts:src/c.ts#Search.run']);
  });

  it('records new Foo() as an instantiation', async () => {
    const { model } = await analyze({ 'src/c.ts': `class Foo {}\nfunction run() { return new Foo(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'instantiates'), ['ts:src/c.ts#run -> ts:src/c.ts#Foo']);
  });

  it('records capitalized JSX tags as calls and ignores HTML tags', async () => {
    const { model } = await analyze({ 'src/ui.jsx': `function Panel() { return <div/>; }\nfunction App() { return <section><Panel/></section>; }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/ui.jsx#App -> ts:src/ui.jsx#Panel']);
  });

  it('records class extends and implements', async () => {
    const { model } = await analyze({ 'src/c.ts': `interface Shape {}\nclass Base {}\nclass Square extends Base implements Shape {}` });

    assert.deepEqual(
      [...relationshipsOfKind(model, 'extends'), ...relationshipsOfKind(model, 'implements')],
      ['ts:src/c.ts#Square -> ts:src/c.ts#Base', 'ts:src/c.ts#Square -> ts:src/c.ts#Shape'],
    );
  });

  it('records interface extends', async () => {
    const { model } = await analyze({ 'src/t.ts': `interface A {}\ninterface B extends A {}` });

    assert.deepEqual(relationshipsOfKind(model, 'extends'), ['ts:src/t.ts#B -> ts:src/t.ts#A']);
  });

  it('attributes calls inside a nested callback to the enclosing function', async () => {
    const { model } = await analyze({ 'src/a.ts': `function each(xs) { xs.forEach((x) => log(x)); }\nfunction log(x) {}` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/a.ts#each -> ts:src/a.ts#log']);
  });

  it('does not guess the target of a call through an untyped variable', async () => {
    const { model } = await analyze({ 'src/a.ts': `class Repo { save() {} }\nfunction run(repo) { repo.save(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('attributes top-level calls to the file', async () => {
    const { model } = await analyze({ 'src/main.ts': `function boot() {}\nboot();` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), ['ts:src/main.ts -> ts:src/main.ts#boot']);
  });
});

describe('TS analyzer: inherited members and declared return types', () => {
  const BASE = `export abstract class Base {
  abstract configure(p: number): void;
  protected context() { return 1; }
}`;
  const CHILD = `import { Base } from './base';
export class Child extends Base {
  configure(p: number) { const run = () => this.context(); run(); }
}`;
  const FACTORY = `import { Base } from './base';
import { Child } from './child';
export class Factory {
  static create(): Base { return new Child(); }
  static async load(): Promise<Child> { return new Child(); }
}`;

  it('resolves this.m() to a method inherited from a superclass in another file', async () => {
    const { model } = await analyze({ 'src/child.ts': CHILD, 'src/base.ts': BASE });

    assert.ok(relationshipsOfKind(model, 'calls').includes('ts:src/child.ts#Child.configure -> ts:src/base.ts#Base.context'));
  });

  it('declares abstract methods as members of the class', async () => {
    const { model } = await analyze({ 'src/base.ts': BASE });

    assert.deepEqual(model.children(tsId('src/base.ts', 'Base')).map((member) => `${member.kind} ${member.name}`), ['method configure', 'method context']);
  });

  it('types a local from the return annotation of the function that produced it, awaited or not', async () => {
    const app = `import { Factory } from './factory';
export async function main() { const a = Factory.create(); a.configure(1); const b = await Factory.load(); b.context(); }`;
    const { model } = await analyze({ 'src/app.ts': app, 'src/factory.ts': FACTORY, 'src/child.ts': CHILD, 'src/base.ts': BASE });

    const fromMain = relationshipsOfKind(model, 'calls').filter((r) => r.startsWith('ts:src/app.ts#main ->'));
    assert.deepEqual(fromMain, [
      'ts:src/app.ts#main -> ts:src/base.ts#Base.configure',
      'ts:src/app.ts#main -> ts:src/base.ts#Base.context',
      'ts:src/app.ts#main -> ts:src/factory.ts#Factory.create',
      'ts:src/app.ts#main -> ts:src/factory.ts#Factory.load',
    ]);
  });
});

describe('TS analyzer: references', () => {
  it('records a type annotation as a reference to the type', async () => {
    const { model } = await analyze({ 'src/t.ts': `interface Shape {}\nfunction area(shape: Shape): number { return 1; }` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/t.ts#area -> ts:src/t.ts#Shape']);
  });

  it('records an implemented interface only as implements, but its type argument as a reference', async () => {
    const { model } = await analyze({ 'src/t.ts': `interface Item {}\ninterface Box<T> {}\nclass Crate implements Box<Item> {}` });

    assert.deepEqual(
      { implementsLinks: relationshipsOfKind(model, 'implements'), references: relationshipsOfKind(model, 'references') },
      { implementsLinks: ['ts:src/t.ts#Crate -> ts:src/t.ts#Box'], references: ['ts:src/t.ts#Crate -> ts:src/t.ts#Item'] },
    );
  });

  it('records a generic type annotation as a reference to the type', async () => {
    const { model } = await analyze({ 'src/t.ts': `interface Frame<T> { node: T }\nfunction top(stack: Frame<string>[]) {}` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/t.ts#top -> ts:src/t.ts#Frame']);
  });

  it('records a function passed as a callback as a reference', async () => {
    const { model } = await analyze({ 'src/a.ts': `function double(n) { return n * 2; }\nfunction run(xs) { return xs.map(double); }` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/a.ts#run -> ts:src/a.ts#double']);
  });

  it('records a method passed as a value through this as a reference', async () => {
    const { model } = await analyze({ 'src/c.ts': `class Form { bind(el) { el.addEventListener('submit', this.submit); } submit() {} }` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/c.ts#Form.bind -> ts:src/c.ts#Form.submit']);
  });

  it('records a function stored in an object literal as a reference', async () => {
    const { model } = await analyze({ 'src/a.ts': `function save() {}\nexport const handlers = { save, onSave: save };` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/a.ts -> ts:src/a.ts#save', 'ts:src/a.ts -> ts:src/a.ts#save']);
  });
});

describe('TS analyzer: review fixes', () => {
  it('records a handler passed to a JSX attribute as a reference', async () => {
    const { model } = await analyze({ 'src/b.jsx': `export class Btn { click() {} render() { return <button onClick={this.click} />; } }` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/b.jsx#Btn.render -> ts:src/b.jsx#Btn.click']);
  });

  it('links a dynamic import to the default export it loads', async () => {
    const { model } = await analyze({
      'src/Page.tsx': `export default function Page() { return null; }`,
      'src/app.tsx': `const Page = lazy(() => import('./Page'));`,
    });

    assert.ok(relationshipsOfKind(model, 'imports').includes('ts:src/app.tsx -> ts:src/Page.tsx#Page'));
  });

  it('binds destructured require names to the module', async () => {
    const { model } = await analyze({ 'src/util.js': `function helper() {}\nmodule.exports = { helper };`, 'src/a.js': `const { helper } = require('./util');\nhelper();` });

    assert.ok(relationshipsOfKind(model, 'calls').includes('ts:src/a.js -> ts:src/util.js'));
  });

  it('records a bare side-effect require as an import', async () => {
    const { model } = await analyze({ 'src/polyfill.js': `globalThis.x = 1;`, 'src/a.js': `require('./polyfill');` });

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/a.js -> ts:src/polyfill.js']);
  });

  it('does not resolve a parameter that shadows a top-level function', async () => {
    const { model } = await analyze({ 'src/a.ts': `function format() {}\nexport function f(format) { format(); }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('does not attribute this inside a nested class expression to the outer class', async () => {
    const { model } = await analyze({ 'src/a.ts': `class A { make() { return class { go() { this.helper(); } helper() {} }; } helper() {} }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('does not attribute this inside a plain function expression to the class', async () => {
    const { model } = await analyze({ 'src/a.ts': `class A { run() { return function () { this.helper(); }; } helper() {} }` });

    assert.deepEqual(relationshipsOfKind(model, 'calls'), []);
  });

  it('resolves a namespace-qualified type to the exported declaration', async () => {
    const { model } = await analyze({ 'src/t.ts': `export interface Props {}`, 'src/a.ts': `import * as T from './t';\nexport function f(p: T.Props) {}` });

    assert.deepEqual(relationshipsOfKind(model, 'references'), ['ts:src/a.ts#f -> ts:src/t.ts#Props']);
  });

  it('binds a name re-exported with export * as to the whole module', async () => {
    const { model } = await analyze({
      'src/u.ts': `export function fmt() {}`,
      'src/index.ts': `export * as utils from './u';`,
      'src/a.ts': `import { utils } from './index';\nexport function run() { utils.fmt(); }`,
    });

    assert.ok(relationshipsOfKind(model, 'calls').includes('ts:src/a.ts#run -> ts:src/u.ts#fmt'));
  });

  it('resolves imports through tsconfig path aliases', async () => {
    const options: TsAnalyzerOptions = { aliases: { baseUrl: '.', paths: [{ pattern: '@/*', targets: ['src/*'] }] } };
    const aliased = await createTsAnalyzer(options);

    const { model } = await analyzeWith(aliased, sourceFiles('ts', { 'src/components/Button.tsx': `export function Button() {}`, 'src/app.tsx': `import { Button } from '@/components/Button';` }));

    assert.deepEqual(relationshipsOfKind(model, 'imports'), ['ts:src/app.tsx -> ts:src/components/Button.tsx#Button']);
  });
});

describe('TS analyzer: robustness', () => {
  it('reports a syntax error with its line and keeps the readable declarations', async () => {
    const { model, diagnostics } = await analyze({ 'src/broken.ts': `function ok() {}\nfunction broken( {\n` });

    assert.deepEqual(
      { line: diagnostics[0]?.line, declaresOk: model.get(tsId('src/broken.ts', 'ok')) !== undefined },
      { line: 2, declaresOk: true },
    );
  });

  it('produces the same model regardless of file order', async () => {
    const files = { 'src/util.ts': UTIL, 'src/app.ts': `import { helper } from './util';\nfunction run() { helper(1); }` };
    const reversed = Object.fromEntries(Object.entries(files).reverse());

    const first = await analyze(files);
    const second = await analyze(reversed);

    assert.deepEqual(second.model.relationships, first.model.relationships);
  });
});

describe('TS analyzer: interfaces and calls through typed variables', () => {
  const STORE = `export interface Store { save(x: number): void; size: number; }
export class MemoryStore implements Store { save(x: number) {} clear() {} size = 0; }
`;
  const id = (name: string) => tsId('src/store.ts', name);

  async function callsFrom(code: string, caller: string): Promise<string[]> {
    const { model } = await analyze({ 'src/store.ts': STORE, 'src/use.ts': `import { Store, MemoryStore } from './store';\n${code}` });
    return relationshipsOfKind(model, 'calls').filter((line) => line.startsWith(`${tsId('src/use.ts', caller)} `)).map((line) => line.split(' -> ')[1]!).sort();
  }

  it('declares interface methods and properties as members', async () => {
    const { model } = await analyze({ 'src/store.ts': STORE });

    assert.deepEqual(model.children(id('Store')).map((member) => `${member.kind} ${member.name}`), ['method save', 'property size']);
  });

  it('traces a call through a parameter typed with an interface to the interface method', async () => {
    assert.deepEqual(await callsFrom('export function run(store: Store) { store.save(1); }', 'run'), [id('Store.save')]);
  });

  it('accepts optional and nullable annotations', async () => {
    assert.deepEqual(await callsFrom('export function run(a?: MemoryStore, b: MemoryStore | null = null) { a.clear(); b.clear(); }', 'run'), [id('MemoryStore.clear'), id('MemoryStore.clear')]);
  });

  it('does not guess a type for unions, untyped or locally redeclared names', async () => {
    const code = 'export function run(a: Store | MemoryStore, b, c: Store) { a.save(1); b.save(1); const inner = () => { const c = other(); c.save(1); }; }';

    assert.deepEqual(await callsFrom(code, 'run'), []);
  });

  it('traces calls through annotated fields and constructor parameter properties', async () => {
    const code = `export class Job {
  private store: Store;
  constructor(private readonly memory: MemoryStore, plain: MemoryStore) {}
  run() { this.store.save(1); this.memory.clear(); }
}`;

    assert.deepEqual(await callsFrom(code, 'Job.run'), [id('MemoryStore.clear'), id('Store.save')]);
  });

  it('lets an arrow function inside the function see its typed parameters', async () => {
    assert.deepEqual(await callsFrom('export function run(m: MemoryStore) { [1].forEach(() => m.clear()); }', 'run'), [id('MemoryStore.clear')]);
  });

  it('traces calls through locals created with new or annotated with an in-repo type', async () => {
    const code = 'export function run(make) { const m = new MemoryStore(); let s: Store = make(); m.clear(); s.save(1); [1].forEach(() => m.clear()); }';

    assert.deepEqual(await callsFrom(code, 'run'), [id('MemoryStore.clear'), id('MemoryStore.clear'), id('Store.save')]);
  });

  it('traces calls through a module-level instance from a function in the file', async () => {
    const code = 'const memory = new MemoryStore();\nexport function run() { memory.clear(); }';

    assert.deepEqual(await callsFrom(code, 'run'), [id('MemoryStore.clear')]);
  });

  it('does not type a local that is reassigned or declared twice', async () => {
    const code = `export function run(other) {
  let a = new MemoryStore(); a = other; a.clear();
  let b = new MemoryStore(); const later = () => { b = other; }; b.clear();
  if (other) { const c = new MemoryStore(); c.clear(); } else { const c = other; c.clear(); }
}`;

    assert.deepEqual(await callsFrom(code, 'run'), []);
  });
});

describe('TS analyzer: exported names', () => {
  it('records the name each declaration is exported under, and leaves an unexported one unmarked', async () => {
    const { model } = await analyze({
      'src/util.ts': UTIL,
      'src/private.ts': 'function hidden() {}\nexport const shown = 1;\nexport class Shown {}\n',
    });

    assert.deepEqual(
      ['helper', 'double', 'Base'].map((name) => model.get(tsId('src/util.ts', name))?.exportedAs),
      ['helper', 'double', 'default'],
    );
    assert.equal(model.get(tsId('src/private.ts', 'hidden'))?.exportedAs, undefined);
    assert.equal(model.get(tsId('src/private.ts', 'Shown'))?.exportedAs, 'Shown');
  });

  it('records a name a barrel re-exports against the declaration it came from', async () => {
    const { model } = await analyze({
      'src/deep/thing.ts': 'export class Thing {}\n',
      'src/index.ts': "export { Thing as PublicThing } from './deep/thing.ts';\n",
    });

    assert.equal(model.get(tsId('src/deep/thing.ts', 'Thing'))?.exportedAs, 'Thing', 'its own export is recorded first');
  });

  it('records a name a star re-export republishes', async () => {
    const { model } = await analyze({
      'src/deep/thing.ts': 'export class Thing {}\n',
      'src/index.ts': "export * from './deep/thing.ts';\n",
    });

    assert.equal(model.get(tsId('src/deep/thing.ts', 'Thing'))?.exportedAs, 'Thing');
  });

  it('publishes the file a star covers, for declarations it keeps no element for', async () => {
    const { model } = await analyze({
      'src/schema.ts': 'export const users = pgTable("users", {});\n',
      'src/index.ts': "export * from './schema.ts';\n",
    });

    assert.equal(model.get(fileElementId('ts', 'src/schema.ts'))?.published, true,
      'the table is a const bound to a call, so the file stands for what the star offers');
  });

  it('marks what a barrel publishes, through a star and through a second barrel', async () => {
    const { model } = await analyze({
      'src/deep/thing.ts': 'export class Thing {}\nexport class Spare {}\n',
      'src/deep/index.ts': "export * from './thing.ts';\n",
      'src/index.ts': "export * from './deep/index.ts';\n",
      'src/internal.ts': 'export class Internal {}\n',
    });

    assert.equal(model.get(tsId('src/deep/thing.ts', 'Thing'))?.published, true);
    assert.equal(model.get(tsId('src/deep/thing.ts', 'Spare'))?.published, true, 'a star publishes every name it reaches');
    assert.equal(model.get(tsId('src/internal.ts', 'Internal'))?.published, undefined,
      'exported so another file can use it, but no barrel offers it: not published');
  });
});
