/** The Route tool's pointer and keys (route-tool.ts): click to add points or open a route, drag a point or midpoint, Alt+click or right-click to delete one, drag or pinch to pan and zoom, double-click, Enter and Backspace while drawing. Its listeners run first (capture) and keep the editor's own while the tool is on. */
import { lonDelta, round, wrapLonHalfOpen, type Position } from "../../shared/geo.ts";
import { MAX_ROUTE_VERTICES, routeVertexCount, type RouteFeature } from "../../shared/routes.ts";
import { can } from "../session.ts";
import { near } from "./route-geometry.ts";
import { prefs, type Pt, type RouteState } from "./route-state.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RoutePointerOptions {
  c: EditorCtx;
  st: RouteState;
  popover: HTMLDivElement;
  refreshForm: () => void;
  editable: () => boolean;
  reposition: () => void;
  open: (f: RouteFeature | null, at?: Position) => Promise<void>;
  savedOf: (id: string | null) => RouteFeature | null;
  finish: () => void;
}

export interface RoutePointer {
  key: (e: KeyboardEvent) => boolean;
}

export function attachRoutePointer(host: RoutePointerOptions): RoutePointer {
  const { c, st, popover, refreshForm, editable, reposition, open, savedOf, finish } = host;
  const coarse = () => matchMedia("(pointer: coarse)").matches;
  const reach = () => (coarse() ? 16 : 9);

  /** A map position at canvas pixels: on a pin when one is close (Snap to pins), else where the pointer is. */
  function pointAt(x: number, y: number): Position {
    if (prefs.snapPins) {
      let best: Position | null = null;
      let bestD = reach() + 3;
      for (const p of c.slotPins().filter((f) => c.pinsLayer.on() || c.pinsLayer.isOwn(f))) {
        const [lon, lat] = p.geometry.coordinates;
        const d = Math.hypot(c.sx(near(lon, c.lonLat(x, y)[0])) - x, c.sy(lat) - y);
        if (d < bestD) {
          bestD = d;
          best = [lon, lat];
        }
      }
      if (best) return best;
    }
    const [lon, lat] = c.lonLat(x, y);
    return [round(wrapLonHalfOpen(lon)), round(Math.max(-90, Math.min(90, lat)))];
  }

  function nearest<T extends Pt>(list: T[], x: number, y: number): T | null {
    let best: T | null = null;
    let bestD = reach();
    for (const it of list) {
      const d = Math.hypot(it.x - x, it.y - y);
      if (d < bestD) {
        bestD = d;
        best = it;
      }
    }
    return best;
  }

  /** The route whose line is under canvas pixels, if any. */
  function routeAt(x: number, y: number): string | null {
    let best: string | null = null;
    let bestD = reach() - 2;
    for (const [id, runs] of st.drawn)
      for (const run of runs)
        for (let i = 1; i < run.length; i++) {
          const a = run[i - 1];
          const b = run[i];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
          const d = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
          if (d < bestD) {
            bestD = d;
            best = id;
          }
        }
    return best;
  }

  const status = (text: string) => {
    const s = popover.querySelector<HTMLElement>(".rt-status");
    if (s) s.textContent = text;
  };

  function deleteVertex(li: number, i: number): void {
    const l = st.lines[li];
    if (l.length <= 2 && st.lines.length === 1) return status("A route needs at least two points. Delete the route instead.");
    l.splice(i, 1);
    if (l.length < 2) st.lines.splice(li, 1);
    refreshForm();
    c.draw();
  }

  function addPoint(p: Position): void {
    if (st.drawing === null) return;
    const l = st.lines[st.drawing];
    if (routeVertexCount(st.lines) >= MAX_ROUTE_VERTICES) return status(`A route can have at most ${MAX_ROUTE_VERTICES} points.`);
    const last = l[l.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) return;
    if (last && Math.abs(lonDelta(last[0], p[0])) >= 179.9) return status("Too far (half the world). Add a point in between first.");
    l.push(p);
    refreshForm();
    c.draw();
  }

  const mine = (e: Event) => {
    if (!st.on) return false;
    e.stopImmediatePropagation();
    return true;
  };
  c.canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (!mine(e) || (e.button !== 0 && e.button !== 2)) return;
      c.canvas.focus();
      const p = c.local(e);
      // Grabbing (or deleting) the open route's point, or a midpoint to add one.
      if (st.draft && st.drawing === null && editable()) {
        const v = nearest(st.vertexHandles, p.x, p.y);
        const m = v ? null : nearest(st.midHandles, p.x, p.y);
        if (v && (e.altKey || e.button === 2)) {
          e.preventDefault();
          return deleteVertex(v.li, v.i);
        }
        if (e.button === 0 && (v || m)) {
          e.preventDefault();
          if (m) st.lines[m.li].splice(m.i, 0, [round(m.at[0]), round(m.at[1])]);
          st.gesture = m ? { kind: "vertex", li: m.li, i: m.i } : { kind: "vertex", li: v!.li, i: v!.i };
          try {
            c.canvas.setPointerCapture(e.pointerId);
          } catch {
            /* not an active pointer: carry on */
          }
          c.draw();
          return;
        }
      }
      if (e.button !== 0) return;
      try {
        c.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* not an active pointer: carry on */
      }
      st.pts.set(e.pointerId, p);
      if (st.pts.size === 2) {
        const [a, b] = [...st.pts.values()];
        st.gesture = { kind: "pinch", d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (st.pts.size > 2) return;
      st.gesture = { kind: "map", x: p.x, y: p.y, t: performance.now(), moved: false };
    },
    true,
  );
  c.canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!st.on) return;
      const p = c.local(e);
      if (!st.gesture) {
        // Hover (the editor's cursor readout carries on): the rubber band to the next point.
        if (st.drawing !== null) {
          st.hoverAt = pointAt(p.x, p.y);
          c.draw();
        }
        return;
      }
      e.stopImmediatePropagation();
      const pt = st.pts.get(e.pointerId);
      if (pt) {
        pt.x = p.x;
        pt.y = p.y;
      }
      if (st.gesture.kind === "vertex") {
        const l = st.lines[st.gesture.li];
        if (!l || st.gesture.i >= l.length) return void (st.gesture = null);
        l[st.gesture.i] = pointAt(p.x, p.y);
        c.draw();
        return;
      }
      if (st.gesture.kind === "pinch") {
        if (st.pts.size !== 2) return;
        const [a, b] = [...st.pts.values()];
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        c.panBy(mx - st.gesture.mx, my - st.gesture.my);
        c.zoomAt(d / st.gesture.d, mx, my);
        st.gesture = { kind: "pinch", d, mx, my };
        return;
      }
      if (!st.gesture.moved && Math.hypot(p.x - st.gesture.x, p.y - st.gesture.y) < 4) return;
      st.gesture.moved = true;
      c.panBy(p.x - st.gesture.x, p.y - st.gesture.y);
      st.gesture.x = p.x;
      st.gesture.y = p.y;
    },
    true,
  );
  const up = (e: PointerEvent) => {
    st.pts.delete(e.pointerId);
    if (!mine(e)) return;
    const g = st.gesture;
    if (g?.kind === "pinch") {
      if (st.pts.size < 2) {
        const rest = [...st.pts.values()][0];
        st.gesture = rest ? { kind: "map", x: rest.x, y: rest.y, t: 0, moved: true } : null;
      }
      return;
    }
    st.gesture = null;
    if (g?.kind === "vertex") {
      refreshForm();
      reposition();
      c.draw();
      return;
    }
    if (g?.kind !== "map" || g.moved || e.type !== "pointerup" || performance.now() - g.t > 900) return;
    if (st.drawing !== null) return addPoint(pointAt(g.x, g.y));
    const id = routeAt(g.x, g.y);
    if (id && id !== "new") {
      if (id !== st.selected) void open(savedOf(id));
      return;
    }
    if (!can("regions")) return;
    void open(null, pointAt(g.x, g.y));
  };
  c.canvas.addEventListener("pointerup", up, true);
  c.canvas.addEventListener("pointercancel", up, true);
  c.canvas.addEventListener("lostpointercapture", up, true);
  c.canvas.addEventListener(
    "dblclick",
    (e) => {
      if (!mine(e) || st.drawing === null) return;
      e.preventDefault();
      // The double-click's two clicks each added a point at the same spot: keep one.
      const l = st.lines[st.drawing];
      const p = c.local(e);
      if (l.length >= 2) {
        const a = st.vertexHandles.filter((v) => v.li === st.drawing);
        const [va, vb] = [a[a.length - 1], a[a.length - 2]];
        if (va && vb && Math.hypot(va.x - vb.x, va.y - vb.y) < 6 && Math.hypot(va.x - p.x, va.y - p.y) < 8) l.pop();
      }
      finish();
    },
    true,
  );
  c.canvas.addEventListener(
    "contextmenu",
    (e) => {
      if (!mine(e)) return;
      e.preventDefault();
    },
    true,
  );

  function key(e: KeyboardEvent): boolean {
    if (!st.on || st.drawing === null || document.querySelector("dialog[open] dialog[open]")) return false;
    if (e.key === "Enter") {
      // Enter on a focused button (the popover's Cancel, a toolbar button) presses that button instead.
      if (e.target instanceof Element && e.target.closest("button, a[href], summary, [role='button']")) return false;
      finish();
      return true;
    }
    if (e.key === "Backspace") {
      st.lines[st.drawing].pop();
      refreshForm();
      c.draw();
      return true;
    }
    return false;
  }

  return { key };
}
