/** Types for room.mjs (how much a local test run may start at once). */
export interface Machine {
  cores: number;
  load: number;
  freeGb: number;
}
export function machine(): Machine;
export function room(job?: { cores?: number; gb?: number; max?: number }, m?: Machine): number;
export function crowded(gb: number, m?: Machine): string;
export function waitForRoom(gb: number, options?: { minutes?: number; everyMs?: number; say?: (why: string) => void; look?: () => Machine }): Promise<void>;
