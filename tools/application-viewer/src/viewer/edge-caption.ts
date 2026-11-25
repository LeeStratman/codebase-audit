import type { RelationshipKind } from '../core/model/index.ts';
import type { VisibleEdge } from './visible-graph.ts';

/** C4 labels every arrow with what it means */
const EDGE_VERBS: Record<RelationshipKind, string> = {
  extends: 'extends', implements: 'implements', 'uses-trait': 'uses trait', imports: 'imports', calls: 'calls',
  instantiates: 'creates', hooked: 'hooks', references: 'references', 'calls-api': 'calls API', handles: 'handles',
  'passes-data': 'passes data', 'reads-data': 'reads', 'writes-data': 'writes', 'interacts-with': 'uses',
  'uses-service': 'calls service', bundles: 'bundles', triggers: 'triggers',
};

/** Measured by character count, like box text, so layout never depends on loaded fonts */
export const CAPTION_GEOMETRY = { charWidth: 6.4, height: 14, padding: 4 } as const;

/** "calls ×3"; an arrow combining several kinds says "uses" with its total */
export function edgeCaption(edge: VisibleEdge): string {
  const verb = edge.kinds.length === 1 ? EDGE_VERBS[edge.kinds[0]!] ?? edge.kinds[0]! : 'uses';
  return edge.count > 1 ? `${verb} ×${edge.count}` : verb;
}

export function captionSize(caption: string): { width: number; height: number } {
  return { width: Math.ceil(caption.length * CAPTION_GEOMETRY.charWidth) + 2 * CAPTION_GEOMETRY.padding, height: CAPTION_GEOMETRY.height };
}
