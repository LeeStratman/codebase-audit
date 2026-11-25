import { matchesGlob } from 'node:path/posix';
import type { ContainerPlan } from './container-assignment.ts';
import { compareStrings, containerElementId, endpointElementId, eventElementId, externalSystemId, personElementId } from './ids.ts';
import { bestRoute, normalizeCalledPath, normalizeRoute, routeGlobMatches, UNKNOWN_SEGMENT } from './route-matching.ts';
import type {
  ArchitectureFacts, ElementId, ElementInput, Evidence, RelationshipInput, SourceLocation, SystemConfig,
} from './types.ts';

/** Where relationships declared in the config file point to */
export const CONFIG_LOCATION: SourceLocation = Object.freeze({ path: 'application-viewer.config.json', startLine: 1, endLine: 1 });

export interface LinkInput {
  facts: ArchitectureFacts;
  system: SystemConfig | undefined;
  plan: ContainerPlan;
  /** the file an element is declared in */
  fileOf(id: ElementId): ElementId | undefined;
  /** configured name for a derived external system name (a host or a pack's system name) */
  externalSystemName(derived: string): string;
}

export interface Links { elements: ElementInput[]; relationships: RelationshipInput[]; }

/** Endpoints, events, data handoffs, table access, people and services: the arrows between containers and around the system */
export function architectureLinks(input: LinkInput): Links {
  const links: Links = { elements: [], relationships: [] };
  endpointLinks(input, links);
  inboundLinks(input, links);
  eventLinks(input, links);
  handoffLinks(input, links);
  tableLinks(input, links);
  personLinks(input, links);
  serviceLinks(input, links);
  return links;
}

function endpointLinks({ facts, fileOf }: LinkInput, links: Links): void {
  const registered = new Map<string, ElementInput>();
  for (const endpoint of facts.endpoints) {
    const route = normalizeRoute(endpoint.route);
    const id = endpointElementId(route);
    const evidence: Evidence = { location: endpoint.registeredAt, note: `registers /${route}` };
    const existing = registered.get(route);
    if (existing) {
      existing.endpoint!.methods = [...new Set([...existing.endpoint!.methods, ...endpoint.methods])].sort(compareStrings);
      existing.evidence!.push(evidence);
    } else {
      const parentId = fileOf(endpoint.callerId);
      if (!parentId) continue;
      registered.set(route, endpointElement(id, route, parentId, endpoint.registeredAt, { route, methods: [...endpoint.methods].sort(compareStrings), registered: true }, evidence));
    }
    if (endpoint.handlerId) links.relationships.push({ kind: 'handles', from: id, to: endpoint.handlerId, location: endpoint.registeredAt });
  }
  const routes = [...registered.keys()].sort(compareStrings);
  const unregistered = new Map<string, ElementInput>();
  for (const call of facts.endpointCalls) {
    const match = bestRoute(routes, call.route);
    let to: ElementId | undefined = match === undefined ? undefined : endpointElementId(match);
    if (to === undefined) {
      const route = readable(normalizeCalledPath(call.route));
      const parentId = fileOf(call.callerId);
      if (!parentId) continue;
      const evidence: Evidence = { location: call.location, note: `calls /${route}` };
      const existing = unregistered.get(route);
      if (existing) existing.evidence!.push(evidence);
      const element = existing ?? endpointElement(endpointElementId(`?${route}`), route, parentId, call.location, { route, methods: [], registered: false }, evidence);
      unregistered.set(route, element);
      to = element.id;
    }
    links.relationships.push({ kind: 'calls-api', from: call.callerId, to, location: call.location, detail: readable(call.route) });
  }
  links.elements.push(...registered.values(), ...unregistered.values());
}

/** A called path with each part known only at run time shown as {…} */
function readable(path: string): string {
  return path.replaceAll(UNKNOWN_SEGMENT, '{…}');
}

function endpointElement(id: ElementId, route: string, parentId: ElementId, location: SourceLocation, endpoint: NonNullable<ElementInput['endpoint']>, evidence: Evidence): ElementInput {
  const name = `/${route}`;
  return { id, kind: 'endpoint', name, qualifiedName: name, parentId, location, endpoint, provenance: 'derived', evidence: [evidence], metrics: { lines: 0 } };
}

/** Configured outside systems calling the repo's registered routes, chosen by route glob or by the file registering the route */
function inboundLinks({ system }: LinkInput, links: Links): void {
  const registered = links.elements.filter((element) => element.kind === 'endpoint' && element.endpoint?.registered);
  for (const config of system?.externalSystems ?? []) {
    const called = registered.filter((endpoint) =>
      (config.calls ?? []).some((glob) => routeGlobMatches(glob, endpoint.endpoint!.route))
      || (config.callsRoutesIn ?? []).some((glob) => endpoint.evidence!.some((evidence) => matchesGlob(evidence.location.path, glob))));
    if (called.length === 0) continue;
    const id = externalSystemId(config.name);
    links.elements.push({ id, kind: 'external-system', name: config.name, qualifiedName: config.name, technology: 'HTTPS', provenance: 'configured', evidence: [], metrics: { lines: 0 } });
    for (const endpoint of called) links.relationships.push({ kind: 'calls-api', from: id, to: endpoint.id, location: CONFIG_LOCATION, detail: endpoint.name });
  }
}

/**
 * Code firing an event → every listener of the same hook. An event nothing in the repo listens for becomes its own
 * element in the file of its first firing, so it still shows (dashed) as something offered to other plugins.
 */
function eventLinks({ facts, fileOf }: LinkInput, links: Links): void {
  const listeners = new Map<string, Set<ElementId>>();
  for (const heard of facts.heardEvents) listeners.set(heard.hook, (listeners.get(heard.hook) ?? new Set()).add(heard.listenerId));
  const unheard = new Map<string, ElementInput>();
  for (const fired of facts.firedEvents) {
    const event = { kind: 'triggers', from: fired.callerId, location: fired.location, hookName: fired.hook, detail: fired.how } as const;
    const heardBy = listeners.get(fired.hook);
    if (heardBy) {
      for (const listenerId of heardBy) if (listenerId !== fired.callerId) links.relationships.push({ ...event, to: listenerId });
      continue;
    }
    const parentId = fileOf(fired.callerId);
    if (!parentId) continue;
    const evidence: Evidence = { location: fired.location, note: `fires "${fired.hook}"` };
    const existing = unheard.get(fired.hook);
    if (existing) existing.evidence!.push(evidence);
    else unheard.set(fired.hook, { id: eventElementId(fired.hook), kind: 'event', name: fired.hook, qualifiedName: fired.hook, parentId, location: fired.location, provenance: 'derived', evidence: [evidence], metrics: { lines: 0 } });
    links.relationships.push({ ...event, to: eventElementId(fired.hook) });
  }
  links.elements.push(...unheard.values());
}

/** Localized and inline script data: server code handing data to the container that runs the script */
function handoffLinks({ facts, plan }: LinkInput, links: Links): void {
  const containerOfHandle = new Map(facts.scripts.filter((script) => script.containerKey !== undefined).map((script) => [script.handle, script.containerKey!]));
  for (const handoff of facts.dataHandoffs) {
    const key = containerOfHandle.get(handoff.handle);
    if (key === undefined) continue;
    links.relationships.push({ kind: 'passes-data', from: handoff.callerId, to: containerElementId(plan.redirect(key)), location: handoff.location, detail: handoff.objectName });
  }
}

function tableLinks({ facts, plan }: LinkInput, links: Links): void {
  const database = plan.containers.find((container) => container.type === 'database');
  if (!database) return;
  for (const access of facts.tableAccess) {
    links.relationships.push({
      kind: access.access === 'read' ? 'reads-data' : 'writes-data', from: access.callerId, to: containerElementId(database.key),
      location: access.location, ...(access.table !== '' && { detail: access.table }),
    });
  }
}

/** Derived people, renamed or merged by config, plus configured people and the containers they use */
function personLinks({ facts, system, plan }: LinkInput, links: Links): void {
  const configured = system?.people ?? [];
  const nameFor = (derived: string) => configured.find((person) => person.name === derived || person.replaces?.includes(derived))?.name ?? derived;
  const people = new Map<string, ElementInput>();
  const person = (name: string): ElementInput => {
    let element = people.get(name);
    if (!element) {
      const config = configured.find((candidate) => candidate.name === name);
      element = {
        id: personElementId(name), kind: 'person', name, qualifiedName: name, technology: '', provenance: config ? 'configured' : 'derived',
        evidence: [], metrics: { lines: 0 }, ...(config?.description !== undefined && { description: config.description }),
      };
      people.set(name, element);
    }
    return element;
  };
  for (const actor of facts.actors) {
    if (actor.containerKey === undefined) continue;
    const element = person(nameFor(actor.name));
    if (element.provenance === 'configured') element.provenance = 'derived+configured';
    element.evidence!.push({ location: actor.location, note: actor.reason });
    links.relationships.push({ kind: 'interacts-with', from: element.id, to: containerElementId(plan.redirect(actor.containerKey)), location: actor.location, detail: actor.reason });
  }
  for (const config of configured) {
    for (const used of config.uses ?? []) {
      const container = plan.containers.find((candidate) => candidate.name === used || candidate.key === used);
      if (container) links.relationships.push({ kind: 'interacts-with', from: person(config.name).id, to: containerElementId(container.key), location: CONFIG_LOCATION });
    }
  }
  links.elements.push(...[...people.values()].filter((element) => element.provenance !== 'configured' || links.relationships.some((rel) => rel.from === element.id)));
}

/** Calls to outside hosts: each host is an external system unless the config names it */
function serviceLinks({ facts, externalSystemName }: LinkInput, links: Links): void {
  const systems = new Map<ElementId, ElementInput>();
  for (const service of facts.services) {
    const name = externalSystemName(service.name ?? service.host);
    const id = externalSystemId(name);
    let element = systems.get(id);
    if (!element) systems.set(id, element = { id, kind: 'external-system', name, qualifiedName: name, technology: 'HTTPS', provenance: 'derived', evidence: [], metrics: { lines: 0 } });
    element.evidence!.push({ location: service.location, note: `calls ${service.host}` });
    links.relationships.push({ kind: 'uses-service', from: service.callerId, to: id, location: service.location, detail: service.host });
  }
  links.elements.push(...systems.values());
}
