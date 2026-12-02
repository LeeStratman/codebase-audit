export interface Bounds { x: number; y: number; width: number; height: number; }

/**
 * Sent by every view change. A gesture or an animation sends 'moving' once when it starts and 'settled' when it
 * ends; a change made in one go (fit, a zoom button, an arrow key) sends 'settled' alone.
 */
export type ViewMotion =
  | { phase: 'moving' }
  | { phase: 'settled'; scale: number };

export interface PanZoomOptions {
  onMotion(motion: ViewMotion): void;
}

export interface PanZoom {
  fit(width: number, height: number): void;
  centerOn(x: number, y: number): void;
  /** Pans just enough to show diagram-space bounds that are (partly) off screen */
  ensureVisible(bounds: Bounds): void;
  /**
   * Fits diagram-space bounds on screen, but never below READABLE_SCALE: a region too large for that is shown from its
   * top-left corner, so its labels can be read and the reader pans from there. `animate` moves there over a moment
   * instead of jumping, unless the reader prefers reduced motion.
   */
  showRegion(bounds: Bounds, options?: { animate?: boolean }): void;
  zoomBy(factor: number): void;
  panBy(dx: number, dy: number): void;
}

/** What a wheel event asks for; `deltaMode` is the DOM's 0 = pixels, 1 = lines, 2 = pages */
export interface WheelInput { deltaY: number; deltaMode: 0 | 1 | 2; ctrlKey: boolean; }

/** Zoomed out far enough that a whole large diagram fits; detail levels keep it legible down here */
const MIN_SCALE = 0.05;
const MAX_SCALE = 3;
const MAX_FIT_SCALE = 1.25;
/** The smallest zoom at which box names stay legible */
const READABLE_SCALE = 0.8;
/** Per pixel of mouse-wheel or two-finger scroll */
const WHEEL_ZOOM_STEP = 0.0015;
/** Per pixel of trackpad pinch, which browsers report as small ctrl+wheel deltas */
const PINCH_ZOOM_STEP = 0.01;
/** A mouse that reports a whole page per notch must not jump the zoom from one end to the other */
const MAX_WHEEL_PIXELS = 120;
const LINE_PIXELS = 16;
const PAGE_PIXELS = 800;
const DRAG_THRESHOLD = 4;
const VISIBLE_MARGIN = 24;
const PRIMARY_BUTTON = 0;
/** How long input must pause before the view counts as settled */
const SETTLE_DELAY_MS = 150;
const ANIMATION_MS = 250;

interface View { x: number; y: number; scale: number; }
interface Drag { pointerId: number; startX: number; startY: number; viewX: number; viewY: number; moving: boolean; }

/**
 * Drag anywhere (except a box's expand toggle) to pan; scroll or pinch to zoom around the cursor. A press only becomes
 * a drag after it moves past a small threshold, so clicks and double-clicks on boxes keep working. Input only updates
 * the view; the transform is written at most once per animation frame, however many events arrive in it.
 */
export function attachPanZoom(svgElement: SVGSVGElement, viewport: SVGGElement, options: PanZoomOptions): PanZoom {
  const view: View = { x: 0, y: 0, scale: 1 };
  let drag: Drag | undefined;
  let frame: number | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let moving = false;
  let animation: number | undefined;

  const write = () => {
    frame = undefined;
    viewport.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.scale})`);
  };
  const writeNextFrame = () => { frame ??= requestAnimationFrame(write); };
  const writeNow = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    write();
  };
  const settle = () => {
    settleTimer = undefined;
    moving = false;
    options.onMotion({ phase: 'settled', scale: view.scale });
  };
  /** Gesture input: 'moving' on the first event, 'settled' once input pauses */
  const gestureStep = () => {
    stopAnimation();
    if (!moving) {
      moving = true;
      options.onMotion({ phase: 'moving' });
    }
    clearTimeout(settleTimer);
    settleTimer = setTimeout(settle, SETTLE_DELAY_MS);
    writeNextFrame();
  };
  /** A change made in one go: drawn now and settled now */
  const jump = () => {
    stopAnimation();
    clearTimeout(settleTimer);
    writeNow();
    settle();
  };
  const stopAnimation = () => {
    if (animation !== undefined) cancelAnimationFrame(animation);
    animation = undefined;
  };
  const animateTo = (target: View) => {
    stopAnimation();
    clearTimeout(settleTimer);
    const from = { ...view };
    const start = performance.now();
    if (!moving) {
      moving = true;
      options.onMotion({ phase: 'moving' });
    }
    const tick = (now: number) => {
      const t = easeInOut(Math.min(1, (now - start) / ANIMATION_MS));
      Object.assign(view, interpolateView(from, target, t));
      write();
      if (t < 1) animation = requestAnimationFrame(tick);
      else {
        animation = undefined;
        settle();
      }
    };
    animation = requestAnimationFrame(tick);
  };

  const zoomAround = (screenX: number, screenY: number, nextScale: number) => {
    const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    view.x = screenX - ((screenX - view.x) * scale) / view.scale;
    view.y = screenY - ((screenY - view.y) * scale) / view.scale;
    view.scale = scale;
  };

  svgElement.addEventListener('wheel', (event) => {
    event.preventDefault();
    const bounds = svgElement.getBoundingClientRect();
    zoomAround(event.clientX - bounds.left, event.clientY - bounds.top, view.scale * wheelZoomFactor(event as WheelEvent & WheelInput));
    gestureStep();
  }, { passive: false });

  svgElement.addEventListener('pointerdown', (event) => {
    if (event.button !== PRIMARY_BUTTON || (event.target as Element).closest('.toggle')) return;
    drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, viewX: view.x, viewY: view.y, moving: false };
  });
  svgElement.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moving && Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    if (!drag.moving) {
      drag.moving = true;
      svgElement.setPointerCapture(event.pointerId);
    }
    view.x = drag.viewX + dx;
    view.y = drag.viewY + dy;
    gestureStep();
  });
  svgElement.addEventListener('pointerup', () => {
    if (drag?.moving) suppressNextClick(svgElement);
    drag = undefined;
  });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) svgElement.addEventListener(type, () => { drag = undefined; });

  return {
    fit(width, height) {
      const bounds = svgElement.getBoundingClientRect();
      view.scale = clamp(Math.min(bounds.width / Math.max(width, 1), bounds.height / Math.max(height, 1)), MIN_SCALE, MAX_FIT_SCALE);
      view.x = (bounds.width - width * view.scale) / 2;
      view.y = (bounds.height - height * view.scale) / 2;
      jump();
    },
    centerOn(x, y) {
      const bounds = svgElement.getBoundingClientRect();
      view.x = bounds.width / 2 - x * view.scale;
      view.y = bounds.height / 2 - y * view.scale;
      jump();
    },
    ensureVisible(target) {
      const bounds = svgElement.getBoundingClientRect();
      const left = view.x + target.x * view.scale;
      const top = view.y + target.y * view.scale;
      const right = left + target.width * view.scale;
      const bottom = top + target.height * view.scale;
      const dx = overflowShift(left, right, bounds.width);
      const dy = overflowShift(top, bottom, bounds.height);
      if (dx === 0 && dy === 0) return;
      view.x += dx;
      view.y += dy;
      jump();
    },
    showRegion(target, { animate = false } = {}) {
      const bounds = svgElement.getBoundingClientRect();
      const room = { width: bounds.width - 2 * VISIBLE_MARGIN, height: bounds.height - 2 * VISIBLE_MARGIN };
      const scale = clamp(Math.min(room.width / Math.max(target.width, 1), room.height / Math.max(target.height, 1)), READABLE_SCALE, MAX_FIT_SCALE);
      const next = { scale, x: placeAlong(target.x, target.width, bounds.width, scale), y: placeAlong(target.y, target.height, bounds.height, scale) };
      if (animate && !prefersReducedMotion()) return animateTo(next);
      Object.assign(view, next);
      jump();
    },
    zoomBy(factor) {
      const bounds = svgElement.getBoundingClientRect();
      zoomAround(bounds.width / 2, bounds.height / 2, view.scale * factor);
      jump();
    },
    panBy(dx, dy) {
      view.x += dx;
      view.y += dy;
      jump();
    },
  };
}

/**
 * The zoom multiplier one wheel event asks for, before clamping. Line and page deltas are turned into pixels, so a
 * mouse wheel zooms at the same rate in every browser; a pinch reports far smaller deltas, so it gets a larger step.
 */
export function wheelZoomFactor({ deltaY, deltaMode, ctrlKey }: WheelInput): number {
  const pixels = deltaY * (deltaMode === 1 ? LINE_PIXELS : deltaMode === 2 ? PAGE_PIXELS : 1);
  return Math.exp(-clamp(pixels, -MAX_WHEEL_PIXELS, MAX_WHEEL_PIXELS) * (ctrlKey ? PINCH_ZOOM_STEP : WHEEL_ZOOM_STEP));
}

/** Screen offset that centres [start, start + length] in `size` when it fits at `scale`, else puts its start at the margin */
export function placeAlong(start: number, length: number, size: number, scale: number): number {
  const fits = length * scale <= size - 2 * VISIBLE_MARGIN;
  return fits ? (size - length * scale) / 2 - start * scale : VISIBLE_MARGIN - start * scale;
}

/**
 * The view part-way (`t` from 0 to 1) between two others. Scale changes geometrically, so zooming in and out feel
 * equally fast; the offset follows the scale, so whatever both views show stays on a straight path across the screen.
 */
export function interpolateView(from: View, to: View, t: number): View {
  const scale = from.scale * (to.scale / from.scale) ** t;
  const progress = from.scale === to.scale ? t : (scale - from.scale) / (to.scale - from.scale);
  return { scale, x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress };
}

/** How far to shift so [start, end] fits inside [0, size] with a margin (0 when already visible) */
function overflowShift(start: number, end: number, size: number): number {
  if (start < VISIBLE_MARGIN) return VISIBLE_MARGIN - start;
  if (end > size - VISIBLE_MARGIN) return Math.max(size - VISIBLE_MARGIN - end, VISIBLE_MARGIN - start);
  return 0;
}

/**
 * A drag ends with a click, which must not clear the selection. The browser dispatches that click right after
 * pointerup, so the guard is withdrawn on the next task in case no click comes.
 */
function suppressNextClick(target: Element): void {
  const guard = new AbortController();
  target.addEventListener('click', (event) => event.stopImmediatePropagation(), { capture: true, once: true, signal: guard.signal });
  setTimeout(() => guard.abort(), 0);
}

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
