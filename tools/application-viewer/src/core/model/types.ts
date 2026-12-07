/** Stable ID that stays the same across runs, e.g. "php:inc/Foo.php#App\\Foo::bar", "ts:src/x.ts#helper", "ext:php#WP_Query" */
export type ElementId = string & { readonly __brand: 'ElementId' };
export type RelationshipId = string & { readonly __brand: 'RelationshipId' };

/** 'ts' covers .js/.jsx/.ts/.tsx/.mjs/.cjs */
export type Language = 'php' | 'ts';

export type ElementKind =
  /** C4 levels above the code: the analyzed system, what runs separately inside it, and what surrounds it */
  | 'system' | 'container' | 'person' | 'external-system'
  /** outside code grouped by package (inside a container) */
  | 'library'
  /** a route the system exposes; registered: false marks a call to a route nothing registers */
  | 'endpoint'
  /** an event (WordPress action, filter or scheduled hook) the system fires that nothing in the repo listens for */
  | 'event'
  | 'module' | 'file'
  | 'class' | 'interface' | 'trait'
  | 'function' | 'method' | 'property'
  | 'external';

export type ContainerType =
  | 'server' | 'browser-editor' | 'browser-frontend' | 'browser-admin' | 'database'
  /** JS reached from several entry points: compiled into each, so it belongs to no single runtime */
  | 'shared-code'
  /** JS no entry point reaches (build config, tests, orphans) */
  | 'not-bundled'
  /** one per language when no convention pack found containers */
  | 'language-fallback';

/** Why a derived element exists */
export interface Evidence { location: SourceLocation; note: string; }

export type Provenance = 'derived' | 'configured' | 'derived+configured';

export interface SourceLocation { path: string; startLine: number; endLine: number; }

export interface ElementMetrics {
  lines: number;
  /** functions and methods only */
  cyclomaticComplexity?: number;
  /** computed at freeze */
  fanIn: number;
  /** computed at freeze */
  fanOut: number;
  /** functions and methods, when coverage data covers their file: share of executable lines that ran, 0–1 */
  lineCoverage?: number;
  /** functions and methods with lineCoverage: complexity² × (1 − coverage)³ + complexity (Savoia & Evans' CRAP) */
  crap?: number;
}

export interface Element {
  id: ElementId;
  kind: ElementKind;
  name: string;
  qualifiedName: string;
  /** set on code, externals, libraries and language containers */
  language?: Language;
  /** system > container > module > file > class > member; people and external systems have none */
  parentId?: ElementId;
  /** set on files and code inside them, and on endpoints */
  location?: SourceLocation;
  visibility?: 'public' | 'protected' | 'private';
  metrics: ElementMetrics;
  /** C4 notation line for elements above the code level, e.g. "PHP", "npm", "HTTPS" */
  technology?: string;
  description?: string;
  /** containers only */
  containerType?: ContainerType;
  /** endpoints only */
  endpoint?: { route: string; methods: string[]; registered: boolean };
  /** PHP files only: the first namespace the file declares */
  namespace?: string;
  /** TS/JS only: the name this element is exported under, 'default' for a default export; absent when not exported */
  exportedAs?: string;
  /**
   * TS/JS only: true when a barrel re-exports this, so code outside the folder reaches it by name. Within a module
   * every cross-file name has to be exported, so `exportedAs` alone does not say a declaration is public; a barrel
   * republishing it does.
   */
  published?: boolean;
  /** elements above the code level */
  provenance?: Provenance;
  /** elements above the code level; sorted by location */
  evidence?: Evidence[];
}

export type RelationshipKind =
  | 'extends' | 'implements' | 'uses-trait'
  | 'imports' | 'calls' | 'instantiates'
  /** WordPress add_action/add_filter registration */
  | 'hooked'
  /** uses a type (annotation, type hint, instanceof, X::class) or passes a function/method as a value */
  | 'references'
  /** script code calling a route (to an endpoint) */
  | 'calls-api'
  /** endpoint → the callback that serves it */
  | 'handles'
  /** server code handing data to a script (localized / inline script data) */
  | 'passes-data'
  | 'reads-data' | 'writes-data'
  /** person → container they use */
  | 'interacts-with'
  /** code → external system reached over the network */
  | 'uses-service'
  /** container → shared-code container compiled into it */
  | 'bundles'
  /** code firing a WordPress action, filter or scheduled event → each listener (or the unheard event) */
  | 'triggers';

export interface Relationship {
  id: RelationshipId;
  kind: RelationshipKind;
  from: ElementId;
  to: ElementId;
  location: SourceLocation;
  /** set when kind is 'hooked' or 'triggers' */
  hookName?: string;
  /** table name, script handle, localized object name, host or route, for the C4-level kinds; EventHow for 'triggers' */
  detail?: string;
}

export interface DependencyRollup {
  from: ElementId;
  to: ElementId;
  count: number;
  relationshipIds: RelationshipId[];
}

/** Shared by Analyzers (producer) and Report Renderer (consumer) */
export interface ParseDiagnostic { path: string; line?: number; message: string; }

export interface ModuleConfig {
  /** folder depth below root that defines a module; default 1 */
  depth: number;
  /** path glob → depth for the files it matches; the first match in key order wins over `depth`, groups win over both */
  depths?: Readonly<Record<string, number>>;
  /** named glob groups; override folders */
  groups: { name: string; include: string[] }[];
  /** 'namespace': PHP files with a namespace group by it, depth counted after the namespace their container shares; default 'folder' */
  by?: 'folder' | 'namespace';
}

export type EventHow = 'action' | 'filter' | 'scheduled';

/** Context/Container facts found by convention packs; neutral input consumed at freeze */
export interface ArchitectureFacts {
  /** e.g. the plugin or theme name; the config's system name wins */
  systemName?: string;
  containers: ContainerFact[];
  endpoints: { route: string; methods: string[]; handlerId?: ElementId; registeredAt: SourceLocation; callerId: ElementId; public: boolean }[];
  endpointCalls: { route: string; method?: string; callerId: ElementId; location: SourceLocation }[];
  scripts: { handle: string; sourcePath?: string; containerKey?: string; location: SourceLocation }[];
  dataHandoffs: { handle: string; objectName: string; callerId: ElementId; location: SourceLocation }[];
  tableAccess: { table: string; access: 'read' | 'write'; callerId: ElementId; location: SourceLocation }[];
  actors: { name: string; containerKey?: string; reason: string; location: SourceLocation }[];
  services: { host: string; name?: string; callerId: ElementId; location: SourceLocation }[];
  externalGroups: ExternalGroup[];
  /** where events are fired, by folded hook name */
  firedEvents: { hook: string; how: EventHow; callerId: ElementId; location: SourceLocation }[];
  /** where events are listened for: the callback, or the code registering it when the callback is not an element */
  heardEvents: { hook: string; listenerId: ElementId; location: SourceLocation }[];
}

export interface ContainerFact {
  /** slug; becomes part of element IDs */
  key: string;
  name: string;
  type: ContainerType;
  technology: string;
  /** folder whose files belong to this container (server containers) */
  root?: string;
  /** files whose imports define this container's contents (browser containers) */
  entryFiles: string[];
  evidence: Evidence[];
  description?: string;
  /** defaults to 'derived' */
  provenance?: Provenance;
}

/**
 * Outside names starting with `prefix` belong to an external system or a library package; the longest prefix wins.
 * In PHP the empty prefix matches only names outside any namespace (e.g. WordPress functions and classes).
 */
export interface ExternalGroup { language: Language; prefix: string; as: { system: string } | { library: string }; }

/** The `system` config section: names and corrections for what the code shows */
export interface SystemConfig {
  name?: string;
  description?: string;
  /** rename / describe / merge (replaces) / split or add (include globs claim files first) */
  containers?: { name: string; type?: ContainerType; technology?: string; description?: string; replaces?: string[]; include?: string[] }[];
  people?: { name: string; description?: string; replaces?: string[]; uses?: string[] }[];
  externalSystems?: {
    name: string; description?: string; hosts?: string[]; packages?: string[]; replaces?: string[];
    /** globs on the routes this system calls into the repo, e.g. "acme/v1/hub/**" */
    calls?: string[];
    /** globs on the files whose registered routes this system calls */
    callsRoutesIn?: string[];
  }[];
}

export interface FreezeOptions {
  coverage?: CoverageLookup;
  architecture?: ArchitectureFacts;
  system?: SystemConfig;
}

export type ElementInput =
  Omit<Element, 'metrics'> & { metrics: Pick<ElementMetrics, 'lines' | 'cyclomaticComplexity'> };

export type RelationshipInput = Omit<Relationship, 'id'>;

/** Executable lines in a span of a file, and how many of them ran; undefined when the coverage data lacks that file */
export type CoverageLookup = (location: SourceLocation) => { coverable: number; covered: number } | undefined;

/** Write side, used by the Language Analyzers */
export interface ModelBuilder {
  addElement(element: ElementInput): void;
  addRelationship(rel: RelationshipInput): void;
  ensureExternal(language: Language, qualifiedName: string): ElementId;
  /** Records that an already-added element is exported under `name`; an id the model does not hold is ignored. */
  markExported(id: ElementId, name: string): void;
  /** Records that a barrel re-exports an already-added element; an id the model does not hold is ignored. */
  markPublished(id: ElementId): void;
  freeze(modules: ModuleConfig, options?: FreezeOptions): CodeModel;
}

/** Read side, frozen and sorted by ID */
export interface CodeModel {
  readonly elements: readonly Element[];
  readonly relationships: readonly Relationship[];
  readonly moduleRollups: readonly DependencyRollup[];
  readonly fileRollups: readonly DependencyRollup[];
  /** between containers, people and external systems */
  readonly containerRollups: readonly DependencyRollup[];
  /** between the system, people and external systems */
  readonly contextRollups: readonly DependencyRollup[];
  get(id: ElementId): Element | undefined;
  children(id: ElementId): readonly Element[];
  outgoing(id: ElementId): readonly Relationship[];
  incoming(id: ElementId): readonly Relationship[];
  /** the component an element belongs to: its module, library or external system */
  moduleOf(id: ElementId): ElementId;
  containerOf(id: ElementId): ElementId;
}

/** Raised when analyzer output breaks the model's structural rules — always a tool bug, never user input */
export class ModelIntegrityError extends Error {
  override readonly name = 'ModelIntegrityError';
}
