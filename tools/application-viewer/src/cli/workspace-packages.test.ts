import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { declaredEntryFiles, readWorkspacePackages } from './workspace-packages.ts';

const file = (path: string, json: unknown) => ({ path, content: JSON.stringify(json) });

describe('readWorkspacePackages', () => {
  it('names each package by its own manifest, with the folder holding it', () => {
    const found = readWorkspacePackages([
      file('packages/db/package.json', { name: '@acme/db', main: 'dist/index.js' }),
      file('package.json', { name: 'acme' }),
    ]);

    assert.deepEqual(found, [
      { name: '@acme/db', dir: 'packages/db', entries: ['dist/index.js'] },
      { name: 'acme', dir: '.', entries: [] },
    ]);
  });

  it('collects every field a bundler would follow, source first and without the leading ./', () => {
    const [found] = readWorkspacePackages([file('p/package.json', {
      name: 'p', main: './dist/index.cjs', module: './dist/index.mjs', source: './src/index.ts',
    })]);

    assert.deepEqual(found!.entries, ['dist/index.cjs', 'dist/index.mjs', 'src/index.ts']);
  });

  it('reads an exports map, preferring the source condition', () => {
    const [found] = readWorkspacePackages([file('p/package.json', {
      name: 'p', exports: { '.': { source: './src/index.ts', import: './dist/index.js' } },
    })]);

    assert.deepEqual(found!.entries, ['src/index.ts', 'dist/index.js']);
  });

  it('reads exports written as a bare string', () => {
    const [found] = readWorkspacePackages([file('p/package.json', { name: 'p', exports: './src/index.ts' })]);

    assert.deepEqual(found!.entries, ['src/index.ts']);
  });

  it('leaves out a manifest with no name, one that will not parse, and any other manifest', () => {
    const found = readWorkspacePackages([
      file('a/package.json', { private: true }),
      { path: 'b/package.json', content: '{ not json' },
      file('c/composer.json', { name: 'acme/lib' }),
    ]);

    assert.deepEqual(found, []);
  });
});

describe('declaredEntryFiles', () => {
  const manifest = file('packages/api/package.json', {
    name: '@acme/api',
    exports: {
      '.': { import: './dist/index.js' },
      './types': { import: './dist/types.js' },
      './errors': { import: './dist/errors.js' },
      './dist/*': './dist/*',
    },
  });

  it('resolves each subpath a package publishes back to the source file it is built from', () => {
    const found = declaredEntryFiles([manifest], new Set([
      'packages/api/src/index.ts', 'packages/api/src/types.ts', 'packages/api/src/errors.ts',
      'packages/api/src/http/client.ts',
    ]));

    assert.deepEqual(found, ['packages/api/src/errors.ts', 'packages/api/src/index.ts', 'packages/api/src/types.ts'],
      'a file the manifest does not offer is not a declared way in');
  });

  it('leaves out a subpath pattern, which names no one file', () => {
    const found = declaredEntryFiles([manifest], new Set(['packages/api/src/index.ts', 'packages/api/dist/thing.js']));

    assert.deepEqual(found, ['packages/api/src/index.ts']);
  });

  it('finds the root entry of a package whose manifest only names main', () => {
    const found = declaredEntryFiles(
      [file('packages/db/package.json', { name: '@acme/db', main: './dist/index.js' })],
      new Set(['packages/db/src/index.ts', 'packages/db/src/schema.ts']),
    );

    assert.deepEqual(found, ['packages/db/src/index.ts']);
  });

  it('says nothing for a manifest that names no package', () => {
    assert.deepEqual(declaredEntryFiles([file('packages/x/package.json', { private: true })], new Set(['packages/x/src/index.ts'])), []);
  });
});
