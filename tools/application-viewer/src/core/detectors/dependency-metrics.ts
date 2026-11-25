import { isCodeFile } from '../model/index.ts';
import type { CodeModel, ElementId } from '../model/index.ts';
import { dependencyRollups } from './dependencies.ts';

/** Lakos's Average Component Dependency over the file dependency graph. */
export interface DependencyMetrics {
  /** Every code file, including files with no dependencies. Same set as structure.fileCount. */
  fileCount: number;
  /** Mean over all files of how many files each one reaches through dependencies, itself included.
   *  Always ≥ 1. null when fileCount is 0. */
  acd: number | null;
  /** acd / fileCount, a fraction in (0, 1]. null when fileCount is 0. */
  relativeAcd: number | null;
}

/**
 * Uses the same file graph as the file-cycle detector, so 'triggers' links and composition roots' wiring are left out
 * in the same way and "files in cycles" and ACD describe one graph. Each file counts itself, as in Lakos's definition.
 */
export function dependencyMetrics(model: CodeModel, compositionRoots: readonly string[]): DependencyMetrics {
  const files = model.elements.filter(isCodeFile).map((file) => file.id);
  if (files.length === 0) return { fileCount: 0, acd: null, relativeAcd: null };

  const counted = new Set(files);
  const dependsOn = new Map<ElementId, ElementId[]>();
  for (const { from, to } of dependencyRollups(model, model.fileRollups, compositionRoots)) {
    if (!counted.has(from) || !counted.has(to)) continue;
    const targets = dependsOn.get(from) ?? [];
    targets.push(to);
    dependsOn.set(from, targets);
  }

  const cumulative = files.reduce((total, file) => total + reachableCount(file, dependsOn), 0);
  const acd = cumulative / files.length;
  return { fileCount: files.length, acd, relativeAcd: acd / files.length };
}

/** How many files `start` reaches, itself included (breadth-first, so deep chains cannot overflow the stack) */
function reachableCount(start: ElementId, dependsOn: ReadonlyMap<ElementId, readonly ElementId[]>): number {
  const seen = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    for (const next of dependsOn.get(queue[head]!) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen.size;
}
