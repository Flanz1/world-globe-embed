/** Paints the routes on the editor's map (route-tool.ts): this map's at full strength, other maps' dimmed, the open route on top with its points, midpoints and, while drawing, the line to the pointer. Records what it drew, for the pointer. */
import type { Position } from "../../shared/geo.ts";
import { drawArrows, strokeCasing, strokeRuns } from "../../shared/route-draw.ts";
import { lineStyle, linesOf, routeColor, wrapCopies, type RouteFeature } from "../../shared/routes.ts";
import { displayLine, edgeMid, near } from "./route-geometry.ts";
import type { Pt, RouteState } from "./route-state.ts";
import type { EditorCtx } from "./ctx.ts";

/** How strongly other maps' routes are drawn: the same as their pins. */
const OTHER_ALPHA = 0.45;

export interface RouteLayerOptions {
  c: EditorCtx;
  st: RouteState;
  editable: () => boolean;
}

export interface RouteLayer {
  draw: (g: CanvasRenderingContext2D) => void;
  /** The last frame was slid by (dx, dy) pixels instead of painted again: what a click can hit goes along. */
  slide: (dx: number, dy: number) => void;
}

export function createRouteLayer(host: RouteLayerOptions): RouteLayer {
  const { c, st, editable } = host;
  function draw(g: CanvasRenderingContext2D): void {
    const frame = c.frame;
    const { w } = c.size();
    const span = 360 * c.cam.view.k;
    const cx = c.wx(c.size().vw / 2);
    st.drawn = new Map();
    st.vertexHandles = [];
    st.midHandles = [];
    const items: { id: string; f: RouteFeature; ls: Position[][]; own: boolean }[] = [];
    for (const r of c.slotRoutes()) {
      if (r.properties.slot !== c.slotName) continue;
      if (r.id === st.selected && st.draft) items.push({ id: r.id, f: st.draft, ls: st.lines, own: true });
      else if (c.doc.ownSet.has(r.properties.region) || c.pinsLayer.on()) items.push({ id: r.id, f: r, ls: linesOf(r.geometry), own: c.doc.ownSet.has(r.properties.region) });
    }
    if (st.draft && st.selected === "new") items.push({ id: "new", f: st.draft, ls: st.lines, own: true });
    const runsOf = (ls: Position[][]): Pt[][] => {
      const out: Pt[][] = [];
      for (const l of ls) {
        if (l.length < 2) continue;
        const line = displayLine(l, frame);
        const shift = near(line[0][0], cx) - line[0][0];
        const run = line.map(([lon, lat]) => ({ x: c.sx(lon + shift), y: c.sy(lat) }));
        const xs = run.map((p) => p.x);
        for (const dx of wrapCopies(Math.min(...xs) - 20, Math.max(...xs) + 20, span, w)) out.push(dx ? run.map((p) => ({ x: p.x + dx, y: p.y })) : run);
      }
      return out;
    };
    const style = (f: RouteFeature) => lineStyle(f.properties.kind, 2.5);
    const all = items.map((it) => ({ ...it, runs: runsOf(it.ls), open: it.id === st.selected }));
    for (const it of all) st.drawn.set(it.id, it.runs);
    // Others first (under), the open route last (on top) and wider.
    all.sort((a, b) => Number(a.own) - Number(b.own) || Number(a.open) - Number(b.open));
    g.save();
    for (const it of all) {
      g.globalAlpha = it.own ? 1 : OTHER_ALPHA;
      strokeCasing(g, it.runs, style(it.f), style(it.f).width * (it.open ? 1.5 : 1));
    }
    for (const it of all) {
      g.globalAlpha = it.own ? 1 : OTHER_ALPHA;
      const s = style(it.f);
      const wdt = s.width * (it.open ? 1.5 : 1);
      strokeRuns(g, it.runs, s, wdt, routeColor(it.f.properties));
      if (s.arrows) drawArrows(g, it.runs, wdt, routeColor(it.f.properties));
    }
    g.restore();
    if (!st.draft) return;
    // The open route's points, midpoints (only when it can be edited) and, while drawing, the line to the pointer.
    const canEditIt = editable();
    g.save();
    let ref = cx;
    const at = (p: Position): Pt => {
      const lon = near(p[0], ref);
      ref = lon;
      return { x: c.sx(lon), y: c.sy(p[1]) };
    };
    st.lines.forEach((l, li) => {
      // Each section starts in the copy nearest the centre, as its line is drawn (runsOf), not where the last one ended.
      ref = cx;
      const pts = l.map((p) => at(p));
      if (li === st.drawing && st.hoverAt && l.length) {
        const last = l[l.length - 1];
        const band = displayLine([last, st.hoverAt], frame);
        const shift = near(band[0][0], ref) - band[0][0];
        g.setLineDash([5, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = "rgba(255,255,255,.85)";
        g.beginPath();
        band.forEach(([lon, lat], i) => (i ? g.lineTo(c.sx(lon + shift), c.sy(lat)) : g.moveTo(c.sx(lon + shift), c.sy(lat))));
        g.stroke();
        g.setLineDash([]);
      }
      pts.forEach(({ x, y }, i) => {
        st.vertexHandles.push({ li, i, x, y });
        g.beginPath();
        g.arc(x, y, li === st.drawing && i === l.length - 1 ? 5.5 : 4.5, 0, Math.PI * 2);
        g.fillStyle = canEditIt ? "#ffffff" : "rgba(255,255,255,.6)";
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = "rgba(20,18,14,.9)";
        g.stroke();
      });
      if (!canEditIt || st.drawing !== null) return;
      for (let i = 1; i < l.length; i++) {
        const m = edgeMid(l[i - 1], l[i], frame);
        const x = c.sx(near(m[0], (c.lonLat(pts[i].x, 0)[0] + c.lonLat(pts[i - 1].x, 0)[0]) / 2));
        const y = c.sy(m[1]);
        // Too close to its ends to grab: leave it out.
        if (Math.hypot(x - pts[i].x, y - pts[i].y) < 14) continue;
        st.midHandles.push({ li, i, x, y, at: m });
        g.beginPath();
        g.arc(x, y, 3.5, 0, Math.PI * 2);
        g.fillStyle = "rgba(255,255,255,.55)";
        g.fill();
        g.lineWidth = 1;
        g.strokeStyle = "rgba(20,18,14,.8)";
        g.stroke();
      }
    });
    g.restore();
  }

  function slide(dx: number, dy: number): void {
    for (const p of [...st.vertexHandles, ...st.midHandles, ...[...st.drawn.values()].flat(2)]) {
      p.x += dx;
      p.y += dy;
    }
  }

  return { draw, slide };
}
