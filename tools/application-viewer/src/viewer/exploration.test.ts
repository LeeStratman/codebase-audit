import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { libraryElementId, moduleElementId } from '../core/model/index.ts';
import type { ElementId } from '../core/model/index.ts';
import { explorationKey, focusTarget, hidesFocus, isStep, leave, stepTowards, withTrail } from './exploration.ts';
import { PRICEABLE, SHOP, shopIndex, shopWithInterfaceIndex } from './test-support/report-fixture.ts';
import { back, currentStep } from './trail.ts';

const OPEN: ReadonlySet<ElementId> = new Set([moduleElementId('php', 'shop')]);
const NO_KEYS = { altKey: false, ctrlKey: false, metaKey: false };

describe('focusTarget', () => {
  it('lands a method on its class', () => {
    assert.equal(focusTarget(shopIndex(), SHOP.cartAdd.id), SHOP.cart.id);
  });

  it('keeps a box as itself', () => {
    assert.equal(focusTarget(shopIndex(), SHOP.cartFile.id), SHOP.cartFile.id);
  });
});

describe('stepTowards', () => {
  it('starts the trail at the selected box, so Back returns to it', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.priceFile.id);

    assert.deepEqual(exploration.trail.steps, [SHOP.cartFile.id, SHOP.priceFile.id]);
  });

  it('remembers the boxes open before focus began', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

    assert.deepEqual([...exploration.expandedBefore], [...OPEN]);
  });

  it('keeps its own copy of the open boxes', () => {
    const expanded = new Set(OPEN);
    const exploration = stepTowards(shopIndex(), undefined, expanded, SHOP.cartFile.id, SHOP.cartFile.id);
    expanded.clear();

    assert.equal(exploration.expandedBefore.size, 1);
  });

  it('focusing on the selected box itself makes a one-step trail', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

    assert.deepEqual(exploration.trail.steps, [SHOP.cartFile.id]);
  });

  it('steps along an existing trail and keeps what was open before it began', () => {
    const started = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

    const stepped = stepTowards(shopIndex(), started, new Set(), SHOP.priceFile.id, SHOP.priceFile.id);

    assert.deepEqual({ steps: stepped.trail.steps, open: [...stepped.expandedBefore] }, { steps: [SHOP.cartFile.id, SHOP.priceFile.id], open: [...OPEN] });
  });

  it('steps to the class of a method', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.format.id, SHOP.cartAdd.id);

    assert.equal(currentStep(exploration.trail), SHOP.cart.id);
  });
});

describe('withTrail', () => {
  it('returns the same exploration when the trail does not change', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

    assert.equal(withTrail(exploration, back(exploration.trail)), exploration);
  });
});

describe('leave', () => {
  it('opens the boxes open before focus and reveals the last focused box', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.priceFile.id);

    const { expanded, reveal } = leave(exploration);

    assert.deepEqual({ expanded: [...expanded], reveal }, { expanded: [...OPEN], reveal: SHOP.priceFile.id });
  });
});

describe('isStep', () => {
  const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

  it('steps to a neighbour while focusing', () => {
    assert.equal(isStep(exploration, SHOP.priceFile.id, false), true);
  });

  it('only selects a frame', () => {
    assert.equal(isStep(exploration, moduleElementId('php', 'shop'), true), false);
  });

  it('only selects the focused box', () => {
    assert.equal(isStep(exploration, SHOP.cartFile.id, false), false);
  });

  it('only selects when not focusing', () => {
    assert.equal(isStep(undefined, SHOP.priceFile.id, false), false);
  });
});

describe('hidesFocus', () => {
  it('is true when outside code is hidden and the focus is on a library', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, libraryElementId('php', '(global)'), libraryElementId('php', '(global)'));

    assert.equal(hidesFocus(shopIndex(), exploration, { showExternal: false, showInterfaces: true }), true);
  });

  it('is true when interfaces are hidden and the focus is on an interface', () => {
    const exploration = stepTowards(shopWithInterfaceIndex(), undefined, OPEN, PRICEABLE.priceable.id, PRICEABLE.priceable.id);

    assert.equal(hidesFocus(shopWithInterfaceIndex(), exploration, { showExternal: true, showInterfaces: false }), true);
  });

  it('is false for a box in your own code', () => {
    const exploration = stepTowards(shopIndex(), undefined, OPEN, SHOP.cartFile.id, SHOP.cartFile.id);

    assert.equal(hidesFocus(shopIndex(), exploration, { showExternal: false, showInterfaces: false }), false);
  });
});

describe('explorationKey', () => {
  it('focuses on F when something is selected', () => {
    assert.equal(explorationKey({ ...NO_KEYS, key: 'f' }, false, true), 'focus');
  });

  it('ignores F when nothing is selected', () => {
    assert.equal(explorationKey({ ...NO_KEYS, key: 'F' }, false, false), undefined);
  });

  it('goes back on Backspace and Alt+← only while focusing', () => {
    const keys = [{ ...NO_KEYS, key: 'Backspace' }, { ...NO_KEYS, altKey: true, key: 'ArrowLeft' }];

    assert.deepEqual([...keys.map((key) => explorationKey(key, true, true)), ...keys.map((key) => explorationKey(key, false, true))], ['back', 'back', undefined, undefined]);
  });

  it('leaves on Escape only while focusing', () => {
    assert.deepEqual([true, false].map((focusing) => explorationKey({ ...NO_KEYS, key: 'Escape' }, focusing, true)), ['leave', undefined]);
  });

  it('leaves plain arrow keys to panning', () => {
    assert.equal(explorationKey({ ...NO_KEYS, key: 'ArrowLeft' }, true, true), undefined);
  });

  it('ignores browser shortcuts such as Cmd+F', () => {
    assert.equal(explorationKey({ ...NO_KEYS, metaKey: true, key: 'f' }, false, true), undefined);
  });
});
