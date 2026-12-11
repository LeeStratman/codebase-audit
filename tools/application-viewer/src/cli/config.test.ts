import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_THRESHOLDS } from '../core/detectors/index.ts';
import { CONFIG_FILE_NAME, ConfigError, configFingerprint, DEFAULT_CONFIG, DEFAULT_EXCLUDE, loadConfig, parseConfig } from './config.ts';

function issuesOf(input: unknown): string[] {
  try {
    parseConfig(input);
    return [];
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.issues;
  }
}

async function repoWithConfig(text: string | undefined): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'app-viewer-config-'));
  if (text !== undefined) await writeFile(path.join(root, CONFIG_FILE_NAME), text);
  return root;
}

describe('parseConfig', () => {
  it('reads the system section', () => {
    const system = {
      name: 'Acme', description: 'Shop',
      containers: [{ name: 'API', type: 'server', replaces: ['Acme Shop'], include: ['api/**'] }],
      people: [{ name: 'Shop manager', replaces: ['Administrator'], uses: ['API'] }],
      externalSystems: [
        { name: 'Payments', hosts: ['api.stripe.com'], packages: ['stripe'] },
        { name: 'Admin Hub', calls: ['acme/v1/hub/**'], callsRoutesIn: ['inc/rest/hub/**'] },
      ],
    };

    assert.deepEqual(parseConfig({ system }).system, system);
  });

  it('names each invalid field of the system section', () => {
    assert.deepEqual(issuesOf({ system: { owner: 'x', containers: [{ name: 'A', type: 'lambda', replaces: 'B' }, { name: 'A' }], people: {} } }), [
      'unknown setting "system.owner" (expected name, description, containers, people, externalSystems)',
      '"system.containers[0].replaces" must be an array of strings',
      '"system.containers[0].type" must be one of server, browser-editor, browser-frontend, browser-admin, database, shared-code, not-bundled, language-fallback',
      '"system.containers" names "A" more than once',
      '"system.people" must be an array',
    ]);
  });

  it('returns the defaults for an empty object', () => {
    assert.deepEqual(parseConfig({}), DEFAULT_CONFIG);
  });

  it('keeps defaults for settings that are not given', () => {
    const config = parseConfig({ output: 'out/map.html' });

    assert.deepEqual({ output: config.output, include: config.include }, { output: 'out/map.html', include: DEFAULT_CONFIG.include });
  });

  it('reads per-path module depths, composition roots and method entry points', () => {
    const config = parseConfig({ modules: { depth: 2, depths: { 'src/dashboard/**': 3 } }, compositionRoots: ['Plugin'], entryPoints: ['uninstall.php', 'Plugin::uninstall'] });

    assert.deepEqual([config.modules.depths, config.compositionRoots, config.entryPoints], [{ 'src/dashboard/**': 3 }, ['Plugin'], ['uninstall.php', 'Plugin::uninstall']]);
  });

  it('names each invalid module depth, composition root and method entry point', () => {
    assert.deepEqual(issuesOf({ modules: { depths: { 'src/**': -1 } }, compositionRoots: [''], entryPoints: ['::run', 'A::b::c'] }), [
      '"entryPoints" entry "::run" must be a file glob or Class::method',
      '"entryPoints" entry "A::b::c" must be a file glob or Class::method',
      '"compositionRoots" must not contain empty names',
      '"modules.depths" for "src/**" must be a whole number of 0 or more',
    ]);
  });

  it('rejects an unknown setting, catching typos', () => {
    assert.deepEqual(issuesOf({ entrypoints: [] }), ['unknown setting "entrypoints"']);
  });

  it('reports every problem in one error', () => {
    assert.equal(issuesOf({ root: 5, include: 'src/**', modules: { depth: -1 } }).length, 3);
  });

  it('names the exact field of an invalid rule', () => {
    assert.deepEqual(issuesOf({ rules: [{ id: 'r1', from: 'templates', mustNotDependOn: 'db' }] }), ['"rules[0].mustNotDependOn" must be an array of strings']);
  });

  it('rejects duplicate rule ids', () => {
    const rule = { id: 'same', from: 'a', mustNotDependOn: ['b'] };

    assert.deepEqual(issuesOf({ rules: [rule, rule] }), ['rule id "same" is used more than once']);
  });

  it('rejects unknown and negative thresholds', () => {
    assert.deepEqual(issuesOf({ thresholds: { complexity: 5, fanOut: -1 } }), [
      'unknown threshold "complexity" (expected one of cyclomaticComplexity, functionLines, classLines, fanOut, crap)',
      '"thresholds.fanOut" must be a number of 0 or more',
    ]);
  });

  it('reads coverage files and a CRAP threshold', () => {
    const config = parseConfig({ coverage: ['.coverage/php.xml', '.coverage/js/lcov.info'], thresholds: { crap: 20 } });

    assert.deepEqual({ coverage: config.coverage, thresholds: config.thresholds }, { coverage: ['.coverage/php.xml', '.coverage/js/lcov.info'], thresholds: { crap: 20 } });
  });

  it('keeps coverage paths inside the repo', () => {
    assert.deepEqual(issuesOf({ coverage: ['../elsewhere/clover.xml'] }), ['"coverage[0]" must be a relative path inside the repo']);
  });

  it('rejects a module group without a name', () => {
    assert.deepEqual(issuesOf({ modules: { groups: [{ include: ['inc/**'] }] } }), ['"modules.groups[0].name" must be a non-empty string']);
  });
});

describe('parseConfig: paths and excludes', () => {
  it('rejects an output path outside the repo', () => {
    assert.deepEqual(issuesOf({ output: '../../escape.html' }), ['"output" must be a relative path inside the repo']);
  });

  it('rejects an absolute root', () => {
    assert.deepEqual(issuesOf({ root: '/etc' }), ['"root" must be a relative path inside the repo']);
  });

  it('rejects an output that is not an HTML file, so source files cannot be targeted', () => {
    assert.deepEqual(issuesOf({ output: 'inc/class-cart.php' }), ['"output" must end in .html']);
  });

  it('rejects an empty output path', () => {
    assert.deepEqual(issuesOf({ output: '' }), ['"output" must be a non-empty string']);
  });

  it('accepts a nested output path inside the repo', () => {
    assert.equal(parseConfig({ output: 'reports/./map.html' }).output, 'reports/./map.html');
  });

  it('rejects names inherited from Object.prototype as unknown settings', () => {
    assert.deepEqual(issuesOf({ toString: 1 }), ['unknown setting "toString"']);
  });

  it('adds configured excludes to the defaults instead of replacing them', () => {
    assert.deepEqual(parseConfig({ exclude: ['tests/**'] }).exclude, [...DEFAULT_EXCLUDE, 'tests/**']);
  });

  it('reads test globs, and has none by default', () => {
    assert.deepEqual([parseConfig({}).tests, parseConfig({ tests: ['tests/**'] }).tests], [[], ['tests/**']]);
  });

  it('rejects test globs that are not a list of non-empty strings', () => {
    assert.deepEqual([issuesOf({ tests: 'tests/**' }), issuesOf({ tests: [''] })], [['"tests" must be an array of strings'], ['"tests" must not contain empty names']]);
  });

  it('reads namespace modules', () => {
    assert.deepEqual(parseConfig({ modules: { depth: 2, by: 'namespace' } }).modules, { depth: 2, groups: [], by: 'namespace' });
  });

  it('treats modules by folder the same as leaving it out', () => {
    assert.deepEqual(parseConfig({ modules: { depth: 2, by: 'folder' } }).modules, parseConfig({ modules: { depth: 2 } }).modules);
  });

  it('rejects an unknown module grouping', () => {
    assert.deepEqual(issuesOf({ modules: { by: 'package' } }), ['"modules.by" must be one of folder, namespace']);
  });

  it('rejects module group names that start with "("', () => {
    assert.deepEqual(issuesOf({ modules: { groups: [{ name: '(root)', include: ['**'] }] } }), ['"modules.groups[0].name" must not start with "(" — names like "(root)" are reserved']);
  });
});

describe('configFingerprint', () => {
  it('treats an explicit default threshold the same as leaving it out', () => {
    assert.equal(configFingerprint(parseConfig({ thresholds: { fanOut: DEFAULT_THRESHOLDS.fanOut } })), configFingerprint(parseConfig({})));
  });

  it('is the same for the same settings written in a different key order', () => {
    const first = parseConfig({ output: 'a.html', entryPoints: ['main.php'] });
    const second = parseConfig({ entryPoints: ['main.php'], output: 'a.html' });

    assert.equal(configFingerprint(second), configFingerprint(first));
  });

  it('changes when a setting changes', () => {
    assert.notEqual(configFingerprint(parseConfig({ output: 'b.html' })), configFingerprint(parseConfig({})));
  });

  it('changes when module depths are reordered, since the first matching glob wins', () => {
    const first = parseConfig({ modules: { depths: { 'src/a/**': 2, 'src/**': 3 } } });
    const second = parseConfig({ modules: { depths: { 'src/**': 3, 'src/a/**': 2 } } });

    assert.notEqual(configFingerprint(second), configFingerprint(first));
  });
});

describe('loadConfig', () => {
  it('uses the defaults when the repo has no config file', async () => {
    assert.deepEqual(await loadConfig(await repoWithConfig(undefined)), DEFAULT_CONFIG);
  });

  it('reports a config file that is not valid JSON', async () => {
    const root = await repoWithConfig('{ "output": ');

    await assert.rejects(loadConfig(root), (error) => error instanceof ConfigError && /not valid JSON/.test(error.issues[0] ?? ''));
  });
});

describe('parseConfig: mmi', () => {
  const described = {
    domainModules: [{ name: 'Billing', include: ['src/Billing/**'], interface: ['src/Billing/Api/**'] }],
    layers: [],
    patterns: [{ name: 'Repository', match: { nameSuffix: ['Repository'] } }],
    layering: 'strict',
  };

  it('reads the description, keeping an empty list as "none"', () => {
    assert.deepEqual(parseConfig({ mmi: described }).mmi, described);
  });

  it('reads peers for domain modules and rejects other values', () => {
    assert.equal(parseConfig({ mmi: { ...described, domainLayering: 'peers' } }).mmi?.domainLayering, 'peers');
    assert.deepEqual(issuesOf({ mmi: { ...described, domainLayering: 'none' } }), ['"mmi.domainLayering" must be "strict", "relaxed" or "peers"']);
  });

  it('leaves mmi out when the config has none, so other repos keep their fingerprint', () => {
    assert.equal('mmi' in parseConfig({}), false);
  });

  it('requires every list, so a missing one is never mistaken for "none"', () => {
    assert.deepEqual(issuesOf({ mmi: { domainModules: [], patterns: [] } }), ['"mmi.layers" must be an array (write [] when the app has none)']);
  });

  it('rejects unknown keys, duplicate names and a pattern with nothing to match', () => {
    assert.deepEqual(issuesOf({
      mmi: {
        domainModules: [{ name: 'A', include: ['a/**'] }, { name: 'A', include: ['b/**'] }],
        layers: [{ name: 'UI', include: ['ui/**'], public: [] }],
        patterns: [{ name: 'Service', match: {} }],
        style: 'x',
      },
    }), [
      'unknown setting "mmi.style"',
      '"mmi.domainModules" names "A" more than once',
      'unknown setting "mmi.layers[0].public"',
      '"mmi.patterns[0].match" must be an object with at least one of nameSuffix, extends, implements, include',
    ]);
  });

  it('reads a change-history path and coupling settings', () => {
    const config = parseConfig({ history: 'history.json', coupling: { minTogether: 3, minShare: 0.6 } });
    assert.deepEqual({ history: config.history, coupling: config.coupling }, { history: 'history.json', coupling: { minTogether: 3, minShare: 0.6 } });
  });

  it('rejects a history path outside the repo, an unknown coupling setting and a share over 1', () => {
    assert.deepEqual(issuesOf({ history: '../h.json', coupling: { together: 3, minShare: 1.5 } }), [
      '"history" must be a relative path inside the repo',
      'unknown coupling setting "together" (expected one of minTogether, minShare, stableMaxShare, stableMinChanges)',
      '"coupling.minShare" must be a share from 0 to 1',
    ]);
  });
});
