import { compareStrings } from '../model/index.ts';
import type { ArchitectureFacts, SourceLocation } from '../model/index.ts';
import { genericPack } from './generic.ts';
import type { ConventionPack, ManifestFact, PackInput } from './types.ts';
import { wordpressPack } from './wordpress/pack.ts';

/** Fixed order, so the first fact for a key always comes from the same pack */
const ALL_PACKS: readonly ConventionPack[] = [wordpressPack, genericPack];

export function selectPacks(manifests: readonly ManifestFact[]): ConventionPack[] {
  return ALL_PACKS.filter((pack) => pack.appliesTo(manifests));
}

/** Each pack sees only the calls its own patterns matched; the merged lists are sorted so output never depends on pack internals */
export function interpretAll(packs: readonly ConventionPack[], input: PackInput): ArchitectureFacts {
  const results = packs.map((pack) => pack.interpret({ ...input, calls: input.calls.filter((call) => pack.callPatterns.includes(call.pattern)) }));
  const all = <K extends keyof ArchitectureFacts>(key: K) => results.flatMap((result) => result[key] as unknown[]);
  const systemName = results.find((result) => result.systemName !== undefined)?.systemName;
  return {
    ...(systemName !== undefined && { systemName }),
    containers: all('containers') as ArchitectureFacts['containers'],
    endpoints: sortByLocation(all('endpoints') as ArchitectureFacts['endpoints'], (item) => item.registeredAt, (item) => item.route),
    endpointCalls: sortByLocation(all('endpointCalls') as ArchitectureFacts['endpointCalls'], (item) => item.location, (item) => item.route),
    scripts: sortByLocation(all('scripts') as ArchitectureFacts['scripts'], (item) => item.location, (item) => item.handle),
    dataHandoffs: sortByLocation(all('dataHandoffs') as ArchitectureFacts['dataHandoffs'], (item) => item.location, (item) => item.handle),
    tableAccess: sortByLocation(all('tableAccess') as ArchitectureFacts['tableAccess'], (item) => item.location, (item) => item.table),
    actors: sortByLocation(all('actors') as ArchitectureFacts['actors'], (item) => item.location, (item) => item.name),
    services: sortByLocation(all('services') as ArchitectureFacts['services'], (item) => item.location, (item) => item.host),
    externalGroups: all('externalGroups') as ArchitectureFacts['externalGroups'],
    firedEvents: sortByLocation(all('firedEvents') as ArchitectureFacts['firedEvents'], (item) => item.location, (item) => item.hook),
    heardEvents: sortByLocation(all('heardEvents') as ArchitectureFacts['heardEvents'], (item) => item.location, (item) => item.hook),
  };
}

function sortByLocation<T>(items: T[], locationOf: (item: T) => SourceLocation, keyOf: (item: T) => string): T[] {
  return items.sort((a, b) => {
    const x = locationOf(a);
    const y = locationOf(b);
    return compareStrings(x.path, y.path) || x.startLine - y.startLine || compareStrings(keyOf(a), keyOf(b));
  });
}
