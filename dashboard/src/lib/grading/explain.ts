// What a grade, category or metric means, its targets and how it's measured:
// the text behind every "?" explainer.
import { CATEGORIES, COLUMN_TIPS, METRICS, gradeTarget } from './model';

export type Explanation = { title: string; meaning: string; threshold?: string; howMeasured: string; referenceAnchor: string };

export function explanation(id: string): Explanation | null {
  if (id === 'overall' || id === 'trend') {
    const [, body] = COLUMN_TIPS[id];
    return { title: id === 'overall' ? 'Overall grade' : 'Trend', meaning: body, howMeasured: id === 'overall' ? 'Categories that don’t apply are left out.' : 'Quarter-end snapshots from bin/trend plus each regular audit.', referenceAnchor: id === 'overall' ? 'about-grades' : 'about-trends' };
  }
  const c = CATEGORIES.find((x) => x.id === id);
  if (c) {
    const caps = c.measures.filter((m) => m.cap).map((m) => m.label.toLowerCase());
    return {
      title: `${c.label} grade`,
      meaning: c.what,
      threshold: c.measures.map((m) => `${m.label}: A at ${gradeTarget(m)}`).join('\n'),
      howMeasured: `The average of ${c.measures.length === 1 ? 'one measure' : `its ${c.measures.length} measures`}, counting A as 4 down to F as 0${caps.length ? `. It can be no better than the grade for ${caps.join(', ')}` : ''}.`,
      referenceAnchor: 'about-grades',
    };
  }
  const m = METRICS.find((x) => x.id === id);
  if (m) return { title: m.label, meaning: m.why, threshold: m.band?.desc, howMeasured: `${m.help}.`, referenceAnchor: 'about-tools' };
  return null;
}
