export function countText(text: string): number;
export function countFiles(): Record<string, number>;
export function readBaseline(): Record<string, number>;
export function increases(counts: Record<string, number>, baseline: Record<string, number>): string[];
