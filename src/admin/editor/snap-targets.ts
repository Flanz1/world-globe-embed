/**
 * The editor's snap targets and what is built on them: the rings a point can snap to (the region's own parts and
 * province borders, the neighbours shown, the coast), the nearest snap, tracing along a border between two snaps, the
 * attached vertices, and the Snap and Keep open switches. The finding and tracing themselves live in snap.ts.
 */
import { type SnapRing, snapRing, borderLoop, partRings, type Snap, findSnap, vertexIndex, withGlued, traceBetween } from "./snap.ts";
import { polygonsOf, openRing, unwrapRing, type Position } from "../../shared/geo.ts";
import { SNAP_PX } from "./pointer.ts";
import { tryStorage } from "../../shared/storage.ts";
import { SNAP_PREF, KEEP_OPEN_PREF } from "./snap-prefs.ts";
import { vkey, type VRef } from "./model.ts";
import { thinTrace } from "./coast.ts";
import { CLOSE_R } from "./render.ts";
import type { SnapPrefs } from "./snap-prefs.ts";
import type { EditorCtx } from "./ctx.ts";

export interface SnapTargets {
  toggleSnap: () => void;
  toggleKeepOpen: () => void;
  /** Which vertices are attached to others (worked out once per change of the parts). */
  glue: () => SnapPrefs["glueCache"];
  /** Whether a click at screen (x, y) would close the outline on its first point. */
  closesAt: (x: number, y: number) => boolean;
  /** What the polygon tool would add on the next click (for the preview), and whether it follows a border. */
  pendingTail: () => { pts: Position[]; traced: boolean } | null;
  /** What a snap is on, for the status line. */
  snapName: (sn: Snap, rings: readonly SnapRing[]) => string;
  /** The neighbours switched on in the "Other regions" panel, as snap targets. */
  shownNbRings: () => SnapRing[];
  coastRings: (tol?: number) => SnapRing[];
  lineRings: () => SnapRing[];
  /** `refs` with the vertices attached to them. */
  glued: (refs: VRef[]) => VRef[];
  /** The nearest snap to `pos` (by default among every target). */
  snapAt: (pos: Position, rings?: readonly SnapRing[], skip?: (ring: number) => boolean) => Snap | null;
  /** The border vertices to add between the last drawn point and `next`, when both snapped to the same ring. */
  traceTo: (next: Snap | null, from?: Snap | null) => Snap[];
  /** Every snap target for the current parts. */
  snapRings: () => SnapRing[];
  scale: () => { k: number; ky: number };
  snapIn: (rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean) => Snap | null;
  /** Extending a part: its own outline isn't a snap target. */
  extendSkip: (ri: number) => boolean;
}

export function createSnapTargets(c: EditorCtx): SnapTargets {
  const { ky, neighbours, hist, overlays, cam, sx, sy, wx, nearest, tsel, gest, prefs, parts, setMsg, changed, coastActive } = c;
  const { keepOpenBtn } = c.ui;
  /** The neighbours' rings, as snap targets (they never change while the editor is open). */
  const nbSnapRings: SnapRing[] = neighbours.flatMap((f, n) =>
    polygonsOf(f.geometry).flatMap((poly) => poly.map((r, ri) => snapRing(borderLoop(openRing(unwrapRing(r))), { kind: "neighbour", n, r: ri }))),
  );
  /** Only the neighbours switched on in the "Other regions" panel are snap targets: you can't snap to what you can't see. */
  const shownNbRings = (): SnapRing[] => nbSnapRings.filter((r) => r.src.kind === "neighbour" && overlays.visible(r.src.n));
  /** A neighbouring region's name, for the status line (plain text: names are untrusted). */
  const neighbourName = (n: number): string => {
    const f = neighbours[n];
    return f ? f.properties.name?.trim() || f.id : "another map";
  };
  /** Every snap target for the current parts: the region's own rings, then the neighbours'. */
  function snapRings(): SnapRing[] {
    // (An edit of anything but the outlines and borders keeps them; the other maps and the coast clear them when they change.)
    if (prefs.ringCache.parts !== parts() || prefs.ringCache.lines !== hist.state.lines) prefs.ringCache = { parts: parts(), lines: hist.state.lines, rings: [...partRings(parts()), ...lineRings(), ...shownNbRings(), ...coastRings()] };
    return prefs.ringCache.rings;
  }
  /** The coastline as snap targets, when coast snapping is on (at full detail, or simplified to `tol` degrees). */
  const coastRings = (tol = 0): SnapRing[] => (prefs.coast && prefs.coastOn ? (tol ? prefs.coast.ringsAt(tol) : prefs.coast.rings()) : []);
  /**
   * The nearest snap within reach: a vertex or line of a part, province border or region first;
   * only when there's none, the coast. Rings that `skip` returns true for are left out.
   */
  function snapIn(rings: readonly SnapRing[], pos: Position, skip?: (ring: number) => boolean): Snap | null {
    const sc = scale();
    const isCoast = (i: number) => rings[i].src.kind === "coast";
    const first = findSnap(rings, pos, sc, SNAP_PX, (i) => isCoast(i) || !!skip?.(i));
    if (first || !coastActive()) return first;
    return findSnap(rings, pos, sc, SNAP_PX, (i) => !isCoast(i) || !!skip?.(i));
  }
  /** The province borders as snap targets (open lines). */
  const lineRings = (): SnapRing[] => (hist.state.lines ?? []).map((l, i) => snapRing(l, { kind: "line", l: i }));
  const scale = () => ({ k: cam.view.k, ky });
  /** Where a point would snap (null when snapping is off or nothing is near). */
  const snapAt = (pos: Position, rings: readonly SnapRing[] = snapRings(), skip: (ring: number) => boolean = extendSkip): Snap | null =>
    prefs.snapOn ? snapIn(rings, pos, skip) : null;
  /** Extending a part: its own outline isn't a snap target (the tool already joins a shape that touches or nearly touches it). */
  const extendSkip = (ri: number): boolean => {
    const src = snapRings()[ri]?.src;
    return tsel.target === "extend" && gest.extendTarget >= 0 && src?.kind === "part" && src.p === gest.extendTarget;
  };
  function snapName(sn: Snap, rings: readonly SnapRing[]): string {
    const src = rings[sn.ring]?.src;
    if (!src) return "";
    const what = sn.kind === "vertex" ? "vertex" : "line";
    if (src.kind === "part") return `${what} of ${src.r ? `a hole in ${c.partName(src.p)}` : c.partName(src.p)}`;
    if (src.kind === "line") return `${what} of province border ${src.l + 1}`;
    if (src.kind === "coast") return "the coast";
    return `${what} of map ${neighbourName(src.n)}`;
  }
  function toggleSnap(): void {
    prefs.snapOn = !prefs.snapOn;
    if (!prefs.snapOn) gest.snapHint = null;
    tryStorage(() => localStorage.setItem(SNAP_PREF, prefs.snapOn ? "on" : "off"), undefined);
    setMsg(prefs.snapOn ? "Snapping on: points snap to other parts' and maps' vertices and lines. Hold Ctrl to place one freely." : "Snapping off.");
    c.draw();
  }
  function toggleKeepOpen(): void {
    prefs.keepOpen = !prefs.keepOpen;
    // Shown at once: the status refresh waits for the next animation frame, which lags on a busy machine.
    keepOpenBtn.checked = prefs.keepOpen;
    tryStorage(() => localStorage.setItem(KEEP_OPEN_PREF, prefs.keepOpen ? "on" : "off"), undefined);
    changed();
  }
  function glue(): typeof prefs.glueCache {
    // While a drag moves vertices, the attached ones move together, so who is attached doesn't change.
    if (prefs.glueCache.parts === parts() || (hist.dragging && prefs.glueCache.parts)) return prefs.glueCache;
    const index = vertexIndex(parts());
    const glued = new Set<string>();
    for (const list of index.values()) if (list.length > 1) for (const v of list) glued.add(vkey(v));
    prefs.glueCache = { parts: parts(), index, glued };
    return prefs.glueCache;
  }
  /** `refs` with the vertices attached to them. */
  const glued = (refs: VRef[]): VRef[] => withGlued(parts(), refs, glue().index);
  /** The border vertices to add between the last drawn point and `next`, when both snapped to the same ring. */
  function traceTo(next: Snap | null, from = gest.drawSnaps[gest.drawSnaps.length - 1]): Snap[] {
    if (!next || !from || from.ring !== next.ring || tsel.target === "split") return [];
    const rings = snapRings();
    const ring = rings[next.ring];
    if (!ring) return [];
    let tr = traceBetween(ring.pts, from, next, ky, gest.traceFlip, ring.open);
    // The coast is traced finely: add only as many of its points as the screen shows.
    if (ring.src.kind === "coast" && tr.length > 2) {
      // (`next` in the copy the trace gets to: closing once round the globe, that's the start's next copy.)
      const reach = tr[tr.length - 1].pos[0];
      const all: Position[] = [from.pos, ...tr.map((t) => t.pos), [nearest(next.pos[0], reach), next.pos[1]]];
      // (Never finer than a pixel of the raster the coast was traced on: finer is just its stair-steps.)
      const tol = Math.max(0.75 / cam.view.k, prefs.coast ? 360 / prefs.coast.data.width : 0);
      tr = thinTrace(all, tol, ky)
        .filter((i) => i > 0 && i < all.length - 1)
        .map((i) => tr[i - 1]);
    }
    return tr.map((t) => ({ pos: t.pos, ring: next.ring, at: t.at, kind: "vertex" as const }));
  }
  /** Whether a click at screen (x, y) would close the outline on its first point. */
  // (In the copy of the first point nearest the pointer: an outline drawn once round the globe closes on the start's next copy.)
  const closesAt = (x: number, y: number) => !!gest.drawing && !c.lineTarget() && gest.drawing.length >= 3 && Math.hypot(sx(nearest(gest.drawing[0][0], wx(x))) - x, sy(gest.drawing[0][1]) - y) <= CLOSE_R;
  /** What the polygon tool would add on the next click (for the preview), and whether it follows a border. */
  function pendingTail(): { pts: Position[]; traced: boolean } | null {
    if (!gest.drawing || !gest.cursor || tsel.tool !== "polygon") return null;
    if (closesAt(sx(gest.cursor[0]), sy(gest.cursor[1]))) {
      const tr = traceTo(gest.drawSnaps[0]);
      // The first point in the copy being closed on (the next one, for an outline once round the globe).
      return { pts: [...tr.map((t) => t.pos), [nearest(gest.drawing[0][0], gest.cursor[0]), gest.drawing[0][1]]], traced: tr.length > 0 };
    }
    const sn = gest.snapHint?.snap ?? null;
    const tr = traceTo(sn);
    return { pts: [...tr.map((t) => t.pos), sn ? sn.pos : gest.cursor], traced: tr.length > 0 };
  }
  return { toggleSnap, toggleKeepOpen, glue, closesAt, pendingTail, snapName, shownNbRings, coastRings, lineRings, glued, snapAt, traceTo, snapRings, scale, snapIn, extendSkip };
}
