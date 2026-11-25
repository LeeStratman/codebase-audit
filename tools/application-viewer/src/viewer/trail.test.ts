import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ElementId } from '../core/model/index.ts';
import { back, currentStep, jumpTo, startTrail, stepTo } from './trail.ts';

const [A, B, C, D] = ['a', 'b', 'c', 'd'] as ElementId[];

describe('trail', () => {
  it('starts at the focused box', () => {
    assert.deepEqual(startTrail(A!), { steps: [A], position: 0 });
  });

  it('adds each step and moves to it', () => {
    const trail = stepTo(stepTo(startTrail(A!), B!), C!);

    assert.deepEqual({ steps: trail.steps, current: currentStep(trail) }, { steps: [A, B, C], current: C });
  });

  it('ignores a step to the box already in focus', () => {
    const trail = startTrail(A!);

    assert.equal(stepTo(trail, A!), trail);
  });

  it('goes back one step and keeps the steps ahead until a new step is taken', () => {
    const walked = stepTo(stepTo(startTrail(A!), B!), C!);

    const wentBack = back(walked);

    assert.deepEqual({ current: currentStep(wentBack), steps: wentBack.steps }, { current: B, steps: [A, B, C] });
  });

  it('drops the steps ahead when stepping somewhere new after going back', () => {
    const walked = back(stepTo(stepTo(startTrail(A!), B!), C!));

    assert.deepEqual(stepTo(walked, D!).steps, [A, B, D]);
  });

  it('stays at the first step when going back from it', () => {
    const trail = startTrail(A!);

    assert.equal(back(trail), trail);
  });

  it('jumps to an earlier step, clamping out-of-range positions', () => {
    const walked = stepTo(stepTo(startTrail(A!), B!), C!);

    assert.deepEqual([jumpTo(walked, 0), jumpTo(walked, 9), jumpTo(walked, -3)].map(currentStep), [A, C, A]);
  });
});
