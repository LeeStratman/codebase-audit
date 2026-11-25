import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addAll, fileInput, FOLDER_MODULES, relationshipInput, symbolInput } from '../test-support/model-fixture.ts';
import {
  containerElementId, createModelBuilder, endpointElementId, eventElementId, externalElementId, externalSystemId, libraryElementId, moduleElementId,
  personElementId, SYSTEM_ID,
} from './index.ts';
import type { ArchitectureFacts, CodeModel, ContainerFact, ElementInput, RelationshipInput, SourceLocation, SystemConfig } from './index.ts';
import { UNKNOWN_SEGMENT } from './route-matching.ts';

const PLUGIN = fileInput('acme/acme.php');
const ROUTES = symbolInput('acme/inc/api.php', 'routes');
const API_FILE = fileInput('acme/inc/api.php');
const GET_ITEMS = symbolInput('acme/inc/api.php', 'get_items');
const EDIT = fileInput('acme/src/edit.js');
const VIEW = fileInput('acme/src/view.js');
const UTILS = fileInput('acme/src/utils.js');
const CONFIG_JS = fileInput('acme/webpack.config.js');
const LOAD = symbolInput('acme/src/edit.js', 'load');
const BOOT = symbolInput('acme/acme.php', 'boot');

const at = (path: string, line = 1): SourceLocation => ({ path, startLine: line, endLine: line });

const SERVER: ContainerFact = { key: 'acme', name: 'Acme', type: 'server', technology: 'PHP', root: 'acme', entryFiles: [], evidence: [{ location: at('acme/acme.php', 3), note: 'Plugin Name: Acme' }] };
const EDITOR: ContainerFact = { key: 'acme-editor', name: 'Block editor scripts', type: 'browser-editor', technology: 'JavaScript', entryFiles: ['acme/src/edit.js'], evidence: [] };
const FRONT: ContainerFact = { key: 'acme-frontend', name: 'Front-end scripts', type: 'browser-frontend', technology: 'JavaScript', entryFiles: ['acme/src/view.js'], evidence: [] };
const DATABASE: ContainerFact = { key: 'wordpress-database', name: 'WordPress database', type: 'database', technology: 'MySQL', entryFiles: [], evidence: [] };

function facts(overrides: Partial<ArchitectureFacts> = {}): ArchitectureFacts {
  return {
    containers: [SERVER, EDITOR, FRONT, DATABASE], endpoints: [], endpointCalls: [], scripts: [], dataHandoffs: [], tableAccess: [],
    actors: [], services: [], externalGroups: [], firedEvents: [], heardEvents: [], ...overrides,
  };
}

/** A plugin: PHP API, an editor script and a view script that both import utils.js, and an unbundled webpack config */
function freeze(architecture: ArchitectureFacts, system?: SystemConfig, extra: RelationshipInput[] = []): CodeModel {
  const builder = createModelBuilder();
  addAll(builder, [PLUGIN, BOOT, API_FILE, ROUTES, GET_ITEMS, EDIT, LOAD, VIEW, UTILS, CONFIG_JS] as ElementInput[]);
  builder.addRelationship(relationshipInput(EDIT.id, UTILS.id, 'imports'));
  builder.addRelationship(relationshipInput(VIEW.id, UTILS.id, 'imports'));
  for (const relationship of extra) builder.addRelationship(relationship);
  return builder.freeze(FOLDER_MODULES, { architecture, ...(system && { system }) });
}

const outgoing = (model: CodeModel, kind: string) => model.relationships.filter((rel) => rel.kind === kind).map((rel) => `${rel.from} -> ${rel.to}`);

describe('containers from facts', () => {
  it('puts PHP under a plugin root in that plugin\'s server container', () => {
    assert.equal(freeze(facts()).containerOf(API_FILE.id), containerElementId('acme'));
  });

  it('puts an entry file in its browser container', () => {
    assert.equal(freeze(facts()).containerOf(EDIT.id), containerElementId('acme-editor'));
  });

  it('puts a file imported from two entries in shared code', () => {
    assert.equal(freeze(facts()).containerOf(UTILS.id), containerElementId('shared-ts'));
  });

  it('puts a script no entry reaches in the not-bundled container', () => {
    assert.equal(freeze(facts()).containerOf(CONFIG_JS.id), containerElementId('not-bundled-ts'));
  });

  it('puts a library in shared code when its names are used from different containers', () => {
    const builder = createModelBuilder();
    addAll(builder, [PLUGIN, EDIT, VIEW, UTILS, CONFIG_JS] as ElementInput[]);
    builder.addRelationship(relationshipInput(CONFIG_JS.id, builder.ensureExternal('ts', 'acme/src/a.scss'), 'imports'));
    builder.addRelationship(relationshipInput(EDIT.id, builder.ensureExternal('ts', 'acme/src/b.scss'), 'imports'));

    const model = builder.freeze(FOLDER_MODULES, { architecture: facts() });

    assert.equal(model.get(libraryElementId('ts', '(files)'))?.parentId, containerElementId('shared-ts'));
  });

  it('keeps container evidence for the details panel', () => {
    assert.deepEqual(freeze(facts()).get(containerElementId('acme'))?.evidence, SERVER.evidence);
  });

  it('names the system after the pack\'s system name unless the config names it', () => {
    const model = freeze({ ...facts(), systemName: 'Acme' }, { name: 'Acme Donations' });

    assert.deepEqual([model.get(SYSTEM_ID)?.name, model.get(SYSTEM_ID)?.provenance], ['Acme Donations', 'derived+configured']);
  });
});

describe('config overrides for containers', () => {
  it('lets a configured container replace a derived one by name', () => {
    const model = freeze(facts(), { containers: [{ name: 'Editor UI', replaces: ['Block editor scripts'], description: 'Sidebar panels' }] });

    assert.deepEqual(
      [model.containerOf(EDIT.id), model.get(containerElementId('editor-ui'))?.description, model.get(containerElementId('acme-editor'))],
      [containerElementId('editor-ui'), 'Sidebar panels', undefined],
    );
  });

  it('lets a configured container replace a built-in one by name, leaving one container', () => {
    const model = freeze(facts(), { containers: [{ name: 'Shared code', type: 'shared-code', include: ['acme/src/lib/**'] }] });

    assert.deepEqual(
      { utils: model.containerOf(UTILS.id), builtIn: model.get(containerElementId('shared-ts')), provenance: model.get(containerElementId('shared-code'))?.provenance },
      { utils: containerElementId('shared-code'), builtIn: undefined, provenance: 'configured' },
    );
  });

  it('lets include globs claim files before any derived container', () => {
    const model = freeze(facts(), { containers: [{ name: 'Build tooling', type: 'not-bundled', include: ['acme/*.config.js'] }] });

    assert.equal(model.containerOf(CONFIG_JS.id), containerElementId('build-tooling'));
  });
});

describe('endpoints', () => {
  const registration = { route: 'acme/v1/items/(?P<id>\\d+)', methods: ['GET'], handlerId: GET_ITEMS.id, registeredAt: at('acme/inc/api.php', 4), callerId: ROUTES.id, public: false };

  it('links a script call to the route it reaches', () => {
    const model = freeze(facts({ endpoints: [registration], endpointCalls: [{ route: '/acme/v1/items/42', callerId: LOAD.id, location: at('acme/src/edit.js', 2) }] }));

    assert.deepEqual(outgoing(model, 'calls-api'), [`${LOAD.id} -> ${endpointElementId('acme/v1/items/(?P<id>\\d+)')}`]);
  });

  it('places the endpoint in the file that registers it and links its handler', () => {
    const model = freeze(facts({ endpoints: [registration] }));
    const endpoint = endpointElementId('acme/v1/items/(?P<id>\\d+)');

    assert.deepEqual([model.get(endpoint)?.parentId, outgoing(model, 'handles')], [API_FILE.id, [`${endpoint} -> ${GET_ITEMS.id}`]]);
  });

  it('marks a call to a route nothing registers as an unregistered endpoint', () => {
    const model = freeze(facts({ endpointCalls: [{ route: '/acme/v1/missing', callerId: LOAD.id, location: at('acme/src/edit.js', 2) }] }));

    assert.deepEqual(model.get(endpointElementId('?acme/v1/missing'))?.endpoint, { route: 'acme/v1/missing', methods: [], registered: false });
  });

  it('shows parts of a called path known only at run time as {…}', () => {
    const model = freeze(facts({ endpointCalls: [{ route: `/acme/v1/missing/${UNKNOWN_SEGMENT}`, callerId: LOAD.id, location: at('acme/src/edit.js', 2) }] }));

    assert.deepEqual(model.relationships.filter((rel) => rel.kind === 'calls-api').map((rel) => [rel.to, rel.detail]), [
      [endpointElementId('?acme/v1/missing/{…}'), '/acme/v1/missing/{…}'],
    ]);
  });

  it('rolls a script-to-server call up to the container level', () => {
    const model = freeze(facts({ endpoints: [registration], endpointCalls: [{ route: '/acme/v1/items/1', callerId: LOAD.id, location: at('acme/src/edit.js', 2) }] }));

    assert.ok(model.containerRollups.some((rollup) => rollup.from === containerElementId('acme-editor') && rollup.to === containerElementId('acme')));
  });
});

describe('outside systems that call in', () => {
  const items = { route: 'acme/v1/items', methods: ['GET'], registeredAt: at('acme/inc/api.php', 4), callerId: ROUTES.id, public: false };
  const hub = { route: 'acme/v1/hub/owners', methods: ['GET'], registeredAt: at('acme/inc/api.php', 8), callerId: ROUTES.id, public: false };

  it('links a configured system to every registered route its globs name', () => {
    const model = freeze(facts({ endpoints: [items, hub] }), { externalSystems: [{ name: 'Admin Hub', calls: ['acme/v1/hub/**'] }] });

    assert.deepEqual(outgoing(model, 'calls-api'), [`${externalSystemId('Admin Hub')} -> ${endpointElementId('acme/v1/hub/owners')}`]);
  });

  it('selects routes by the file that registers them', () => {
    const model = freeze(facts({ endpoints: [items, hub] }), { externalSystems: [{ name: 'Admin Hub', callsRoutesIn: ['acme/inc/**'] }] });

    assert.equal(outgoing(model, 'calls-api').length, 2);
  });

  it('shows the system as configured, with its description, outside the system box', () => {
    const model = freeze(facts({ endpoints: [hub] }), { externalSystems: [{ name: 'Admin Hub', description: 'Staff app', calls: ['acme/v1/hub/**'] }] });
    const system = model.get(externalSystemId('Admin Hub'));

    assert.deepEqual([system?.parentId, system?.provenance, system?.description], [undefined, 'configured', 'Staff app']);
  });

  it('rolls the calls up to the system at the context level', () => {
    const model = freeze(facts({ endpoints: [hub] }), { externalSystems: [{ name: 'Admin Hub', calls: ['acme/v1/hub/**'] }] });

    assert.ok(model.contextRollups.some((rollup) => rollup.from === externalSystemId('Admin Hub') && rollup.to === SYSTEM_ID));
  });

  it('marks a system both configured to call in and reached through its host as derived and configured', () => {
    const model = freeze(
      facts({ endpoints: [hub], services: [{ host: 'hub.example.com', callerId: GET_ITEMS.id, location: at('acme/inc/api.php', 12) }] }),
      { externalSystems: [{ name: 'Admin Hub', hosts: ['hub.example.com'], calls: ['acme/v1/hub/**'] }] },
    );

    assert.equal(model.get(externalSystemId('Admin Hub'))?.provenance, 'derived+configured');
  });

  it('adds no system when its globs match no registered route', () => {
    const model = freeze(facts({ endpoints: [items] }), { externalSystems: [{ name: 'Admin Hub', calls: ['acme/v1/hub/**'] }] });

    assert.equal(model.get(externalSystemId('Admin Hub')), undefined);
  });
});

describe('events', () => {
  const fired = { hook: 'acme_saved', how: 'action' as const, callerId: GET_ITEMS.id, location: at('acme/inc/api.php', 20) };

  it('links the code firing an event to each code listening for it, with the event name', () => {
    const model = freeze(facts({ firedEvents: [fired], heardEvents: [{ hook: 'acme_saved', listenerId: BOOT.id, location: at('acme/acme.php', 5) }] }));

    assert.deepEqual(model.relationships.filter((rel) => rel.kind === 'triggers').map((rel) => [rel.from, rel.to, rel.hookName, rel.detail]), [
      [GET_ITEMS.id, BOOT.id, 'acme_saved', 'action'],
    ]);
  });

  it('rolls the link up to the files of the two ends', () => {
    const model = freeze(facts({ firedEvents: [fired], heardEvents: [{ hook: 'acme_saved', listenerId: BOOT.id, location: at('acme/acme.php', 5) }] }));

    assert.ok(model.fileRollups.some((rollup) => rollup.from === API_FILE.id && rollup.to === PLUGIN.id));
  });

  it('ignores listeners of other events', () => {
    const model = freeze(facts({ firedEvents: [fired], heardEvents: [{ hook: 'acme_deleted', listenerId: BOOT.id, location: at('acme/acme.php', 5) }] }));

    assert.equal(outgoing(model, 'triggers').some((link) => link.endsWith(BOOT.id)), false);
  });

  it('makes an event nothing listens for its own element in the firing file', () => {
    const model = freeze(facts({ firedEvents: [fired] }));
    const event = model.get(eventElementId('acme_saved'));

    assert.deepEqual([event?.kind, event?.parentId, outgoing(model, 'triggers')], ['event', API_FILE.id, [`${GET_ITEMS.id} -> ${eventElementId('acme_saved')}`]]);
  });

  it('keeps one element for an unheard event fired in several places', () => {
    const again = { ...fired, callerId: BOOT.id, location: at('acme/acme.php', 9) };

    const model = freeze(facts({ firedEvents: [fired, again] }));

    assert.deepEqual([model.elements.filter((element) => element.kind === 'event').length, outgoing(model, 'triggers').length], [1, 2]);
  });

  it('draws no arrow from code to itself when it listens for its own event', () => {
    const model = freeze(facts({ firedEvents: [fired], heardEvents: [{ hook: 'acme_saved', listenerId: GET_ITEMS.id, location: at('acme/inc/api.php', 2) }] }));

    assert.deepEqual(outgoing(model, 'triggers'), []);
  });
});

describe('namespace modules', () => {
  const namespaced = (path: string, namespace: string) => ({ ...fileInput(path), namespace });

  it('groups PHP files by namespace below the namespace the container shares', () => {
    const builder = createModelBuilder();
    addAll(builder, [namespaced('acme/acme.php', 'Acme'), namespaced('acme/inc/admin/a.php', 'Acme\\Admin'), namespaced('acme/inc/rest/hub/b.php', 'Acme\\REST\\Hub')]);

    const model = builder.freeze({ depth: 2, groups: [], by: 'namespace' }, { architecture: facts() });

    assert.deepEqual(model.elements.filter((element) => element.kind === 'module').map((module) => module.name).sort(), ['(root)', 'Admin', 'REST\\Hub']);
  });

  it('treats namespaces that differ only in case as one module, as PHP does', () => {
    const builder = createModelBuilder();
    addAll(builder, [namespaced('acme/acme.php', 'Acme'), namespaced('acme/inc/admin/a.php', 'Acme\\Admin'), namespaced('acme/inc/admin/b.php', 'acme\\admin')]);

    const model = builder.freeze({ depth: 1, groups: [], by: 'namespace' }, { architecture: facts() });

    assert.deepEqual(model.elements.filter((element) => element.kind === 'module').map((module) => module.name).sort(), ['(root)', 'Admin']);
  });

  it('names a namespace module with the container key in its ID', () => {
    const builder = createModelBuilder();
    addAll(builder, [namespaced('acme/acme.php', 'Acme'), namespaced('acme/inc/admin/a.php', 'Acme\\Admin')]);

    const model = builder.freeze({ depth: 1, groups: [], by: 'namespace' }, { architecture: facts() });

    assert.ok(model.get(moduleElementId('acme', 'Admin')));
  });
});

describe('links between containers and around the system', () => {
  it('links localized script data to the container running that script', () => {
    const model = freeze(facts({
      scripts: [{ handle: 'acme-editor', sourcePath: 'acme/src/edit.js', containerKey: 'acme-editor', location: at('acme/acme.php', 9) }],
      dataHandoffs: [{ handle: 'acme-editor', objectName: 'acmeSettings', callerId: ROUTES.id, location: at('acme/inc/api.php', 7) }],
    }));

    assert.deepEqual(outgoing(model, 'passes-data'), [`${ROUTES.id} -> ${containerElementId('acme-editor')}`]);
  });

  it('links table reads to the database container with the table name', () => {
    const model = freeze(facts({ tableAccess: [{ table: 'acme_items', access: 'read', callerId: GET_ITEMS.id, location: at('acme/inc/api.php', 9) }] }));

    assert.deepEqual(model.relationships.filter((rel) => rel.kind === 'reads-data').map((rel) => [rel.to, rel.detail]), [[containerElementId('wordpress-database'), 'acme_items']]);
  });

  it('turns an actor into a person who uses a container', () => {
    const model = freeze(facts({ actors: [{ name: 'Administrator', containerKey: 'acme', reason: "checks 'manage_options'", location: at('acme/inc/api.php', 5) }] }));

    assert.deepEqual(outgoing(model, 'interacts-with'), [`${personElementId('Administrator')} -> ${containerElementId('acme')}`]);
  });

  it('lets the config rename a derived person', () => {
    const model = freeze(
      facts({ actors: [{ name: 'Site visitor', containerKey: 'acme-frontend', reason: 'front-end script', location: at('acme/src/view.js') }] }),
      { people: [{ name: 'Donor', replaces: ['Site visitor'] }] },
    );

    assert.deepEqual([model.get(personElementId('Donor'))?.provenance, model.get(personElementId('Site visitor'))], ['derived+configured', undefined]);
  });

  it('turns a called host into an external system outside the system box', () => {
    const model = freeze(facts({ services: [{ host: 'api.stripe.com', callerId: GET_ITEMS.id, location: at('acme/inc/api.php', 12) }] }));

    assert.deepEqual([model.get(externalSystemId('api.stripe.com'))?.parentId, outgoing(model, 'uses-service')], [undefined, [`${GET_ITEMS.id} -> ${externalSystemId('api.stripe.com')}`]]);
  });

  it('names a host after the configured external system that lists it', () => {
    const model = freeze(
      facts({ services: [{ host: 'api.stripe.com', callerId: GET_ITEMS.id, location: at('acme/inc/api.php', 12) }] }),
      { externalSystems: [{ name: 'Stripe', hosts: ['api.stripe.com'], description: 'Payments' }] },
    );

    assert.equal(model.get(externalSystemId('Stripe'))?.description, 'Payments');
  });

  it('rolls calls into an external system up to the context level', () => {
    const builderFacts = facts({ externalGroups: [{ language: 'php', prefix: '', as: { system: 'WordPress' } }] });
    const wpQuery = externalElementId('php', 'WP_Query');

    const builder = createModelBuilder();
    addAll(builder, [API_FILE, GET_ITEMS]);
    builder.addRelationship(relationshipInput(GET_ITEMS.id, builder.ensureExternal('php', 'WP_Query'), 'instantiates'));
    const model = builder.freeze(FOLDER_MODULES, { architecture: builderFacts });

    assert.deepEqual(
      [model.get(wpQuery)?.parentId, model.contextRollups.map(({ from, to }) => `${from} -> ${to}`)],
      [externalSystemId('WordPress'), [`${SYSTEM_ID} -> ${externalSystemId('WordPress')}`]],
    );
  });
});
