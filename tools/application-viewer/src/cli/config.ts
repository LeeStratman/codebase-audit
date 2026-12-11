import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_COUPLING_THRESHOLDS, DEFAULT_THRESHOLDS, MEMBER_SEPARATOR } from '../core/detectors/index.ts';
import type { ArchitectureRule, CouplingThresholds, Thresholds } from '../core/detectors/index.ts';
import type { ContainerType, ModuleConfig, SystemConfig } from '../core/model/index.ts';
import type { MmiDescription, PatternUnit, StructureUnit } from '../core/structure/index.ts';

export const CONFIG_FILE_NAME = 'application-viewer.config.json';

/** application-viewer.config.json at the repo root; all fields optional, defaults apply */
export interface ViewerConfig {
  root: string;
  include: string[];
  exclude: string[];
  /** test code: read only for the calls it makes into the code, never part of the model, map or metrics; wins over `include` */
  tests: string[];
  output: string;
  modules: ModuleConfig;
  rules: ArchitectureRule[];
  thresholds: Partial<Thresholds>;
  /** file globs, or `Class::method` for code run directly (uninstall hooks, WP-CLI commands, cron jobs) */
  entryPoints: string[];
  /** classes that wire the application together; their dependencies are drawn but never reported as cycles, boundary breaks or fan-out */
  compositionRoots: string[];
  /** Clover XML or LCOV files, relative to the repo root, for CRAP scores; none means no change-risk check */
  coverage: string[];
  /** the audit's change-history file, relative to the repo root; absent means coupling is not measured */
  history?: string;
  /** when two classes count as changing together, and when a linked pair counts as stable */
  coupling: Partial<CouplingThresholds>;
  /** names and corrections for the Context and Container levels */
  system: SystemConfig;
  /** the app's intended shape, for the Modularity Maturity Index; present = structure facts in the --json summary */
  mmi?: MmiDescription;
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`${CONFIG_FILE_NAME} is invalid:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.issues = issues;
  }
}

/**
 * Always excluded, at any depth (WordPress repos nest vendor/ and node_modules/ inside plugins and blocks).
 * Minified bundles are generated code: they would flood the map and the hotspot list.
 * A config's own `exclude` list is added to these rather than replacing them.
 */
export const DEFAULT_EXCLUDE: readonly string[] = Object.freeze([
  '**/vendor/**', '**/node_modules/**', '**/build/**', '**/dist/**', '**/*.min.js',
]);

export const DEFAULT_CONFIG: Readonly<ViewerConfig> = Object.freeze({
  root: '.',
  include: ['**/*.{php,js,jsx,ts,tsx,mjs,cjs}'],
  exclude: [...DEFAULT_EXCLUDE],
  tests: [],
  output: 'application-viewer-report.html',
  modules: { depth: 1, groups: [] },
  rules: [],
  thresholds: {},
  entryPoints: [],
  compositionRoots: [],
  coverage: [],
  coupling: {},
  system: {},
});

const CONTAINER_TYPES: readonly ContainerType[] = ['server', 'browser-editor', 'browser-frontend', 'browser-admin', 'database', 'shared-code', 'not-bundled', 'language-fallback'];

/** The fields each `system` entry may have: required name, optional strings, optional string lists */
const SYSTEM_ENTRIES = {
  containers: { strings: ['type', 'technology', 'description'], lists: ['replaces', 'include'] },
  people: { strings: ['description'], lists: ['replaces', 'uses'] },
  externalSystems: { strings: ['description'], lists: ['hosts', 'packages', 'replaces', 'calls', 'callsRoutesIn'] },
} as const;

const MODULE_GROUPINGS: readonly NonNullable<ModuleConfig['by']>[] = ['folder', 'namespace'];

const THRESHOLD_KEYS: readonly (keyof Thresholds)[] = ['cyclomaticComplexity', 'functionLines', 'classLines', 'fanOut', 'crap'];

/** A missing file means "use the defaults"; anything unreadable or invalid is a ConfigError */
export async function loadConfig(repoRoot: string): Promise<ViewerConfig> {
  const raw = await readConfigText(path.join(repoRoot, CONFIG_FILE_NAME));
  if (raw === undefined) return structuredClone(DEFAULT_CONFIG) as ViewerConfig;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError([`not valid JSON (${(error as Error).message})`]);
  }
  return parseConfig(parsed);
}

async function readConfigText(configPath: string): Promise<string | undefined> {
  try {
    return await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ConfigError([`could not be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`]);
  }
}

/** Validates every field and reports all problems at once, so one run shows everything to fix */
export function parseConfig(input: unknown): ViewerConfig {
  const issues: string[] = [];
  const config = structuredClone(DEFAULT_CONFIG) as ViewerConfig;
  if (!isRecord(input)) throw new ConfigError(['the top level must be a JSON object']);

  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(DEFAULT_CONFIG, key) && key !== 'mmi' && key !== 'history') issues.push(`unknown setting "${key}"`);
  }
  if ('root' in input) config.root = pathInsideRepoAt(input.root, 'root', issues) ?? config.root;
  if ('output' in input) config.output = reportPathAt(input.output, issues) ?? config.output;
  if ('include' in input) config.include = stringListAt(input.include, 'include', issues) ?? config.include;
  if ('tests' in input) config.tests = nonEmptyStringListAt(input.tests, 'tests', issues) ?? config.tests;
  if ('exclude' in input) config.exclude = [...DEFAULT_EXCLUDE, ...(stringListAt(input.exclude, 'exclude', issues) ?? [])];
  if ('entryPoints' in input) config.entryPoints = entryPointsAt(input.entryPoints, issues) ?? config.entryPoints;
  if ('compositionRoots' in input) config.compositionRoots = nonEmptyStringListAt(input.compositionRoots, 'compositionRoots', issues) ?? config.compositionRoots;
  if ('modules' in input) config.modules = modulesAt(input.modules, issues) ?? config.modules;
  if ('rules' in input) config.rules = rulesAt(input.rules, issues) ?? config.rules;
  if ('thresholds' in input) config.thresholds = thresholdsAt(input.thresholds, issues) ?? config.thresholds;
  if ('coverage' in input) config.coverage = coveragePathsAt(input.coverage, issues) ?? config.coverage;
  if ('history' in input) {
    const history = pathInsideRepoAt(input.history, 'history', issues);
    if (history !== undefined) config.history = history;
  }
  if ('coupling' in input) config.coupling = couplingAt(input.coupling, issues) ?? config.coupling;
  if ('system' in input) config.system = systemAt(input.system, issues) ?? config.system;
  if ('mmi' in input) {
    const mmi = mmiAt(input.mmi, issues);
    if (mmi) config.mmi = mmi;
  }

  if (issues.length > 0) throw new ConfigError(issues);
  return config;
}

/**
 * SHA-256 of the effective settings (threshold defaults filled in) with sorted keys. `modules.depths` goes in as
 * ordered pairs, because its first matching glob wins and sorting its keys would hide a reorder.
 */
export function configFingerprint(config: ViewerConfig): string {
  const { depths, ...modules } = config.modules;
  const effective = {
    ...config,
    modules: { ...modules, ...(depths && { depths: Object.entries(depths) }) },
    thresholds: { ...DEFAULT_THRESHOLDS, ...config.thresholds },
    coupling: { ...DEFAULT_COUPLING_THRESHOLDS, ...config.coupling },
  };
  return createHash('sha256').update(canonicalJson(effective)).digest('hex');
}

/**
 * The config file travels with the repo (and may come from a pull request), so paths must stay inside the repo:
 * relative, and never climbing out with "..".
 */
function pathInsideRepoAt(value: unknown, where: string, issues: string[]): string | undefined {
  const written = nonEmptyStringAt(value, where, issues);
  if (written === undefined) return undefined;
  const normalized = path.posix.normalize(written.replaceAll('\\', '/'));
  if (path.posix.isAbsolute(normalized) || path.win32.isAbsolute(written) || normalized === '..' || normalized.startsWith('../')) {
    return invalid(issues, `"${where}" must be a relative path inside the repo`);
  }
  return written;
}

function coveragePathsAt(value: unknown, issues: string[]): string[] | undefined {
  const written = stringListAt(value, 'coverage', issues);
  if (written === undefined) return undefined;
  const paths = written.map((entry, position) => pathInsideRepoAt(entry, `coverage[${position}]`, issues));
  return paths.every((entry) => entry !== undefined) ? paths : undefined;
}

function reportPathAt(value: unknown, issues: string[]): string | undefined {
  const output = pathInsideRepoAt(value, 'output', issues);
  if (output !== undefined && !output.toLowerCase().endsWith('.html')) return invalid(issues, '"output" must end in .html');
  return output;
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const entries = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function entryPointsAt(value: unknown, issues: string[]): string[] | undefined {
  const entryPoints = stringListAt(value, 'entryPoints', issues);
  for (const entry of entryPoints ?? []) {
    const [owner, member, ...rest] = entry.split(MEMBER_SEPARATOR);
    if (member !== undefined && (owner!.trim() === '' || member.trim() === '' || rest.length > 0)) {
      issues.push(`"entryPoints" entry "${entry}" must be a file glob or Class::method`);
    }
  }
  return entryPoints;
}

function nonEmptyStringListAt(value: unknown, where: string, issues: string[]): string[] | undefined {
  const list = stringListAt(value, where, issues);
  if (list?.some((item) => item.trim() === '')) return invalid(issues, `"${where}" must not contain empty names`);
  return list;
}

function modulesAt(value: unknown, issues: string[]): ModuleConfig | undefined {
  if (!isRecord(value)) return invalid(issues, '"modules" must be an object with "depth" and/or "groups"');
  const depth = 'depth' in value ? value.depth : DEFAULT_CONFIG.modules.depth;
  if (!Number.isInteger(depth) || (depth as number) < 0) issues.push('"modules.depth" must be a whole number of 0 or more');
  const groups = 'groups' in value ? value.groups : [];
  if (!Array.isArray(groups)) return invalid(issues, '"modules.groups" must be an array');
  const parsedGroups = groups.map((group, position) => groupAt(group, `modules.groups[${position}]`, issues));
  const by = 'by' in value ? value.by : undefined;
  if (by !== undefined && !MODULE_GROUPINGS.includes(by as never)) issues.push(`"modules.by" must be one of ${MODULE_GROUPINGS.join(', ')}`);
  const depths = 'depths' in value ? depthsAt(value.depths, issues) : undefined;
  return { depth: depth as number, ...(depths && { depths }), groups: parsedGroups.filter((group) => group !== undefined), ...(by === 'namespace' && { by }) };
}

function depthsAt(value: unknown, issues: string[]): Record<string, number> | undefined {
  if (!isRecord(value)) return invalid(issues, '"modules.depths" must be an object of path glob to depth');
  for (const [pattern, depth] of Object.entries(value)) {
    if (!Number.isInteger(depth) || (depth as number) < 0) issues.push(`"modules.depths" for "${pattern}" must be a whole number of 0 or more`);
  }
  return value as Record<string, number>;
}

function groupAt(value: unknown, where: string, issues: string[]): ModuleConfig['groups'][number] | undefined {
  if (!isRecord(value)) return invalid(issues, `"${where}" must be an object with "name" and "include"`);
  const name = nonEmptyStringAt(value.name, `${where}.name`, issues);
  if (name?.startsWith('(')) return invalid(issues, `"${where}.name" must not start with "(" — names like "(root)" are reserved`);
  const include = stringListAt(value.include, `${where}.include`, issues);
  return name && include ? { name, include } : undefined;
}

function rulesAt(value: unknown, issues: string[]): ArchitectureRule[] | undefined {
  if (!Array.isArray(value)) return invalid(issues, '"rules" must be an array');
  const rules = value.map((rule, position) => ruleAt(rule, `rules[${position}]`, issues));
  const ids = rules.flatMap((rule) => (rule ? [rule.id] : []));
  for (const id of new Set(ids.filter((id, position) => ids.indexOf(id) !== position))) issues.push(`rule id "${id}" is used more than once`);
  return rules.filter((rule) => rule !== undefined);
}

function ruleAt(value: unknown, where: string, issues: string[]): ArchitectureRule | undefined {
  if (!isRecord(value)) return invalid(issues, `"${where}" must be an object with "id", "from" and "mustNotDependOn"`);
  const id = nonEmptyStringAt(value.id, `${where}.id`, issues);
  const from = nonEmptyStringAt(value.from, `${where}.from`, issues);
  const mustNotDependOn = stringListAt(value.mustNotDependOn, `${where}.mustNotDependOn`, issues);
  const description = 'description' in value ? stringAt(value.description, `${where}.description`, issues) : undefined;
  if (!id || !from || !mustNotDependOn) return undefined;
  return description === undefined ? { id, from, mustNotDependOn } : { id, from, mustNotDependOn, description };
}

const MMI_KEYS = ['domainModules', 'layers', 'patterns', 'layering', 'domainLayering'];
const PATTERN_MATCH_KEYS = ['nameSuffix', 'extends', 'implements', 'include'];

/** Each list is required: writing [] says the app has none of that structure, which the audit scores. */
function mmiAt(value: unknown, issues: string[]): MmiDescription | undefined {
  if (!isRecord(value)) return invalid(issues, '"mmi" must be an object with "domainModules", "layers" and "patterns"');
  for (const key of Object.keys(value)) if (!MMI_KEYS.includes(key)) issues.push(`unknown setting "mmi.${key}"`);
  const domainModules = structureUnitsAt(value.domainModules, 'mmi.domainModules', issues);
  const layers = structureUnitsAt(value.layers, 'mmi.layers', issues);
  const patterns = namedListAt(value.patterns, 'mmi.patterns', issues, patternAt);
  const layering = value.layering;
  if (layering !== undefined && layering !== 'strict' && layering !== 'relaxed') issues.push('"mmi.layering" must be "strict" or "relaxed"');
  const domainLayering = value.domainLayering;
  if (domainLayering !== undefined && !['strict', 'relaxed', 'peers'].includes(domainLayering as string)) {
    issues.push('"mmi.domainLayering" must be "strict", "relaxed" or "peers"');
  }
  if (!domainModules || !layers || !patterns) return undefined;
  return {
    domainModules, layers, patterns,
    ...(layering === 'strict' || layering === 'relaxed' ? { layering } : {}),
    ...(domainLayering === 'strict' || domainLayering === 'relaxed' || domainLayering === 'peers' ? { domainLayering } : {}),
  };
}

function structureUnitsAt(value: unknown, where: string, issues: string[]): StructureUnit[] | undefined {
  return namedListAt(value, where, issues, (entry, at) => {
    for (const key of Object.keys(entry)) if (!['name', 'include', 'interface'].includes(key)) issues.push(`unknown setting "${at}.${key}"`);
    const include = nonEmptyStringListAt(entry.include, `${at}.include`, issues);
    const contract = 'interface' in entry ? nonEmptyStringListAt(entry.interface, `${at}.interface`, issues) : undefined;
    return include ? { include, ...(contract && { interface: contract }) } : undefined;
  });
}

function patternAt(entry: Record<string, unknown>, at: string, issues: string[]): Omit<PatternUnit, 'name'> | undefined {
  for (const key of Object.keys(entry)) if (!['name', 'match'].includes(key)) issues.push(`unknown setting "${at}.${key}"`);
  const match = entry.match;
  if (!isRecord(match) || Object.keys(match).length === 0) return invalid(issues, `"${at}.match" must be an object with at least one of ${PATTERN_MATCH_KEYS.join(', ')}`);
  const parsed: PatternUnit['match'] = {};
  for (const [key, list] of Object.entries(match)) {
    if (!PATTERN_MATCH_KEYS.includes(key)) issues.push(`unknown setting "${at}.match.${key}"`);
    else {
      const names = nonEmptyStringListAt(list, `${at}.match.${key}`, issues);
      if (names) parsed[key as keyof PatternUnit['match']] = names;
    }
  }
  return { match: parsed };
}

/** A list of `{ name, ... }` entries with unique names; `rest` parses everything but the name. */
function namedListAt<T>(
  value: unknown, where: string, issues: string[], rest: (entry: Record<string, unknown>, at: string, issues: string[]) => T | undefined,
): (T & { name: string })[] | undefined {
  if (!Array.isArray(value)) return invalid(issues, `"${where}" must be an array (write [] when the app has none)`);
  const parsed = value.map((entry, position) => {
    const at = `${where}[${position}]`;
    if (!isRecord(entry)) return invalid(issues, `"${at}" must be an object with a "name"`);
    const name = nonEmptyStringAt(entry.name, `${at}.name`, issues);
    const others = rest(entry, at, issues);
    return name && others ? { ...others, name } : undefined;
  });
  const names = parsed.flatMap((entry) => (entry ? [entry.name] : []));
  for (const name of new Set(names.filter((name, position) => names.indexOf(name) !== position))) issues.push(`"${where}" names "${name}" more than once`);
  return parsed.every((entry) => entry !== undefined) ? parsed as (T & { name: string })[] : undefined;
}

function thresholdsAt(value: unknown, issues: string[]): Partial<Thresholds> | undefined {
  if (!isRecord(value)) return invalid(issues, '"thresholds" must be an object');
  const thresholds: Partial<Thresholds> = {};
  for (const [key, threshold] of Object.entries(value)) {
    if (!THRESHOLD_KEYS.includes(key as keyof Thresholds)) issues.push(`unknown threshold "${key}" (expected one of ${THRESHOLD_KEYS.join(', ')})`);
    else if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0) issues.push(`"thresholds.${key}" must be a number of 0 or more`);
    else thresholds[key as keyof Thresholds] = threshold;
  }
  return thresholds;
}

const COUPLING_KEYS = Object.keys(DEFAULT_COUPLING_THRESHOLDS) as (keyof CouplingThresholds)[];
const SHARE_KEYS: ReadonlySet<keyof CouplingThresholds> = new Set(['minShare', 'stableMaxShare']);

function couplingAt(value: unknown, issues: string[]): Partial<CouplingThresholds> | undefined {
  if (!isRecord(value)) return invalid(issues, '"coupling" must be an object');
  const coupling: Partial<CouplingThresholds> = {};
  for (const [key, setting] of Object.entries(value)) {
    const name = key as keyof CouplingThresholds;
    if (!COUPLING_KEYS.includes(name)) issues.push(`unknown coupling setting "${key}" (expected one of ${COUPLING_KEYS.join(', ')})`);
    else if (typeof setting !== 'number' || !Number.isFinite(setting) || setting < 0 || (SHARE_KEYS.has(name) && setting > 1)) {
      issues.push(`"coupling.${key}" must be ${SHARE_KEYS.has(name) ? 'a share from 0 to 1' : 'a number of 0 or more'}`);
    } else coupling[name] = setting;
  }
  return coupling;
}

function systemAt(value: unknown, issues: string[]): SystemConfig | undefined {
  if (!isRecord(value)) return invalid(issues, '"system" must be an object');
  const system: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (key === 'name' || key === 'description') system[key] = nonEmptyStringAt(field, `system.${key}`, issues);
    else if (Object.hasOwn(SYSTEM_ENTRIES, key)) system[key] = systemEntriesAt(field, key as keyof typeof SYSTEM_ENTRIES, issues);
    else issues.push(`unknown setting "system.${key}" (expected name, description, ${Object.keys(SYSTEM_ENTRIES).join(', ')})`);
  }
  return system as SystemConfig;
}

function systemEntriesAt(value: unknown, section: keyof typeof SYSTEM_ENTRIES, issues: string[]): Record<string, unknown>[] {
  if (!Array.isArray(value)) return invalid(issues, `"system.${section}" must be an array`) ?? [];
  const { strings, lists } = SYSTEM_ENTRIES[section];
  const entries = value.flatMap((entry, position) => {
    const where = `system.${section}[${position}]`;
    if (!isRecord(entry)) return invalid(issues, `"${where}" must be an object with a "name"`) ?? [];
    const parsed: Record<string, unknown> = { name: nonEmptyStringAt(entry.name, `${where}.name`, issues) };
    for (const [key, field] of Object.entries(entry)) {
      if ((strings as readonly string[]).includes(key)) parsed[key] = nonEmptyStringAt(field, `${where}.${key}`, issues);
      else if ((lists as readonly string[]).includes(key)) parsed[key] = stringListAt(field, `${where}.${key}`, issues);
      else if (key !== 'name') issues.push(`unknown setting "${where}.${key}"`);
    }
    if (parsed.type !== undefined && !CONTAINER_TYPES.includes(parsed.type as ContainerType)) {
      issues.push(`"${where}.type" must be one of ${CONTAINER_TYPES.join(', ')}`);
    }
    return [parsed];
  });
  const names = entries.map((entry) => entry.name).filter((name) => typeof name === 'string');
  for (const name of new Set(names.filter((name, position) => names.indexOf(name) !== position))) issues.push(`"system.${section}" names "${name}" more than once`);
  return entries;
}

function stringAt(value: unknown, where: string, issues: string[]): string | undefined {
  return typeof value === 'string' ? value : invalid(issues, `"${where}" must be a string`);
}

function nonEmptyStringAt(value: unknown, where: string, issues: string[]): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : invalid(issues, `"${where}" must be a non-empty string`);
}

function stringListAt(value: unknown, where: string, issues: string[]): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : invalid(issues, `"${where}" must be an array of strings`);
}

function invalid(issues: string[], message: string): undefined {
  issues.push(message);
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
