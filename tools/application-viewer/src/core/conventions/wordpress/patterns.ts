import type { EventHow } from '../../model/index.ts';
import type { CallPattern } from '../types.ts';

const php = (name: string, args: string[], receiver?: string): CallPattern => ({ language: 'php', callee: { name, ...(receiver && { receiver }) }, args });

/** Where a route's handlers sit in its third argument: flat (`[ 'methods' => … ]`) or as a list (`[ [ … ], [ … ] ]`) */
export const REST_HANDLER_PATHS = ['2', '2.0', '2.1', '2.2'];
export const REST_HANDLER_KEYS = ['methods', 'callback', 'permission_callback'];
export const REST_ROUTE = php('register_rest_route', ['0', '1', ...REST_HANDLER_PATHS.flatMap((path) => REST_HANDLER_KEYS.map((key) => `${path}.${key}`))]);
export const SCRIPT_CALLS = ['wp_enqueue_script', 'wp_register_script', 'wp_enqueue_script_module', 'wp_register_script_module'].map((name) => php(name, ['0', '1']));
export const LOCALIZE = php('wp_localize_script', ['0', '1']);
export const INLINE_SCRIPT = php('wp_add_inline_script', ['0']);
export const ADD_ACTION = php('add_action', ['0', '1']);
export const DB_READS = ['get_results', 'get_row', 'get_var', 'get_col', 'query'].map((name) => php(name, ['0'], '$wpdb'));
export const DB_WRITES = ['insert', 'update', 'delete', 'replace'].map((name) => php(name, ['0'], '$wpdb'));
export const DB_DELTA = php('dbDelta', ['0']);
export const CAPABILITY_CHECKS = [php('current_user_can', ['0']), php('user_can', ['1'])];
/** Admin menu pages, with the position of their capability argument */
export const ADMIN_PAGES: readonly { pattern: CallPattern; capability: string }[] = [
  ['add_menu_page', '2'], ['add_submenu_page', '3'], ['add_options_page', '2'], ['add_management_page', '2'],
  ['add_theme_page', '2'], ['add_users_page', '2'], ['add_dashboard_page', '2'],
].map(([name, capability]) => ({ pattern: php(name!, ['0', capability!]), capability: capability! }));
export const REMOTE_REQUESTS = ['wp_remote_get', 'wp_remote_post', 'wp_remote_head', 'wp_remote_request', 'wp_safe_remote_get', 'wp_safe_remote_post', 'wp_safe_remote_head', 'wp_safe_remote_request']
  .map((name) => php(name, ['0']));

const API_FETCH_ARGS = ['0.path', '0.url', '0.method'];
export const API_FETCH: readonly CallPattern[] = [
  { language: 'ts', callee: { name: 'default', module: '@wordpress/api-fetch' }, args: API_FETCH_ARGS },
  { language: 'ts', callee: { name: 'wp.apiFetch' }, args: API_FETCH_ARGS },
];
/** Plain fetch() calls are REST calls when they name a /wp-json/ path */
export const FETCH: readonly CallPattern[] = [
  { language: 'ts', callee: { name: 'fetch' }, args: ['0', '1.method'] },
  { language: 'ts', callee: { name: 'window.fetch' }, args: ['0', '1.method'] },
];

/** Calls that fire an event, and which argument names it */
export const EVENT_FIRES: readonly { pattern: CallPattern; how: EventHow; hookArg: string }[] = ([
  ['do_action', 'action', '0'], ['do_action_ref_array', 'action', '0'], ['apply_filters', 'filter', '0'], ['apply_filters_ref_array', 'filter', '0'],
  ['wp_schedule_event', 'scheduled', '2'], ['wp_schedule_single_event', 'scheduled', '1'],
] as const).map(([name, how, hookArg]) => ({ pattern: php(name, [hookArg]), how, hookArg }));
export const ADD_FILTER = php('add_filter', ['0', '1']);
/** Calls that listen for an event: hook name, then callback */
export const EVENT_LISTENS: readonly CallPattern[] = [ADD_ACTION, ADD_FILTER];

export const ALL_PATTERNS: readonly CallPattern[] = [
  REST_ROUTE, ...SCRIPT_CALLS, LOCALIZE, INLINE_SCRIPT, ADD_ACTION, ...DB_READS, ...DB_WRITES, DB_DELTA,
  ...CAPABILITY_CHECKS, ...ADMIN_PAGES.map((page) => page.pattern), ...REMOTE_REQUESTS, ...API_FETCH, ...FETCH,
  ...EVENT_FIRES.map((fires) => fires.pattern), ADD_FILTER,
];
