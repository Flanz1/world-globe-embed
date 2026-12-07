/** Heights of the editor bottom sheet (no DOM here, so it can be unit-tested). */
export type SnapName = "peek" | "half" | "full";
export const SNAPS: SnapName[] = ["peek", "half", "full"];

/** The sheet's peek height: the handle (24), the group tabs (36, 44 on touch), the tool row (48) and the inspector's tabs (49). */
const PEEK = 180;

/** The pixel heights the sheet snaps to, for a body `total` px tall. */
export function snapHeights(total: number): Record<SnapName, number> {
  // Peek shows the handle, the group tabs and the tools of the chosen group (palette.ts), and the inspector's tabs.
  const peek = Math.min(PEEK, Math.round(total * 0.45));
  const half = Math.max(peek, Math.round(total * 0.5));
  const full = Math.max(half, total - 64);
  return { peek, half, full };
}

/** The snap nearest to a height. */
export function nearestSnap(px: number, total: number): SnapName {
  const s = snapHeights(total);
  return SNAPS.reduce((best, n) => (Math.abs(s[n] - px) < Math.abs(s[best] - px) ? n : best), "peek" as SnapName);
}

/**
 * The tab the inspector opens on: the one the bottom sheet remembered, else `start`. A remembered or start id that is no
 * tab (any more: "underlays" became "legend") falls back to the first tab.
 */
export function startTab(stored: string | null, start: string | undefined, ids: readonly string[]): string {
  const want = stored ?? start ?? ids[0];
  return ids.includes(want) ? want : ids[0];
}
