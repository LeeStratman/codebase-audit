import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addAll, buildModel, fileInput, symbolInput } from '../test-support/model-fixture.ts';
import { compositionRootIds, elementsNamed, unmatchedNames } from './named-elements.ts';

const PLUGIN_FILE = fileInput('inc/class-plugin.php');
const PLUGIN = symbolInput('inc/class-plugin.php', 'Acme\\Shop\\Plugin', { kind: 'class', parentId: PLUGIN_FILE.id });
const UNINSTALL = symbolInput('inc/class-plugin.php', 'Acme\\Shop\\Plugin::uninstall', { kind: 'method', parentId: PLUGIN.id });
const OTHER_FILE = fileInput('inc/admin/class-plugin.php');
const ADMIN_PLUGIN = symbolInput('inc/admin/class-plugin.php', 'Acme\\Shop\\AdminPlugin', { kind: 'class', parentId: OTHER_FILE.id });
const STATS_FILE = fileInput('src/stats.ts');
const LOADER = symbolInput('src/stats.ts', 'Loader', { kind: 'class', parentId: STATS_FILE.id });
const LOAD = symbolInput('src/stats.ts', 'Loader.load', { kind: 'method', parentId: LOADER.id });
const READ = symbolInput('src/stats.ts', 'read');

const MODEL = buildModel((builder) => addAll(builder, [PLUGIN_FILE, PLUGIN, UNINSTALL, OTHER_FILE, ADMIN_PLUGIN, STATS_FILE, LOADER, LOAD, READ]));

function idsNamed(name: string) {
  return elementsNamed(MODEL, name).map((element) => element.id);
}

describe('elementsNamed', () => {
  it('finds a PHP class by the tail of its qualified name, at a namespace boundary', () => {
    assert.deepEqual(idsNamed('Plugin'), [PLUGIN.id]);
  });

  it('finds a method written Class::method', () => {
    assert.deepEqual(idsNamed('Plugin::uninstall'), [UNINSTALL.id]);
  });

  it('finds a fully qualified name', () => {
    assert.deepEqual(idsNamed('Acme\\Shop\\Plugin::uninstall'), [UNINSTALL.id]);
  });

  it('ignores case for PHP names, as PHP does', () => {
    assert.deepEqual(idsNamed('plugin::UNINSTALL'), [UNINSTALL.id]);
  });

  it('never matches inside a name segment', () => {
    assert.deepEqual(idsNamed('Shop\\Plug'), []);
  });

  it('finds a TS method written Class::method', () => {
    assert.deepEqual(idsNamed('Loader::load'), [LOAD.id]);
  });

  it('never matches files or modules, only code', () => {
    assert.deepEqual(idsNamed('inc/class-plugin.php'), []);
  });
});

describe('unmatchedNames', () => {
  it('names each composition root and method entry point that finds no code', () => {
    const messages = unmatchedNames(MODEL, { compositionRoots: ['Plugin', 'Bootstrap'], entryPoints: ['uninstall.php', 'Plugin::uninstal'] });

    assert.deepEqual(messages.map((unmatched) => unmatched.message), [
      '"compositionRoots" names Bootstrap, but no class, function or method has that name',
      '"entryPoints" names Plugin::uninstal, but no class, function or method has that name',
    ]);
  });

  it('says which setting each name is in', () => {
    const unmatched = unmatchedNames(MODEL, { compositionRoots: [], entryPoints: ['Weekly_Digest::run'] });

    assert.deepEqual(unmatched.map(({ setting, name }) => ({ setting, name })), [{ setting: 'entryPoints', name: 'Weekly_Digest::run' }]);
  });
});

describe('compositionRootIds', () => {
  it('includes the root, its members, and the file that declares only the root', () => {
    assert.deepEqual([...compositionRootIds(MODEL, ['Plugin'])].sort(), [PLUGIN.id, UNINSTALL.id, PLUGIN_FILE.id].sort());
  });

  it('still includes the file when it also holds an event it fires, which is not a declaration', () => {
    const fired = symbolInput('inc/class-plugin.php', 'plugin_loaded', { kind: 'event' });
    const model = buildModel((builder) => addAll(builder, [PLUGIN_FILE, PLUGIN, UNINSTALL, fired]));

    assert.ok(compositionRootIds(model, ['Plugin']).has(PLUGIN_FILE.id));
  });

  it('leaves out a file that also declares other code, so that code\'s imports still count', () => {
    assert.deepEqual([...compositionRootIds(MODEL, ['Loader'])].sort(), [LOADER.id, LOAD.id].sort());
  });
});
