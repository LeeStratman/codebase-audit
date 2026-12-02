import type { ElementId } from '../core/model/index.ts';
import type { DiagramLayout, PositionedNode } from './layout.ts';
import { displayName } from './node-geometry.ts';

/**
 * How much of a box is drawn at the current zoom, so a zoomed-out diagram is a map rather than a blur:
 * - full: header, type line, members and issue badges
 * - name: the name only
 * - group-label: too small for its header, but big enough on screen for one large label across it
 * - outline: too small for any label; the name stays in the tooltip and the accessible label
 */
export type DetailLevel = 'full' | 'name' | 'group-label' | 'outline';

/** Type lines, member rows and badges are 11–12px: readable down to about 8px on screen */
const FULL_SCALE = 0.7;
/** Box names are 13px bold: readable down to about 6.5px on screen */
const NAME_SCALE = 0.5;
/** On-screen font size a group label aims for, and the smallest it may shrink to before the box gets an outline */
const GROUP_LABEL_PX = 16;
const MIN_GROUP_LABEL_PX = 9;
/** Average character width of the label font, as a share of its size; and how much of the box a label may span */
const CHAR_WIDTH_EM = 0.6;
const LABEL_SPAN = 0.9;
const LABEL_LINE_HEIGHT = 1.3;

export interface LabelBox { width: number; height: number; nameLength: number; }

/** One box's detail on its own, ignoring the boxes around it */
export function detailLevelOf(box: LabelBox, scale: number): DetailLevel {
  if (scale >= FULL_SCALE) return 'full';
  if (scale >= NAME_SCALE) return 'name';
  return groupLabelFontSize(box, scale) * scale >= MIN_GROUP_LABEL_PX ? 'group-label' : 'outline';
}

/**
 * A group label's font size in diagram units: GROUP_LABEL_PX on screen, shrunk until the name fits across the box and
 * the line fits inside it
 */
export function groupLabelFontSize(box: LabelBox, scale: number): number {
  const screenPx = Math.min(
    GROUP_LABEL_PX,
    (box.width * scale * LABEL_SPAN) / (Math.max(box.nameLength, 1) * CHAR_WIDTH_EM),
    (box.height * scale) / LABEL_LINE_HEIGHT,
  );
  return screenPx / scale;
}

/**
 * Every laid-out box's detail at `scale`. Group labels would overlap if both a box and something inside it had one,
 * so the innermost labels win: an open box whose contents carry labels is drawn as an outline.
 */
export function detailLevels(layout: DiagramLayout, scale: number): Map<ElementId, DetailLevel> {
  const levels = new Map<ElementId, DetailLevel>();
  /** True when the box or anything inside it carries a group label */
  const visit = (positioned: PositionedNode): boolean => {
    const labelledInside = positioned.children.map(visit).some(Boolean);
    const own = detailLevelOf(labelBoxOf(positioned), scale);
    const level = own === 'group-label' && labelledInside ? 'outline' : own;
    levels.set(positioned.node.element.id, level);
    return labelledInside || level === 'group-label';
  };
  layout.nodes.forEach(visit);
  return levels;
}

/** The boxes whose detail differs between two passes; everything in `next` when there was no `previous` */
export function detailChanges(previous: ReadonlyMap<ElementId, DetailLevel> | undefined, next: ReadonlyMap<ElementId, DetailLevel>): Map<ElementId, DetailLevel> {
  return new Map([...next].filter(([id, level]) => previous?.get(id) !== level));
}

export function labelBoxOf({ node, width, height }: PositionedNode): LabelBox {
  return { width, height, nameLength: displayName(node.element).length };
}
