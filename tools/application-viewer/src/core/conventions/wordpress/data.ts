import type { ArchitectureFacts, ContainerFact } from '../../model/index.ts';
import { normalizeRoute, routeMatches, UNKNOWN_SEGMENT } from '../../model/route-matching.ts';
import { allText, exactString, withPlaceholders } from '../folded.ts';
import { hostOf } from '../services.ts';
import type { CallSiteFact, FoldedValue } from '../types.ts';
import { API_FETCH, DB_DELTA, DB_READS, DB_WRITES, FETCH, INLINE_SCRIPT, LOCALIZE, REMOTE_REQUESTS, REST_HANDLER_KEYS, REST_HANDLER_PATHS, REST_ROUTE } from './patterns.ts';

/** WP_REST_Server method constants */
const METHOD_CONSTANTS: Readonly<Record<string, string[]>> = {
  READABLE: ['GET'], CREATABLE: ['POST'], EDITABLE: ['POST', 'PUT', 'PATCH'], DELETABLE: ['DELETE'], ALLMETHODS: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
};

const READ_STATEMENTS = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'EXPLAIN']);
/** A table after FROM/JOIN/INTO/UPDATE/TABLE: `{$wpdb->prefix}items`, `$wpdb->posts`, or `wp_items` */
const TABLE_REFERENCE = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+`?(?:\{?\$wpdb->(?:base_)?prefix\}?(\w+)|\$wpdb->(\w+)|([A-Za-z]\w*))/gi;

export function restEndpoints(calls: readonly CallSiteFact[]): ArchitectureFacts['endpoints'] {
  return calls.filter((call) => call.pattern === REST_ROUTE).flatMap((call) => {
    const namespace = exactString(call.args['0']);
    const route = exactString(call.args['1']);
    if (namespace === undefined || route === undefined) return [];
    const handlers = REST_HANDLER_PATHS.filter((path) => REST_HANDLER_KEYS.some((key) => call.args[`${path}.${key}`] !== undefined));
    const handler = handlers.map((path) => call.args[`${path}.callback`]).find((value) => value?.kind === 'element');
    return [{
      route: normalizeRoute(`${normalizeRoute(namespace)}/${normalizeRoute(route)}`),
      methods: [...new Set((handlers.length > 0 ? handlers : ['2']).flatMap((path) => methodsOf(call.args[`${path}.methods`])))],
      ...(handler?.kind === 'element' && { handlerId: handler.id }),
      registeredAt: call.location, callerId: call.callerId,
      public: handlers.some((path) => exactString(call.args[`${path}.permission_callback`]) === '__return_true'),
    }];
  });
}

function methodsOf(value: FoldedValue | undefined): string[] {
  const constant = value?.kind === 'expression' ? /WP_REST_Server::(\w+)/.exec(value.text)?.[1] : undefined;
  if (constant) return METHOD_CONSTANTS[constant] ?? ['GET'];
  const written = exactString(value)?.toUpperCase().split(/[\s,|]+/).filter(Boolean);
  return written && written.length > 0 ? written : ['GET'];
}

/**
 * apiFetch paths are REST routes by definition; plain fetch() when it names /wp-json/ or ?rest_route=, or when it
 * starts with an unknown base (`settings.root + 'acme/v1/items'`). A path starting with an unknown part is kept
 * only if it reaches a registered route.
 */
export function endpointCalls(calls: readonly CallSiteFact[], registered: readonly string[]): ArchitectureFacts['endpointCalls'] {
  return calls.flatMap((call) => {
    const path = calledRoute(call);
    if (path === undefined) return [];
    const uncertain = path.replace(/^\/+/, '').startsWith(UNKNOWN_SEGMENT) || path.replaceAll(UNKNOWN_SEGMENT, '').replaceAll('/', '') === '';
    if (uncertain && !registered.some((candidate) => routeMatches(candidate, path))) return [];
    const method = exactString(call.args['0.method'] ?? call.args['1.method']);
    return [{ route: path, ...(method !== undefined && { method: method.toUpperCase() }), callerId: call.callerId, location: call.location }];
  });
}

function calledRoute(call: CallSiteFact): string | undefined {
  if (API_FETCH.includes(call.pattern)) {
    const path = pathText(call.args['0.path']);
    if (path !== undefined) return path;
    return restPart(pathText(call.args['0.url']));
  }
  if (!FETCH.includes(call.pattern)) return undefined;
  const url = pathText(call.args['0']);
  return restPart(url) ?? (url?.startsWith(UNKNOWN_SEGMENT) ? url.split(/[?#]/)[0] : undefined);
}

/** A path or URL with unknown parts as placeholders, looking through `addQueryArgs( path, query )` */
function pathText(value: FoldedValue | undefined): string | undefined {
  const unwrapped = value?.kind === 'call' && /(^|\.)addQueryArgs$/.test(value.callee) ? value.args[0] : value;
  return withPlaceholders(unwrapped, UNKNOWN_SEGMENT);
}

/** The route inside a full REST URL: after `/wp-json/`, or the `rest_route` query value */
function restPart(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const pretty = /\/wp-json(\/[^?#]*)/.exec(url)?.[1];
  if (pretty !== undefined) return pretty;
  const plain = /[?&]rest_route=([^&#]*)/.exec(url)?.[1];
  return plain === undefined ? undefined : decodeURIComponent(plain);
}

export function scriptHandoffs(calls: readonly CallSiteFact[]): ArchitectureFacts['dataHandoffs'] {
  return calls.flatMap((call) => {
    if (call.pattern !== LOCALIZE && call.pattern !== INLINE_SCRIPT) return [];
    const handle = exactString(call.args['0']);
    if (handle === undefined) return [];
    const objectName = call.pattern === LOCALIZE ? exactString(call.args['1']) ?? '(localized data)' : '(inline script)';
    return [{ handle, objectName, callerId: call.callerId, location: call.location }];
  });
}

/** $wpdb reads and writes, and dbDelta table creation; each table named in a query is one access */
export function tableAccess(calls: readonly CallSiteFact[]): ArchitectureFacts['tableAccess'] {
  return calls.flatMap((call) => {
    if (DB_WRITES.includes(call.pattern)) return [{ table: tableName(call.args['0']), access: 'write' as const, callerId: call.callerId, location: call.location }];
    if (!DB_READS.includes(call.pattern) && call.pattern !== DB_DELTA) return [];
    const sql = allText(call.args['0']);
    const access = call.pattern !== DB_DELTA && READ_STATEMENTS.has(/^\s*\(?\s*(\w+)/.exec(sql)?.[1]?.toUpperCase() ?? '') ? 'read' as const : 'write' as const;
    const tables = [...new Set([...sql.matchAll(TABLE_REFERENCE)].map((match) => unprefixed((match[1] ?? match[2] ?? match[3])!)))];
    return (tables.length > 0 ? tables : ['']).map((table) => ({ table, access, callerId: call.callerId, location: call.location }));
  });
}

/** `$wpdb->prefix . 'items'` → items; `$wpdb->posts` → posts; 'wp_items' → items */
function tableName(value: FoldedValue | undefined): string {
  if (value?.kind === 'expression') return /^\$wpdb->(\w+)$/.exec(value.text)?.[1] ?? '';
  const parts = value?.kind === 'concat' ? value.parts : value ? [value] : [];
  const last = parts.at(-1);
  return last?.kind === 'string' ? unprefixed(last.value) : '';
}

function unprefixed(table: string): string {
  return table.toLowerCase().replace(/^wp_/, '');
}

export function usesDatabase(calls: readonly CallSiteFact[]): CallSiteFact | undefined {
  return calls.find((call) => DB_READS.includes(call.pattern) || DB_WRITES.includes(call.pattern) || call.pattern === DB_DELTA);
}

export const DATABASE_CONTAINER_KEY = 'wordpress-database';

export function databaseContainer(first: CallSiteFact): ContainerFact {
  return {
    key: DATABASE_CONTAINER_KEY, name: 'WordPress database', type: 'database', technology: 'MySQL', entryFiles: [],
    evidence: [{ location: first.location, note: `$wpdb->${first.pattern.callee.name}()` }],
  };
}

export function remoteServices(calls: readonly CallSiteFact[]): ArchitectureFacts['services'] {
  return calls.flatMap((call) => {
    const host = REMOTE_REQUESTS.includes(call.pattern) ? hostOf(call.args['0']) : undefined;
    return host ? [{ host, callerId: call.callerId, location: call.location }] : [];
  });
}
