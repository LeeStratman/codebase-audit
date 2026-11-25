import type { ElementId, ElementKind } from '../core/model/index.ts';
import type { ReportIndex } from './report-index.ts';
import { currentStep, startTrail, stepTo } from './trail.ts';
import type { Trail } from './trail.ts';
import { isExternal, isInInterface } from './visible-graph.ts';
import type { VisibilityOptions } from './visible-graph.ts';

/** Focusing on one box at a time: the steps taken, and the boxes that were open before, to open again on leaving */
export interface Exploration {
  readonly trail: Trail;
  readonly expandedBefore: ReadonlySet<ElementId>;
}

export type ExplorationKey = 'focus' | 'back' | 'leave';

/** Drawn as rows inside their class, so a focus on one lands on the class */
const MEMBER_KINDS: ReadonlySet<ElementKind> = new Set(['method', 'property']);

/** The box drawn for an element: itself, or the class a method or property is listed in */
export function focusTarget(index: ReportIndex, id: ElementId): ElementId {
  return index.ancestorsOrSelf(id).find((candidate) => !MEMBER_KINDS.has(index.element(candidate)!.kind)) ?? id;
}

/**
 * Moves the focus to a box. From the full diagram the trail starts at `from` (the selected box, so Back returns to
 * it) and the open boxes are remembered; while focusing it is a step along the trail.
 */
export function stepTowards(index: ReportIndex, exploration: Exploration | undefined, expanded: ReadonlySet<ElementId>, from: ElementId, to: ElementId): Exploration {
  const started = exploration ?? { trail: startTrail(focusTarget(index, from)), expandedBefore: new Set(expanded) };
  return withTrail(started, stepTo(started.trail, focusTarget(index, to)));
}

/** The same exploration on another trail (back, jump); unchanged when the trail is */
export function withTrail(exploration: Exploration, trail: Trail): Exploration {
  return trail === exploration.trail ? exploration : { ...exploration, trail };
}

/** Leaving focus: the boxes to open again, and the box to bring into view */
export function leave(exploration: Exploration): { expanded: Set<ElementId>; reveal: ElementId } {
  return { expanded: new Set(exploration.expandedBefore), reveal: currentStep(exploration.trail) };
}

/** While focusing, choosing a neighbour steps to it; a frame or the focused box itself is only selected */
export function isStep(exploration: Exploration | undefined, id: ElementId, framed: boolean): boolean {
  return exploration !== undefined && !framed && id !== currentStep(exploration.trail);
}

/** True when the visibility options hide the focused box itself, so the focus picture would be empty */
export function hidesFocus(index: ReportIndex, exploration: Exploration, visibility: VisibilityOptions): boolean {
  const current = currentStep(exploration.trail);
  return (!visibility.showExternal && isExternal(index, current)) || (!visibility.showInterfaces && isInInterface(index, current));
}

/** F focuses on the selected box; while focusing, Backspace or Alt+← goes back and Esc leaves */
export function explorationKey(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey'>, focusing: boolean, hasSelection: boolean,
): ExplorationKey | undefined {
  if (event.ctrlKey || event.metaKey) return undefined;
  if ((event.key === 'f' || event.key === 'F') && !event.altKey && hasSelection) return 'focus';
  if (!focusing) return undefined;
  if (event.key === 'Backspace' || (event.altKey && event.key === 'ArrowLeft')) return 'back';
  if (event.key === 'Escape') return 'leave';
  return undefined;
}
