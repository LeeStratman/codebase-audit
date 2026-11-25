import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { functionCandidates, resolveClassName } from './names.ts';
import type { NameContext } from './names.ts';

const SHOP: NameContext = {
  namespace: 'App\\Shop',
  classAliases: new Map([['repo', 'App\\Data\\Repo'], ['data', 'App\\Data']]),
  functionAliases: new Map([['fmt', 'App\\Util\\format']]),
};
const GLOBAL: NameContext = { namespace: '', classAliases: new Map(), functionAliases: new Map() };

describe('resolveClassName', () => {
  it('strips the leading backslash of a fully qualified name', () => {
    assert.equal(resolveClassName('\\WP_Query', SHOP), 'WP_Query');
  });

  it('resolves an imported alias case-insensitively', () => {
    assert.equal(resolveClassName('REPO', SHOP), 'App\\Data\\Repo');
  });

  it('expands an alias used as the first segment of a qualified name', () => {
    assert.equal(resolveClassName('Data\\Order', SHOP), 'App\\Data\\Order');
  });

  it('places an unqualified name in the current namespace', () => {
    assert.equal(resolveClassName('Cart', SHOP), 'App\\Shop\\Cart');
  });

  it('leaves names in the global namespace unprefixed', () => {
    assert.equal(resolveClassName('Cart', GLOBAL), 'Cart');
  });
});

describe('functionCandidates', () => {
  it('tries the namespaced function, then the global fallback', () => {
    assert.deepEqual(functionCandidates('render', SHOP), ['App\\Shop\\render', 'render']);
  });

  it('uses an imported function alias', () => {
    assert.deepEqual(functionCandidates('fmt', SHOP), ['App\\Util\\format']);
  });

  it('takes a fully qualified function name as-is', () => {
    assert.deepEqual(functionCandidates('\\strlen', SHOP), ['strlen']);
  });

  it('resolves a qualified function name like a class name', () => {
    assert.deepEqual(functionCandidates('Data\\load', SHOP), ['App\\Data\\load']);
  });
});
