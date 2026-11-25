import { matchesGlob } from 'node:path/posix';
import { routeGlobMatches } from '../core/model/index.ts';
import type { ArchitectureFacts, CodeModel, Element, ParseDiagnostic, SystemConfig } from '../core/model/index.ts';
import { CONFIG_FILE_NAME } from './config.ts';

/** Containers that exist without any convention pack, by name and key */
const BUILT_IN_CONTAINERS = ['PHP code', 'php', 'JS/TS code', 'ts', 'Shared code', 'shared-php', 'shared-ts', 'Not bundled', 'not-bundled-ts'];

/**
 * A `replaces` or `uses` name that matches nothing would silently do nothing (often a typo, or code that changed);
 * each one becomes a warning naming what it could have matched.
 */
export function unknownSystemNames(system: SystemConfig, facts: ArchitectureFacts, model: CodeModel): ParseDiagnostic[] {
  const containers = new Set([
    ...BUILT_IN_CONTAINERS, ...facts.containers.flatMap((container) => [container.name, container.key]),
    ...model.elements.filter((element) => element.kind === 'container').map((element) => element.name),
  ]);
  const people = new Set(facts.actors.map((actor) => actor.name));
  const externalSystems = new Set([
    ...facts.externalGroups.flatMap((group) => ('system' in group.as ? [group.as.system] : [])),
    ...facts.services.flatMap((service) => [service.host, ...service.name === undefined ? [] : [service.name]]),
  ]);
  return [
    ...unmatched(system.containers, 'containers', 'replaces', containers, 'container'),
    ...unmatched(system.people, 'people', 'replaces', people, 'person'),
    ...unmatched(system.people, 'people', 'uses', containers, 'container'),
    ...unmatched(system.externalSystems, 'externalSystems', 'replaces', externalSystems, 'external system'),
    ...unmatchedRouteGlobs(system, model),
  ];
}

/** A `calls` or `callsRoutesIn` glob that selects no registered route would leave its routes reported as unused */
function unmatchedRouteGlobs(system: SystemConfig, model: CodeModel): ParseDiagnostic[] {
  const routes = model.elements.filter((element): element is Element & { endpoint: NonNullable<Element['endpoint']> } => element.endpoint?.registered === true);
  const selects = {
    calls: (glob: string) => routes.some((endpoint) => routeGlobMatches(glob, endpoint.endpoint.route)),
    callsRoutesIn: (glob: string) => routes.some((endpoint) => endpoint.evidence?.some((evidence) => matchesGlob(evidence.location.path, glob))),
  };
  return (system.externalSystems ?? []).flatMap((entry) => (['calls', 'callsRoutesIn'] as const).flatMap((field) => (entry[field] ?? [])
    .filter((glob) => !selects[field](glob))
    .map((glob) => ({ path: CONFIG_FILE_NAME, message: `system.externalSystems "${entry.name}" ${field} "${glob}", but no registered route matches it; it has no effect` }))));
}

function unmatched<Entry extends { name: string }>(
  entries: readonly Entry[] | undefined, section: string, field: keyof Entry & string, known: ReadonlySet<string>, what: string,
): ParseDiagnostic[] {
  return (entries ?? []).flatMap((entry) => ((entry[field] ?? []) as string[])
    .filter((name) => !known.has(name))
    .map((name) => ({ path: CONFIG_FILE_NAME, message: `system.${section} "${entry.name}" ${field} "${name}", but no ${what} has that name; it has no effect` })));
}
