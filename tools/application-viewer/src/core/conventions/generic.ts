import type { ArchitectureFacts, ExternalGroup } from '../model/index.ts';
import { hostOf, SERVICE_SDKS } from './services.ts';
import type { CallPattern, ConventionPack } from './types.ts';

const HTTP_CALLS: readonly CallPattern[] = [
  { language: 'ts', callee: { name: 'fetch' }, args: ['0'] },
  { language: 'ts', callee: { name: 'window.fetch' }, args: ['0'] },
  { language: 'ts', callee: { name: 'default', module: 'axios' }, args: ['0'] },
  { language: 'php', callee: { name: 'curl_init' }, args: ['0'] },
  { language: 'php', callee: { name: 'file_get_contents' }, args: ['0'] },
];

/** Framework-neutral signals: calls to outside hosts, service SDKs, and Composer packages by the namespaces they load */
export const genericPack: ConventionPack = {
  id: 'generic',
  callPatterns: HTTP_CALLS,
  appliesTo: () => true,
  interpret: ({ manifests, calls }) => {
    const services = calls.flatMap((call) => {
      const host = hostOf(call.args['0']);
      return host ? [{ host, callerId: call.callerId, location: call.location }] : [];
    });
    const externalGroups: ExternalGroup[] = manifests.flatMap((manifest): ExternalGroup[] => {
      if (manifest.kind === 'npm-package') {
        return manifest.dependencies.filter((name) => SERVICE_SDKS[name]).map((name) => ({ language: 'ts', prefix: name, as: { system: SERVICE_SDKS[name]! } }));
      }
      if (manifest.kind !== 'composer-package') return [];
      return manifest.locked.flatMap((pkg) => pkg.namespaces.map((namespace): ExternalGroup => ({
        language: 'php', prefix: namespace, as: SERVICE_SDKS[pkg.name] ? { system: SERVICE_SDKS[pkg.name]! } : { library: pkg.name },
      })));
    });
    return { ...EMPTY_FACTS, services, externalGroups };
  },
};

export const EMPTY_FACTS: Readonly<ArchitectureFacts> = Object.freeze({
  containers: [], endpoints: [], endpointCalls: [], scripts: [], dataHandoffs: [], tableAccess: [], actors: [], services: [], externalGroups: [], firedEvents: [], heardEvents: [],
});
