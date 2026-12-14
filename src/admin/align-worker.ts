/**
 * Runs the map matching of shared/align.ts off the page's thread (align-client.ts talks to it): registerMaps takes
 * about a second at 1024 px, and a nudge's live score a few tens of milliseconds, neither of which may freeze the dialog.
 *
 * Messages in: { op: "register", id, old, neu } (the images are sent along, and kept for the scores that follow) and
 * { op: "score", id, placement }. Message out: { id, result } or { id, error }.
 */
import { placementScore, registerMaps, type Gray } from "../shared/align.ts";
import type { Placement } from "../shared/types.ts";

type In = { op: "register"; id: number; old: Gray; neu: Gray } | { op: "score"; id: number; old?: Gray; neu?: Gray; placement: Placement };

let old: Gray | null = null;
let neu: Gray | null = null;

self.onmessage = (e: MessageEvent<In>) => {
  const m = e.data;
  try {
    if (m.op === "register") {
      old = m.old;
      neu = m.neu;
      (self as unknown as Worker).postMessage({ id: m.id, result: registerMaps(m.old, m.neu) });
    } else {
      if (m.old && m.neu) {
        old = m.old;
        neu = m.neu;
      }
      if (!old || !neu) throw new Error("no images");
      (self as unknown as Worker).postMessage({ id: m.id, result: placementScore(old, neu, m.placement) });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, error: (err as Error).message });
  }
};
