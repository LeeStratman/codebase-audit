// Measure Glossary: the one source for what a number means, its target and how
// it is measured. Every tooltip, "?" popover and Reference entry reads it, so
// the words behind a grade are written once and cannot drift apart.
import { explanation } from '@/lib/grading';

export type GlossaryDensity = 'line' | 'full' | 'prose';

export type GlossaryRequest = {
  /** A metric id, a category id, or 'overall' | 'trend'. */
  id: string;
  density: GlossaryDensity;
};

export type GlossaryEntry = {
  id: string;
  title: string;
  /** One sentence at 'line'; the full text at 'full' and 'prose'. */
  meaning: string;
  targets?: string;
  method?: string;
  referenceAnchor?: string;
};

export interface MeasureGlossary {
  /** Null when nothing explains this id — the caller renders no explainer. */
  lookup(req: GlossaryRequest): GlossaryEntry | null;
}

/** The opening sentence, grown until it says something (abbreviations don't end it early). */
function firstSentence(text: string): string {
  const parts = text.trim().split(/(?<=[.!?])\s+/);
  let out = parts[0] ?? text;
  for (let i = 1; i < parts.length && out.length < 40; i += 1) out += ` ${parts[i]}`;
  return out.trim();
}

export function lookup(req: GlossaryRequest): GlossaryEntry | null {
  const e = explanation(req.id);
  if (!e) return null;
  if (req.density === 'line') return { id: req.id, title: e.title, meaning: firstSentence(e.meaning) };
  return {
    id: req.id,
    title: e.title,
    meaning: e.meaning,
    targets: e.threshold,
    method: e.howMeasured,
    referenceAnchor: e.referenceAnchor,
  };
}

export const glossary: MeasureGlossary = { lookup };
