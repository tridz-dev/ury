import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Without this, the added text steps read as colours and `text-13 text-muted-foreground` loses its size.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['13', '28', '32', '40'] } } });

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
