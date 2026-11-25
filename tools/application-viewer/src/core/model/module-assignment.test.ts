import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { rootModuleId } from './ids.ts';
import { canonicalNamespaces, moduleForFile, sharedNamespacePrefix, strandedSiblings } from './module-assignment.ts';
import type { ModuleConfig } from './types.ts';

const NO_GROUPS = { depth: 1, groups: [] };
const BY_NAMESPACE: ModuleConfig = { depth: 2, groups: [], by: 'namespace' };
const PREFIX = 'Acme\\Shop';

function moduleForPath(path: string, modules: ModuleConfig, containerKey: string) {
  return moduleForFile({ path }, modules, containerKey);
}

describe('moduleForFile by folder', () => {
  it('uses the top folder at depth 1', () => {
    assert.equal(moduleForPath('inc/db/Repo.php', NO_GROUPS, 'php').name, 'inc');
  });

  it('uses the folder path up to the configured depth', () => {
    assert.equal(moduleForPath('wp-content/plugins/shop/a.php', { depth: 3, groups: [] }, 'php').name, 'wp-content/plugins/shop');
  });

  it('uses all available folders when a file sits shallower than the depth', () => {
    assert.equal(moduleForPath('inc/a.php', { depth: 3, groups: [] }, 'php').name, 'inc');
  });

  it('returns (root) for a file at the repo root', () => {
    assert.equal(moduleForPath('plugin.php', NO_GROUPS, 'php').id, rootModuleId('php'));
  });

  it('keeps a folder literally named "(root)" apart from the built-in root module', () => {
    assert.notEqual(moduleForPath('(root)/a.php', NO_GROUPS, 'php').id, rootModuleId('php'));
  });

  it('gives the same folder a separate module in each container', () => {
    assert.notEqual(moduleForPath('blocks/a.php', NO_GROUPS, 'php').id, moduleForPath('blocks/a.js', NO_GROUPS, 'ts').id);
  });

  it('keeps the folder name in both containers so rules naming it match both', () => {
    assert.equal(moduleForPath('blocks/a.js', NO_GROUPS, 'ts').name, moduleForPath('blocks/a.php', NO_GROUPS, 'php').name);
  });

  it('returns the first matching group in config order', () => {
    const modules = {
      depth: 1,
      groups: [
        { name: 'Data', include: ['inc/db/**'] },
        { name: 'Everything in inc', include: ['inc/**'] },
      ],
    };

    assert.equal(moduleForPath('inc/db/Repo.php', modules, 'php').name, 'Data');
  });
});

describe('moduleForFile with per-path depths', () => {
  const DASHBOARD_DEEPER: ModuleConfig = { depth: 2, depths: { 'src/dashboard/**': 3 }, groups: [] };

  it('uses the depth of the first matching glob', () => {
    assert.equal(moduleForPath('src/dashboard/assign/use-person.ts', DASHBOARD_DEEPER, 'ts').name, 'src/dashboard/assign');
  });

  it('keeps the global depth for paths no glob matches', () => {
    assert.equal(moduleForPath('src/shared/api/fetch.ts', DASHBOARD_DEEPER, 'ts').name, 'src/shared');
  });

  it('takes the first matching glob in key order when several match', () => {
    const modules: ModuleConfig = { depth: 1, depths: { 'src/a/**': 2, 'src/**': 3 }, groups: [] };

    assert.equal(moduleForPath('src/a/b/c/x.ts', modules, 'ts').name, 'src/a');
  });

  it('counts namespace segments when grouping by namespace', () => {
    const modules: ModuleConfig = { ...BY_NAMESPACE, depth: 1, depths: { 'inc/rest/**': 2 } };

    assert.equal(moduleForFile({ path: 'inc/rest/hub/a.php', namespace: 'Acme\\Shop\\REST\\Hub' }, modules, 'php', PREFIX).name, 'REST\\Hub');
  });

  it('still lets a named group win', () => {
    const modules: ModuleConfig = { ...DASHBOARD_DEEPER, groups: [{ name: 'Dashboard', include: ['src/dashboard/**'] }] };

    assert.equal(moduleForPath('src/dashboard/assign/x.ts', modules, 'ts').name, 'Dashboard');
  });
});

describe('strandedSiblings', () => {
  const GOVERNANCE = ['inc/governance/class-a.php', 'inc/governance/class-b.php', 'inc/governance/notes-store.php', 'inc/governance/notes-view.php'];

  it('warns when a group takes some of a folder\'s files and leaves the rest to the depth rule', () => {
    const modules: ModuleConfig = { depth: 2, groups: [{ name: 'Notes', include: ['inc/governance/notes-*'] }] };

    assert.deepEqual(strandedSiblings(GOVERNANCE, modules), [{
      path: 'inc/governance',
      message: 'Module group "Notes" takes 2 of 4 files in inc/governance/; class-a.php, class-b.php fall to the depth rule. Widen the group\'s include or add a group for them.',
    }]);
  });

  it('stays quiet when the folder\'s other files belong to other groups', () => {
    const modules: ModuleConfig = { depth: 2, groups: [{ name: 'Notes', include: ['inc/governance/notes-*'] }, { name: 'Core', include: ['inc/governance/class-*'] }] };

    assert.deepEqual(strandedSiblings(GOVERNANCE, modules), []);
  });

  it('stays quiet when a group takes whole folders', () => {
    const modules: ModuleConfig = { depth: 1, groups: [{ name: 'Governance', include: ['inc/governance/**'] }] };

    assert.deepEqual(strandedSiblings([...GOVERNANCE, 'inc/plugin.php'], modules), []);
  });

  it('judges each folder by its own files, not those of subfolders', () => {
    const modules: ModuleConfig = { depth: 1, groups: [{ name: 'Notes', include: ['inc/notes/**'] }] };

    assert.deepEqual(strandedSiblings(['inc/notes/a.php', 'inc/notes/deep/b.php', 'inc/plugin.php'], modules), []);
  });

  it('gives the same warnings whatever order the files come in', () => {
    const modules: ModuleConfig = { depth: 2, groups: [{ name: 'Notes', include: ['inc/*/notes-*'] }] };
    const paths = [...GOVERNANCE, 'inc/review/notes-x.php', 'inc/review/class-r.php'];

    const warnings = strandedSiblings(paths, modules);

    assert.deepEqual([warnings.length, strandedSiblings([...paths].reverse(), modules)], [2, warnings]);
  });
});

describe('moduleForFile by namespace', () => {
  it('names the module after the namespace below the shared prefix, cut to the depth', () => {
    const file = { path: 'inc/rest/hub/a.php', namespace: 'Acme\\Shop\\REST\\Hub\\Deep' };

    assert.equal(moduleForFile(file, BY_NAMESPACE, 'php', PREFIX).name, 'REST\\Hub');
  });

  it('uses the whole namespace below the prefix when it is shallower than the depth', () => {
    assert.equal(moduleForFile({ path: 'inc/admin/a.php', namespace: 'Acme\\Shop\\Admin' }, BY_NAMESPACE, 'php', PREFIX).name, 'Admin');
  });

  it('puts a file in the prefix namespace itself in (root)', () => {
    assert.equal(moduleForFile({ path: 'inc/class-plugin.php', namespace: PREFIX }, BY_NAMESPACE, 'php', PREFIX).id, rootModuleId('php'));
  });

  it('counts from the first segment when there is no shared prefix', () => {
    assert.equal(moduleForFile({ path: 'a.php', namespace: 'Acme\\Shop\\Admin' }, BY_NAMESPACE, 'php').name, 'Acme\\Shop');
  });

  it('falls back to the folder for a file with no namespace', () => {
    assert.equal(moduleForFile({ path: 'inc/admin/a.php' }, BY_NAMESPACE, 'php', PREFIX).name, 'inc/admin');
  });

  it('ignores the namespace when grouping by folder', () => {
    assert.equal(moduleForFile({ path: 'inc/admin/a.php', namespace: 'Acme\\Shop\\Admin' }, NO_GROUPS, 'php', PREFIX).name, 'inc');
  });

  it('still lets a named group win', () => {
    const modules: ModuleConfig = { ...BY_NAMESPACE, groups: [{ name: 'Screens', include: ['inc/admin/**'] }] };

    assert.equal(moduleForFile({ path: 'inc/admin/a.php', namespace: 'Acme\\Shop\\Admin' }, modules, 'php', PREFIX).name, 'Screens');
  });
});

describe('sharedNamespacePrefix', () => {
  it('keeps the whole segments every namespace starts with', () => {
    assert.equal(sharedNamespacePrefix(['Acme\\Shop', 'Acme\\Shop\\Admin', 'Acme\\Shop\\REST\\Hub']), 'Acme\\Shop');
  });

  it('never cuts inside a segment', () => {
    assert.equal(sharedNamespacePrefix(['Acme\\Shop', 'Acme\\Shopping']), 'Acme');
  });

  it('ignores case, as PHP does', () => {
    assert.equal(sharedNamespacePrefix(['Acme\\Shop\\Admin', 'acme\\shop\\REST']), 'Acme\\Shop');
  });

  it('returns the namespace itself when there is only one', () => {
    assert.equal(sharedNamespacePrefix(['Acme\\Shop', 'Acme\\Shop']), 'Acme\\Shop');
  });

  it('returns undefined when nothing is shared or there are no namespaces', () => {
    assert.deepEqual([sharedNamespacePrefix(['Acme', 'Other']), sharedNamespacePrefix([])], [undefined, undefined]);
  });
});

describe('canonicalNamespaces', () => {
  it('spells namespaces that differ only in case one way, whatever order they come in', () => {
    const spellings = ['shop\\Admin', 'Shop\\Admin'];

    assert.deepEqual([canonicalNamespaces(spellings), canonicalNamespaces([...spellings].reverse())].map((map) => map.get('shop\\Admin')), ['Shop\\Admin', 'Shop\\Admin']);
  });

  it('leaves distinct namespaces alone', () => {
    assert.deepEqual([...canonicalNamespaces(['Shop\\Admin', 'Shop\\REST']).values()], ['Shop\\Admin', 'Shop\\REST']);
  });
});
