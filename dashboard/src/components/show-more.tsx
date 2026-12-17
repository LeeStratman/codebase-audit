// A long list shown a little at a time: the first few, then "Show all" (or
// "Show N more" a page at a time). Whatever draws the items stays the caller's.
import { useState } from 'react';

import { Button } from '@/components/ui/button';

/** 'all': first `cap` items, then a Show all N / Show fewer toggle.
 *  'paged': `page` items at a time, then "Show N more". */
export type ShowMoreMode = { kind: 'all'; cap: number } | { kind: 'paged'; page: number };

export interface ShowMoreProps<T> {
  items: T[];
  mode: ShowMoreMode;
  /** When this changes, go back to the first cap or page (e.g. new Bugs filters). */
  resetKey?: unknown;
  /** Draws the visible items; the control comes after it, and only when some are hidden. */
  children: (shown: T[]) => React.ReactNode;
}

export function ShowMore<T>({ items, mode, resetKey, children }: ShowMoreProps<T>) {
  const step = mode.kind === 'all' ? mode.cap : mode.page;
  const [count, setCount] = useState(step);
  const [key, setKey] = useState(resetKey);
  // Reset during render rather than in an effect, so the old count never paints.
  if (!Object.is(key, resetKey)) { setKey(resetKey); setCount(step); }

  const shown = items.slice(0, count);
  const more = items.length - shown.length;
  const link = 'h-auto self-start px-0 text-fine';
  let control: React.ReactNode = null;
  if (items.length > step) {
    if (mode.kind === 'all') {
      control = (
        <Button variant="link" size="sm" className={link} onClick={() => setCount(more ? items.length : step)}>
          {more ? `Show all ${items.length.toLocaleString()}` : 'Show fewer'}
        </Button>
      );
    } else if (more) {
      control = (
        <p className="mt-2 flex items-baseline gap-3 text-fine text-muted-foreground">
          <span>Showing {shown.length.toLocaleString()} of {items.length.toLocaleString()}</span>
          <Button variant="link" size="sm" className={link} onClick={() => setCount(count + step)}>
            Show {Math.min(step, more).toLocaleString()} more
          </Button>
        </p>
      );
    }
  }
  return <>{children(shown)}{control}</>;
}
