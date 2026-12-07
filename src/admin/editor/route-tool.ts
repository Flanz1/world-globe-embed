/**
 * The region editor's Route tool: lines (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths) that
 * belong to the open map, like its pins. While it is on: click the map to start a route and to add points, double-click
 * or Enter to finish, Backspace removes the last point, Esc cancels. Click a route to open it; then drag a point to move
 * it, drag a midpoint to add one, Alt+click or right-click a point to delete it. Points snap to the pins on the map
 * (Snap to pins). Drag empty map to pan. A popover (a bottom sheet on phones) holds the route's form: name, kind,
 * colour, description, link and years. Routes save on their own, one commit each (../routes.ts); they are not part of
 * the region's Save or its undo history. A map that has never been saved has no id yet, so routes can't be drawn on it.
 */
import "../routes.css";
import { escapeHtml } from "../../shared/page.ts";
import { globeToImage, imageToGlobe, lonDelta, round, toLonLat as vecToLonLat, toVec, wrapLonHalfOpen, type GlobeFrame, type Position } from "../../shared/geo.ts";
import { formatLength } from "../../shared/measure.ts";
import type { PinFeature } from "../../shared/pins.ts";
import {
  MAX_ROUTE_VERTICES,
  MAX_ROUTES_PER_SLOT,
  ROUTE_DESCRIPTION_MAX,
  ROUTE_KINDS,
  ROUTE_NAME_MAX,
  globePath,
  isRouteKind,
  lineStyle,
  linesOf,
  routeColor,
  routeGeometry,
  routeKindInfo,
  routeLengthKm,
  routeVertexCount,
  unwrapLine,
  wrapCopies,
  type RouteFeature,
  type RouteKind,
} from "../../shared/routes.ts";
import { drawArrows, lineSample, strokeCasing, strokeRuns } from "../../shared/route-draw.ts";
import { SITE, copyText, h, switchRow } from "../dom.ts";
import { applyDates, datesFields } from "../dates.ts";
import type { Calendar } from "../../shared/timeline.ts";
import { confirmBox, modal } from "../region-dialogs.ts";
import { can, canDelete, canEdit } from "../session.ts";
import { deleteRouteById, saveRouteFrom } from "../routes.ts";

export interface RouteToolOptions {
  canvas: HTMLCanvasElement;
  slot: string;
  /** The slot's timeline, when it has one: its calendar writes the dates typed in the form. */
  calendar?: Calendar | null;
  /** The slot's map id (saved in each route). */
  mapId: string;
  /** The slot's pole padding and prime meridian shift: routes are great circles on the globe, so they bend on the flat map. */
  frame: GlobeFrame;
  /** The slot's world radius in km (0: not set), for the length readout. */
  radius: number;
  /** The slot's saved routes. */
  routes: () => RouteFeature[];
  /** Whether a route belongs to the open map (drawn at full strength, always shown). */
  own: (r: RouteFeature) => boolean;
  /** Other maps' routes show (dimmed): the "Show other pins" switch. */
  others: () => boolean;
  /** The pins drawn on the map now, to snap to. */
  pins: () => PinFeature[];
  /** The open map (region) new routes belong to, or why routes can't be drawn on it yet (it was never saved). */
  home: () => { id: string; name: string } | { why: string };
  /** Shows why a route can't be drawn (the editor's message line). */
  refuse: (why: string) => void;
  /** A route was saved or deleted from here. */
  onSaved?: () => void;
  /** Canvas CSS pixels of a pointer event. */
  local: (e: { clientX: number; clientY: number }) => { x: number; y: number };
  /** Longitude and latitude at canvas CSS pixels (not wrapped). */
  lonLat: (x: number, y: number) => [number, number];
  /** Canvas CSS pixels of a longitude and latitude (no world copy picked). */
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  /** The longitude at the middle of the view, to pick the world copy to draw on. */
  centreLon: () => number;
  /** Pixels per degree of longitude. */
  zoom: () => number;
  /** The canvas's CSS size; vw: the width left visible beside the floating inspector (the form keeps inside it when it fits). */
  size: () => { w: number; h: number; vw?: number };
  view: { pan: (dxPx: number, dyPx: number) => void; zoom: (factor: number, x: number, y: number) => void };
  /** Async gate before turning the tool on (closing the Pin or Comment tool). */
  beforeOn?: () => Promise<boolean>;
  /** The tool turned on or off (the editor drops other tools' half-finished work). */
  onToggle: (on: boolean) => void;
  /** Something to redraw. */
  changed: () => void;
}

export interface RouteTool {
  button: HTMLButtonElement;
  popover: HTMLElement;
  active: () => boolean;
  toggle: (on?: boolean) => Promise<boolean>;
  /** Resolves true when it is fine to carry on (no route with unsaved changes, or the person discarded it). */
  okToLeave: () => Promise<boolean>;
  /** Esc: cancels the section being drawn, closes the open route, or leaves the tool. Returns true if the tool was on. */
  escape: () => boolean;
  /** Enter and Backspace while drawing; true when the key was used. */
  key: (e: KeyboardEvent) => boolean;
  /** Puts the popover beside its route (call after the view changed). */
  reposition: () => void;
  /** Turns the tool on and opens a saved route (the Routes list in the side panel). */
  edit: (f: RouteFeature) => Promise<void>;
  /** Paints the routes (after the pins layer). */
  draw: (g: CanvasRenderingContext2D) => void;
}

/** How strongly other maps' routes are drawn: the same as their pins. */
const OTHER_ALPHA = 0.45;
/** The kind of the last route, so drawing several in a row doesn't mean choosing it each time. */
let lastKind: RouteKind = "road";
let snapPins = true;

type Pt = { x: number; y: number };

/** A section as drawn on the flat map: great circles on the globe, back in the map image's frame, longitudes continuous. */
function displayLine(line: readonly Position[], frame: GlobeFrame): Position[] {
  return unwrapLine(globePath(line, frame).map((p) => globeToImage(p, frame)));
}

/** The middle of an edge along its great circle, in the map image's frame. */
function edgeMid(a: Position, b: Position, frame: GlobeFrame): Position {
  const va = toVec(imageToGlobe(a, frame));
  const vb = toVec(imageToGlobe(b, frame));
  const m = globeToImage(vecToLonLat([va[0] + vb[0], va[1] + vb[1], va[2] + vb[2]]), frame);
  return [m[0], Math.max(-90, Math.min(90, m[1]))];
}

const near = (lon: number, ref: number) => lon + 360 * Math.round((ref - lon) / 360);

export function createRouteTool(o: RouteToolOptions): RouteTool {
  let on = false;
  /** The open route: a saved one (its id), "new", or null. */
  let selected: string | null = null;
  let draft: RouteFeature | null = null;
  /** The draft's sections while it is edited (its geometry is rebuilt from them on save). */
  let lines: Position[][] = [];
  /** The section being drawn (an index into `lines`), or null when not drawing. */
  let drawing: number | null = null;
  let hoverAt: Position | null = null;
  let snapshot = "";
  let busy = false;
  /** What the last draw put on screen: each route's runs (by id, "new" for a new one), and the open route's handles. */
  let drawn = new Map<string, Pt[][]>();
  let vertexHandles: { li: number; i: number; x: number; y: number }[] = [];
  let midHandles: { li: number; i: number; x: number; y: number; at: Position }[] = [];

  const button = h("button", { type: "button", className: "ghost", textContent: "Route", title: "Route (R): click the map to draw a route, click a route to edit it, drag the map to pan", ariaPressed: "false", dataset: { act: "route-tool", action: "draw-route" } });
  const popover = h("div", { className: "ed-route-pop", hidden: true, role: "dialog", ariaLabel: "Route" });
  for (const t of ["pointerdown", "pointerup", "mousedown", "wheel", "dblclick", "contextmenu"] as const) popover.addEventListener(t, (e) => e.stopPropagation());
  // For the browser checks (scripts/e2e/routes.mjs): where the open route's points and midpoints are, in canvas pixels.
  (o.canvas as HTMLCanvasElement & { wgeRoutes?: unknown }).wgeRoutes = {
    points: () => vertexHandles.map((v) => [v.x, v.y]),
    mids: () => midHandles.map((m) => [m.x, m.y]),
    /** How many saved routes the editor knows of (0 until the admin has loaded them). */
    count: () => o.routes().length,
  };

  const state = () => JSON.stringify([draft?.properties, lines]);
  const savedOf = (id: string | null) => (id && id !== "new" ? (o.routes().find((r) => r.id === id) ?? null) : null);
  const editable = (): boolean => !!draft && (selected === "new" ? can("regions") : canEdit(draft));
  function dirty(): boolean {
    if (!draft) return false;
    if (selected === "new") return lines.some((l) => l.length > 0) || !!draft.properties.name.trim();
    return state() !== snapshot;
  }

  async function okToLeave(): Promise<boolean> {
    if (!draft) return true;
    if (dirty() && !(await confirmBox("Unsaved route", "The route you are drawing or editing has changes that aren't saved. Discard them?", "Discard route", "Keep editing", true))) return false;
    close();
    return true;
  }

  function close(): void {
    if (popover.contains(document.activeElement)) o.canvas.focus();
    selected = null;
    draft = null;
    lines = [];
    drawing = null;
    hoverAt = null;
    // A drag that was going on points into the lines just dropped (Esc mid-drag).
    gesture = null;
    pts.clear();
    popover.hidden = true;
    popover.replaceChildren();
    o.changed();
  }

  /** Opens a saved route, or starts a new one at `at` (drawing its first section). */
  async function open(f: RouteFeature | null, at?: Position): Promise<void> {
    if (f && selected === f.id) return;
    if (!(await okToLeave())) return;
    if (!f) {
      const home = o.home();
      if ("why" in home) return o.refuse(home.why);
      if (o.routes().length >= MAX_ROUTES_PER_SLOT) return o.refuse(`This slot already has ${MAX_ROUTES_PER_SLOT} routes, the most an embed draws.`);
      selected = "new";
      draft = { $schema: "../../schema/route.schema.json", type: "Feature", id: "", properties: { slot: o.slot, map: o.mapId, name: "", kind: lastKind, region: home.id }, geometry: { type: "LineString", coordinates: [] } };
      lines = [at ? [at] : []];
      drawing = 0;
    } else {
      selected = f.id;
      draft = structuredClone(f);
      lines = structuredClone(linesOf(f.geometry));
      drawing = null;
    }
    snapshot = state();
    render();
    popover.hidden = false;
    reposition();
    o.changed();
  }

  /** Draws another section into the open route (a road broken by a ferry, a river's second arm). */
  function addSection(): void {
    if (!draft || drawing !== null || !editable()) return;
    lines.push([]);
    drawing = lines.length - 1;
    render();
    o.canvas.focus();
    o.changed();
  }

  /** Ends drawing: a section with fewer than two points is dropped, and a new route with nothing left is closed. */
  function finish(): void {
    if (drawing === null) return;
    if ((lines[drawing]?.length ?? 0) < 2) lines.splice(drawing, 1);
    drawing = null;
    hoverAt = null;
    if (!lines.length && selected === "new") return close();
    if (!lines.length) lines = structuredClone(linesOf(savedOf(selected)!.geometry));
    render();
    o.changed();
    const name = popover.querySelector<HTMLInputElement>("input[name=route-name]");
    if (name && !name.value) name.focus();
  }

  /** Esc while drawing: drops the section being drawn (a new route with nothing else is closed). */
  function cancelDrawing(): void {
    if (drawing === null) return;
    lines.splice(drawing, 1);
    drawing = null;
    hoverAt = null;
    if (!lines.length && selected === "new") return close();
    if (!lines.length) lines = structuredClone(linesOf(savedOf(selected)!.geometry));
    render();
    o.canvas.focus();
    o.changed();
  }

  /* ── Drawing ── */

  function draw(g: CanvasRenderingContext2D): void {
    const frame = o.frame;
    const { w } = o.size();
    const span = 360 * o.zoom();
    const cx = o.centreLon();
    drawn = new Map();
    vertexHandles = [];
    midHandles = [];
    const items: { id: string; f: RouteFeature; ls: Position[][]; own: boolean }[] = [];
    for (const r of o.routes()) {
      if (r.properties.slot !== o.slot) continue;
      if (r.id === selected && draft) items.push({ id: r.id, f: draft, ls: lines, own: true });
      else if (o.own(r) || o.others()) items.push({ id: r.id, f: r, ls: linesOf(r.geometry), own: o.own(r) });
    }
    if (draft && selected === "new") items.push({ id: "new", f: draft, ls: lines, own: true });
    const runsOf = (ls: Position[][]): Pt[][] => {
      const out: Pt[][] = [];
      for (const l of ls) {
        if (l.length < 2) continue;
        const line = displayLine(l, frame);
        const shift = near(line[0][0], cx) - line[0][0];
        const run = line.map(([lon, lat]) => ({ x: o.sx(lon + shift), y: o.sy(lat) }));
        const xs = run.map((p) => p.x);
        for (const dx of wrapCopies(Math.min(...xs) - 20, Math.max(...xs) + 20, span, w)) out.push(dx ? run.map((p) => ({ x: p.x + dx, y: p.y })) : run);
      }
      return out;
    };
    const style = (f: RouteFeature) => lineStyle(f.properties.kind, 2.5);
    const all = items.map((it) => ({ ...it, runs: runsOf(it.ls), open: it.id === selected }));
    for (const it of all) drawn.set(it.id, it.runs);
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
    if (!draft) return;
    // The open route's points, midpoints (only when it can be edited) and, while drawing, the line to the pointer.
    const canEditIt = editable();
    g.save();
    let ref = cx;
    const at = (p: Position): Pt => {
      const lon = near(p[0], ref);
      ref = lon;
      return { x: o.sx(lon), y: o.sy(p[1]) };
    };
    lines.forEach((l, li) => {
      // Each section starts in the copy nearest the centre, as its line is drawn (runsOf), not where the last one ended.
      ref = cx;
      const pts = l.map((p) => at(p));
      if (li === drawing && hoverAt && l.length) {
        const last = l[l.length - 1];
        const band = displayLine([last, hoverAt], frame);
        const shift = near(band[0][0], ref) - band[0][0];
        g.setLineDash([5, 4]);
        g.lineWidth = 1.5;
        g.strokeStyle = "rgba(255,255,255,.85)";
        g.beginPath();
        band.forEach(([lon, lat], i) => (i ? g.lineTo(o.sx(lon + shift), o.sy(lat)) : g.moveTo(o.sx(lon + shift), o.sy(lat))));
        g.stroke();
        g.setLineDash([]);
      }
      pts.forEach(({ x, y }, i) => {
        vertexHandles.push({ li, i, x, y });
        g.beginPath();
        g.arc(x, y, li === drawing && i === l.length - 1 ? 5.5 : 4.5, 0, Math.PI * 2);
        g.fillStyle = canEditIt ? "#ffffff" : "rgba(255,255,255,.6)";
        g.fill();
        g.lineWidth = 1.5;
        g.strokeStyle = "rgba(20,18,14,.9)";
        g.stroke();
      });
      if (!canEditIt || drawing !== null) return;
      for (let i = 1; i < l.length; i++) {
        const m = edgeMid(l[i - 1], l[i], frame);
        const x = o.sx(near(m[0], (o.lonLat(pts[i].x, 0)[0] + o.lonLat(pts[i - 1].x, 0)[0]) / 2));
        const y = o.sy(m[1]);
        // Too close to its ends to grab: leave it out.
        if (Math.hypot(x - pts[i].x, y - pts[i].y) < 14) continue;
        midHandles.push({ li, i, x, y, at: m });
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

  /* ── Pointer ── */

  const coarse = () => matchMedia("(pointer: coarse)").matches;
  const reach = () => (coarse() ? 16 : 9);

  /** A map position at canvas pixels: on a pin when one is close (Snap to pins), else where the pointer is. */
  function pointAt(x: number, y: number): Position {
    if (snapPins) {
      let best: Position | null = null;
      let bestD = reach() + 3;
      for (const p of o.pins()) {
        const [lon, lat] = p.geometry.coordinates;
        const d = Math.hypot(o.sx(near(lon, o.lonLat(x, y)[0])) - x, o.sy(lat) - y);
        if (d < bestD) {
          bestD = d;
          best = [lon, lat];
        }
      }
      if (best) return best;
    }
    const [lon, lat] = o.lonLat(x, y);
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
    for (const [id, runs] of drawn)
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
    const l = lines[li];
    if (l.length <= 2 && lines.length === 1) return status("A route needs at least two points. Delete the route instead.");
    l.splice(i, 1);
    if (l.length < 2) lines.splice(li, 1);
    refreshForm();
    o.changed();
  }

  function addPoint(p: Position): void {
    if (drawing === null) return;
    const l = lines[drawing];
    if (routeVertexCount(lines) >= MAX_ROUTE_VERTICES) return status(`A route can have at most ${MAX_ROUTE_VERTICES} points.`);
    const last = l[l.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) return;
    if (last && Math.abs(lonDelta(last[0], p[0])) >= 179.9) return status("That point is half the world away: add one in between first.");
    l.push(p);
    refreshForm();
    o.changed();
  }

  type Gesture = { kind: "vertex"; li: number; i: number } | { kind: "map"; x: number; y: number; t: number; moved: boolean } | { kind: "pinch"; d: number; mx: number; my: number } | null;
  let gesture: Gesture = null;
  const pts = new Map<number, Pt>();
  const mine = (e: Event) => {
    if (!on) return false;
    e.stopImmediatePropagation();
    return true;
  };
  o.canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (!mine(e) || (e.button !== 0 && e.button !== 2)) return;
      o.canvas.focus();
      const p = o.local(e);
      // Grabbing (or deleting) the open route's point, or a midpoint to add one.
      if (draft && drawing === null && editable()) {
        const v = nearest(vertexHandles, p.x, p.y);
        const m = v ? null : nearest(midHandles, p.x, p.y);
        if (v && (e.altKey || e.button === 2)) {
          e.preventDefault();
          return deleteVertex(v.li, v.i);
        }
        if (e.button === 0 && (v || m)) {
          e.preventDefault();
          if (m) lines[m.li].splice(m.i, 0, [round(m.at[0]), round(m.at[1])]);
          gesture = m ? { kind: "vertex", li: m.li, i: m.i } : { kind: "vertex", li: v!.li, i: v!.i };
          try {
            o.canvas.setPointerCapture(e.pointerId);
          } catch {
            /* not an active pointer: carry on */
          }
          o.changed();
          return;
        }
      }
      if (e.button !== 0) return;
      try {
        o.canvas.setPointerCapture(e.pointerId);
      } catch {
        /* not an active pointer: carry on */
      }
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        gesture = { kind: "pinch", d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
        return;
      }
      if (pts.size > 2) return;
      gesture = { kind: "map", x: p.x, y: p.y, t: performance.now(), moved: false };
    },
    true,
  );
  o.canvas.addEventListener(
    "pointermove",
    (e) => {
      if (!on) return;
      const p = o.local(e);
      if (!gesture) {
        // Hover (the editor's cursor readout carries on): the rubber band to the next point.
        if (drawing !== null) {
          hoverAt = pointAt(p.x, p.y);
          o.changed();
        }
        return;
      }
      e.stopImmediatePropagation();
      const pt = pts.get(e.pointerId);
      if (pt) {
        pt.x = p.x;
        pt.y = p.y;
      }
      if (gesture.kind === "vertex") {
        const l = lines[gesture.li];
        if (!l || gesture.i >= l.length) return void (gesture = null);
        l[gesture.i] = pointAt(p.x, p.y);
        o.changed();
        return;
      }
      if (gesture.kind === "pinch") {
        if (pts.size !== 2) return;
        const [a, b] = [...pts.values()];
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        o.view.pan(mx - gesture.mx, my - gesture.my);
        o.view.zoom(d / gesture.d, mx, my);
        gesture = { kind: "pinch", d, mx, my };
        return;
      }
      if (!gesture.moved && Math.hypot(p.x - gesture.x, p.y - gesture.y) < 4) return;
      gesture.moved = true;
      o.view.pan(p.x - gesture.x, p.y - gesture.y);
      gesture.x = p.x;
      gesture.y = p.y;
    },
    true,
  );
  const up = (e: PointerEvent) => {
    if (!mine(e)) return;
    pts.delete(e.pointerId);
    const g = gesture;
    if (g?.kind === "pinch") {
      if (pts.size < 2) {
        const rest = [...pts.values()][0];
        gesture = rest ? { kind: "map", x: rest.x, y: rest.y, t: 0, moved: true } : null;
      }
      return;
    }
    gesture = null;
    if (g?.kind === "vertex") {
      refreshForm();
      reposition();
      o.changed();
      return;
    }
    if (g?.kind !== "map" || g.moved || e.type !== "pointerup" || performance.now() - g.t > 900) return;
    if (drawing !== null) return addPoint(pointAt(g.x, g.y));
    const id = routeAt(g.x, g.y);
    if (id && id !== "new") {
      if (id !== selected) void open(savedOf(id));
      return;
    }
    if (!can("regions")) return;
    void open(null, pointAt(g.x, g.y));
  };
  o.canvas.addEventListener("pointerup", up, true);
  o.canvas.addEventListener("pointercancel", up, true);
  o.canvas.addEventListener(
    "dblclick",
    (e) => {
      if (!mine(e) || drawing === null) return;
      e.preventDefault();
      // The double-click's two clicks each added a point at the same spot: keep one.
      const l = lines[drawing];
      const p = o.local(e);
      if (l.length >= 2) {
        const a = vertexHandles.filter((v) => v.li === drawing);
        const [va, vb] = [a[a.length - 1], a[a.length - 2]];
        if (va && vb && Math.hypot(va.x - vb.x, va.y - vb.y) < 6 && Math.hypot(va.x - p.x, va.y - p.y) < 8) l.pop();
      }
      finish();
    },
    true,
  );
  o.canvas.addEventListener(
    "contextmenu",
    (e) => {
      if (!mine(e)) return;
      e.preventDefault();
    },
    true,
  );

  function key(e: KeyboardEvent): boolean {
    if (!on || drawing === null || document.querySelector("dialog[open] dialog[open]")) return false;
    if (e.key === "Enter") {
      // Enter on a focused button (the popover's Cancel, a toolbar button) presses that button instead.
      if (e.target instanceof Element && e.target.closest("button, a[href], summary, [role='button']")) return false;
      finish();
      return true;
    }
    if (e.key === "Backspace") {
      lines[drawing].pop();
      refreshForm();
      o.changed();
      return true;
    }
    return false;
  }

  /* ── The form ── */

  const lengthText = (): string => {
    const ls = lines.filter((l) => l.length >= 2);
    const n = routeVertexCount(lines);
    const pts_ = `${n} point${n === 1 ? "" : "s"}`;
    if (!o.radius || !ls.length) return pts_;
    const km = routeLengthKm(ls, o.frame, o.radius);
    return `${pts_} · ${formatLength(km, "km")} (${formatLength(km, "mi")})`;
  };

  function updateButtons(): void {
    const save = popover.querySelector<HTMLButtonElement>("button[type=submit]");
    if (save) {
      save.disabled = !dirty() || drawing !== null || !lines.some((l) => l.length >= 2);
      save.title = drawing !== null ? "Finish the line first (double-click or Enter)" : "";
    }
  }

  /** Updates what changes while drawing or dragging (the readout, the buttons), without rebuilding the form (keeps focus). */
  function refreshForm(): void {
    const len = popover.querySelector<HTMLElement>(".rt-len");
    if (len) len.textContent = lengthText();
    updateButtons();
  }

  const kindRadios = (p: RouteFeature["properties"], ok: boolean, onPick: () => void): HTMLElement => {
    const group = h("div", { className: "rt-kinds", role: "radiogroup", ariaLabel: "Kind (decides how the line is drawn)" });
    for (const k of ROUTE_KINDS) {
      const b = h("button", { type: "button", className: "ghost tiny rt-kind", role: "radio", ariaChecked: String(k.id === p.kind), tabIndex: k.id === p.kind ? 0 : -1, disabled: !ok, dataset: { kind: k.id }, title: k.label }, h("span", { className: "rt-sw" }, lineSample(k.id, k.color)), h("span", { textContent: k.label }));
      b.addEventListener("click", () => {
        p.kind = k.id;
        for (const c of group.querySelectorAll<HTMLElement>("[data-kind]")) {
          c.setAttribute("aria-checked", String(c.dataset.kind === k.id));
          c.tabIndex = c.dataset.kind === k.id ? 0 : -1;
        }
        onPick();
      });
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const all = [...group.querySelectorAll<HTMLButtonElement>("[data-kind]")];
        const next = all[(all.indexOf(b) + step + all.length) % all.length];
        next.click();
        next.focus();
      });
      group.append(b);
    }
    return group;
  };

  function render(): void {
    const f = draft;
    if (!f) return;
    const p = f.properties;
    const ok = editable();
    const isNew = selected === "new";
    const snap = h("input", { type: "checkbox", checked: snapPins, dataset: { action: "route-snap" }, ariaLabel: "Snap to pins" });
    snap.addEventListener("change", () => (snapPins = snap.checked));
    const close_ = h("button", { type: "button", className: "ghost", textContent: isNew ? "Cancel" : "Close", dataset: { action: "close-route" } });
    close_.addEventListener("click", () => void okToLeave());
    const head = h("div", { className: "ed-pin-head" }, h("strong", {}, h("span", { className: "rt-sw" }, lineSample(p.kind, routeColor(p))), " ", isNew ? "New route" : p.name || "Route"));
    const readout = h("p", { className: "muted small" }, h("span", { className: "rt-len", textContent: lengthText() }), h("span", { className: "rt-status", role: "status", ariaLive: "polite" }));
    if (drawing !== null) {
      // While drawing only the instructions show, so the form doesn't cover the map.
      popover.classList.add("drawing");
      popover.replaceChildren(
        h(
          "div",
          { className: "ed-pin-form rt-form", dataset: { route: selected ?? "" } },
          head,
          h(
            "div",
            { className: "ed-pin-body rt-drawing" },
            h("p", { className: "small", role: "status", ariaLive: "polite", textContent: "Click the map to add points. Double-click or Enter finishes, Backspace removes the last point, Esc cancels." }),
            readout,
            h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "tonal tiny", textContent: "Finish line", dataset: { action: "finish-route" }, onclick: finish }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
          ),
          h("div", { className: "ed-pin-foot" }, h("span", { className: "grow" }), close_),
        ),
      );
      reposition();
      return;
    }
    popover.classList.remove("drawing");
    const name = h("input", { type: "text", name: "route-name", maxLength: ROUTE_NAME_MAX, value: p.name, required: true, disabled: !ok, autocomplete: "off", ariaLabel: "Name", placeholder: "e.g. The King's Road" });
    const kindLabel = h("span", { className: "small", textContent: `Kind: ${routeKindInfo(p.kind).label}` });
    const kinds = kindRadios(p, ok, () => {
      kindLabel.textContent = `Kind: ${routeKindInfo(p.kind).label}`;
      if (!useColor.checked) color.value = routeKindInfo(p.kind).color;
      sync();
    });
    const useColor = h("input", { type: "checkbox", checked: !!p.color, disabled: !ok, ariaLabel: "Use a custom colour", name: "route-use-color" });
    const color = h("input", { type: "color", value: p.color && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : routeKindInfo(p.kind).color, disabled: !ok || !p.color, ariaLabel: "Colour", name: "route-color" });
    const desc = h("textarea", { rows: 2, maxLength: ROUTE_DESCRIPTION_MAX, value: p.description ?? "", disabled: !ok, ariaLabel: "Description", name: "route-description" });
    const link = h("input", { type: "url", value: p.link ?? "", disabled: !ok, placeholder: "https://… (the route's note)", autocomplete: "off", ariaLabel: "Link", name: "route-link" });
    const err = h("p", { className: "error small", role: "alert" });
    // The years the route exists (src/admin/dates.ts); only applied while they make sense.
    const dates = datesFields(p, { disabled: !ok, onInput: () => sync(), what: "the route", calendar: o.calendar });
    const save = h("button", { type: "submit", textContent: "Save route", dataset: { action: "save-route" } });
    const del = h("button", { type: "button", className: "ghost danger", textContent: "Delete route", dataset: { action: "delete-route" } });
    const sync = () => {
      p.name = name.value;
      color.disabled = !ok || !useColor.checked;
      if (useColor.checked) p.color = color.value;
      else delete p.color;
      const d = desc.value.trim();
      if (d) p.description = d;
      else delete p.description;
      const l = link.value.trim();
      if (l) p.link = l;
      else delete p.link;
      if (!dates.problem()) applyDates(p, dates.read());
      err.textContent = "";
      updateButtons();
      o.changed();
    };
    for (const c of [name, useColor, color, desc, link]) c.addEventListener("input", sync);
    const tools = ok
      ? h(
          "div",
          { className: "rt-drawing" },
          h("p", { className: "muted small", textContent: "Drag a point to move it, drag a midpoint to add one; Alt+click or right-click a point to delete it." }),
          h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "ghost tiny", textContent: "+ Section", title: "Draw another separate line into this route", dataset: { action: "add-section" }, onclick: addSection }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
        )
      : null;
    const form = h(
      "form",
      { className: "ed-pin-form rt-form", dataset: { route: selected ?? "" } },
      head,
      h(
        "div",
        { className: "ed-pin-body" },
        tools,
        readout,
        h("label", {}, "Name", name),
        h("div", { className: "ed-pin-kindfield" }, kindLabel, kinds),
        h("div", { className: "ed-pin-color" }, switchRow("Custom colour", useColor), color),
        h("label", {}, `Description (optional, up to ${ROUTE_DESCRIPTION_MAX} characters)`, desc),
        h("label", {}, "Link to the note (optional)", link),
        dates.el,
        p.createdBy ? h("p", { className: "muted small", textContent: `Drawn by ${p.createdBy.login}${p.updated ? ` · saved ${new Date(p.updated).toLocaleString()}` : ""}` }) : null,
        err,
        ok ? null : h("p", { className: "muted small", textContent: "You can look at this route, but only the person who drew it (or someone allowed to edit others' maps) can change it." }),
      ),
      h(
        "div",
        { className: "ed-pin-foot" },
        !isNew && canDelete(f) ? del : null,
        !isNew ? h("button", { type: "button", className: "ghost", textContent: "Embed code…", dataset: { action: "route-embed" }, onclick: () => embedDialog(f) }) : null,
        h("span", { className: "grow" }),
        close_,
        ok ? save : null,
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (dates.problem()) return void (err.textContent = dates.problem());
      void commit(err);
    });
    del.addEventListener("click", () => void remove(err));
    form.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        void okToLeave();
      }
    });
    popover.replaceChildren(form);
    updateButtons();
    reposition();
  }

  /** Beside the route (right of it, or left when that doesn't fit); while drawing, at the bottom of the map. On phones CSS makes it a bottom sheet. */
  function reposition(): void {
    if (!draft || popover.hidden) return;
    if (window.matchMedia("(max-width: 600px)").matches) {
      popover.style.left = popover.style.top = "";
      return;
    }
    const { h: hh } = o.size();
    const pw = popover.offsetWidth;
    const ph = popover.offsetHeight;
    const w = popoverWidth(o.size(), pw);
    if (drawing !== null || !vertexHandles.length) {
      popover.style.left = `${Math.round(Math.max(8, (w - pw) / 2))}px`;
      popover.style.top = `${Math.round(Math.max(8, hh - ph - 56))}px`;
      return;
    }
    const xs = vertexHandles.map((v) => v.x);
    const ys = vertexHandles.map((v) => v.y);
    const gap = 22;
    let x = Math.max(...xs) + gap;
    if (x + pw > w - 8) x = Math.min(...xs) - gap - pw;
    x = Math.max(8, Math.min(w - pw - 8, x));
    const y = Math.max(8, Math.min(hh - ph - 8, (Math.min(...ys) + Math.max(...ys)) / 2 - ph / 2));
    popover.style.left = `${Math.round(x)}px`;
    popover.style.top = `${Math.round(y)}px`;
  }

  async function commit(err: HTMLElement): Promise<void> {
    if (!draft || busy) return;
    if (drawing !== null) return void (err.textContent = "Finish the line first (double-click or Enter).");
    const ls = lines.filter((l) => l.length >= 2);
    if (!ls.length) return void (err.textContent = "Draw the route first: click the map to add at least two points.");
    const isNew = selected === "new";
    const f: RouteFeature = structuredClone(draft);
    f.geometry = routeGeometry(ls.map((l) => l.map(([x, y]) => [round(x), round(y)] as Position)));
    f.properties.slot = o.slot;
    f.properties.map = o.mapId || f.properties.map;
    // The commit takes seconds: by the time it lands the person may have closed this route, opened another, left the
    // tool or kept editing. Only the route that was saved, if it is still open, takes the saved state.
    const subject = draft;
    const at = state();
    busy = true;
    let why: string | null;
    try {
      why = await saveRouteFrom(f, isNew, (s) => {
        lastKind = isRouteKind(s.properties.kind) ? s.properties.kind : lastKind;
        if (draft !== subject || !draft) return;
        selected = s.id;
        if (state() === at) {
          // Stays open as saved, so it can be changed again or embedded.
          draft = structuredClone(s);
          lines = structuredClone(linesOf(s.geometry));
          snapshot = state();
        } else {
          // Changed while it was saving: keep those changes, now as changes to the saved route.
          draft.id = s.id;
          draft.properties.createdBy = s.properties.createdBy;
          draft.properties.created = s.properties.created;
          draft.properties.updatedBy = s.properties.updatedBy;
          draft.properties.updated = s.properties.updated;
          snapshot = JSON.stringify([s.properties, linesOf(s.geometry)]);
        }
        render();
        o.changed();
      });
    } finally {
      busy = false;
    }
    if (why) {
      if (draft === subject) err.textContent = why;
      return;
    }
    o.onSaved?.();
  }

  async function remove(err: HTMLElement): Promise<void> {
    if (!draft || selected === "new" || busy) return;
    const subject = draft;
    const f = savedOf(selected) ?? draft;
    if (!(await confirmBox("Delete route", `Delete “${f.properties.name}”? Embeds stop showing it once the site has rebuilt. It can be restored from Recently deleted for a few days.`, "Delete route", "Cancel", true))) return;
    // Closed, switched or already saving while the question was open.
    if (draft !== subject || busy) return;
    busy = true;
    let why: string | null;
    try {
      why = await deleteRouteById(f.id);
    } finally {
      busy = false;
    }
    if (why) {
      if (draft === subject) err.textContent = why;
      return;
    }
    // Close it only if it is still the route open (not one opened while the delete was saving).
    if (draft === subject) close();
    o.onSaved?.();
  }

  /** Embed code for a saved route: its kind, every route, or its map (which shows its pins and routes). */
  function embedDialog(f: RouteFeature): void {
    const slot = o.slot;
    const m = modal(`Embed “${f.properties.name}”`, "embed-dlg");
    const kind = routeKindInfo(f.properties.kind);
    const home = f.properties.region;
    const options: [string, string, string][] = [
      ["kind", `${kind.label} routes (?routes=${kind.id})`, `routes=${kind.id}`],
      ["all", "Every route of the slot (?routes=1)", "routes=1"],
      ...(home ? [["map", `Its map's pins and routes (?pins=${home})`, `pins=${home}`] as [string, string, string]] : []),
    ];
    const radios = options.map(([id, , q], i) => ({ q, box: h("input", { type: "radio", name: "route-embed", value: id, checked: i === 0 }) }));
    const code = h("textarea", { className: "code", readOnly: true, rows: 5, spellcheck: false, ariaLabel: "Embed code" });
    const copied = h("span", { className: "ok small", role: "status" });
    const update = () => {
      const q = radios.find((r) => r.box.checked)?.q ?? "routes=1";
      const url = new URL(`v/${encodeURIComponent(slot)}/?${q}`, SITE);
      code.value =
        `<iframe src="${escapeHtml(url.href.replace(/%2C/gi, ","))}" width="100%" height="480" style="border:0;border-radius:8px;background:transparent" ` +
        `loading="lazy" allow="fullscreen" title="${escapeHtml(`${f.properties.name} (${slot})`)}"></iframe>`;
      copied.textContent = "";
    };
    for (const r of radios) r.box.addEventListener("change", update);
    m.body.append(
      h("fieldset", { className: "rt-embed-opts" }, h("legend", { textContent: "Show" }), ...options.map(([, label], i) => h("label", { className: "check" }, radios[i].box, label))),
      code,
      h("p", { className: "muted small", textContent: "The map's own embed shows its routes too. Add &routes=… to any embed of this slot. New and changed routes show up in embeds after the next deploy." }),
    );
    m.foot.append(copied, h("button", { type: "button", textContent: "Copy embed code", onclick: () => copyText(code.value, copied, code) }));
    update();
  }

  async function toggle(v = !on): Promise<boolean> {
    if (v === on) return true;
    if (v && o.beforeOn && !(await o.beforeOn())) return false;
    if (!v && !(await okToLeave())) return false;
    if (v === on) return true;
    on = v;
    button.setAttribute("aria-pressed", String(on));
    o.canvas.style.cursor = on ? "crosshair" : "";
    if (!on) close();
    o.onToggle(on);
    return true;
  }
  button.addEventListener("click", () => void toggle());

  return {
    button,
    popover,
    active: () => on,
    toggle,
    okToLeave,
    key,
    reposition,
    draw,
    edit: async (f) => {
      if (!(await toggle(true))) return;
      await open(f);
    },
    escape: () => {
      if (!on) return false;
      if (drawing !== null) cancelDrawing();
      else if (draft) void okToLeave();
      else void toggle(false);
      return true;
    },
  };
}

/** The width a popover keeps inside: beside the floating inspector when it fits there, else the whole canvas. */
function popoverWidth(s: { w: number; vw?: number }, pw: number): number {
  return s.vw && s.vw >= pw + 16 ? s.vw : s.w;
}
