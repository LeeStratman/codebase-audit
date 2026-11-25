import type { ChangeRiskIssue, IssueDetector } from './types.ts';

/** Functions and methods whose CRAP score is above the threshold; only those the coverage data covers have one */
export const changeRiskDetector: IssueDetector = {
  kind: 'change-risk',
  detect(model, settings) {
    const threshold = settings.thresholds.crap;
    return model.elements.flatMap((element): ChangeRiskIssue[] => {
      const { crap, cyclomaticComplexity, lineCoverage } = element.metrics;
      if (crap === undefined || cyclomaticComplexity === undefined || lineCoverage === undefined || crap <= threshold) return [];
      return [{
        kind: 'change-risk',
        id: `change-risk:${element.id}`,
        elementId: element.id,
        crap,
        cyclomaticComplexity,
        lineCoverage,
        threshold,
        message: `${element.qualifiedName} has a CRAP score of ${crap} (complexity ${cyclomaticComplexity}, `
          + `${Math.round(lineCoverage * 100)}% of lines tested; threshold ${threshold})`,
      }];
    });
  },
};
