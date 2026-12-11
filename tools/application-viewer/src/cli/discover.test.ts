import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parseConfig } from './config.ts';
import { discoverFiles } from './discover.ts';

const ROUTING = new Map([['.php', 'php'], ['.js', 'ts'], ['.ts', 'ts']] as const);

/** Creates a throwaway repo from relative path → content; a trailing '/' makes a folder */
async function repoWith(entries: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-discover-'));
  for (const [relative, content] of Object.entries(entries)) {
    const target = path.join(root, relative);
    if (relative.endsWith('/')) {
      await mkdir(target, { recursive: true });
    } else {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }
  return root;
}

async function discoveredPaths(root: string, config = parseConfig({})) {
  return (await discoverFiles(root, config, ROUTING)).files.map((file) => file.path);
}

describe('discoverFiles', () => {
  it('returns matching files sorted by path', async () => {
    const root = await repoWith({ 'b.php': '', 'a/z.ts': '', 'a/b.js': '' });

    assert.deepEqual(await discoveredPaths(root), ['a/b.js', 'a/z.ts', 'b.php']);
  });

  it('skips a folder whose name looks like a source file', async () => {
    const root = await repoWith({ 'lib/highlight.js/': '', 'lib/highlight.js/readme.txt': '', 'main.js': '' });

    assert.deepEqual(await discoveredPaths(root), ['main.js']);
  });

  it('excludes vendor and node_modules folders nested at any depth', async () => {
    const root = await repoWith({ 'plugins/p/vendor/x.php': '', 'blocks/b/node_modules/m/index.js': '', 'plugins/p/main.php': '' });

    assert.deepEqual(await discoveredPaths(root), ['plugins/p/main.php']);
  });

  it('keeps the default excludes when the config adds its own', async () => {
    const root = await repoWith({ 'vendor/x.php': '', 'tests/t.php': '', 'main.php': '' });

    assert.deepEqual(await discoveredPaths(root, parseConfig({ exclude: ['tests/**'] })), ['main.php']);
  });

  it('reads test files apart from source files, and a file both lists match counts as a test', async () => {
    const root = await repoWith({ 'src/cart.ts': '', 'src/cart.test.ts': '', 'tests/CartTest.php': '', 'tests/vendor/x.php': '' });

    const discovery = await discoverFiles(root, parseConfig({ include: ['src/**'], tests: ['tests/**', '**/*.test.ts'] }), ROUTING);

    assert.deepEqual(
      { files: discovery.files.map((file) => file.path), testFiles: discovery.testFiles.map((file) => file.path) },
      { files: ['src/cart.ts'], testFiles: ['src/cart.test.ts', 'tests/CartTest.php'] },
    );
  });

  it('reads test files from a folder the config excludes, but never from vendor', async () => {
    const root = await repoWith({ 'tests/CartTest.php': '', 'tests/vendor/x.php': '' });

    const discovery = await discoverFiles(root, parseConfig({ exclude: ['tests/**'], tests: ['tests/**'] }), ROUTING);

    assert.deepEqual(discovery.testFiles.map((file) => file.path), ['tests/CartTest.php']);
  });

  it('finds no test files when "tests" is not set', async () => {
    const root = await repoWith({ 'tests/CartTest.php': '' });

    assert.deepEqual((await discoverFiles(root, parseConfig({}), ROUTING)).testFiles, []);
  });

  it('turns an unreadable file into a warning instead of failing', { skip: process.getuid?.() === 0 && 'root can read any file' }, async () => {
    const root = await repoWith({ 'locked.php': '<?php', 'main.php': '<?php' });
    await chmod(path.join(root, 'locked.php'), 0o000);

    const discovery = await discoverFiles(root, parseConfig({}), ROUTING);

    assert.deepEqual(
      { files: discovery.files.map((file) => file.path), warnings: discovery.diagnostics.map((d) => d.path) },
      { files: ['main.php'], warnings: ['locked.php'] },
    );
  });
});
