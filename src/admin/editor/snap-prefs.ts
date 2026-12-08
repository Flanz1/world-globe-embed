/** The editor's snapping and drawing aids: snapping, the coastline, the open freehand line and the grid (the first three remembered per browser), and the snap-target caches built from the parts. */
import { tryStorage } from "../../shared/storage.ts";
import type { Coast } from "./coast.ts";
import type { SnapRing, vertexIndex } from "./snap.ts";

export const SNAP_PREF = "wge.editor.snap";
export const KEEP_OPEN_PREF = "wge.editor.keepopen";
export const COAST_PREF = "wge.editor.coast";

export interface SnapPrefs {
  /** Snapping to other parts' and regions' vertices and lines (S, or the Snap button); remembered per browser. */
  snapOn: boolean;
  /** Freehand keeps the line open between strokes until it is closed (K, or the Keep open button); remembered per browser. */
  keepOpen: boolean;
  /** The map's coastline (loaded after the editor opens; null when the map has none). */
  coast: Coast | null;
  /** Snapping to the coastline too (O, or the Coast button); remembered per browser. Only with snapping on. */
  coastOn: boolean;
  /** The globe's 15° grid is shown (G). */
  gridOn: boolean;
  /** The snap targets for the parts at history version `version`. */
  ringCache: { version: number; rings: SnapRing[] };
  /** Vertices of the region's own rings that sit on the same spot as another (attached), per state. */
  glueCache: { version: number; index: ReturnType<typeof vertexIndex>; glued: Set<string> };
}

/** The preferences as this browser last left them (snapping and the coastline on, the open line off, when unset or unreadable). */
export function createSnapPrefs(): SnapPrefs {
  return {
    snapOn: tryStorage(() => localStorage.getItem(SNAP_PREF) !== "off", true),
    keepOpen: tryStorage(() => localStorage.getItem(KEEP_OPEN_PREF) === "on", false),
    coast: null,
    coastOn: tryStorage(() => localStorage.getItem(COAST_PREF) !== "off", true),
    gridOn: false,
    ringCache: { version: -1, rings: [] },
    glueCache: { version: -1, index: new Map(), glued: new Set() },
  };
}
