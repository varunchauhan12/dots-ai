import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Tywin's theme adds a `2xs` font size; teach tailwind-merge so it is not mistaken for a colour.
const merge = extendTailwindMerge({ extend: { theme: { text: ['2xs'] } } });

/** Class composition for vendored shadcn-style components: later classes win over earlier ones. */
export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
