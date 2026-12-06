/** Types for temp.mjs (temp folders that are removed again). */
export function tempDir(prefix: string, options?: { keep?: boolean }): string;
export function removeTemp(dir: string): void;
export function removeTemps(): void;
