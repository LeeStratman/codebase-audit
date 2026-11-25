import type { Element } from '../core/model/index.ts';
import type { VisibleNode } from './visible-graph.ts';

/** Text is measured by character count so layout never depends on fonts loaded in the browser */
export const GEOMETRY = {
  minWidth: 120,
  headerCharWidth: 7.6,
  memberCharWidth: 7.3,
  headerHeight: 34,
  stereotypeHeight: 14,
  memberRowHeight: 18,
  compartmentPadding: 6,
  sidePadding: 12,
  toggleWidth: 22,
  badgeWidth: 38,
  containerInset: 12,
  /** half-height of the ellipse at each end of a database cylinder */
  cylinderRim: 7,
} as const;

/** UML stereotypes at the code level */
const STEREOTYPES: Partial<Record<Element['kind'], string>> = {
  interface: '«interface»', trait: '«trait»', external: '«external»', event: '«event»',
};

/** C4 type names; boxes above the code level also show their technology, e.g. "[Container · PHP]" */
const C4_TYPES: Partial<Record<Element['kind'], string>> = {
  system: 'Software system', container: 'Container', person: 'Person', 'external-system': 'External system',
  library: 'Library', module: 'Module', endpoint: 'Endpoint',
};

const VISIBILITY_SYMBOLS = { public: '+', protected: '#', private: '-' } as const;

export function displayName(element: Element): string {
  return element.kind === 'external' || C4_TYPES[element.kind] ? element.qualifiedName : element.name;
}

/** The type line above a box's name: a C4 "[Type · technology]" or a UML «stereotype» */
export function stereotypeOf(element: Element): string | undefined {
  const c4Type = C4_TYPES[element.kind];
  if (!c4Type) return STEREOTYPES[element.kind];
  const technology = element.kind === 'endpoint' ? element.endpoint?.methods.join(', ') : element.technology;
  return `[${technology ? `${c4Type} · ${technology}` : c4Type}]`;
}

/** UML member row: visibility symbol, name, and "()" for methods */
export function memberLabel(member: Element): string {
  const symbol = member.visibility ? VISIBILITY_SYMBOLS[member.visibility] : '+';
  return `${symbol} ${member.name}${member.kind === 'method' ? '()' : ''}`;
}

export function headerHeight(element: Element): number {
  return headerOffset(element) + GEOMETRY.headerHeight + (stereotypeOf(element) ? GEOMETRY.stereotypeHeight : 0);
}

/** How far the header text sits below the top of the box: a database's text starts below the cylinder's rim */
export function headerOffset(element: Element): number {
  return element.containerType === 'database' ? 2 * GEOMETRY.cylinderRim : 0;
}

/** Width the header needs for name, stereotype, issue badges and the expand toggle */
export function headerWidth(node: VisibleNode, badgeCount: number): number {
  const text = Math.max(displayName(node.element).length, stereotypeOf(node.element)?.length ?? 0);
  const extras = badgeCount * GEOMETRY.badgeWidth + (node.expandable ? GEOMETRY.toggleWidth : 0);
  return Math.max(GEOMETRY.minWidth, Math.ceil(text * GEOMETRY.headerCharWidth) + 2 * GEOMETRY.sidePadding + extras);
}

/** Size of a box drawn without nested boxes: its header plus, when open, its member list */
export function leafSize(node: VisibleNode, badgeCount: number): { width: number; height: number } {
  const longestMember = Math.max(0, ...node.members.map((member) => memberLabel(member).length));
  const memberWidth = Math.ceil(longestMember * GEOMETRY.memberCharWidth) + 2 * GEOMETRY.sidePadding;
  const compartment = node.members.length > 0
    ? node.members.length * GEOMETRY.memberRowHeight + 2 * GEOMETRY.compartmentPadding
    : 0;
  return { width: Math.max(headerWidth(node, badgeCount), memberWidth), height: headerHeight(node.element) + compartment };
}
