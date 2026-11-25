export interface Bounds { x: number; y: number; width: number; height: number; }

export interface PanZoom {
  fit(width: number, height: number): void;
  centerOn(x: number, y: number): void;
  /** Pans just enough to show diagram-space bounds that are (partly) off screen */
  ensureVisible(bounds: Bounds): void;
  /**
   * Fits diagram-space bounds on screen, but never below READABLE_SCALE: a region too large for that is shown from its
   * top-left corner, so its labels can be read and the reader pans from there
   */
  showRegion(bounds: Bounds): void;
  zoomBy(factor: number): void;
  panBy(dx: number, dy: number): void;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 3;
const MAX_FIT_SCALE = 1.25;
/** The smallest zoom at which box names stay legible */
const READABLE_SCALE = 0.8;
const WHEEL_ZOOM_STEP = 0.0015;
const DRAG_THRESHOLD = 4;
const VISIBLE_MARGIN = 24;
const PRIMARY_BUTTON = 0;

interface Drag { pointerId: number; startX: number; startY: number; viewX: number; viewY: number; moving: boolean; }

/**
 * Drag anywhere (except a box's expand toggle) to pan; scroll to zoom around the cursor. A press only becomes a
 * drag after it moves past a small threshold, so clicks and double-clicks on boxes keep working.
 */
export function attachPanZoom(svgElement: SVGSVGElement, viewport: SVGGElement): PanZoom {
  const view = { x: 0, y: 0, scale: 1 };
  const apply = () => viewport.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.scale})`);
  let drag: Drag | undefined;

  const zoomAround = (screenX: number, screenY: number, nextScale: number) => {
    const scale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    view.x = screenX - ((screenX - view.x) * scale) / view.scale;
    view.y = screenY - ((screenY - view.y) * scale) / view.scale;
    view.scale = scale;
    apply();
  };

  svgElement.addEventListener('wheel', (event) => {
    event.preventDefault();
    const bounds = svgElement.getBoundingClientRect();
    zoomAround(event.clientX - bounds.left, event.clientY - bounds.top, view.scale * Math.exp(-event.deltaY * WHEEL_ZOOM_STEP));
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
    apply();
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
      apply();
    },
    centerOn(x, y) {
      const bounds = svgElement.getBoundingClientRect();
      view.x = bounds.width / 2 - x * view.scale;
      view.y = bounds.height / 2 - y * view.scale;
      apply();
    },
    ensureVisible(target) {
      const bounds = svgElement.getBoundingClientRect();
      const left = view.x + target.x * view.scale;
      const top = view.y + target.y * view.scale;
      const right = left + target.width * view.scale;
      const bottom = top + target.height * view.scale;
      view.x += overflowShift(left, right, bounds.width);
      view.y += overflowShift(top, bottom, bounds.height);
      apply();
    },
    showRegion(target) {
      const bounds = svgElement.getBoundingClientRect();
      const room = { width: bounds.width - 2 * VISIBLE_MARGIN, height: bounds.height - 2 * VISIBLE_MARGIN };
      view.scale = clamp(Math.min(room.width / Math.max(target.width, 1), room.height / Math.max(target.height, 1)), READABLE_SCALE, MAX_FIT_SCALE);
      view.x = placeAlong(target.x, target.width, bounds.width, view.scale);
      view.y = placeAlong(target.y, target.height, bounds.height, view.scale);
      apply();
    },
    zoomBy(factor) {
      const bounds = svgElement.getBoundingClientRect();
      zoomAround(bounds.width / 2, bounds.height / 2, view.scale * factor);
    },
    panBy(dx, dy) {
      view.x += dx;
      view.y += dy;
      apply();
    },
  };
}

/** Screen offset that centres [start, start + length] in `size` when it fits at `scale`, else puts its start at the margin */
export function placeAlong(start: number, length: number, size: number, scale: number): number {
  const fits = length * scale <= size - 2 * VISIBLE_MARGIN;
  return fits ? (size - length * scale) / 2 - start * scale : VISIBLE_MARGIN - start * scale;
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

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
