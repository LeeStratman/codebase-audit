import { compareStrings } from '../core/model/ids.ts';
import type { ElementId, ElementKind } from '../core/model/index.ts';
import { involvedElementIds } from './issue-focus.ts';
import type { ReportIndex } from './report-index.ts';

/** The four C4 zoom levels */
export type ViewLevel = 'context' | 'container' | 'component' | 'code';

export const VIEW_LEVELS: readonly { level: ViewLevel; label: string; description: string }[] = [
  { level: 'context', label: 'Context', description: 'The system, the people who use it and the systems around it' },
  { level: 'container', label: 'Containers', description: 'What runs separately: server code, browser scripts, the database' },
  { level: 'component', label: 'Components', description: 'The modules and libraries inside each container' },
  { level: 'code', label: 'Code', description: 'The files, classes and functions inside each module' },
];

/** The boxes each level opens: a level shows the contents of every box of these kinds */
const OPENED_KINDS: Readonly<Record<ViewLevel, ReadonlySet<ElementKind>>> = {
  context: new Set(),
  container: new Set(['system']),
  component: new Set(['system', 'container']),
  code: new Set(['system', 'container', 'module']),
};

/**
 * The kinds a deep level keeps to one open box each, so a real project never lays out everything at once: one
 * container at the component level, one container and one module at the code level
 */
const SINGLE_OPEN_KINDS: Readonly<Record<ViewLevel, ReadonlySet<ElementKind>>> = {
  context: new Set(),
  container: new Set(),
  component: new Set(['container']),
  code: new Set(['container', 'module']),
};

/**
 * Which boxes are open for a level. The deep levels open one container — the one around `within`, else the one with
 * the most files — and, at the code level, one module: the one around `within`, else the one with the most issues
 * inside the chosen container (or anywhere). Ties go to the most files, then the ID.
 */
export function expansionForLevel(index: ReportIndex, level: ViewLevel, within?: ElementId): Set<ElementId> {
  const opened = index.data.elements.filter((element) => OPENED_KINDS[level].has(element.kind) && !SINGLE_OPEN_KINDS[level].has(element.kind));
  const targets = level === 'component' ? [containerFor(index, within)] : level === 'code' ? moduleAndContainerFor(index, within) : [];
  return new Set([...opened.map((element) => element.id), ...targets.filter((id): id is ElementId => id !== undefined)]);
}

/**
 * Opens `ids` and every box around them. At the deep levels, any other open box of a kind the level keeps to one
 * (see SINGLE_OPEN_KINDS) closes, together with everything open inside it.
 */
export function openClosingOthers(index: ReportIndex, level: ViewLevel, expanded: ReadonlySet<ElementId>, ids: readonly ElementId[]): Set<ElementId> {
  const toOpen = new Set(ids.flatMap((id) => index.ancestorsOrSelf(id)));
  const keptToOne = (id: ElementId) => { const kind = index.element(id)?.kind; return kind !== undefined && SINGLE_OPEN_KINDS[level].has(kind); };
  const closing = [...expanded].filter((id) => !toOpen.has(id) && keptToOne(id));
  const isInsideClosing = (id: ElementId) => index.ancestorsOrSelf(id).some((ancestor) => closing.includes(ancestor));
  return new Set([...[...expanded].filter((id) => !isInsideClosing(id)), ...toOpen]);
}

/**
 * What the deep levels show, e.g. "Showing Example Plugin › Admin · 63 of 251 connections · 14 unconnected
 * boxes left out". `counts` is given only when something is hidden; empty at levels that open everything.
 */
export function scopeLine(index: ReportIndex, level: ViewLevel, expanded: ReadonlySet<ElementId>, counts?: { drawn: number; total: number; leftOut?: number }): string {
  const nameOpen = (kind: ElementKind) => [...expanded].map((id) => index.element(id)).filter((element) => element?.kind === kind).map((element) => element!.name).sort(compareStrings);
  const path = [...SINGLE_OPEN_KINDS[level]].map((kind) => nameOpen(kind).join(', ')).filter((names) => names !== '');
  if (path.length === 0) return '';
  const connections = counts && (counts.drawn === counts.total ? ` · all ${counts.total} connections` : ` · ${counts.drawn} of ${counts.total} connections`);
  const leftOut = counts?.leftOut ? ` · ${counts.leftOut} unconnected ${counts.leftOut === 1 ? 'box' : 'boxes'} left out` : '';
  return `Showing ${path.join(' › ')}${connections ?? ''}${leftOut}`;
}

/** A module with more files than this opens one file at a time at the code level: a row of more boxes can't be read */
export const LARGE_MODULE_FILES = 25;

/**
 * Where to start reading a module too large to draw whole: its most-connected file (by file-level relationships in
 * and out, ties by ID). Undefined for a module small enough to draw.
 */
export function largeModuleStart(index: ReportIndex, moduleId: ElementId): ElementId | undefined {
  const files = index.children(moduleId).filter((child) => child.kind === 'file').map((file) => file.id);
  if (files.length <= LARGE_MODULE_FILES) return undefined;
  const connections = new Map<ElementId, number>();
  for (const rollup of index.data.fileRollups) {
    for (const end of [rollup.from, rollup.to]) connections.set(end, (connections.get(end) ?? 0) + rollup.count);
  }
  return [...files].sort((a, b) => (connections.get(b) ?? 0) - (connections.get(a) ?? 0) || compareStrings(a, b))[0];
}

function containerFor(index: ReportIndex, within: ElementId | undefined): ElementId | undefined {
  return enclosingOfKind(index, within, 'container') ?? mostOf(index, ofKind(index, 'container'), () => 0);
}

function moduleAndContainerFor(index: ReportIndex, within: ElementId | undefined): (ElementId | undefined)[] {
  const container = enclosingOfKind(index, within, 'container');
  const candidates = ofKind(index, 'module').filter((id) => container === undefined || index.ancestorsOrSelf(id).includes(container));
  const issues = issueCounts(index);
  const module = enclosingOfKind(index, within, 'module') ?? mostOf(index, candidates, (id) => issues.get(id) ?? 0);
  return module === undefined ? [containerFor(index, within)] : [enclosingOfKind(index, module, 'container'), module];
}

function enclosingOfKind(index: ReportIndex, id: ElementId | undefined, kind: ElementKind): ElementId | undefined {
  return id === undefined ? undefined : index.ancestorsOrSelf(id).find((ancestor) => index.element(ancestor)?.kind === kind);
}

function ofKind(index: ReportIndex, kind: ElementKind): ElementId[] {
  return index.data.elements.filter((element) => element.kind === kind).map((element) => element.id);
}

/** The candidate scoring highest, then holding the most files, then first by ID */
function mostOf(index: ReportIndex, candidates: readonly ElementId[], score: (id: ElementId) => number): ElementId | undefined {
  const files = fileCounts(index);
  return [...candidates].sort((a, b) => score(b) - score(a) || (files.get(b) ?? 0) - (files.get(a) ?? 0) || compareStrings(a, b))[0];
}

function fileCounts(index: ReportIndex): Map<ElementId, number> {
  const counts = new Map<ElementId, number>();
  for (const file of index.data.elements.filter((element) => element.kind === 'file')) {
    for (const ancestor of index.ancestorsOrSelf(file.id)) counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1);
  }
  return counts;
}

/** Issues involving something inside each box, each issue counted once per box */
function issueCounts(index: ReportIndex): Map<ElementId, number> {
  const counts = new Map<ElementId, number>();
  for (const issue of index.data.issues) {
    for (const box of new Set(involvedElementIds(issue, index).flatMap((id) => index.ancestorsOrSelf(id)))) counts.set(box, (counts.get(box) ?? 0) + 1);
  }
  return counts;
}

/**
 * Libraries and external systems are what the context and container levels are about; at the component and code
 * levels their arrows from nearly every module would bury the structure of your own code
 */
export function showsOutsideCode(level: ViewLevel): boolean {
  return level === 'context' || level === 'container';
}

/**
 * The shallowest level whose open boxes include everything around the element, e.g. a module's at the component
 * level; anything inside a file or class needs the code level (and its box opened by hand)
 */
export function levelShowing(index: ReportIndex, id: ElementId): ViewLevel {
  const around = index.ancestorsOrSelf(id).slice(1).map((ancestor) => index.element(ancestor)!.kind);
  return VIEW_LEVELS.find(({ level }) => around.every((kind) => OPENED_KINDS[level].has(kind)))?.level ?? 'code';
}

/** The highest level that shows more than one box, so the first view is never a single box */
export function initialLevel(index: ReportIndex): ViewLevel {
  const count = (kind: ElementKind) => index.data.elements.filter((element) => element.kind === kind).length;
  if (index.roots.length > 1) return 'context';
  if (count('container') > 1) return 'container';
  if (count('module') > 1) return 'component';
  return 'code';
}
