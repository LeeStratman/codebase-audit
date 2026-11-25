import type { Element, ElementKind } from '../model/index.ts';
import { compositionRootIds } from './named-elements.ts';
import type { ComplexityHotspotIssue, IssueDetector, Thresholds } from './types.ts';

interface MetricCheck {
  metric: keyof Thresholds;
  label: string;
  appliesTo: readonly ElementKind[];
  valueOf: (element: Element) => number | undefined;
}

const CALLABLES: readonly ElementKind[] = ['function', 'method'];
const TYPES: readonly ElementKind[] = ['class', 'interface', 'trait'];

const METRIC_CHECKS: readonly MetricCheck[] = [
  { metric: 'cyclomaticComplexity', label: 'cyclomatic complexity', appliesTo: CALLABLES, valueOf: (e) => e.metrics.cyclomaticComplexity },
  { metric: 'functionLines', label: 'a length of', appliesTo: CALLABLES, valueOf: (e) => e.metrics.lines },
  { metric: 'classLines', label: 'a length of', appliesTo: TYPES, valueOf: (e) => e.metrics.lines },
  { metric: 'fanOut', label: 'a fan-out of', appliesTo: ['class', ...CALLABLES], valueOf: (e) => e.metrics.fanOut },
];

/** One issue per element per metric that exceeds its threshold; a composition root depends on everything by design, so its fan-out is not checked */
export const complexityDetector: IssueDetector = {
  kind: 'complexity-hotspot',
  detect(model, settings) {
    const rootIds = compositionRootIds(model, settings.compositionRoots);
    return model.elements.flatMap((element) =>
      METRIC_CHECKS
        .filter((check) => check.appliesTo.includes(element.kind))
        .filter((check) => check.metric !== 'fanOut' || !rootIds.has(element.id))
        .flatMap((check) => hotspot(element, check, settings.thresholds[check.metric]) ?? []),
    );
  },
};

function hotspot(element: Element, check: MetricCheck, threshold: number): ComplexityHotspotIssue | undefined {
  const value = check.valueOf(element);
  if (value === undefined || value <= threshold) return undefined;
  return {
    kind: 'complexity-hotspot',
    id: `complexity-hotspot:${check.metric}:${element.id}`,
    elementId: element.id,
    metric: check.metric,
    value,
    threshold,
    message: `${element.qualifiedName} has ${check.label} ${value} (threshold ${threshold})`,
  };
}
