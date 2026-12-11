import type { IssueKind } from './issue-focus.ts';

export interface IssueStyle { kind: IssueKind; icon: string; label: string; plural: string; }

/**
 * Fixed order = fixed color slot (see styles.css): cycle, boundary, hotspot and change risk take categorical
 * slots 1–4, which stay distinguishable for colorblind readers in any combination; dead code (dashed) and unmatched
 * endpoints (dotted) and code used only by tests (double) are drawn muted instead of taking more hues; hidden coupling reuses the cycle hue, dashed,
 * since both are about classes bound to each other. Every badge also carries its icon and a text label, so color is never alone.
 */
export const ISSUE_STYLES: readonly IssueStyle[] = [
  { kind: 'cycle', icon: '↻', label: 'Circular dependency', plural: 'Circular dependencies' },
  { kind: 'boundary-violation', icon: '⊘', label: 'Boundary violation', plural: 'Boundary violations' },
  { kind: 'complexity-hotspot', icon: '▲', label: 'Complexity hotspot', plural: 'Complexity hotspots' },
  { kind: 'change-risk', icon: '◆', label: 'Change risk (complex and untested)', plural: 'Change risks' },
  { kind: 'dead-code', icon: '†', label: 'Dead code', plural: 'Dead code' },
  { kind: 'test-only', icon: '⚗', label: 'Used only by tests', plural: 'Used only by tests' },
  { kind: 'unmatched-endpoint', icon: '?', label: 'Unmatched REST endpoint', plural: 'Unmatched REST endpoints' },
  { kind: 'hidden-coupling', icon: '⇋', label: 'Hidden coupling (change together, no link in code)', plural: 'Hidden couplings' },
];

/** Unknown kinds (a newer report schema) still render, with a neutral icon */
export function issueStyle(kind: IssueKind): IssueStyle {
  return ISSUE_STYLES.find((style) => style.kind === kind) ?? { kind, icon: '•', label: kind, plural: kind };
}
