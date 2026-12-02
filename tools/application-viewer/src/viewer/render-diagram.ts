import type { Element, ElementId, ElementKind, RelationshipKind } from '../core/model/index.ts';
import { groupLabelFontSize, labelBoxOf } from './detail-levels.ts';
import type { DetailLevel } from './detail-levels.ts';
import { svg } from './dom.ts';
import { CAPTION_GEOMETRY, edgeCaption } from './edge-caption.ts';
import type { IssueKind } from './issue-focus.ts';
import { ISSUE_STYLES } from './issue-style.ts';
import type { DiagramLayout, Point, PositionedEdge, PositionedNode } from './layout.ts';
import type { Neighborhood } from './neighborhood.ts';
import { displayName, GEOMETRY, headerHeight, headerOffset, memberLabel, stereotypeOf } from './node-geometry.ts';
import type { VisibleEdge } from './visible-graph.ts';

export interface DiagramDecorations {
  badges: ReadonlyMap<ElementId, ReadonlyMap<IssueKind, number>>;
  /** boxes, member rows and arrows involved in the focused issue */
  focus: { kind: IssueKind; elements: ReadonlySet<ElementId>; edges: ReadonlySet<string> } | undefined;
  deadElements: ReadonlySet<ElementId>;
  /** display name for accessible arrow labels */
  nameOf(id: ElementId): string;
}

export interface DiagramHandlers {
  selectElement(id: ElementId): void;
  toggle(id: ElementId): void;
  selectEdge(edge: VisibleEdge): void;
  /** a box or arrow received keyboard focus; bring it into view if needed */
  focused(bounds: { x: number; y: number; width: number; height: number }): void;
}

/** Stable keys let focus survive a re-render and selection change without one */
export const FOCUS_KEY_ATTRIBUTE = 'data-focus-key';
export const nodeFocusKey = (id: ElementId) => `node:${id}`;
export const edgeFocusKey = (id: string) => `edge:${id}`;

/** On the diagram's <svg> while the view moves: arrow captions, type lines and member rows are not drawn (CSS only) */
export const MOVING_CLASS = 'is-moving';

const DETAIL_CLASSES: Readonly<Record<DetailLevel, string>> = {
  full: 'detail-full', name: 'detail-name', 'group-label': 'detail-group-label', outline: 'detail-outline',
};
/** Where each drawn box was laid out, for group labels added after drawing */
const placedBoxes = new WeakMap<object, PositionedNode>();

/** UML arrow conventions: generalization = hollow triangle; realization = dashed + triangle; dependency = open arrow */
const EDGE_STYLES: Partial<Record<RelationshipKind, { className: string; marker: string }>> = {
  extends: { className: 'edge-generalization', marker: 'triangle' },
  implements: { className: 'edge-realization', marker: 'triangle' },
  'uses-trait': { className: 'edge-trait', marker: 'arrow' },
  hooked: { className: 'edge-hook', marker: 'arrow' },
  triggers: { className: 'edge-trigger', marker: 'arrow' },
  references: { className: 'edge-reference', marker: 'arrow' },
};
const DEPENDENCY_STYLE = { className: 'edge-dependency', marker: 'arrow' };
/** Dashes already tell arrow kinds apart, so a revealed arrow is marked by being straight, translucent and labelled */
const REVEALED_NOTE = ' (hidden in this view to keep it readable)';

/** Outside code is drawn faded and dashed; external systems get their own solid C4 style instead */
const OUTSIDE_CODE_KINDS: ReadonlySet<ElementKind> = new Set(['external', 'library']);

export function renderDiagram(layer: SVGGElement, layout: DiagramLayout, decorations: DiagramDecorations, handlers: DiagramHandlers): void {
  const nodeLayer = svg('g', { class: 'nodes' });
  const edgeLayer = svg('g', { class: 'edges' });
  for (const node of layout.nodes) appendNode(nodeLayer, node, decorations, handlers);
  for (const edge of layout.edges) edgeLayer.append(edgeElement(edge, decorations, handlers));
  layer.replaceChildren(nodeLayer, edgeLayer, svg('g', { class: 'group-labels', 'aria-hidden': 'true' }));
}

/**
 * Swaps each changed box's detail class, and sizes every group label for `scale`. Group labels sit in a layer above
 * the boxes, so the boxes inside an open box do not cover its label. Rebuilds nothing else.
 */
export function applyDetailLevels(layer: SVGGElement, changes: ReadonlyMap<ElementId, DetailLevel>, scale: number): void {
  const labels = layer.querySelector<SVGGElement>(':scope > .group-labels');
  for (const [id, level] of changes) {
    const group = layer.querySelector(`[${FOCUS_KEY_ATTRIBUTE}="${CSS.escape(nodeFocusKey(id))}"]`);
    if (!group) continue;
    for (const [candidate, className] of Object.entries(DETAIL_CLASSES)) group.classList.toggle(className, candidate === level);
    labels?.querySelector(`[data-label-for="${CSS.escape(id)}"]`)?.remove();
    const positioned = placedBoxes.get(group);
    if (level === 'group-label' && positioned && labels) labels.append(groupLabel(positioned));
  }
  for (const label of labels?.children ?? []) {
    const positioned = placedBoxes.get(label);
    if (positioned) label.setAttribute('font-size', String(groupLabelFontSize(labelBoxOf(positioned), scale)));
  }
}

function groupLabel(positioned: PositionedNode): SVGTextElement {
  const label = svg('text', {
    class: 'group-label', 'data-label-for': positioned.node.element.id,
    x: positioned.x + positioned.width / 2, y: positioned.y + positioned.height / 2,
  }, [displayName(positioned.node.element)]);
  placedBoxes.set(label, positioned);
  return label;
}

/**
 * Draws arrows the arrow budget left out of the layout (the selected box's own) over the finished diagram, straight
 * and translucent, so the boxes stay where they are. They select and take keyboard focus like any other arrow.
 */
export function renderRevealed(layer: SVGGElement, revealed: readonly PositionedEdge[], decorations: DiagramDecorations, handlers: DiagramHandlers): void {
  layer.querySelector(':scope > .revealed-edges')?.remove();
  if (revealed.length === 0) return;
  layer.append(svg('g', { class: 'revealed-edges' }, revealed.map((edge) => {
    const element = edgeElement(edge, decorations, handlers, REVEALED_NOTE);
    element.classList.add('is-revealed');
    return element;
  })));
}

/**
 * Marks the selected box or arrow, and fades everything outside its neighborhood, without rebuilding the
 * diagram, so focus and double-clicks are not disturbed
 */
export function applySelection(layer: SVGGElement, selected: { nodeId?: ElementId; edgeId?: string; neighborhood?: Neighborhood }): void {
  const selectedKeys = new Set([
    ...(selected.nodeId ? [nodeFocusKey(selected.nodeId)] : []),
    ...(selected.edgeId ? [edgeFocusKey(selected.edgeId)] : []),
  ]);
  const { neighborhood } = selected;
  const keptKeys = neighborhood && new Set([...[...neighborhood.nodes].map(nodeFocusKey), ...[...neighborhood.edges].map(edgeFocusKey)]);
  for (const item of layer.querySelectorAll(`[${FOCUS_KEY_ATTRIBUTE}]`)) {
    const key = item.getAttribute(FOCUS_KEY_ATTRIBUTE) ?? '';
    const isSelected = selectedKeys.has(key);
    item.classList.toggle('is-selected', isSelected);
    item.classList.toggle('is-dimmed', keptKeys !== undefined && !keptKeys.has(key));
    item.classList.toggle('is-related', keptKeys !== undefined && keptKeys.has(key) && !isSelected);
    item.setAttribute('aria-pressed', String(isSelected));
  }
}

export function markerDefinitions(): SVGDefsElement {
  return svg('defs', {}, [
    svg('marker', { id: 'arrow', viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 9, markerHeight: 9, orient: 'auto-start-reverse' }, [
      svg('path', { d: 'M 0 1 L 10 5 L 0 9', class: 'marker-open' }),
    ]),
    svg('marker', { id: 'triangle', viewBox: '0 0 12 12', refX: 12, refY: 6, markerWidth: 12, markerHeight: 12, orient: 'auto-start-reverse' }, [
      svg('path', { d: 'M 0 0 L 12 6 L 0 12 Z', class: 'marker-hollow' }),
    ]),
  ]);
}

function appendNode(layer: SVGGElement, positioned: PositionedNode, decorations: DiagramDecorations, handlers: DiagramHandlers): void {
  const { node } = positioned;
  const element = node.element;
  const group = svg('g', {
    class: nodeClasses(positioned, decorations),
    transform: `translate(${positioned.x} ${positioned.y})`,
    tabindex: 0,
    role: 'button',
    [FOCUS_KEY_ATTRIBUTE]: nodeFocusKey(element.id),
    'aria-label': nodeLabel(element, decorations.badges.get(element.id)) + (node.framed ? ', shown to say where its contents live' : ''),
    'aria-expanded': node.expandable ? String(node.expanded) : undefined,
  });
  group.append(
    svg('rect', { class: 'node-halo', x: -4, y: -4, width: positioned.width + 8, height: positioned.height + 8, rx: 9 }),
    ...frameOf(positioned),
    svg('g', { transform: `translate(0 ${headerOffset(node.element)})` }, headerParts(positioned, decorations, handlers)),
    ...memberRows(positioned, decorations),
  );
  group.addEventListener('click', (event) => { event.stopPropagation(); handlers.selectElement(element.id); });
  group.addEventListener('dblclick', (event) => { event.stopPropagation(); if (node.expandable) handlers.toggle(element.id); });
  group.addEventListener('keydown', (event) => onNodeKey(event, element, node.expandable, handlers));
  group.addEventListener('focus', () => handlers.focused(positioned));
  placedBoxes.set(group, positioned);
  layer.append(group);
  for (const child of positioned.children) appendNode(layer, child, decorations, handlers);
}

/** A database is drawn as a cylinder (C4's usual shape for a data store); every other box is a rounded rectangle */
function frameOf({ node, width, height }: PositionedNode): SVGElement[] {
  if (node.element.containerType !== 'database') return [svg('rect', { class: 'node-frame', width, height, rx: 6 })];
  const rim = GEOMETRY.cylinderRim;
  return [
    svg('path', { class: 'node-frame', d: `M0 ${rim} A${width / 2} ${rim} 0 0 1 ${width} ${rim} V${height - rim} A${width / 2} ${rim} 0 0 1 0 ${height - rim} Z` }),
    svg('path', { class: 'node-rim', d: `M0 ${rim} A${width / 2} ${rim} 0 0 0 ${width} ${rim}` }),
  ];
}

/** "class Cart, 2 circular dependencies, 1 dead code" — issue badges are announced, not just drawn */
function nodeLabel(element: Element, counts: ReadonlyMap<IssueKind, number> | undefined): string {
  const issues = ISSUE_STYLES.filter((style) => counts?.has(style.kind))
    .map((style) => `${counts!.get(style.kind)} ${counts!.get(style.kind) === 1 ? style.label : style.plural}`.toLowerCase());
  return [`${element.kind} ${element.qualifiedName}`, ...issues].join(', ');
}

function onNodeKey(event: KeyboardEvent, element: Element, expandable: boolean, handlers: DiagramHandlers): void {
  if (event.key === 'Enter') handlers.selectElement(element.id);
  else if (event.key === ' ' && expandable) handlers.toggle(element.id);
  else return;
  event.preventDefault();
  event.stopPropagation();
}

function nodeClasses({ node }: PositionedNode, decorations: DiagramDecorations): string {
  const id = node.element.id;
  return [
    'node', `node-${node.element.kind}`,
    node.children.length > 0 ? 'node-open' : 'node-leaf',
    node.framed ? 'is-framed' : '',
    decorations.focus?.elements.has(id) ? `is-focused focus-${decorations.focus.kind}` : '',
    decorations.deadElements.has(id) ? 'is-dead' : '',
    isOutsideRepo(node.element) ? 'is-external' : '',
    node.element.endpoint?.registered === false || node.element.kind === 'event' ? 'is-unregistered' : '',
  ].filter(Boolean).join(' ');
}

function isOutsideRepo(element: Element): boolean {
  return OUTSIDE_CODE_KINDS.has(element.kind);
}

function headerParts(positioned: PositionedNode, decorations: DiagramDecorations, handlers: DiagramHandlers): SVGElement[] {
  const { node, width } = positioned;
  const stereotype = stereotypeOf(node.element);
  const nameY = stereotype ? GEOMETRY.stereotypeHeight + 20 : 21;
  const parts: SVGElement[] = [svg('text', { class: 'node-name', x: GEOMETRY.sidePadding, y: nameY }, [displayName(node.element)])];
  if (stereotype) parts.push(svg('text', { class: 'node-stereotype', x: GEOMETRY.sidePadding, y: 16 }, [stereotype]));
  parts.push(...badgeElements(decorations.badges.get(node.element.id), width - (node.expandable ? GEOMETRY.toggleWidth : 0)));
  if (node.expandable) parts.push(toggleElement(positioned, handlers));
  return parts;
}

function badgeElements(counts: ReadonlyMap<IssueKind, number> | undefined, rightEdge: number): SVGElement[] {
  if (!counts) return [];
  const present = ISSUE_STYLES.filter((style) => counts.has(style.kind));
  return present.map((style, position) => {
    const count = counts.get(style.kind)!;
    const x = rightEdge - (present.length - position) * GEOMETRY.badgeWidth;
    return svg('g', { class: `badge badge-${style.kind}`, transform: `translate(${x} 9)` }, [
      svg('title', {}, [`${count} × ${count === 1 ? style.label : style.plural}`]),
      svg('rect', { width: GEOMETRY.badgeWidth - 4, height: 18, rx: 9 }),
      svg('text', { x: (GEOMETRY.badgeWidth - 4) / 2, y: 13 }, [`${style.icon} ${count}`]),
    ]);
  });
}

function toggleElement(positioned: PositionedNode, handlers: DiagramHandlers): SVGElement {
  const toggle = svg('g', { class: 'toggle', transform: `translate(${positioned.width - GEOMETRY.toggleWidth} 9)` }, [
    svg('title', {}, [positioned.node.expanded ? 'Collapse' : 'Expand']),
    svg('rect', { width: 16, height: 16, rx: 3 }),
    svg('text', { x: 8, y: 12.5 }, [positioned.node.expanded ? '−' : '+']),
  ]);
  toggle.addEventListener('click', (event) => { event.stopPropagation(); handlers.toggle(positioned.node.element.id); });
  return toggle;
}

function memberRows(positioned: PositionedNode, decorations: DiagramDecorations): SVGElement[] {
  const { node, width } = positioned;
  if (node.members.length === 0) return [];
  const top = headerHeight(node.element);
  const rows: SVGElement[] = [svg('line', { class: 'compartment-line', x1: 0, x2: width, y1: top, y2: top })];
  node.members.forEach((member, row) => {
    const y = top + GEOMETRY.compartmentPadding + row * GEOMETRY.memberRowHeight;
    const classes = ['member', decorations.deadElements.has(member.id) ? 'is-dead' : '',
      decorations.focus?.elements.has(member.id) ? `is-focused focus-${decorations.focus.kind}` : ''].filter(Boolean).join(' ');
    rows.push(svg('text', { class: classes, x: GEOMETRY.sidePadding, y: y + 13 }, [memberLabel(member)]));
  });
  return rows;
}

function edgeElement({ edge, points, caption }: PositionedEdge, decorations: DiagramDecorations, handlers: DiagramHandlers, note = ''): SVGGElement {
  const style = edge.kinds.length === 1 ? EDGE_STYLES[edge.kinds[0]!] ?? DEPENDENCY_STYLE : DEPENDENCY_STYLE;
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const focused = decorations.focus?.edges.has(edge.id);
  const group = svg('g', {
    class: ['edge', style.className, focused ? `is-focused focus-${decorations.focus!.kind}` : ''].filter(Boolean).join(' '),
    tabindex: 0,
    role: 'button',
    [FOCUS_KEY_ATTRIBUTE]: edgeFocusKey(edge.id),
    'aria-label': `${decorations.nameOf(edge.from)} to ${decorations.nameOf(edge.to)}: ${edgeSummary(edge)}${note}`,
  }, [
    svg('title', {}, [`${edgeSummary(edge)}${note}`]),
    svg('path', { class: 'edge-line', d: path, 'marker-end': `url(#${style.marker})` }),
    svg('path', { class: 'edge-hit', d: path }),
  ]);
  group.append(edgeLabel(points, caption));
  group.addEventListener('click', (event) => { event.stopPropagation(); handlers.selectEdge(edge); });
  group.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    handlers.selectEdge(edge);
  });
  group.addEventListener('focus', () => handlers.focused(boundsOf(points)));
  return group;
}

function boundsOf(points: readonly Point[]): { x: number; y: number; width: number; height: number } {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
}

/** At the spot the layout reserved for it; arrows laid out without one get their caption at the middle bend */
function edgeLabel(points: readonly Point[], caption: PositionedEdge['caption']): SVGTextElement {
  if (caption.x !== undefined && caption.y !== undefined) {
    return svg('text', { class: 'edge-count', x: caption.x + CAPTION_GEOMETRY.padding, y: caption.y + CAPTION_GEOMETRY.height - 3 }, [caption.text]);
  }
  const middle = Math.floor((points.length - 1) / 2);
  const a = points[middle]!;
  const b = points[middle + 1] ?? a;
  return svg('text', { class: 'edge-count', x: (a.x + b.x) / 2 + 4, y: (a.y + b.y) / 2 - 4 }, [caption.text]);
}

export function edgeSummary(edge: VisibleEdge): string {
  return `${edge.count} relationship${edge.count === 1 ? '' : 's'}: ${edge.kinds.join(', ')}`;
}
