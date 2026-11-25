import type { ArchitectureFacts } from '../../model/index.ts';
import type { ConventionPack, ManifestFact } from '../types.ts';
import { actors } from './actors.ts';
import { databaseContainer, endpointCalls, remoteServices, restEndpoints, scriptHandoffs, tableAccess, usesDatabase } from './data.ts';
import { wordpressEvents } from './events.ts';
import { ALL_PATTERNS } from './patterns.ts';
import { browserContainers, browserKey, serverContainers, shippedScripts } from './scripts.ts';

/** WordPress plugins and themes: their PHP, the scripts they ship, REST routes, the database and the roles that use them */
export const wordpressPack: ConventionPack = {
  id: 'wordpress',
  callPatterns: ALL_PATTERNS,
  appliesTo: (manifests) => manifests.some(isWordPress),
  interpret: ({ manifests, calls, files }) => {
    const servers = serverContainers(manifests);
    const scripts = shippedScripts(manifests, calls, new Set(files.map((file) => file.path)), servers);
    const browsers = browserContainers(scripts);
    const endpoints = restEndpoints(calls);
    const database = usesDatabase(calls);
    const names = servers.map((server) => server.name);
    const facts: ArchitectureFacts = {
      containers: [...servers, ...browsers, ...(database ? [databaseContainer(database)] : [])],
      endpoints,
      endpointCalls: endpointCalls(calls, endpoints.map((endpoint) => endpoint.route)),
      scripts: scripts.flatMap((script) => (script.handle ? [{ handle: script.handle, sourcePath: script.sourcePath, containerKey: browserKey(script), location: script.evidence.location }] : [])),
      dataHandoffs: scriptHandoffs(calls),
      tableAccess: tableAccess(calls),
      actors: actors(calls, servers, browsers, endpoints),
      services: remoteServices(calls),
      ...wordpressEvents(calls),
      externalGroups: [
        { language: 'php', prefix: '', as: { system: 'WordPress' } },
        { language: 'ts', prefix: '@wordpress/', as: { system: 'WordPress' } },
      ],
    };
    return names.length === 1 ? { ...facts, systemName: names[0]! } : facts;
  },
};

function isWordPress(manifest: ManifestFact): boolean {
  return manifest.kind === 'wp-plugin' || manifest.kind === 'wp-theme' || manifest.kind === 'block'
    || (manifest.kind === 'npm-package' && manifest.dependencies.some((name) => name.startsWith('@wordpress/')));
}
