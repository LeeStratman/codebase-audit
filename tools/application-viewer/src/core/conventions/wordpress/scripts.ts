import { posix } from 'node:path';
import { slug } from '../../model/index.ts';
import type { ContainerFact, ContainerType, ElementId, Evidence } from '../../model/index.ts';
import { exactString, knownSuffix } from '../folded.ts';
import type { CallSiteFact, FoldedValue, ManifestFact } from '../types.ts';
import { ADD_ACTION, SCRIPT_CALLS } from './patterns.ts';

type BrowserType = Extract<ContainerType, 'browser-editor' | 'browser-frontend' | 'browser-admin'>;

/** A script the plugin or theme ships: its source file and where it runs */
export interface ShippedScript { handle?: string; sourcePath: string; type: BrowserType; serverKey: string | undefined; evidence: Evidence; }

const BROWSER_CONTAINERS: Readonly<Record<BrowserType, { suffix: string; name: string }>> = {
  'browser-editor': { suffix: 'editor', name: 'Block editor scripts' },
  'browser-frontend': { suffix: 'frontend', name: 'Front-end scripts' },
  'browser-admin': { suffix: 'admin', name: 'Admin scripts' },
};

const ENQUEUE_HOOKS: Readonly<Record<string, BrowserType>> = {
  admin_enqueue_scripts: 'browser-admin',
  enqueue_block_editor_assets: 'browser-editor',
  wp_enqueue_scripts: 'browser-frontend',
  enqueue_block_assets: 'browser-frontend',
};

const BLOCK_FIELDS: Readonly<Record<string, BrowserType>> = {
  editorScript: 'browser-editor', script: 'browser-frontend', viewScript: 'browser-frontend', viewScriptModule: 'browser-frontend',
};

const SOURCE_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.mjs'];

/** Plugin and theme roots; each runs as one server container */
export function serverContainers(manifests: readonly ManifestFact[]): ContainerFact[] {
  return manifests.flatMap((manifest): ContainerFact[] => {
    if (manifest.kind !== 'wp-plugin' && manifest.kind !== 'wp-theme') return [];
    const root = posix.dirname(manifest.path);
    return [{
      key: slug(manifest.name), name: manifest.name, type: 'server',
      technology: manifest.kind === 'wp-plugin' ? 'PHP · WordPress plugin' : 'PHP · WordPress theme',
      root: root === '.' ? '' : root, entryFiles: [],
      evidence: [{ location: manifest.location, note: `${manifest.kind === 'wp-plugin' ? 'Plugin' : 'Theme'} Name: ${manifest.name}` }],
    }];
  });
}

/** The server container whose root is the deepest folder above a path */
export function serverFor(path: string, servers: readonly ContainerFact[]): ContainerFact | undefined {
  return servers.filter((server) => server.root === '' || path.startsWith(`${server.root}/`)).sort((a, b) => b.root!.length - a.root!.length)[0];
}

/**
 * Scripts from block.json (`file:` paths, or handles registered in PHP) and from wp_enqueue_script /
 * wp_register_script calls. Where a script runs comes from the block.json field or the hook that enqueues it.
 */
export function shippedScripts(manifests: readonly ManifestFact[], calls: readonly CallSiteFact[], files: ReadonlySet<string>, servers: readonly ContainerFact[]): ShippedScript[] {
  const hooks = hookedCallbacks(calls);
  const registered = calls.filter((call) => SCRIPT_CALLS.includes(call.pattern)).flatMap((call): ShippedScript[] => {
    const sourcePath = scriptSource(call.args['1'], call.location.path, files, servers);
    if (!sourcePath) return [];
    const handle = exactString(call.args['0']);
    const type = hooks.get(call.callerId)?.map((hook) => ENQUEUE_HOOKS[hook]).find(Boolean) ?? 'browser-frontend';
    return [{ ...(handle !== undefined && { handle }), sourcePath, type, serverKey: serverFor(call.location.path, servers)?.key, evidence: { location: call.location, note: `${call.pattern.callee.name}( '${handle ?? '…'}' )` } }];
  });
  const byHandle = new Map(registered.filter((script) => script.handle).map((script) => [script.handle!, script]));
  const fromBlocks = manifests.flatMap((manifest): ShippedScript[] => {
    if (manifest.kind !== 'block') return [];
    return manifest.scripts.flatMap(({ field, ref }): ShippedScript[] => {
      const type = BLOCK_FIELDS[field]!;
      const evidence = { location: manifest.location, note: `${manifest.name} ${field}: ${ref}` };
      const serverKey = serverFor(manifest.path, servers)?.key;
      if (!ref.startsWith('file:')) {
        const script = byHandle.get(ref);
        return script ? [{ ...script, type, evidence }] : [];
      }
      const sourcePath = sourceFile(posix.join(posix.dirname(manifest.path), ref.slice('file:'.length)), files);
      return sourcePath ? [{ sourcePath, type, serverKey, evidence }] : [];
    });
  });
  return [...fromBlocks, ...registered];
}

/** One browser container per server container and place a script runs: editor, front end or admin */
export function browserContainers(scripts: readonly ShippedScript[]): ContainerFact[] {
  const containers = new Map<string, ContainerFact>();
  for (const script of scripts) {
    const key = browserKey(script);
    let container = containers.get(key);
    if (!container) {
      containers.set(key, container = { key, name: BROWSER_CONTAINERS[script.type].name, type: script.type, technology: 'JavaScript', entryFiles: [], evidence: [] });
    }
    if (!container.entryFiles.includes(script.sourcePath)) container.entryFiles.push(script.sourcePath);
    if (/\.tsx?$/.test(script.sourcePath)) container.technology = 'TypeScript';
    container.evidence.push(script.evidence);
  }
  return [...containers.values()];
}

export function browserKey(script: Pick<ShippedScript, 'serverKey' | 'type'>): string {
  const suffix = BROWSER_CONTAINERS[script.type].suffix;
  return script.serverKey === undefined ? suffix : `${script.serverKey}-${suffix}`;
}

/** callback element → the hooks it is added to */
function hookedCallbacks(calls: readonly CallSiteFact[]): Map<ElementId, string[]> {
  const hooks = new Map<ElementId, string[]>();
  for (const call of calls) {
    const hook = exactString(call.args['0']);
    const callback = call.args['1'];
    if (call.pattern !== ADD_ACTION || hook === undefined || callback?.kind !== 'element') continue;
    hooks.set(callback.id, [...hooks.get(callback.id) ?? [], hook]);
  }
  return hooks;
}

/**
 * `plugins_url( 'build/x.js', __FILE__ )`, `plugin_dir_url( __FILE__ ) . 'build/x.js'`, a theme directory URI plus a
 * path, or failing those any known tail of the value — mapped from the built file back to its source
 */
function scriptSource(value: FoldedValue | undefined, callPath: string, files: ReadonlySet<string>, servers: readonly ContainerFact[]): string | undefined {
  if (value?.kind === 'call' && value.callee.replace(/^\\/, '') === 'plugins_url') {
    const relative = exactString(value.args[0]);
    const base = exactString(value.args[1]) ?? callPath;
    return relative === undefined ? undefined : sourceFile(posix.join(posix.dirname(base), relative), files);
  }
  const tail = knownSuffix(value);
  if (tail === undefined || /^https?:/i.test(tail)) return undefined;
  const first = value?.kind === 'concat' ? value.parts[0] : undefined;
  if (first?.kind === 'call') {
    const callee = first.callee.replace(/^\\/, '');
    if (callee === 'plugin_dir_url') return sourceFile(posix.join(posix.dirname(exactString(first.args[0]) ?? callPath), tail), files);
    if (/^get_(template|stylesheet)_directory_uri$/.test(callee)) return sourceFile(posix.join(serverFor(callPath, servers)?.root ?? '', tail), files);
  }
  return sourceFile(tail, files) ?? sourceBySuffix(tail, files);
}

/** A built path's source: the file itself, the same path under src/ instead of build/, or another script extension */
function sourceFile(path: string, files: ReadonlySet<string>): string | undefined {
  return candidates(posix.normalize(path).replace(/^\.?\//, '')).find((candidate) => files.has(candidate));
}

function sourceBySuffix(tail: string, files: ReadonlySet<string>): string | undefined {
  const suffixes = candidates(posix.normalize(tail).replace(/^\.?\//, ''));
  return [...files].sort().find((file) => suffixes.some((suffix) => file.endsWith(`/${suffix}`)));
}

function candidates(path: string): string[] {
  const unminified = path.replace(/\.min(\.\w+)$/, '$1');
  const fromSource = [unminified, unminified.replace(/(^|\/)build\//, '$1src/')];
  return [...new Set(fromSource.flatMap((candidate) => {
    const stem = candidate.replace(/\.[cm]?[jt]sx?$/, '');
    return [candidate, ...SOURCE_EXTENSIONS.map((extension) => stem + extension), ...SOURCE_EXTENSIONS.map((extension) => `${stem}/index${extension}`)];
  }))];
}
