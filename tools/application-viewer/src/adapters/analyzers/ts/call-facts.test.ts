import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { CallPattern } from '../../../core/conventions/index.ts';
import { analyzeWith, sourceFiles } from '../test-support/analyze.ts';
import type { LanguageAnalyzer } from '../types.ts';
import { createTsAnalyzer } from './ts-analyzer.ts';

let analyzer: LanguageAnalyzer;
before(async () => { analyzer = await createTsAnalyzer(); });

const API_FETCH: CallPattern = { language: 'ts', callee: { name: 'default', module: '@wordpress/api-fetch' }, args: ['0.path', '0.method'] };
const FETCH: CallPattern = { language: 'ts', callee: { name: 'fetch' }, args: ['0'] };
const WP_API_FETCH: CallPattern = { language: 'ts', callee: { name: 'wp.apiFetch' }, args: ['0.path'] };

async function callsIn(code: string, patterns: CallPattern[]) {
  return (await analyzeWith(analyzer, sourceFiles('ts', { 'src/edit.js': code }), patterns)).calls;
}

describe('TS call-site facts', () => {
  it('matches a call through a binding imported from the named package', async () => {
    const [call] = await callsIn(`import apiFetch from '@wordpress/api-fetch';\napiFetch({ path: '/acme/v1/items', method: 'POST' });`, [API_FETCH]);

    assert.deepEqual(call?.args, { '0.path': { kind: 'string', value: '/acme/v1/items' }, '0.method': { kind: 'string', value: 'POST' } });
  });

  it('matches an awaited call with type arguments, which the parser reads as calling `await apiFetch`', async () => {
    const [call] = await callsIn(`import apiFetch from '@wordpress/api-fetch';\nasync function load() { return await apiFetch<Item[]>({ path: '/acme/v1/items' }); }`, [API_FETCH]);

    assert.deepEqual(call?.args['0.path'], { kind: 'string', value: '/acme/v1/items' });
  });

  it('does not match the same name imported from elsewhere', async () => {
    assert.deepEqual(await callsIn(`import apiFetch from './my-fetch';\napiFetch({ path: '/x' });`, [API_FETCH]), []);
  });

  it('matches an unbound global by name', async () => {
    const [call] = await callsIn(`fetch('/wp-json/acme/v1/items');`, [FETCH]);

    assert.deepEqual(call?.args['0'], { kind: 'string', value: '/wp-json/acme/v1/items' });
  });

  it('does not match a global name shadowed by a local', async () => {
    assert.deepEqual(await callsIn(`function load(fetch) { fetch('/x'); }`, [FETCH]), []);
  });

  it('matches a member path on a global', async () => {
    assert.equal((await callsIn(`wp.apiFetch({ path: '/a/v1/b' });`, [WP_API_FETCH])).length, 1);
  });

  it('folds templates with same-file constants and keeps unknown parts', async () => {
    const [call] = await callsIn(`import apiFetch from '@wordpress/api-fetch';\nconst NS = 'acme/v1';\nconst load = (id) => apiFetch({ path: \`/\${NS}/items/\${id}\` });`, [API_FETCH]);

    assert.deepEqual(call?.args['0.path'], { kind: 'concat', parts: [{ kind: 'string', value: '/acme/v1/items/' }, { kind: 'expression', text: 'id' }] });
  });

  it('follows shorthand properties to same-file constants', async () => {
    const [call] = await callsIn(`const path = '/a/v1/b';\nwp.apiFetch({ path });`, [WP_API_FETCH]);

    assert.deepEqual(call?.args['0.path'], { kind: 'string', value: '/a/v1/b' });
  });
});

describe('TS call-site facts bound one step away', () => {
  async function pathsIn(files: Record<string, string>) {
    const { calls } = await analyzeWith(analyzer, sourceFiles('ts', files), [API_FETCH]);
    return calls.map((call) => call.args['0.path']);
  }

  const NAMESPACE = `export const REST_NAMESPACE: string = window.settings?.restNamespace ?? 'acme/v1';`;

  it("fills a wrapper's path parameter from each caller, through a local const and addQueryArgs", async () => {
    const paths = await pathsIn({
      'src/use-list.ts': `import apiFetch from '@wordpress/api-fetch';
import { addQueryArgs } from '@wordpress/url';
export function useList( path: string, person: string ) {
  const url = addQueryArgs( path, { person } );
  return useRead( () => apiFetch( { path: url } ) );
}`,
      'src/index.ts': `import { useList } from './use-list';
import { REST_NAMESPACE } from './rest-namespace';
const WAITING_PATH = \`/\${ REST_NAMESPACE }/internal/my-work\`;
export function Page() { useList( WAITING_PATH, 'me' ); }`,
      'src/rest-namespace.ts': NAMESPACE,
    });

    assert.deepEqual(paths, [{
      kind: 'call', callee: 'addQueryArgs',
      args: [{ kind: 'concat', parts: [{ kind: 'string', value: '/' }, { kind: 'expression', text: 'REST_NAMESPACE' }, { kind: 'string', value: '/internal/my-work' }] }, { kind: 'expression', text: '{ person }' }],
    }]);
  });

  it("inlines a helper's returned path", async () => {
    const paths = await pathsIn({
      'src/bypass.ts': `import apiFetch from '@wordpress/api-fetch';
export function bypassPath( postId: number ): string { return \`/acme/v1/internal/acknowledge-bypass/\${ postId }\`; }
export function arm( postId: number ) { return apiFetch( { path: bypassPath( postId ), method: 'POST' } ); }`,
    });

    assert.deepEqual(paths, [{ kind: 'concat', parts: [{ kind: 'string', value: '/acme/v1/internal/acknowledge-bypass/' }, { kind: 'expression', text: 'postId' }] }]);
  });

  it('gives one call per action a typed descriptor list defines', async () => {
    const paths = await pathsIn({
      'src/actions.ts': `export interface ImmediateAction { id: string; path: ( item: Row ) => string; }
export function immediateActions(): ImmediateAction[] {
  return [
    { id: 'renew', path: ( item ) => \`/acme/v1/internal/renew/\${ item.id }\` },
    { id: 'publish', path: ( item ) => \`/acme/v1/internal/publish/\${ item.id }\` },
  ];
}`,
      'src/detail.ts': `import apiFetch from '@wordpress/api-fetch';
import type { ImmediateAction } from './actions';
export async function write( action: ImmediateAction, page: Row ) { await apiFetch( { path: action.path( page ), method: 'POST' } ); }`,
    });

    assert.deepEqual(paths.map((path) => (path?.kind === 'concat' ? path.parts[0] : path)), [
      { kind: 'string', value: '/acme/v1/internal/renew/' },
      { kind: 'string', value: '/acme/v1/internal/publish/' },
    ]);
  });

  it('keeps a parameter as written when the function reassigns it', async () => {
    const paths = await pathsIn({
      'src/post.ts': `import apiFetch from '@wordpress/api-fetch';
function post( path: string ) { path = path + '?x'; return apiFetch( { path } ); }
export function save() { post( '/acme/v1/items' ); }`,
    });

    assert.deepEqual(paths, [{ kind: 'expression', text: 'path' }]);
  });

  it("uses an inner function's parameter, not an outer const of the same name", async () => {
    const paths = await pathsIn({
      'src/load.ts': `import apiFetch from '@wordpress/api-fetch';
export function load() {
  const path = '/acme/v1/outer';
  return [ '/acme/v1/inner' ].map( ( path ) => apiFetch( { path } ) );
}`,
    });

    assert.deepEqual(paths, [{ kind: 'expression', text: 'path' }]);
  });

  it("inlines what an in-repo class method returns when called on a typed parameter", async () => {
    const paths = await pathsIn({
      'src/routes.ts': `import apiFetch from '@wordpress/api-fetch';
export class Routes { base(): string { return '/acme/v1/items'; } }
export function load( routes: Routes ) { return apiFetch( { path: routes.base() } ); }`,
    });

    assert.deepEqual(paths, [{ kind: 'string', value: '/acme/v1/items' }]);
  });
});
