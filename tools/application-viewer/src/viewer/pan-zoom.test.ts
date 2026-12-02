import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { interpolateView, placeAlong, wheelZoomFactor } from './pan-zoom.ts';

describe('placeAlong', () => {
  it('centres a region that fits on screen at the given scale', () => {
    assert.equal(placeAlong(100, 200, 1000, 1), 300);
  });

  it('puts the start of a region too large to fit at the margin, so it is read from the beginning', () => {
    assert.equal(placeAlong(100, 2000, 1000, 1), 24 - 100);
  });

  it('accounts for the scale on both the region and its offset', () => {
    assert.equal(placeAlong(100, 200, 1000, 2), (1000 - 400) / 2 - 200);
  });
});

describe('wheelZoomFactor', () => {
  it('zooms in for a scroll up and out for a scroll down, by the same amount', () => {
    const zoomIn = wheelZoomFactor({ deltaY: -50, deltaMode: 0, ctrlKey: false });
    const zoomOut = wheelZoomFactor({ deltaY: 50, deltaMode: 0, ctrlKey: false });

    assert.ok(zoomIn > 1 && zoomOut < 1);
    assert.ok(Math.abs(zoomIn * zoomOut - 1) < 1e-12);
  });

  it('treats a scroll reported in lines like the same distance in pixels', () => {
    assert.equal(wheelZoomFactor({ deltaY: 3, deltaMode: 1, ctrlKey: false }), wheelZoomFactor({ deltaY: 48, deltaMode: 0, ctrlKey: false }));
  });

  it('caps one event, so a mouse reporting a whole page per notch does not jump the zoom', () => {
    assert.equal(wheelZoomFactor({ deltaY: 1, deltaMode: 2, ctrlKey: false }), wheelZoomFactor({ deltaY: 120, deltaMode: 0, ctrlKey: false }));
  });

  it('zooms further per pixel for a trackpad pinch, which reports much smaller deltas', () => {
    assert.ok(wheelZoomFactor({ deltaY: -5, deltaMode: 0, ctrlKey: true }) > wheelZoomFactor({ deltaY: -5, deltaMode: 0, ctrlKey: false }));
  });
});

describe('interpolateView', () => {
  const from = { x: 0, y: 0, scale: 0.25 };
  const to = { x: 400, y: -200, scale: 1 };

  it('starts at the first view and ends at the second', () => {
    assert.deepEqual([interpolateView(from, to, 0), interpolateView(from, to, 1)], [from, to]);
  });

  it('changes scale geometrically, so halfway is the geometric mean', () => {
    assert.equal(interpolateView(from, to, 0.5).scale, 0.5);
  });

  it('moves the offset in step with the scale', () => {
    const halfway = interpolateView(from, to, 0.5);

    assert.ok(Math.abs(halfway.x - 400 / 3) < 1e-9 && Math.abs(halfway.y + 200 / 3) < 1e-9, `${halfway.x}, ${halfway.y}`);
  });

  it('moves the offset evenly when the scale does not change', () => {
    assert.deepEqual(interpolateView({ x: 0, y: 0, scale: 1 }, { x: 100, y: 50, scale: 1 }, 0.5), { x: 50, y: 25, scale: 1 });
  });
});
