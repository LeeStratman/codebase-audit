import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CallPattern } from '../../../core/conventions/index.ts';
import type { ElementId, ModelBuilder, RelationshipInput, SourceLocation } from '../../../core/model/index.ts';
import { createCallSiteBindings, settled } from './bindings.ts';
import type { BindableValue, Hole } from './bindings.ts';

const ROUTE: CallPattern = { language: 'php', callee: { name: 'register_rest_route' }, args: ['1', '2.callback'] };
const PAIR = id('Rest::register_pair');
const PATH_HELPER = id('Routes::path');

function id(name: string): ElementId {
  return name as ElementId;
}

function at(path: string, line: number): SourceLocation {
  return { path, startLine: line, endLine: line };
}

function text(value: string): BindableValue {
  return { kind: 'string', value };
}

function hole(found: Hole, written = '$x'): BindableValue {
  return { kind: 'hole', hole: found, text: written };
}

function parameter(owner: ElementId, index: number, written = '$x'): BindableValue {
  return hole({ kind: 'parameter', owner, index }, written);
}

function route(...parts: BindableValue[]): BindableValue {
  return { kind: 'concat', parts };
}

function recordingBuilder(): { builder: ModelBuilder; added: RelationshipInput[] } {
  const added: RelationshipInput[] = [];
  return { builder: { addRelationship: (relationship: RelationshipInput) => added.push(relationship) } as unknown as ModelBuilder, added };
}

function routesOf(facts: { args: Record<string, unknown> }[]): unknown[] {
  return facts.map((fact) => fact.args['1']);
}

describe('call-site bindings: parameters', () => {
  it('fills a parameter once per call site, in location order', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [text('proofers')], at('inc/rest.php', 40));
    bindings.record(PAIR, [text('owners')], at('inc/rest.php', 30));
    bindings.defer({ pattern: ROUTE, args: { '1': route(text('/bulk/'), parameter(PAIR, 0, '$holders')) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'string', value: '/bulk/owners' }, { kind: 'string', value: '/bulk/proofers' }]);
  });

  it('fills every hole in an item from the same call site, never mixing two calls', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [text('owners'), text('get_owners')], at('inc/rest.php', 30));
    bindings.record(PAIR, [text('proofers'), text('get_proofers')], at('inc/rest.php', 40));
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0), '2.callback': parameter(PAIR, 1) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(facts.map((fact) => [fact.args['1'], fact.args['2.callback']]), [
      [{ kind: 'string', value: 'owners' }, { kind: 'string', value: 'get_owners' }],
      [{ kind: 'string', value: 'proofers' }, { kind: 'string', value: 'get_proofers' }],
    ]);
  });

  it('keeps the caller and location where the deferred call is written', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [text('owners')], at('inc/plugin.php', 3));
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const [fact] = bindings.finish(recordingBuilder().builder);

    assert.deepEqual([fact?.callerId, fact?.location], [PAIR, at('inc/rest.php', 90)]);
  });

  it('gives the item as written when a call site passes an unknown value', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [{ kind: 'expression', text: '$segment' }], at('inc/rest.php', 30));
    bindings.defer({ pattern: ROUTE, args: { '1': route(text('/bulk/'), parameter(PAIR, 0, '$holders')) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'concat', parts: [{ kind: 'string', value: '/bulk/' }, { kind: 'expression', text: '$holders' }] }]);
  });

  it('does not follow a second step, when the call site passes its own parameter on', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [parameter(id('outer'), 0, '$name')], at('inc/a.php', 5));
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0, '$holders') }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'expression', text: '$holders' }]);
  });

  it("keeps a caller's own parameter unknown inside an otherwise known argument", () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [route(text('/cart/'), parameter(id('loadCart'), 0, 'id'))], at('src/stats.ts', 9));
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0, 'path') }, callerId: PAIR, location: at('src/stats.ts', 4) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'concat', parts: [{ kind: 'string', value: '/cart/' }, { kind: 'expression', text: 'id' }] }]);
  });

  it('gives the item as written when its function has no call sites', () => {
    const bindings = createCallSiteBindings();
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0, '$holders') }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'expression', text: '$holders' }]);
  });

  it('gives the item as written when its holes belong to two different functions', () => {
    const bindings = createCallSiteBindings();
    bindings.record(PAIR, [text('owners')], at('inc/rest.php', 30));
    bindings.defer({ pattern: ROUTE, args: { '1': parameter(PAIR, 0, '$a'), '2.callback': parameter(id('other'), 0, '$b') }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const [fact] = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(fact?.args['1'], { kind: 'expression', text: '$a' });
  });
});

describe('call-site bindings: helper returns', () => {
  function callHelper(args: BindableValue[]): BindableValue {
    return hole({ kind: 'return', owner: PATH_HELPER, args }, 'Routes::path($id)');
  }

  it("inlines a helper's single return, its parameters taken from the call", () => {
    const bindings = createCallSiteBindings();
    bindings.returns(PATH_HELPER, route(text('/renew/'), parameter(PATH_HELPER, 0, '$id')));
    bindings.defer({ pattern: ROUTE, args: { '1': callHelper([text('7')]) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'string', value: '/renew/7' }]);
  });

  it('does not inline a helper that returns in more than one place', () => {
    const bindings = createCallSiteBindings();
    bindings.returns(PATH_HELPER, text('/a'));
    bindings.returns(PATH_HELPER, text('/b'));
    bindings.defer({ pattern: ROUTE, args: { '1': callHelper([]) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'expression', text: 'Routes::path($id)' }]);
  });

  it('leaves a helper called inside the inlined return unknown', () => {
    const bindings = createCallSiteBindings();
    bindings.returns(PATH_HELPER, route(text('/ns/'), hole({ kind: 'return', owner: id('base'), args: [] }, 'base()')));
    bindings.returns(id('base'), text('items'));
    bindings.defer({ pattern: ROUTE, args: { '1': callHelper([]) }, callerId: PAIR, location: at('inc/rest.php', 90) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'concat', parts: [{ kind: 'string', value: '/ns/' }, { kind: 'expression', text: 'base()' }] }]);
  });
});

describe('call-site bindings: descriptors', () => {
  const ACTION = id('ImmediateAction');
  const descriptor = hole({ kind: 'descriptor', type: ACTION, property: 'path' }, 'action.path(page)');

  it('gives one item per described value', () => {
    const bindings = createCallSiteBindings();
    bindings.describe(ACTION, 'path', route(text('/renew/'), { kind: 'expression', text: 'item.id' }));
    bindings.describe(ACTION, 'path', route(text('/publish/'), { kind: 'expression', text: 'item.id' }));
    bindings.defer({ pattern: ROUTE, args: { '1': descriptor }, callerId: PAIR, location: at('src/detail.ts', 9) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts).map((value) => (value as { parts: { value?: string }[] }).parts[0]?.value), ['/renew/', '/publish/']);
  });

  it('gives the item as written when nothing describes the type', () => {
    const bindings = createCallSiteBindings();
    bindings.defer({ pattern: ROUTE, args: { '1': descriptor }, callerId: PAIR, location: at('src/detail.ts', 9) });

    const facts = bindings.finish(recordingBuilder().builder);

    assert.deepEqual(routesOf(facts), [{ kind: 'expression', text: 'action.path(page)' }]);
  });
});

describe('call-site bindings: links', () => {
  const REGISTER_ALL = id('Plugin::register_all');
  const components = (...names: string[]): BindableValue => ({ kind: 'list', items: names.map(text), text: 'self::COMPONENTS' });
  const methodsOf = (bound: BindableValue) => (bound.kind === 'list' ? bound.items.flatMap((item) => (item.kind === 'string' ? [id(`${item.value}::register`)] : [])) : []);

  it('draws one arrow per target the bound values name, once each, at the deferred location', () => {
    const bindings = createCallSiteBindings();
    bindings.record(REGISTER_ALL, [components('Notes', 'Admin')], at('inc/plugin.php', 10));
    bindings.record(REGISTER_ALL, [components('Admin')], at('inc/plugin.php', 12));
    bindings.defer({ kind: 'calls', from: REGISTER_ALL, location: at('inc/plugin.php', 30), value: parameter(REGISTER_ALL, 0, '$components'), targets: methodsOf });
    const { builder, added } = recordingBuilder();

    bindings.finish(builder);

    assert.deepEqual(added, [
      { kind: 'calls', from: REGISTER_ALL, to: 'Admin::register', location: at('inc/plugin.php', 30) },
      { kind: 'calls', from: REGISTER_ALL, to: 'Notes::register', location: at('inc/plugin.php', 30) },
    ]);
  });

  it('draws nothing when the value stays unknown', () => {
    const bindings = createCallSiteBindings();
    bindings.defer({ kind: 'calls', from: REGISTER_ALL, location: at('inc/plugin.php', 30), value: parameter(REGISTER_ALL, 0), targets: methodsOf });
    const { builder, added } = recordingBuilder();

    bindings.finish(builder);

    assert.deepEqual(added, []);
  });
});

describe('settled', () => {
  it('turns holes and class lists into the expressions they were written as', () => {
    const value = route(text('/a/'), parameter(PAIR, 0, '$b'), { kind: 'list', items: [], text: 'self::LIST' });

    assert.deepEqual(settled(value), { kind: 'concat', parts: [{ kind: 'string', value: '/a/' }, { kind: 'expression', text: '$b' }, { kind: 'expression', text: 'self::LIST' }] });
  });
});
