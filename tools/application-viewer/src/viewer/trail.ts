import type { ElementId } from '../core/model/index.ts';

/** A walk through the diagram, one focused box per step; `position` is the step on screen */
export interface Trail { readonly steps: readonly ElementId[]; readonly position: number; }

export function startTrail(id: ElementId): Trail {
  return { steps: [id], position: 0 };
}

/** Like browser history: stepping somewhere after going back drops the steps that were ahead */
export function stepTo(trail: Trail, id: ElementId): Trail {
  if (currentStep(trail) === id) return trail;
  return { steps: [...trail.steps.slice(0, trail.position + 1), id], position: trail.position + 1 };
}

export function back(trail: Trail): Trail {
  return jumpTo(trail, trail.position - 1);
}

export function jumpTo(trail: Trail, position: number): Trail {
  const clamped = Math.min(Math.max(position, 0), trail.steps.length - 1);
  return clamped === trail.position ? trail : { ...trail, position: clamped };
}

export function currentStep(trail: Trail): ElementId {
  return trail.steps[trail.position]!;
}
