import path from 'node:path';
import { ViewerNotBuiltError } from '../adapters/renderer/viewer-assets.ts';
import { CONFIG_FILE_NAME, ConfigError } from './config.ts';
import { UserFacingError } from './errors.ts';
import { DEFAULT_DEPENDENCIES, run } from './run.ts';
import type { RunDependencies, RunSummary } from './run.ts';

export const USAGE = `Usage: application-viewer [repo-root]

Analyzes the PHP and JS/TS code under repo-root (default: the current directory) and writes
a self-contained HTML report. Settings are read from ${CONFIG_FILE_NAME} in repo-root, if present.

Options:
  --json           Print the summary as JSON (counts and every issue) instead of text
  -h, --help       Show this help
  -v, --version    Show the tool version`;

export const EXIT_SUCCESS = 0;
export const EXIT_FAILURE = 1;

export interface CliOutput { stdout(text: string): void; stderr(text: string): void; }

/** Exit code 0 whenever a report is written — issues never fail the run; 1 for anything the user must fix */
export async function main(args: readonly string[], output: CliOutput, dependencies: RunDependencies = DEFAULT_DEPENDENCIES): Promise<number> {
  if (args.includes('-h') || args.includes('--help')) return succeed(output, USAGE);
  if (args.includes('-v') || args.includes('--version')) return succeed(output, await dependencies.toolVersion());
  const json = args.includes('--json');
  const rest = args.filter((arg) => arg !== '--json');
  if (rest.length > 1 || rest.some((arg) => arg.startsWith('-'))) return fail(output, `Unexpected arguments: ${args.join(' ')}\n\n${USAGE}`);

  try {
    const warn = (text: string) => output.stderr(`Warning: ${text}\n`);
    const summary = await run(path.resolve(rest[0] ?? '.'), dependencies, { warn });
    return succeed(output, json ? summaryJson(summary) : summaryText(summary));
  } catch (error) {
    if (error instanceof ConfigError || error instanceof ViewerNotBuiltError || error instanceof UserFacingError) return fail(output, error.message);
    const detail = error instanceof Error ? error.message : String(error);
    return fail(output, `Unexpected error: ${detail}\nPlease report this with the command you ran.`);
  }
}

/** For other tools (e.g. a code quality audit): stable field names, versioned separately from the report's data */
/** 2: adds `structure` when the config has an "mmi" section. 3: adds `coupling`. 4: adds `test-only` issues and `unmatchedNames`.
 *  5: adds each issue's `locations`. 6: adds `coverage` and `coverageDiagnostics` */
export const SUMMARY_JSON_SCHEMA_VERSION = 6;

function summaryJson(summary: RunSummary): string {
  return JSON.stringify({ schemaVersion: SUMMARY_JSON_SCHEMA_VERSION, ...summary });
}

function summaryText(summary: RunSummary): string {
  const counts = summary.issueCounts;
  return [
    `Report written to ${summary.reportPath}`,
    `  ${counts.cycle} circular dependencies, ${counts['boundary-violation']} boundary violations,`,
    `  ${counts['complexity-hotspot']} complexity hotspots, ${counts['dead-code']} dead-code findings`
      + (counts['test-only'] > 0 ? `, ${counts['test-only']} used only by tests` : ''),
    ...summary.unmatchedNames.map(({ setting, name }) => `  "${setting}" names ${name}, which matches no code: fix the name, or its code may show as dead`),
    ...(summary.coverageUsed ? [`  ${counts['change-risk']} change-risk (CRAP) findings`] : []),
    ...(counts['unmatched-endpoint'] > 0 ? [`  ${counts['unmatched-endpoint']} unmatched REST endpoints`] : []),
    ...('notMeasured' in summary.coupling ? [] : [`  ${summary.coupling.counts.hidden} hidden couplings, ${summary.coupling.counts.confirmed} confirmed, ${summary.coupling.counts.stable} stable`]),
    ...(summary.diagnosticsCount > 0 ? [`  ${summary.diagnosticsCount} warnings (see the Warnings tab in the report)`] : []),
  ].join('\n');
}

function succeed(output: CliOutput, text: string): number {
  output.stdout(`${text}\n`);
  return EXIT_SUCCESS;
}

function fail(output: CliOutput, text: string): number {
  output.stderr(`${text}\n`);
  return EXIT_FAILURE;
}
