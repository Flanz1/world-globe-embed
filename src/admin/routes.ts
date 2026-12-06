/**
 * Routes on the Pins tab: lines (roads, trade routes, rivers, sea lanes, army marches, pilgrim paths) drawn on a slot's
 * map beside its pins and sorted into the same pin maps. "Draw a route": click to add points, double-click or Enter to
 * finish, Backspace removes the last point, Esc cancels. Then drag a point to move it, drag a midpoint to add one,
 * Alt+click or right-click a point to delete it; points snap to pins (Snap to pins). Each route is one file,
 * content/routes/<id>.json, and every save is one commit (same permissions as pins).
 *
 * pins.ts owns the map pane, the list and the inspector; this module draws on the pane's canvas (drawRoutes), adds rows
 * to the list (routeRows), fills the inspector while a route is open (routeForm) and listens to the pane for its own
 * clicks and drags. Embeds draw routes with ?routes=… (viewer/routes.ts).
 */
import "./routes.css";
import { escapeHtml } from "../shared/page.ts";
import { serialize } from "../shared/json.ts";
import { globeToImage, lonDelta, round, toLonLat as vecToLonLat, toVec, imageToGlobe, type GlobeFrame, type Position } from "../shared/geo.ts";
import { formatLength } from "../shared/measure.ts";
import { safeLink, type PinFeature } from "../shared/pins.ts";
import type { PinMap } from "../shared/pinmaps.ts";
import {
  MAX_ROUTE_VERTICES,
  MAX_ROUTES_PER_SLOT,
  ROUTE_DESCRIPTION_MAX,
  ROUTE_ID,
  ROUTE_KINDS,
  ROUTE_NAME_MAX,
  checkRoute,
  globePath,
  isRouteKind,
  lineStyle,
  linesOf,
  midpoint,
  routeColor,
  routeGeometry,
  routeKindInfo,
  routeLengthKm,
  routePath,
  routeVertexCount,
  unwrapLine,
  wrapCopies,
  type RouteFeature,
  type RouteKind,
} from "../shared/routes.ts";
import { drawArrows, lineSample, strokeCasing, strokeRuns } from "../shared/route-draw.ts";
import type { MapMeta } from "../shared/types.ts";
import { SITE, copyText, h, inspHead, switchRow } from "./dom.ts";
import { applyDates, datesFields } from "./dates.ts";
import type { GitHub } from "./github.ts";
import { hasPendingSaves, optimistic } from "./optimistic.ts";
import { loadParsed, stamp, type Parsed } from "./helpers.ts";
import { confirmBox, modal } from "./region-dialogs.ts";
import { account, can, canDelete, canEdit, refusal } from "./session.ts";

/** What the Pins tab lends this module. */
export interface RouteHost {
  gh: () => GitHub;
  pane: () => HTMLElement;
  slot: () => string;
  map: () => MapMeta | undefined;
  /** The slot's pole padding and prime meridian shift: routes are great circles on the globe, so they bend on the flat map. */
  frame: () => GlobeFrame;
  /** The slot's world radius in km (0: not set), for the length readout. */
  radius: () => number;
  /** Pane pixels of a map position, and back (clamped to the map, rounded). */
  sx: (lon: number) => number;
  sy: (lat: number) => number;
  toLonLat: (x: number, y: number) => [number, number];
  /** Pixels per degree of longitude. */
  zoom: () => number;
  paneSize: () => { w: number; h: number };
  redraw: () => void;
  /** Re-renders the Pins tab's form, list and controls. */
  renderAll: () => void;
  /** Asks before an unsaved pin is thrown away; true when it's fine to carry on. */
  leavePin: () => Promise<boolean>;
  /** Closes the pin form, place mode and any folder or pin map in the inspector, without asking. */
  clearPin: () => void;
  /** Place-pins mode is on (clicks drop pins). */
  placing: () => boolean;
  /** Bulk selection of pins is on. */
  selecting: () => boolean;
  /** The slot's saved pins, for snapping. */
  pins: () => PinFeature[];
  /** The slot's pin maps. */
  pinMaps: () => PinMap[];
  centreAt: (lon: number, lat: number) => void;
}

export interface RouteEntry {
  id: string;
  path: string;
  sha: string;
  feature: RouteFeature | null;
  problem?: string;
}

let host: RouteHost;
let entries: RouteEntry[] = [];
const parsed = new Map<string, Parsed<RouteFeature>>();
const inFlight = new Map<string, number>();

/** The route open in the inspector: a saved one (its id), or "new". */
let selected: string | null = null;
let draft: RouteFeature | null = null;
/** The draft's sections while it is edited (its geometry is rebuilt from them on save). */
let lines: Position[][] = [];
/** The section being drawn (an index into `lines`), or null when not drawing. */
let drawing: number | null = null;
/** Where the pointer is while drawing, for the rubber band to the next point. */
let hoverAt: Position | null = null;
let drag: { li: number; i: number; moved: boolean } | null = null;
let snapPins = true;
let lastKind: RouteKind = "road";
let lastPinMap = "";
let button: HTMLButtonElement | null = null;

const parseRoute = (text: string): Parsed<RouteFeature> => {
  const feature = JSON.parse(text) as RouteFeature;
  if (feature?.type !== "Feature" || !feature.properties || !feature.geometry || !isRouteKind(feature.properties.kind) || !/^(Multi)?LineString$/.test(feature.geometry.type)) throw new Error("not a route");
  return { feature, problem: checkRoute(feature)[0] };
};

const entryOf = (id: string | null) => entries.find((e) => e.id === id);
const slotRoutes = () => entries.filter((e) => e.feature && e.feature.properties.slot === host.slot());
export const routeEntries = (): RouteEntry[] => entries;
/** A route is open in the inspector (being drawn or edited). */
export const routeOpen = (): boolean => !!draft;

/** Whether the person may change the open route. */
function editable(): boolean {
  if (!draft) return false;
  return selected === "new" ? can("regions") : canEdit(entryOf(selected)?.feature);
}

/* ── Loading ── */

/** Reads content/routes/ (with the pins, before the Pins tab may have been built). */
export async function loadRoutes(gh: GitHub): Promise<void> {
  const files = (await gh.listTree("content/routes")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const loaded: RouteEntry[] = await loadParsed(gh, files, parsed, parseRoute, "This file isn't a valid route (broken JSON or wrong shape).");
  // A save is still on its way: this read may predate it. The save reloads when it's done.
  if (hasPendingSaves()) return;
  entries = loaded;
}

/* ── State changes ── */

/** Closes the open route without asking (another pin, folder or slot was picked). */
export function dropRoute(): void {
  selected = null;
  draft = null;
  lines = [];
  drawing = null;
  hoverAt = null;
  drag = null;
}

export function routeDirty(): boolean {
  if (!draft) return false;
  if (selected === "new") return lines.some((l) => l.length > 0) || !!draft.properties.name.trim();
  const was = entryOf(selected)?.feature;
  if (!was) return true;
  return JSON.stringify(was.properties) !== JSON.stringify(draft.properties) || JSON.stringify(linesOf(was.geometry)) !== JSON.stringify(lines);
}

/** Asks before unsaved route changes are thrown away, then closes the route; true when it is fine to carry on. */
export async function leaveRoute(): Promise<boolean> {
  if (!draft) return true;
  if (routeDirty() && !(await confirmBox("Unsaved route", "The route you are drawing or editing has changes that aren't saved. Discard them?", "Discard route", "Keep editing", true))) return false;
  dropRoute();
  return true;
}

function blankRoute(): RouteFeature {
  const map = host.map();
  const pm = lastPinMap && host.pinMaps().some((m) => m.id === lastPinMap) ? { pinMap: lastPinMap } : {};
  return {
    $schema: "../../schema/route.schema.json",
    type: "Feature",
    id: "",
    properties: { slot: host.slot(), map: map?.id ?? "", name: "", kind: lastKind, ...pm },
    geometry: { type: "LineString", coordinates: [] },
  };
}

/** "Draw a route": a new route, drawing its first section. Pressed again while drawing, it finishes the line. */
async function startNew(): Promise<void> {
  if (drawing !== null) return finish();
  if (!(await leaveRoute()) || !(await host.leavePin())) return;
  host.clearPin();
  selected = "new";
  draft = blankRoute();
  lines = [[]];
  drawing = 0;
  host.renderAll();
  host.pane().focus();
}

/** Draws another section into the open route (a road broken by a ferry, a river's second arm). */
function addSection(): void {
  if (!draft || drawing !== null || !editable()) return;
  lines.push([]);
  drawing = lines.length - 1;
  host.renderAll();
  host.pane().focus();
}

/** Ends drawing: a section with fewer than two points is dropped, and a new route with nothing left is closed. */
function finish(): void {
  if (drawing === null) return;
  if ((lines[drawing]?.length ?? 0) < 2) lines.splice(drawing, 1);
  drawing = null;
  hoverAt = null;
  if (!lines.length && selected === "new") dropRoute();
  else if (!lines.length) lines = structuredClone(linesOf(entryOf(selected)!.feature!.geometry));
  host.renderAll();
  const name = document.querySelector<HTMLInputElement>(".rt-form input[name=route-name]");
  if (name && !name.value) name.focus();
}

/** Esc while drawing: drops the section being drawn (a new route with nothing else is closed). */
function cancelDrawing(): void {
  if (drawing === null) return;
  lines.splice(drawing, 1);
  drawing = null;
  hoverAt = null;
  if (!lines.length && selected === "new") dropRoute();
  else if (!lines.length) lines = structuredClone(linesOf(entryOf(selected)!.feature!.geometry));
  host.renderAll();
  host.pane().focus();
}

async function selectRoute(id: string, centre: boolean): Promise<void> {
  if (selected === id) return;
  if (!(await leaveRoute()) || !(await host.leavePin())) return;
  const e = entryOf(id);
  if (!e?.feature) return;
  host.clearPin();
  selected = id;
  draft = structuredClone(e.feature);
  lines = structuredClone(linesOf(e.feature.geometry));
  drawing = null;
  if (centre) {
    const mid = midpoint(lines);
    if (mid) host.centreAt(mid[0], mid[1]);
  }
  host.renderAll();
}

/* ── Drawing on the pane's canvas ── */

type Pt = { x: number; y: number };
/** What the last draw put on screen, for clicks: each route's runs (by id, "new" for a new one), and the open route's handles. */
let drawn = new Map<string, Pt[][]>();
let vertexHandles: { li: number; i: number; x: number; y: number }[] = [];
let midHandles: { li: number; i: number; x: number; y: number; at: Position }[] = [];

/** A section as drawn on the flat pane: great circles on the globe, back in the map image's frame, longitudes continuous. */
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

/** Marks the pane while a route is drawn ("draw": pins let clicks through, to snap to them) or edited ("edit"). */
function syncRouting(): void {
  const pane = host.pane();
  if (draft && drawing !== null) pane.dataset.routing = "draw";
  else if (draft && editable()) pane.dataset.routing = "edit";
  else delete pane.dataset.routing;
}

/** Draws the slot's routes (the open one as edited, with its handles). Called by the Pins tab's draw(), after the map and regions. */
export function drawRoutes(g: CanvasRenderingContext2D): void {
  if (!host) return;
  const frame = host.frame();
  const { w } = host.paneSize();
  const span = 360 * host.zoom();
  syncRouting();
  drawn = new Map();
  vertexHandles = [];
  midHandles = [];
  const items: { id: string; f: RouteFeature; ls: Position[][] }[] = slotRoutes().map((e) => (e.id === selected && draft ? { id: e.id, f: draft, ls: lines } : { id: e.id, f: e.feature!, ls: linesOf(e.feature!.geometry) }));
  if (draft && selected === "new") items.push({ id: "new", f: draft, ls: lines });
  const runsOf = (ls: Position[][]): Pt[][] => {
    const out: Pt[][] = [];
    for (const l of ls) {
      if (l.length < 2) continue;
      const run = displayLine(l, frame).map(([lon, lat]) => ({ x: host.sx(lon), y: host.sy(lat) }));
      const xs = run.map((p) => p.x);
      for (const dx of wrapCopies(Math.min(...xs) - 20, Math.max(...xs) + 20, span, w)) out.push(dx ? run.map((p) => ({ x: p.x + dx, y: p.y })) : run);
    }
    return out;
  };
  const style = (f: RouteFeature) => lineStyle(f.properties.kind, 2.5);
  const all = items.map((it) => ({ ...it, runs: runsOf(it.ls), open: it.id === selected }));
  for (const it of all) drawn.set(it.id, it.runs);
  // Casings first, the open route last (on top) and wider.
  all.sort((a, b) => Number(a.open) - Number(b.open));
  for (const it of all) strokeCasing(g, it.runs, style(it.f), style(it.f).width * (it.open ? 1.5 : 1));
  for (const it of all) {
    const s = style(it.f);
    const wdt = s.width * (it.open ? 1.5 : 1);
    strokeRuns(g, it.runs, s, wdt, routeColor(it.f.properties));
    if (s.arrows) drawArrows(g, it.runs, wdt, routeColor(it.f.properties));
  }
  if (!draft) return;
  // The open route's points, midpoints (only when it can be edited) and, while drawing, the line to the pointer.
  const canEditIt = editable();
  g.save();
  if (drawing !== null && hoverAt && lines[drawing]?.length) {
    const last = lines[drawing][lines[drawing].length - 1];
    const band = displayLine([last, hoverAt], frame).map(([lon, lat]) => ({ x: host.sx(lon), y: host.sy(lat) }));
    g.setLineDash([5, 4]);
    g.lineWidth = 1.5;
    g.strokeStyle = "rgba(255,255,255,.85)";
    g.beginPath();
    band.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.stroke();
    g.setLineDash([]);
  }
  lines.forEach((l, li) => {
    l.forEach(([lon, lat], i) => {
      const x = host.sx(lon);
      const y = host.sy(lat);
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
      const at = edgeMid(l[i - 1], l[i], frame);
      const x = host.sx(at[0]);
      const y = host.sy(at[1]);
      // Too close to its ends to grab: leave it out.
      if (Math.hypot(x - host.sx(l[i][0]), y - host.sy(l[i][1])) < 14) continue;
      midHandles.push({ li, i, x, y, at });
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

/* ── Pointer and keys on the pane ── */

const coarse = () => matchMedia("(pointer: coarse)").matches;
const reach = () => (coarse() ? 16 : 9);

const local = (e: { clientX: number; clientY: number }) => {
  const r = host.pane().getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

/** A point for the map at a pane position: on a pin when one is close (Snap to pins), else where the pointer is. */
function pointAt(x: number, y: number): Position {
  if (snapPins) {
    let best: Position | null = null;
    let bestD = reach() + 3;
    for (const p of host.pins()) {
      const [lon, lat] = p.geometry.coordinates;
      const d = Math.hypot(host.sx(lon) - x, host.sy(lat) - y);
      if (d < bestD) {
        bestD = d;
        best = [lon, lat];
      }
    }
    if (best) return best;
  }
  return host.toLonLat(x, y);
}

function nearest<T extends { x: number; y: number }>(list: T[], x: number, y: number): T | null {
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

/** The saved route whose line is under a pane position, if any. */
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
  const s = document.querySelector<HTMLElement>(".rt-form .rt-status");
  if (s) s.textContent = text;
};

function deleteVertex(li: number, i: number): void {
  const l = lines[li];
  if (l.length <= 2 && lines.length === 1) return status("A route needs at least two points. Delete the route instead.");
  l.splice(i, 1);
  if (l.length < 2) lines.splice(li, 1);
  refreshForm();
  host.redraw();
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
  host.redraw();
}

function wirePane(): void {
  const pane = host.pane();
  let down: { x: number; y: number; t: number } | null = null;
  pane.addEventListener(
    "pointerdown",
    (e) => {
      if ((e.target as HTMLElement).closest("button") || host.selecting()) return;
      const p = local(e);
      down = { ...p, t: performance.now() };
      if (!draft || drawing !== null || !editable()) return;
      // Grabbing the open route's point (or midpoint): this module takes the gesture, so the map doesn't pan.
      const v = nearest(vertexHandles, p.x, p.y);
      const m = v ? null : nearest(midHandles, p.x, p.y);
      if (!v && !m) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      down = null;
      if (v && (e.altKey || e.button === 2)) return deleteVertex(v.li, v.i);
      if (e.button !== 0) return;
      if (m) {
        lines[m.li].splice(m.i, 0, [round(m.at[0]), round(m.at[1])]);
        drag = { li: m.li, i: m.i, moved: true };
      } else drag = { li: v!.li, i: v!.i, moved: false };
      pane.setPointerCapture(e.pointerId);
      host.redraw();
    },
    { capture: true },
  );
  pane.addEventListener(
    "pointermove",
    (e) => {
      if (drag) {
        e.stopImmediatePropagation();
        const p = local(e);
        lines[drag.li][drag.i] = pointAt(p.x, p.y);
        drag.moved = true;
        host.redraw();
        return;
      }
      if (drawing !== null && !e.buttons) {
        const p = local(e);
        hoverAt = pointAt(p.x, p.y);
        host.redraw();
      }
    },
    { capture: true },
  );
  pane.addEventListener("pointerleave", () => {
    if (hoverAt) {
      hoverAt = null;
      host.redraw();
    }
  });
  pane.addEventListener(
    "pointerup",
    (e) => {
      if (drag) {
        e.stopImmediatePropagation();
        drag = null;
        refreshForm();
        host.redraw();
        return;
      }
      const d = down;
      down = null;
      if (!d || e.button !== 0 || host.selecting() || host.placing()) return;
      const p = local(e);
      if (Math.hypot(p.x - d.x, p.y - d.y) > 4 || performance.now() - d.t > 900) return;
      if (drawing !== null) return addPoint(pointAt(p.x, p.y));
      const id = routeAt(p.x, p.y);
      if (id && id !== "new" && id !== selected) void selectRoute(id, false);
    },
    { capture: true },
  );
  pane.addEventListener("dblclick", (e) => {
    if (drawing === null) return;
    e.preventDefault();
    // The double-click's two clicks each added a point at the same spot: keep one.
    const l = lines[drawing];
    const p = local(e);
    if (l.length >= 2) {
      const a = l[l.length - 1];
      const b = l[l.length - 2];
      if (Math.hypot(host.sx(a[0]) - host.sx(b[0]), host.sy(a[1]) - host.sy(b[1])) < 6 && Math.hypot(host.sx(a[0]) - p.x, host.sy(a[1]) - p.y) < 8) l.pop();
    }
    finish();
  });
  pane.addEventListener("contextmenu", (e) => {
    if (draft && editable()) e.preventDefault();
  });
  // Keys anywhere in the Pins tab, except while typing in a field.
  const root = pane.closest<HTMLElement>("#tab-pins") ?? pane;
  root.addEventListener("keydown", (e) => {
    if (drawing === null || e.defaultPrevented || document.querySelector("dialog[open]")) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable=true]")) return;
    if (e.key === "Enter") {
      e.preventDefault();
      finish();
    } else if (e.key === "Backspace") {
      e.preventDefault();
      lines[drawing].pop();
      refreshForm();
      host.redraw();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelDrawing();
    }
  });
}

/* ── The inspector form ── */

const lengthText = (): string => {
  const r = host.radius();
  const ls = lines.filter((l) => l.length >= 2);
  const n = routeVertexCount(lines);
  const pts = `${n} point${n === 1 ? "" : "s"}`;
  if (!r || !ls.length) return pts;
  const km = routeLengthKm(ls, host.frame(), r);
  return `${pts} · ${formatLength(km, "km")} (${formatLength(km, "mi")})`;
};

/** Updates what changes while drawing or dragging (the readout, the buttons), without rebuilding the form (keeps focus). */
function refreshForm(): void {
  const box = document.querySelector(".rt-form");
  if (!box) return;
  const len = box.querySelector<HTMLElement>(".rt-len");
  if (len) len.textContent = lengthText();
  updateButtons();
  syncRouteButton();
}

function updateButtons(): void {
  const save = document.querySelector<HTMLButtonElement>(".rt-form button[type=submit]");
  if (save) {
    save.disabled = !routeDirty() || drawing !== null || !lines.some((l) => l.length >= 2);
    save.title = drawing !== null ? "Finish the line first (double-click or Enter)" : "";
  }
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

/**
 * Fills the Pins tab's inspector with the open route's form; false when no route is open (the Pins tab shows its own).
 * `rebuild` false: only refresh what changes (the readout and buttons), so typing keeps its focus.
 */
export function routeForm(box: HTMLElement, rebuild: boolean): boolean {
  if (!draft) return false;
  if (!rebuild && box.querySelector(".rt-form")) {
    refreshForm();
    return true;
  }
  const f = draft;
  const p = f.properties;
  const ok = editable();
  const isNew = selected === "new";
  const name = h("input", { type: "text", name: "route-name", maxLength: ROUTE_NAME_MAX, value: p.name, required: true, disabled: !ok, autocomplete: "off", ariaLabel: "Name", placeholder: "e.g. The King's Road" });
  const kindLabel = h("span", { className: "small", textContent: `Kind: ${routeKindInfo(p.kind).label}` });
  const kinds = kindRadios(p, ok, () => {
    kindLabel.textContent = `Kind: ${routeKindInfo(p.kind).label}`;
    if (!useColor.checked) color.value = routeKindInfo(p.kind).color;
    sync();
  });
  const maps = host.pinMaps();
  const pinMap = h("select", { name: "route-pinmap", disabled: !ok, ariaLabel: "Pin map" }, h("option", { value: "", textContent: "None" }), ...maps.map((m) => h("option", { value: m.id, textContent: m.name, selected: m.id === p.pinMap })));
  const useColor = h("input", { type: "checkbox", checked: !!p.color, disabled: !ok, ariaLabel: "Use a custom colour" });
  const color = h("input", { type: "color", value: p.color && /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : routeKindInfo(p.kind).color, disabled: !ok || !p.color, ariaLabel: "Colour" });
  const desc = h("textarea", { rows: 3, maxLength: ROUTE_DESCRIPTION_MAX, value: p.description ?? "", disabled: !ok, ariaLabel: "Description" });
  const link = h("input", { type: "url", value: p.link ?? "", disabled: !ok, placeholder: "https://… (the route's note)", autocomplete: "off", ariaLabel: "Link" });
  const snap = h("input", { type: "checkbox", checked: snapPins, dataset: { action: "route-snap" }, ariaLabel: "Snap to pins" });
  snap.addEventListener("change", () => (snapPins = snap.checked));
  const err = h("p", { className: "error small", role: "alert" });
  // The years the route exists (src/admin/dates.ts); only applied while they make sense.
  const dates = datesFields(p, { disabled: !ok, onInput: () => sync(), what: "the route" });
  const save = h("button", { type: "submit", textContent: "Save route", dataset: { action: "save-route" } });
  const del = h("button", { type: "button", className: "ghost danger", textContent: "Delete route", dataset: { action: "delete-route" } });
  const cancel = h("button", { type: "button", className: "ghost", textContent: isNew ? "Cancel" : "Close", dataset: { action: "close-route" } });
  const sync = () => {
    p.name = name.value;
    if (pinMap.value) p.pinMap = pinMap.value;
    else delete p.pinMap;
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
    host.redraw();
  };
  for (const c of [name, pinMap, useColor, color, desc, link]) c.addEventListener("input", sync);
  const tools =
    drawing !== null
      ? h(
          "div",
          { className: "rt-drawing" },
          h("p", { className: "small", role: "status", ariaLive: "polite", textContent: "Click the map to add points. Double-click or Enter finishes, Backspace removes the last point, Esc cancels." }),
          h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "tonal tiny", textContent: "Finish line", dataset: { action: "finish-route" }, onclick: finish }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
        )
      : ok
        ? h(
            "div",
            { className: "rt-drawing" },
            h("p", { className: "muted small", textContent: "Drag a point to move it, drag a midpoint to add one; Alt+click or right-click a point to delete it." }),
            h("div", { className: "row rt-tools" }, h("button", { type: "button", className: "ghost tiny", textContent: "+ Section", title: "Draw another separate line into this route", dataset: { action: "add-section" }, onclick: addSection }), switchRow("Snap to pins", snap, { className: "rt-snap" })),
          )
        : null;
  const form = h(
    "form",
    { className: "pn-form rt-form", dataset: { route: selected ?? "" } },
    inspHead(h("span", { className: "rt-sw" }, lineSample(p.kind, routeColor(p))), isNew ? "New route" : p.name || "Route", null, null),
    h("div", { className: "row pn-form-actions" }, ok ? save : null, !isNew && canDelete(entryOf(selected)?.feature) ? del : null, !isNew ? h("button", { type: "button", className: "ghost", textContent: "Embed code…", dataset: { action: "route-embed" }, onclick: () => embedDialog(f) }) : null, cancel),
    tools,
    h("p", { className: "muted small" }, h("span", { className: "rt-len", textContent: lengthText() }), h("span", { className: "rt-status", role: "status", ariaLive: "polite" })),
    h("label", {}, "Name", name),
    h("div", { className: "pn-field" }, kindLabel, kinds),
    h("label", {}, "Pin map (optional: ?pins=<pin map> shows its routes too)", pinMap),
    h("div", { className: "pn-color" }, switchRow("Custom colour", useColor, { className: "pn-usecolor" }), color),
    h("label", {}, `Description (optional, up to ${ROUTE_DESCRIPTION_MAX} characters)`, desc),
    h("label", {}, "Link to the note (optional)", link),
    dates.el,
    p.createdBy ? h("p", { className: "muted small", textContent: `Drawn by ${p.createdBy.login}${p.updated ? ` · saved ${new Date(p.updated).toLocaleString()}` : ""}` }) : null,
    err,
    ok ? null : h("p", { className: "muted small", textContent: "You can look at this route, but only the person who drew it (or someone allowed to edit others' regions) can change it." }),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (dates.problem()) return void (err.textContent = dates.problem());
    void save_(err);
  });
  del.addEventListener("click", () => void remove_(err));
  cancel.addEventListener("click", () => {
    void leaveRoute().then((go) => go && host.renderAll());
  });
  box.replaceChildren(form);
  updateButtons();
  return true;
}

/* ── Saving ── */

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);

/** An id from the name that no saved route uses yet. */
function freshId(name: string): string {
  const base = slugify(name) || "route";
  const taken = new Set(entries.map((e) => e.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

interface RouteSave {
  f: RouteFeature;
  path: string;
  text: string;
  label: string;
  isNew: boolean;
}

/** The file to write for the open route, or why it can't be saved. */
function prepare(): RouteSave | string {
  if (!draft) return "Nothing to save.";
  if (drawing !== null) return "Finish the line first (double-click or Enter).";
  const ls = lines.filter((l) => l.length >= 2);
  if (!ls.length) return "Draw the route first: click the map to add at least two points.";
  const isNew = selected === "new";
  if (isNew && slotRoutes().length >= MAX_ROUTES_PER_SLOT) return `This slot already has ${MAX_ROUTES_PER_SLOT} routes, the most an embed draws.`;
  const me = account();
  const now = stamp();
  const f: RouteFeature = structuredClone(draft);
  f.properties.name = f.properties.name.trim();
  if (!f.properties.name) return "Give the route a name.";
  if (f.properties.link && !safeLink(f.properties.link)) return "The link must be a full https:// address.";
  if (f.properties.link) f.properties.link = safeLink(f.properties.link)!;
  const before = isNew ? null : entryOf(selected)?.feature ?? null;
  f.id = isNew ? freshId(f.properties.name) : selected!;
  if (!ROUTE_ID.test(f.id)) return "Couldn't make an id from that name.";
  f.geometry = routeGeometry(ls.map((l) => l.map(([x, y]) => [round(x), round(y)] as Position)));
  f.properties.slot = host.slot();
  f.properties.map = host.map()?.id ?? f.properties.map;
  f.properties.updatedBy = me;
  f.properties.updated = now;
  if (isNew) {
    f.properties.createdBy = me;
    f.properties.created = now;
  }
  const problems = checkRoute(f);
  if (problems.length) return problems[0].replace(/^route "[^"]*": /, "");
  const path = routePath(f.id);
  const text = serialize(f);
  const why = refusal({ path, before: before ? serialize(before) : null, after: text });
  if (why) return why;
  return { f, path, text, isNew, label: isNew ? `Draw route "${f.properties.name}"` : `Update route "${f.properties.name}"` };
}

async function save_(err: HTMLElement): Promise<void> {
  const prepared = prepare();
  if (typeof prepared === "string") return void (err.textContent = prepared);
  err.textContent = "";
  const { f, path, text, label, isNew } = prepared;
  const gh = host.gh();
  const baseSha = entryOf(f.id)?.sha;
  const followsOwnSave = (inFlight.get(f.id) ?? 0) > 0;
  inFlight.set(f.id, (inFlight.get(f.id) ?? 0) + 1);
  const was = { selected, draft, lines };
  const slot = host.slot();
  await optimistic<RouteEntry[]>({
    label,
    apply: () => {
      const before = entries;
      const entry: RouteEntry = { id: f.id, path, sha: baseSha ?? "", feature: f };
      entries = isNew ? [...entries, entry].sort((a, b) => a.id.localeCompare(b.id)) : entries.map((x) => (x.id === f.id ? entry : x));
      selected = f.id;
      draft = structuredClone(f);
      lines = structuredClone(linesOf(f.geometry));
      lastKind = f.properties.kind;
      lastPinMap = f.properties.pinMap ?? "";
      return before;
    },
    undo: (before) => {
      entries = before;
      // Put the form back as it was so the work isn't lost.
      ({ selected, draft, lines } = was);
    },
    render: () => host.renderAll(),
    commit: async () => {
      try {
        if (!isNew && baseSha && !followsOwnSave && (await gh.fileSha(path)) !== baseSha) throw new Error(`"${f.properties.name}" was changed by someone else since you opened it. Close it and open it again.`);
        if (isNew && (await gh.fileSha(path)) !== null) throw new Error(`A route with the id "${f.id}" already exists. Try a different name.`);
        return await gh.commit(`${label} on slot "${slot}"`, async () => [{ path, content: text }]);
      } finally {
        const n = (inFlight.get(f.id) ?? 1) - 1;
        if (n > 0) inFlight.set(f.id, n);
        else inFlight.delete(f.id);
      }
    },
  });
}

async function remove_(err: HTMLElement): Promise<void> {
  const e = entryOf(selected);
  if (!e?.feature) return;
  const why = refusal({ path: e.path, before: serialize(e.feature), after: null });
  if (why) return void (err.textContent = why);
  const name = e.feature.properties.name;
  if (!(await confirmBox("Delete route", `Delete “${name}”? Embeds that show routes stop showing it once the site has rebuilt. It can be restored from Recently deleted for a few days.`, "Delete route", "Cancel", true))) return;
  const was = { selected, draft, lines };
  await optimistic<RouteEntry[]>({
    label: `Delete route "${name}"`,
    apply: () => {
      const before = entries;
      entries = entries.filter((x) => x.id !== e.id);
      dropRoute();
      return before;
    },
    undo: (before) => {
      entries = before;
      ({ selected, draft, lines } = was);
    },
    render: () => host.renderAll(),
    commit: () => host.gh().commit(`Delete route "${name}"`, async () => [{ path: e.path, content: "", delete: true }]),
  });
}

/* ── Embed code ── */

function embedDialog(f: RouteFeature): void {
  const slot = host.slot();
  const m = modal(`Embed “${f.properties.name}”`, "embed-dlg");
  const kind = routeKindInfo(f.properties.kind);
  const pm = f.properties.pinMap ? host.pinMaps().find((m) => m.id === f.properties.pinMap) : undefined;
  const options: [string, string, string][] = [
    ["kind", `${kind.label} routes (?routes=${kind.id})`, `routes=${kind.id}`],
    ["all", "Every route of the slot (?routes=1)", "routes=1"],
    ...(pm ? [["pinmap", `Its pin map, “${pm.name}”, pins and routes (?pins=${pm.id})`, `pins=${pm.id}`] as [string, string, string]] : []),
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
    h("fieldset", { className: "pn-cats" }, h("legend", { textContent: "Show" }), ...options.map(([, label], i) => h("label", { className: "check" }, radios[i].box, label))),
    code,
    h("p", { className: "muted small", textContent: "Add &routes=… to any embed of this slot, a region's too. New and changed routes show up in embeds after the next deploy." }),
  );
  m.foot.append(copied, h("button", { type: "button", textContent: "Copy embed code", onclick: () => copyText(code.value, copied, code) }));
  update();
}

/* ── The list ── */

const matches = (f: RouteFeature, q: string): boolean => !q || f.properties.name.toLowerCase().includes(q) || f.id.includes(q) || f.properties.kind.includes(q) || routeKindInfo(f.properties.kind).label.toLowerCase().includes(q);

/** The slot's routes in pin map `pinMap` (null: in none, or in one that no longer exists). */
function routesIn(pinMap: string | null): RouteEntry[] {
  const maps = host.pinMaps();
  return slotRoutes().filter((e) => {
    const pm = e.feature!.properties.pinMap;
    return pinMap ? pm === pinMap : !pm || !maps.some((m) => m.id === pm);
  });
}

export const routeCount = (pinMap: string | null): number => (host ? routesIn(pinMap).length : 0);
export const routeMatch = (pinMap: string | null, q: string): boolean => !!q && routesIn(pinMap).some((e) => matches(e.feature!, q));

/** The list rows of the routes in a pin map (null: in none), filtered by the search. None while pins are being selected. */
export function routeRows(pinMap: string | null, q: string): HTMLElement[] {
  if (!host || host.selecting()) return [];
  return routesIn(pinMap)
    .filter((e) => matches(e.feature!, q))
    .map((e) => {
      const p = e.feature!.properties;
      return h(
        "button",
        { type: "button", className: `pn-row rt-row${selected === e.id ? " on" : ""}`, dataset: { routeRow: e.id }, onclick: () => void selectRoute(e.id, true) },
        h("span", { className: "rt-sw" }, lineSample(p.kind, routeColor(p))),
        h("span", { className: "pn-name", textContent: p.name }),
        h("span", { className: "muted small", textContent: routeKindInfo(p.kind).label }),
      );
    });
}

/** Problem files under content/routes/, for the list. */
export const routeProblems = (): HTMLElement[] => entries.filter((e) => !e.feature).map((e) => h("p", { className: "error small", textContent: `${e.path}: ${e.problem ?? "can't be used"}` }));

/* ── The button and setup ── */

/** "Draw a route", for the Pins tab's toolbar next to Place pins. */
export function routeButton(): HTMLButtonElement {
  button ??= h("button", {
    type: "button",
    className: "ghost",
    textContent: "Draw a route",
    title: "Draw a route: click the map to add points, double-click or Enter to finish",
    ariaPressed: "false",
    dataset: { action: "draw-route" },
    onclick: () => void startNew(),
  });
  return button;
}

/** Enables "Draw a route" for the slot and the person, and shows whether a route is being drawn. */
export function syncRouteButton(): void {
  if (!button || !host) return;
  button.disabled = !can("regions") || !host.map() || host.selecting();
  button.title = host.selecting() ? "Finish selecting first (press Done)" : !can("regions") ? "You need the “Create regions” permission to draw routes." : "Draw a route: click the map to add points, double-click or Enter to finish";
  button.setAttribute("aria-pressed", String(drawing !== null));
  // Now, not on the next frame: a click right after "Draw a route" must reach the pane, not a pin.
  syncRouting();
}

/** Called once by the Pins tab when it builds its pane. */
export function initRoutes(h0: RouteHost): void {
  host = h0;
  wirePane();
  // For the browser checks (scripts/e2e/routes.mjs), like the region editor's wgeEditor: where the open route's
  // points and midpoints are on the pane, in pane pixels.
  (host.pane() as HTMLElement & { wgeRoutes?: unknown }).wgeRoutes = {
    points: () => vertexHandles.map((v) => [v.x, v.y]),
    mids: () => midHandles.map((m) => [m.x, m.y]),
  };
}
