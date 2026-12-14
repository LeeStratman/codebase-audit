import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createPhpAnalyzer } from '../adapters/analyzers/php/php-analyzer.ts';
import { createTsAnalyzer } from '../adapters/analyzers/ts/ts-analyzer.ts';
import type { LanguageAnalyzer, SourceFile } from '../adapters/analyzers/types.ts';
import { MANIFEST_FILE_NAMES, readManifests } from '../adapters/manifests/manifest-reader.ts';
import type { ManifestFile } from '../adapters/manifests/manifest-reader.ts';
import type { ScopedAliases, TsModuleAliases, WorkspacePackage } from '../adapters/analyzers/ts/module-resolution.ts';
import { readCoverage } from '../adapters/coverage/coverage-reader.ts';
import { readChangeHistory } from '../adapters/history/history-reader.ts';
import type { CoverageData, CoverageSource } from '../adapters/coverage/coverage-reader.ts';
import { createReportRenderer, GENERATOR_META } from '../adapters/renderer/html-renderer.ts';
import type { ReportData, ViewerAssets } from '../adapters/renderer/types.ts';
import { loadViewerAssets } from '../adapters/renderer/viewer-assets.ts';
import { interpretAll, selectPacks } from '../core/conventions/index.ts';
import type { CallSiteFact, ManifestFact } from '../core/conventions/index.ts';
import {
  analyzeCoupling, classifyInformationSharing, compareIssues, couplingUnits, DEFAULT_COUPLING_THRESHOLDS, DEFAULT_THRESHOLDS,
  dependencyMetrics, detectIssues, unmatchedNames,
} from '../core/detectors/index.ts';
import type { CouplingAnalysis, DependencyMetrics, Issue, UnmatchedName } from '../core/detectors/index.ts';
import { createModelBuilder, strandedSiblings } from '../core/model/index.ts';
import type { ArchitectureFacts, CodeModel, ElementId, ModelBuilder, ParseDiagnostic } from '../core/model/index.ts';
import { createTestUseFilter } from '../core/model/test-use-filter.ts';
import { withLocations } from './issue-locations.ts';
import type { LocatedIssue } from './issue-locations.ts';
import { structureFacts } from '../core/structure/index.ts';
import type { StructureFacts } from '../core/structure/index.ts';
import { DEFAULT_MIN_UNITS, codeUnits, compareClusters, detectModules, moduleFacts, resolveSurfaces } from '../core/modules/index.ts';
import type { ModulesSection } from '../core/modules/index.ts';
import { CONFIG_FILE_NAME, configFingerprint, loadConfig } from './config.ts';
import type { ViewerConfig } from './config.ts';
import { discoverFiles, discoverManifests } from './discover.ts';
import { fileSystemError, UserFacingError } from './errors.ts';
import { unknownSystemNames } from './system-names.ts';
import { readTsAliases } from './ts-aliases.ts';
import { readWebpackAliases } from './webpack-aliases.ts';
import { declaredEntryFiles, readWorkspacePackages } from './workspace-packages.ts';

export interface RunSummary {
  reportPath: string;
  issueCounts: Record<Issue['kind'], number>;
  diagnosticsCount: number;
  /** coverage data was read, so CRAP scores and change-risk findings exist */
  coverageUsed: boolean;
  /** the coverage files the scores came from, each with when its tests ran; empty when none was used */
  coverage: CoverageSource[];
  /** the coverage files' warnings (missing, unrelated to this repo, older than the code it scores), also counted in diagnosticsCount */
  coverageDiagnostics: ParseDiagnostic[];
  /** every issue in the report, in the report's order, with where its code (or each of its links) is written */
  issues: readonly LocatedIssue[];
  toolVersion: string;
  configFingerprint: string;
  /** set when the config has an "mmi" section: the code measured against the app's intended shape */
  structure?: StructureFacts;
  /** ACD over the file graph, on every run, with or without an "mmi" section */
  dependencyMetrics: DependencyMetrics;
  /** Detected modules and how well each one's boundary holds, on every run */
  modules: ModulesSection;
  /** Class pairs scored on code links and on changing together; not measured without a change history */
  coupling: CouplingAnalysis | { notMeasured: string };
  /** `entryPoints` and `compositionRoots` names that match no code: they protect nothing, so their code may show as dead */
  unmatchedNames: UnmatchedName[];
}

export interface AnalyzerOptions { tsAliases?: TsModuleAliases; }

/** What `run` needs from the outside world; tests replace these */
export interface RunDependencies {
  loadViewerAssets(): Promise<ViewerAssets>;
  createAnalyzers(options: AnalyzerOptions): Promise<LanguageAnalyzer[]>;
  toolVersion(): Promise<string>;
}

export const DEFAULT_DEPENDENCIES: RunDependencies = {
  loadViewerAssets,
  createAnalyzers: (options) => Promise.all([
    createPhpAnalyzer(),
    createTsAnalyzer(options.tsAliases ? { aliases: options.tsAliases } : {}),
  ]),
  toolVersion: async () => {
    const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
    return manifest.version;
  },
};

/** Beyond this many source files, the folder is probably not one project (e.g. the tool was run from the home folder) */
export const LARGE_REPO_FILE_COUNT = 20_000;

export interface RunOptions {
  /** progress notes that are not errors, printed while the run continues */
  warn?(text: string): void;
  largeRepoFileCount?: number;
}

/** Config → discovery → analysis → freeze → detection → render → write */
export async function run(repoRoot: string, dependencies: RunDependencies = DEFAULT_DEPENDENCIES, options: RunOptions = {}): Promise<RunSummary> {
  await assertDirectory(repoRoot);
  const config = await loadConfig(repoRoot);
  const analysisRoot = path.resolve(repoRoot, config.root);
  const aliasLookup = await readTsAliases(analysisRoot);
  const webpack = await readWebpackAliases(repoRoot, config);
  // Read before the analyzers are built: a monorepo's packages import each other by name, and the TS analyzer needs
  // those names to resolve to files or every reference between two packages is invisible to the dependency graph.
  const manifests = await discoverManifests(repoRoot, config, MANIFEST_FILE_NAMES);
  const tsAliases = someAliases(aliasLookup.aliases, webpack.scoped, readWorkspacePackages(manifests.files));
  const sourcePaths = new Set<string>();
  const analyzers = await dependencies.createAnalyzers(tsAliases ? { tsAliases } : {});
  const discovery = await discoverFiles(repoRoot, config, routingOf(analyzers));
  if (discovery.files.length > (options.largeRepoFileCount ?? LARGE_REPO_FILE_COUNT)) {
    options.warn?.(largeRepoWarning(repoRoot, discovery.files.length));
  }
  for (const file of discovery.files) sourcePaths.add(file.path);
  const coverage = await readCoverage(repoRoot, analysisRoot, config.coverage, sourcePaths);
  const { model, diagnostics, architecture, manifestFacts, testUses, unmatched } = await analyze(discovery, manifests.files, analyzers, config, coverage);
  diagnostics.unshift(...discovery.diagnostics, ...manifests.diagnostics, ...aliasLookup.diagnostics, ...webpack.diagnostics, ...coverage.diagnostics);
  const units = couplingUnits(model);
  const history = await readChangeHistory(repoRoot, analysisRoot, config.history, units);
  diagnostics.push(...history.diagnostics);
  const coupled = history.status === 'read'
    ? analyzeCoupling(history.history, classifyInformationSharing(model, units, config.compositionRoots), { ...DEFAULT_COUPLING_THRESHOLDS, ...config.coupling }, {
      fileOf: units.fileOf,
      describe: (unit) => model.get(unit)?.qualifiedName ?? unit,
    })
    : undefined;
  const issues = [...detectIssues(model, {
    rules: config.rules,
    thresholds: { ...DEFAULT_THRESHOLDS, ...config.thresholds },
    entryPoints: config.entryPoints,
    compositionRoots: config.compositionRoots,
    testUses,
  }), ...coupled?.issues ?? []].sort(compareIssues);
  const structure = config.mmi && structureFacts(model, config.mmi, config.compositionRoots);
  if (structure) diagnostics.push(...emptyStructureUnits(structure));
  const modules = modulesSection(model, manifestFacts, architecture, config, declaredEntryFiles(manifests.files, sourcePaths));
  const toolVersion = await dependencies.toolVersion();
  const fingerprint = configFingerprint(config);
  const data = reportData(model, issues, diagnostics, unmatched, {
    toolVersion,
    configFingerprint: fingerprint,
    schemaVersion: 3,
    ...(coverage.sources.length > 0 && { coverage: coverage.sources }),
    ...(coupled && { history: { ...coupled.analysis.window, commits: coupled.analysis.commitsCounted } }),
  });
  const reportPath = path.resolve(repoRoot, config.output);
  await writeReport(reportPath, renderReport(createReportRenderer(await dependencies.loadViewerAssets()), data, discovery.files.length));
  return {
    reportPath, issueCounts: countByKind(issues), diagnosticsCount: diagnostics.length, coverageUsed: coverage.sources.length > 0,
    coverage: coverage.sources, coverageDiagnostics: coverage.diagnostics,
    issues: withLocations(model, issues), toolVersion, configFingerprint: fingerprint, ...(structure && { structure }),
    dependencyMetrics: dependencyMetrics(model, config.compositionRoots),
    modules,
    coupling: coupled?.analysis ?? { notMeasured: history.status === 'not-measured' ? history.reason : 'not measured' },
    unmatchedNames: unmatched,
  };
}

/** The alias sources together, or nothing when none of them found anything to resolve through. */
function someAliases(
  configured: TsModuleAliases | undefined, scoped: readonly ScopedAliases[], packages: readonly WorkspacePackage[],
): TsModuleAliases | undefined {
  if (!configured && scoped.length === 0 && packages.length === 0) return undefined;
  return {
    ...(configured ?? { paths: [] }),
    ...(scoped.length > 0 && { scoped }),
    ...(packages.length > 0 && { packages }),
  };
}

function largeRepoWarning(repoRoot: string, fileCount: number): string {
  return `Found ${fileCount.toLocaleString('en-US')} source files under ${repoRoot}. Is this the project folder you meant? `
    + `Large folders take a long time; narrow them with "root", "include" or "exclude" in ${CONFIG_FILE_NAME}.`;
}

/** JavaScript strings top out around 512 MB; past that the report cannot be built as one HTML file */
function renderReport(renderer: ReturnType<typeof createReportRenderer>, data: ReportData, fileCount: number): string {
  try {
    return renderer.render(data);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new UserFacingError(`The report for ${fileCount.toLocaleString('en-US')} files is too large to write as one HTML file. `
      + `Analyze a smaller folder, or narrow "root", "include" or "exclude" in ${CONFIG_FILE_NAME}.`, { cause: error });
  }
}

/** A mistyped repo path must fail, not silently produce an empty report in a new folder */
async function assertDirectory(repoRoot: string): Promise<void> {
  const found = await stat(repoRoot).catch(() => undefined);
  if (!found?.isDirectory()) throw new UserFacingError(`Repository folder not found: ${repoRoot}`);
}

/** Only ever replaces a previous report: any other file at the output path is left untouched */
async function writeReport(reportPath: string, html: string): Promise<void> {
  const existing = await readFile(reportPath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw fileSystemError('read existing file at', reportPath, error);
  });
  if (existing !== undefined && !existing.includes(GENERATOR_META)) {
    throw new UserFacingError(`Refusing to overwrite ${reportPath}: it is not an Application Viewer report. Choose a different "output" in ${CONFIG_FILE_NAME}.`);
  }
  try {
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, html);
  } catch (error) {
    throw fileSystemError('write the report to', reportPath, error);
  }
}

function routingOf(analyzers: readonly LanguageAnalyzer[]): Map<string, LanguageAnalyzer['language']> {
  return new Map(analyzers.flatMap((analyzer) => analyzer.extensions.map((extension) => [extension, analyzer.language] as const)));
}

/**
 * Manifests decide which convention packs apply; the analyzers collect the calls those packs listen for while
 * building the code model, and the packs turn the calls into the facts behind the Context and Container levels.
 * Test files are analyzed with the code so their calls resolve, but only what they use leaves the analysis: their
 * declarations, links and WordPress calls never reach the model or the architecture.
 */
async function analyze(
  discovery: { files: readonly SourceFile[]; testFiles: readonly SourceFile[] }, manifestFiles: readonly ManifestFile[],
  analyzers: readonly LanguageAnalyzer[], config: ViewerConfig, coverage: CoverageData,
) {
  const { files, testFiles } = discovery;
  const manifests = readManifests(manifestFiles, files.filter((file) => file.language === 'php'));
  const packs = selectPacks(manifests.facts);
  const patterns = packs.flatMap((pack) => pack.callPatterns);
  const testPaths = new Set(testFiles.map((file) => file.path));
  const { builder, testUses } = withTestFilter(createModelBuilder(), testPaths);
  const diagnostics: ParseDiagnostic[] = [...manifests.diagnostics];
  const calls: CallSiteFact[] = [];
  for (const analyzer of analyzers) {
    const result = await analyzer.analyze([...files, ...testFiles].filter((file) => file.language === analyzer.language), builder, patterns);
    diagnostics.push(...result.diagnostics);
    calls.push(...result.calls.filter((call) => !testPaths.has(call.location.path)));
  }
  const architecture = interpretAll(packs, { manifests: manifests.facts, calls, files: files.map(({ path: filePath, language }) => ({ path: filePath, language })) });
  const model = builder.freeze(config.modules, { ...(coverage.lookup && { coverage: coverage.lookup }), architecture, system: config.system });
  const unmatched = unmatchedNames(model, config);
  diagnostics.push(
    ...unknownRuleModules(config, model),
    ...unknownSystemNames(config.system, architecture, model),
    ...unmatched.map(({ message }) => ({ path: CONFIG_FILE_NAME, message })),
    ...strandedSiblings(files.map((file) => file.path), config.modules),
  );
  return { model, diagnostics, architecture, manifestFacts: manifests.facts, testUses: testUses(), unmatched };
}

/** Without test files the analyzers write straight to the builder, so a repo with no `tests` setting is analyzed exactly as before */
function withTestFilter(builder: ModelBuilder, testPaths: ReadonlySet<string>): { builder: ModelBuilder; testUses(): ReadonlySet<ElementId> } {
  if (testPaths.size === 0) return { builder, testUses: () => new Set() };
  return createTestUseFilter(builder, (filePath) => testPaths.has(filePath));
}

/**
 * Modules the repository declares, or the ones its own shape declares for it, and how well each boundary holds.
 * Runs on every repository: unlike the MMI it needs nothing written down, so a repository with no description of
 * itself still gets measured.
 */
function modulesSection(
  model: CodeModel, manifests: readonly ManifestFact[], architecture: ArchitectureFacts, config: ViewerConfig,
  declaredEntries: readonly string[],
): ModulesSection {
  const declared = config.mmi?.domainModules ?? [];
  const candidates = detectModules(model, manifests, declared, { minUnits: DEFAULT_MIN_UNITS });
  if (candidates.length === 0) {
    return { notMeasured: codeUnits(model).length === 0 ? 'no code units to group into modules' : `no folder holds ${DEFAULT_MIN_UNITS} or more code units` };
  }
  const surfaces = resolveSurfaces(model, candidates, architecture, declared, declaredEntries);
  return { ...moduleFacts(model, candidates, surfaces, config.compositionRoots), comparison: compareClusters(model, candidates, config.compositionRoots) };
}

/** A typo in a rule's module name would otherwise silently disable the rule */
function unknownRuleModules(config: ViewerConfig, model: CodeModel): ParseDiagnostic[] {
  const moduleNames = new Set(model.elements.filter((element) => element.kind === 'module').map((module) => module.name));
  return config.rules.flatMap((rule) => [rule.from, ...rule.mustNotDependOn]
    .filter((name) => !moduleNames.has(name))
    .map((name) => ({ path: CONFIG_FILE_NAME, message: `Rule "${rule.id}" names module "${name}", which does not exist; the rule cannot match it` })));
}

/** A domain module, layer or pattern that matches no code is most likely a mistyped glob or name */
function emptyStructureUnits(structure: StructureFacts): ParseDiagnostic[] {
  const sections = { domainModules: 'domain module', layers: 'layer', patterns: 'pattern' } as const;
  return Object.entries(sections).flatMap(([key, label]) => structure[key as keyof typeof sections]
    .filter((group) => group.units === 0)
    .map((group) => ({ path: CONFIG_FILE_NAME, message: `MMI ${label} "${group.name}" matches no code; check its globs or names` })));
}

function reportData(
  model: CodeModel, issues: Issue[], diagnostics: ParseDiagnostic[], unmatched: UnmatchedName[], run: ReportData['run'],
): ReportData {
  return {
    run,
    elements: [...model.elements],
    relationships: [...model.relationships],
    moduleRollups: [...model.moduleRollups],
    fileRollups: [...model.fileRollups],
    containerRollups: [...model.containerRollups],
    contextRollups: [...model.contextRollups],
    issues,
    diagnostics,
    unmatchedNames: unmatched,
  };
}

function countByKind(issues: readonly Issue[]): Record<Issue['kind'], number> {
  const counts: Record<Issue['kind'], number> = { cycle: 0, 'boundary-violation': 0, 'complexity-hotspot': 0, 'change-risk': 0, 'dead-code': 0, 'unmatched-endpoint': 0, 'hidden-coupling': 0, 'test-only': 0 };
  for (const issue of issues) counts[issue.kind]++;
  return counts;
}
