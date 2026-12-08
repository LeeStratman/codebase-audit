import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// The text roles in index.css (text-heading, text-label, ...) are font sizes;
// without this tailwind-merge reads them as colours and drops them next to
// text-muted-foreground.
const twMerge = extendTailwindMerge({
  extend: { classGroups: { 'font-size': [{ text: ['heading', 'body', 'label', 'fine', 'axis'] }] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
