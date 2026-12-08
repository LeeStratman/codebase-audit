import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ClassChangeHistory, CouplingUnitId, CouplingUnits, HistorySkipped } from '../../core/detectors/index.ts';
import type { ParseDiagnostic } from '../../core/model/index.ts';

/** The audit's filtered commit history (lib/audit.py change_history); paths are today's, relative to the repo root */
export interface ChangeHistoryFile {
  schemaVersion: 1;
  window: { since: string; until: string };
  /** each commit's changed production files, sweeps and hub files already taken out */
  commits: { sha: string; files: string[] }[];
  skipped: HistorySkipped;
}

export type HistoryResult =
  | { status: 'read'; history: ClassChangeHistory; diagnostics: ParseDiagnostic[] }
  | { status: 'not-measured'; reason: string; diagnostics: ParseDiagnostic[] };

/**
 * Reads the configured history file and turns each commit's files into the units they declare. No file configured
 * is not a problem (the viewer was run on its own); a file that can't be read or isn't one is a warning, and either
 * way coupling is reported as not measured rather than as zero.
 */
export async function readChangeHistory(
  repoRoot: string, analysisRoot: string, configured: string | undefined, units: CouplingUnits,
): Promise<HistoryResult> {
  if (configured === undefined) return { status: 'not-measured', reason: 'no change history: run through the audit, or set "history"', diagnostics: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path.resolve(repoRoot, configured), 'utf8'));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'is not JSON' : `could not be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`;
    return notMeasured(configured, `The change history ${reason}; coupling was not measured`);
  }
  if (!isHistoryFile(parsed)) return notMeasured(configured, 'The change history is not in the expected format (schemaVersion 1); coupling was not measured');

  const commits: Set<CouplingUnitId>[] = [];
  const changeCounts = new Map<CouplingUnitId, number>();
  const sharedFiles = new Set<string>();
  for (const commit of parsed.commits) {
    const changed = new Set<CouplingUnitId>();
    for (const file of commit.files) {
      const modelPath = path.relative(analysisRoot, path.resolve(repoRoot, file)).split(path.sep).join('/');
      if (units.declaresSeveral(modelPath)) sharedFiles.add(modelPath);
      for (const unit of units.unitsOfFile(modelPath)) changed.add(unit);
    }
    if (changed.size === 0) continue;
    commits.push(changed);
    for (const unit of changed) changeCounts.set(unit, (changeCounts.get(unit) ?? 0) + 1);
  }
  return {
    status: 'read',
    history: { window: parsed.window, commits, changeCounts, sharedFiles: [...sharedFiles].sort(), skipped: parsed.skipped },
    diagnostics: [],
  };
}

function notMeasured(configured: string, message: string): HistoryResult {
  return { status: 'not-measured', reason: message, diagnostics: [{ path: configured, message }] };
}

function isHistoryFile(value: unknown): value is ChangeHistoryFile {
  if (typeof value !== 'object' || value === null) return false;
  const file = value as Partial<ChangeHistoryFile>;
  return file.schemaVersion === 1
    && typeof file.window?.since === 'string' && typeof file.window.until === 'string'
    && Array.isArray(file.commits)
    && file.commits.every((commit) => typeof commit?.sha === 'string' && Array.isArray(commit.files) && commit.files.every((f) => typeof f === 'string'))
    && typeof file.skipped === 'object' && file.skipped !== null;
}
