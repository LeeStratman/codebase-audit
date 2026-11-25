import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveModule } from './module-resolution.ts';

const KNOWN = new Set(['src/util.ts', 'src/components/index.tsx', 'src/legacy.js', 'lib/helpers.mts']);

describe('resolveModule', () => {
  it('resolves a relative path with the extension omitted', () => {
    assert.deepEqual(resolveModule('src/app.ts', './util', KNOWN), { kind: 'file', path: 'src/util.ts' });
  });

  it('resolves a compiled .js specifier to its .ts source', () => {
    assert.deepEqual(resolveModule('src/app.ts', './util.js', KNOWN), { kind: 'file', path: 'src/util.ts' });
  });

  it('resolves a folder to its index file', () => {
    assert.deepEqual(resolveModule('src/app.ts', './components', KNOWN), { kind: 'file', path: 'src/components/index.tsx' });
  });

  it('resolves a parent-relative path', () => {
    assert.deepEqual(resolveModule('src/app.ts', '../lib/helpers.mjs', KNOWN), { kind: 'file', path: 'lib/helpers.mts' });
  });

  it('prefers an exact match over an extension swap', () => {
    assert.deepEqual(resolveModule('src/app.ts', './legacy.js', KNOWN), { kind: 'file', path: 'src/legacy.js' });
  });

  it('reports a relative path outside the analyzed files as unresolved', () => {
    assert.deepEqual(resolveModule('src/app.ts', './style.css', KNOWN), { kind: 'unresolved', path: 'src/style.css' });
  });

  it('names a scoped package by scope and name, dropping the subpath', () => {
    assert.deepEqual(resolveModule('src/app.ts', '@wordpress/data/store', KNOWN), { kind: 'package', name: '@wordpress/data' });
  });

  it('names an unscoped package by its first segment', () => {
    assert.deepEqual(resolveModule('src/app.ts', 'lodash/map', KNOWN), { kind: 'package', name: 'lodash' });
  });

  it('keeps Node built-in specifiers whole', () => {
    assert.deepEqual(resolveModule('src/app.ts', 'node:fs', KNOWN), { kind: 'package', name: 'node:fs' });
  });

  it('resolves a tsconfig paths alias into the repo', () => {
    const aliases = { baseUrl: '.', paths: [{ pattern: '@/*', targets: ['src/*'] }] };

    assert.deepEqual(resolveModule('src/app.ts', '@/util', KNOWN, aliases), { kind: 'file', path: 'src/util.ts' });
  });

  it('resolves a bare specifier against baseUrl before treating it as a package', () => {
    assert.deepEqual(resolveModule('src/app.ts', 'util', KNOWN, { baseUrl: 'src', paths: [] }), { kind: 'file', path: 'src/util.ts' });
  });

  it('still treats an unmatched bare specifier as a package when baseUrl is set', () => {
    assert.deepEqual(resolveModule('src/app.ts', 'react', KNOWN, { baseUrl: 'src', paths: [] }), { kind: 'package', name: 'react' });
  });
  describe('scoped (bundler) aliases', () => {
    const FILES = new Set(['client/shared/Button.js', 'admin/shared/Button.js', 'src/util.ts']);
    const aliases = {
      paths: [{ pattern: '@shared/*', targets: ['src/*'] }],
      scoped: [
        { root: 'client', paths: [{ pattern: '@shared/*', targets: ['client/shared/*'] }] },
        { root: 'admin', paths: [{ pattern: '@shared/*', targets: ['admin/shared/*'] }] },
      ],
    };

    it('applies the aliases of the config whose folder holds the importing file', () => {
      assert.deepEqual(resolveModule('client/apps/a.js', '@shared/Button', FILES, aliases), { kind: 'file', path: 'client/shared/Button.js' });
      assert.deepEqual(resolveModule('admin/a.js', '@shared/Button', FILES, aliases), { kind: 'file', path: 'admin/shared/Button.js' });
    });

    it('falls back to tsconfig paths for a file outside every scope', () => {
      assert.deepEqual(resolveModule('src/app.ts', '@shared/util', FILES, aliases), { kind: 'file', path: 'src/util.ts' });
    });

    it('does not treat a folder whose name only starts like the scope as inside it', () => {
      assert.deepEqual(resolveModule('client-old/a.js', '@shared/Button', FILES, aliases), { kind: 'unresolved', path: 'src/Button' });
    });

    it('tries the deepest scope first', () => {
      const nested = { paths: [], scoped: [
        { root: '', paths: [{ pattern: '@x', targets: ['src/util.ts'] }] },
        { root: 'client', paths: [{ pattern: '@x', targets: ['client/shared/Button.js'] }] },
      ] };
      assert.deepEqual(resolveModule('client/a.js', '@x', FILES, nested), { kind: 'file', path: 'client/shared/Button.js' });
      assert.deepEqual(resolveModule('other/a.js', '@x', FILES, nested), { kind: 'file', path: 'src/util.ts' });
    });
  });
});
