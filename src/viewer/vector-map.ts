/**
 * Vector base maps (an SVG upload, shared/vector.ts) drawn from their vectors instead of the map texture, so the map is
 * sharp at every zoom. Loaded only by embeds whose map has one (cfg.vector); the viewers keep drawing everything else
 * (grid, pole caps, regions, pins, routes, the ruler) exactly as for a raster map, on their canvas above this layer.
 *
 * The vectors are painted on a 2D canvas at the screen's pixel density (SVG elements can't keep up with a real map's
 * million-odd vertices: one frame took the browser seconds to lay out).
 *
 * Globe: the layer sits under the WebGL canvas, which keeps the globe mesh for depth only (so the grid's far side stays
 * hidden) and no longer shows its texture. Parts wholly inside the visible horizon are projected directly with the
 * camera's 3×3 rotation matrix from cached 3D unit-vector typed arrays; lines crossing the horizon are clipped against
 * the horizon plane in 3D, and only areas crossing the horizon pass through d3-geo's spherical clipper.
 *
 * Flat: the layer sits under the flat canvas, drawn in artboard units from packed typed arrays with one transform per
 * copy of the map (it repeats sideways), so strokes and text scale with the map like the art does. Panning at fixed
 * zoom blits an offscreen bitmap cache at full detail, and settling draws crisp vectors directly.
 *
 * Both draw only the vertices that matter at the current zoom (shared/vector.ts importance), decode a shape only once
 * it comes into view, and leave out shapes wholly off screen. When a full-detail frame is slow, frames in motion adapt
 * their tolerance and cull sub-pixel parts from measured frame time, and full 0.35 px / full-DPR detail follows at rest.
 */
import { geoArea, geoPath, geoProjectionMutator, type GeoPath, type GeoPermissibleObjects, type GeoProjection, type GeoRawProjection } from "d3-geo";
import { imageToGlobe, type GlobeFrame } from "../shared/geo.ts";
import { decodeRing, densify, parseVectorMap, zThreshold, type VectorLabel, type VectorMap, type VectorStyle } from "../shared/vector.ts";

const DEG = Math.PI / 180;
/** Geometry is simplified to about this many CSS pixels at rest (well under what anyone can see). */
const TOL_PX = 0.35;
/** Initial moving tolerance (CSS pixels) when a full-detail frame is slow; adapts upward when frames exceed budget. */
const TOL_MOVING_MIN = 1.4;
const TOL_MOVING_MAX = 4.0;
const SLOW_MS = 16;
/** Vertex count above which a full-detail frame triggers adaptive motion detail (even if JS is fast, GPU raster may lag). */
const SLOW_VERTS = 25000;
/** How long the view must rest before the full detail is drawn again. */
const SETTLE_MS = 160;
/** Longer settle delay while a pointer is actively held down, so slow frames never trigger a full draw mid-drag. */
const SETTLE_HOLD_MS = 450;
/** Quick settle delay right after a pointer drag ends or auto-spin stops. */
const SETTLE_UP_MS = 60;
/** Width of the hairline drawn round fill-only shapes in their own colour, so neighbouring shapes meet without a seam. */
const SEAM_PX = 0.6;
/** Text smaller than this on screen isn't drawn. */
const MIN_TEXT_PX = 3.5;
/** Geometry levels kept (zoom levels visited recently, moving and resting). */
const CACHE = 6;
/** Maximum offscreen bitmap dimension / area for flat pan caching. */
const FLAT_TILE_MAX_SIDE = 2400;
const FLAT_TILE_MAX_PIXELS = 4_500_000;

/** Fetches and checks a vector map; null when it can't be had (the viewer then keeps its texture). */
export async function loadVectorMap(first: Promise<unknown> | undefined, url: string): Promise<VectorMap | null> {
  try {
    const json = (await first) ?? (await fetch(url).then((r) => (r.ok ? r.json() : null)));
    return parseVectorMap(json);
  } catch {
    return null;
  }
}

type Part = VectorMap["layers"][number]["items"][number]["p"][number];
type Ctx = CanvasRenderingContext2D;
export type MotionState = false | "spin" | "drag";

function makeCanvas(stage: HTMLElement, before: Element, cls: string): { canvas: HTMLCanvasElement; g: Ctx } {
  const canvas = document.createElement("canvas");
  canvas.className = `vmap ${cls}`;
  canvas.setAttribute("aria-hidden", "true");
  stage.insertBefore(canvas, before);
  return { canvas, g: canvas.getContext("2d")! };
}

/** Sizes the canvas to w × h CSS pixels at density d and clears it, drawing in CSS pixels. */
function prepare(canvas: HTMLCanvasElement, g: Ctx, w: number, h: number, d: number): void {
  const W = Math.max(1, Math.round(w * d));
  const H = Math.max(1, Math.round(h * d));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.setTransform(d, 0, 0, d, 0, 0);
}

/**
 * Items drawn as one path. Within a layer, a stretch of items that uses one area style and one line style (shapes of
 * one kind and the outlines of those the converter had to cut) is drawn as two paths, all its areas then all its lines:
 * the outlines of neighbouring shapes in one layer then stay on top, which is how they looked uncut.
 */
interface Run {
  style: VectorStyle;
  k: "a" | "l";
  parts: Part[];
  /** Fill-only, opaque: gets a seam hairline in its fill colour. */
  seam: boolean;
}
export function runsOf(map: VectorMap): { layer: string; runs: Run[] }[] {
  const run = (s: number, k: "a" | "l"): Run => {
    const style = map.styles[s];
    return { style, k, parts: [], seam: k === "a" && !!style.f && !style.s && (style.fo ?? 1) >= 1 && (style.o ?? 1) >= 1 };
  };
  return map.layers.map((l) => {
    const runs: Run[] = [];
    let block: { a?: { s: number; r: Run }; l?: { s: number; r: Run } } = {};
    const close = () => {
      for (const b of [block.a, block.l]) if (b) runs.push(b.r);
      block = {};
    };
    for (const it of l.items) {
      const slot = it.k === "a" ? "a" : "l";
      if (block[slot] && block[slot]!.s !== it.s) close();
      block[slot] ??= { s: it.s, r: run(it.s, it.k) };
      for (const p of it.p) block[slot]!.r.parts.push(p);
    }
    close();
    return { layer: l.n, runs };
  });
}

/**
 * Paints the path just traced (`trace` adds it to the context): fill, then the stroke or seam hairline. `pxPerArt` is
 * pixels per artboard unit for stroke widths and dashes (1 when the context's transform scales them); `seamPx` the
 * hairline's width in the context's units (0 skips the seam hairline, e.g. during motion).
 */
function paintRun(g: Ctx, r: Run, pxPerArt: number, seamPx: number, moving: boolean, cssScale: number, fill: () => void, stroke: () => void): void {
  const s = r.style;
  const o = s.o ?? 1;
  const filled = r.k === "a" && !!s.f;
  if (filled) {
    g.globalAlpha = o * (s.fo ?? 1);
    g.fillStyle = s.f!;
    fill();
  }
  const colour = s.s ?? (r.seam && seamPx > 0 ? s.f : undefined);
  if (!colour) return;
  const lw = s.s ? (s.sw ?? 1) * pxPerArt : seamPx;
  // While moving, skip sub-pixel outline strokes on already-filled shapes (drawn at full precision at rest).
  if (moving && filled && lw * cssScale < 0.4) return;
  g.globalAlpha = o * (s.so ?? 1);
  g.strokeStyle = colour;
  g.lineWidth = lw;
  g.setLineDash(s.s && s.d ? s.d.map((x) => x * pxPerArt) : []);
  g.lineCap = moving ? "butt" : (s.lc ?? "butt");
  g.lineJoin = moving ? "bevel" : (s.lj ?? "miter");
  stroke();
}

const ALIGN = { start: "start", middle: "center", end: "end" } as const;

/** Draws a label at (x, y) in the context's units, `size` and `spacing` in the same units. */
function drawLabel(g: Ctx, t: VectorLabel, x: number, y: number, size: number, spacing: number): void {
  g.globalAlpha = t.o ?? 1;
  g.fillStyle = t.f ?? "#000000";
  g.font = `${t.fs ?? "normal"} ${t.fw ?? "normal"} ${size}px ${t.ff ?? "sans-serif"}`;
  g.textAlign = ALIGN[t.a ?? "start"] ?? "start";
  g.textBaseline = "alphabetic";
  if ("letterSpacing" in g) (g as Ctx & { letterSpacing: string }).letterSpacing = `${spacing}px`;
  g.save();
  g.translate(x, y);
  if (t.r) g.rotate(t.r * DEG);
  g.fillText(t.t, 0, 0);
  g.restore();
}

interface DrawMetrics {
  verts: number;
}

/**
 * Draws now at the detail the motion allows and, if that was coarse, again at full detail once the view rests.
 * Adapts the moving tolerance from both JS draw time and inter-frame cadence so slow GPUs/SwiftShader stay smooth.
 */
function pacer(draw: (tolPx: number, moving: boolean) => DrawMetrics): {
  frame(changed: boolean, motion: MotionState): void;
  settle(): void;
} {
  let slow = false;
  let settled = true;
  let timer = 0;
  let tolMoving = TOL_MOVING_MIN;
  let emaMs = 0;
  let lastMoveEnd = 0;

  const fine = () => {
    window.clearTimeout(timer);
    timer = 0;
    const t0 = performance.now();
    const { verts } = draw(TOL_PX, false);
    const dt = performance.now() - t0;
    slow = dt > SLOW_MS || verts > SLOW_VERTS;
    if (slow && verts > 80000 && tolMoving < 2.5) tolMoving = 2.5;
    settled = true;
    lastMoveEnd = 0;
  };

  const scheduleFine = (ms: number) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(fine, ms);
  };

  return {
    frame(changed, motion) {
      if (!changed) {
        if (!motion && !settled) fine();
        return;
      }
      window.clearTimeout(timer);
      timer = 0;
      if (!slow) return fine();

      const t0 = performance.now();
      const gap = lastMoveEnd > 0 ? t0 - lastMoveEnd : 0;
      const { verts } = draw(tolMoving, true);
      const t1 = performance.now();
      const jsMs = t1 - t0;

      // Capture real frame cadence (including async GPU/SwiftShader raster) during continuous motion.
      let costMs = jsMs;
      if (motion === "spin" && gap > 0 && gap < 1000) costMs = Math.max(jsMs, gap + jsMs);
      else if (gap > 45 && gap < 400) costMs = Math.max(jsMs, gap * 0.8);
      if (verts > 30000) costMs = Math.max(costMs, 38);
      emaMs = emaMs ? emaMs * 0.65 + costMs * 0.35 : costMs;
      if (emaMs > 36) tolMoving = Math.min(TOL_MOVING_MAX, tolMoving * 1.2);
      else if (emaMs < 20 && tolMoving > TOL_MOVING_MIN) tolMoving = Math.max(TOL_MOVING_MIN, tolMoving * 0.92);

      lastMoveEnd = t1;
      settled = false;
      if (motion === "spin") return;
      scheduleFine(motion === "drag" ? SETTLE_HOLD_MS : SETTLE_MS);
    },
    settle() {
      if (!settled) scheduleFine(SETTLE_UP_MS);
    },
  };
}

/** Keeps the last few built levels (by key). */
function levelCache<T>(make: (key: string) => T): (key: string) => T {
  const kept: { key: string; v: T }[] = [];
  return (key) => {
    const i = kept.findIndex((l) => l.key === key);
    if (i >= 0) {
      const [hit] = kept.splice(i, 1);
      kept.unshift(hit);
      return hit.v;
    }
    const v = make(key);
    kept.unshift({ key, v });
    kept.length = Math.min(kept.length, CACHE);
    return v;
  };
}

/* ── Reusable scratch buffers for zero-allocation decoding ── */
let scratchPts = new Float64Array(4096);
let scratchOut = new Float32Array(12288);

function ensurePts(len: number): Float64Array {
  if (scratchPts.length < len) {
    let cap = scratchPts.length;
    while (cap < len) cap *= 2;
    scratchPts = new Float64Array(cap);
  }
  return scratchPts;
}

function ensureOut(len: number): Float32Array {
  if (scratchOut.length < len) {
    let cap = scratchOut.length;
    while (cap < len) cap *= 2;
    const next = new Float32Array(cap);
    next.set(scratchOut);
    scratchOut = next;
  }
  return scratchOut;
}

/* ── Globe ── */

/** What the globe's camera looks like this frame (globe.ts's view and camera). */
export interface GlobeView {
  yaw: number;
  pitch: number;
  /** Camera distance from the centre, in globe radii. */
  distance: number;
  /** Vertical field of view, degrees. */
  fov: number;
  w: number;
  h: number;
}

export interface VectorGlobe {
  /** Draws the map for this view (call it with every globe render). */
  render(v: GlobeView, frame: GlobeFrame, motion?: MotionState): void;
  /** Schedules a full-detail redraw after motion ends (e.g. pointerup). */
  settle?(): void;
  /** The pole caps' colour (the sphere under the map). */
  setPole(color: string): void;
}

/**
 * The camera's projection: vertical perspective from `p` radii, normalised so the scale at the centre is 1.
 * A point at angle c from the centre lands at (p − 1) / (p − cos c) of the orthographic distance.
 */
function perspectiveRaw(p: number): GeoRawProjection {
  const raw = (x: number, y: number): [number, number] => {
    const cy = Math.cos(y);
    const k = (p - 1) / (p - cy * Math.cos(x));
    return [k * cy * Math.sin(x), k * Math.sin(y)];
  };
  return raw as GeoRawProjection;
}

/** What the globe projection works out per view: the scale and the caps it decides what's drawn with. */
export interface GlobeFit {
  /** Pixels per radian at the centre of the view. */
  scale: number;
  /** Angular radius of the horizon and of the part of the sphere on screen (≤ horizon when zoomed in), radians. */
  horizon: number;
  cap: number;
  /** [lon, lat] at the centre of the view. */
  centre: [number, number];
}

/** The d3 projection that matches globe.ts's camera; `fit` sets it for a view. */
export function globeProjection(): { projection: GeoProjection; fit(v: GlobeView): GlobeFit } {
  // The mutator takes the raw projection's arguments (@types/d3-geo types it without them).
  const mutate = geoProjectionMutator(perspectiveRaw) as unknown as (p: number) => GeoProjection;
  const projection = mutate(3).precision(0.4);
  return {
    projection,
    fit(v) {
      const P = Math.max(1.0001, v.distance);
      const f = v.h / 2 / Math.tan((v.fov * DEG) / 2);
      const scale = f / (P - 1);
      const horizon = Math.acos(1 / P);
      // Centre of the view (see globe.ts buildGrid for the axis convention).
      const lon0 = -90 - v.yaw / DEG;
      const lat0 = v.pitch / DEG;
      mutate(P);
      projection
        .scale(scale)
        .translate([v.w / 2, v.h / 2])
        .rotate([-lon0, -lat0, 0])
        .clipAngle(horizon / DEG - 1e-6)
        .clipExtent([[-8, -8], [v.w + 8, v.h + 8]]);
      // Visible cap: the horizon, or less when zoomed in (the screen's corner, as a ray from the camera onto the sphere).
      const tCorner = Math.hypot(v.w, v.h) / 2 / f;
      const sinA = tCorner / Math.hypot(1, tCorner);
      const cap = P * sinA >= 1 ? horizon : Math.min(horizon, Math.asin(P * sinA) - Math.asin(sinA));
      return { scale, horizon, cap, centre: [lon0, lat0] };
    },
  };
}

/**
 * Latitudes are kept this far inside the poles on the globe: an edge along a pole is a single point there, which d3-geo's
 * horizon clipping can't follow once the pole is in view (a whole-map ocean vanished). 0.001° is far below a pixel.
 */
const POLE_LAT = 89.999;

/**
 * An item's parts at importance threshold `zMin`, on the globe: decoded, densified so straight edges in the image stay
 * on its grid (`step` degrees), moved by the map's frame and kept off the poles. Areas come back closed; a part whose
 * outline vanishes at this level goes, holes and all.
 */
export function partsOnGlobe(parts: VectorMap["layers"][number]["items"][number]["p"], k: "a" | "l", q: number, zMin: number, step: number, frame: GlobeFrame): [number, number][][][] {
  const out: [number, number][][][] = [];
  for (const part of parts) {
    const rings: [number, number][][] = [];
    for (const r of part) {
      const pts = decodeRing(r, q, zMin, k === "a" ? 3 : 2);
      if (!pts) {
        if (!rings.length) break;
        continue;
      }
      const d = densify(pts, step, k === "a").map((p) => {
        const [lon, lat] = imageToGlobe(p, frame);
        return [lon, Math.max(-POLE_LAT, Math.min(POLE_LAT, lat))] as [number, number];
      });
      if (k === "a") d.push(d[0]);
      rings.push(d);
    }
    if (rings.length) out.push(rings);
  }
  return out;
}

/** Each run's parts, numbered across the whole map (levels keep their decoded geometry by that number). */
function numberParts(runs: { runs: Run[] }[]): { layers: { run: Run; ids: number[] }[][]; count: number } {
  let n = 0;
  const layers = runs.map(({ runs: rs }) => rs.map((run) => ({ run, ids: run.parts.map(() => n++) })));
  return { layers, count: n };
}

/** Computes each part's full-detail lon/lat bounding box in image degrees plus a flag for CCW (complement) areas. */
function rawPartBounds(all: { run: Run; ids: number[] }[], count: number, q: number): { bounds: Float64Array; inverted: Uint8Array } {
  const bounds = new Float64Array(count * 4);
  const inverted = new Uint8Array(count);
  const invQ = 1 / q;
  for (const { run, ids } of all) {
    const isArea = run.k === "a";
    for (let i = 0; i < run.parts.length; i++) {
      const id = ids[i];
      const o = id * 4;
      const r0 = run.parts[i][0];
      const n = r0 ? r0.z.length : 0;
      if (!n) {
        bounds[o] = 1;
        bounds[o + 2] = -1;
        continue;
      }
      const c = r0.c;
      let x = c[0];
      let y = c[1];
      const x0 = x;
      const y0 = y;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let px = x;
      let py = y;
      let area2 = 0;
      for (let j = 1; j < n; j++) {
        x += c[2 * j];
        y += c[2 * j + 1];
        if (x < minX) minX = x;
        else if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        else if (y > maxY) maxY = y;
        if (isArea) {
          area2 += (px - x0) * (y - y0) - (x - x0) * (py - y0);
          px = x;
          py = y;
        }
      }
      bounds[o] = minX * invQ;
      bounds[o + 1] = minY * invQ;
      bounds[o + 2] = maxX * invQ;
      bounds[o + 3] = maxY * invQ;
      if (isArea && area2 > 0) inverted[id] = 1;
    }
  }
  return { bounds, inverted };
}

/** Packed 3D unit vectors (Three.js convention: x = cos lat cos lon, y = sin lat, z = -cos lat sin lon) for a decoded part. */
interface GlobePartGeom {
  xyz: Float32Array;
  /** End index (exclusive, in floats) of each ring when a part has multiple rings; null for single-ring parts. */
  ends: Int32Array | null;
  /** Lazily decoded [lon, lat] rings, populated only if this area part crosses the horizon. */
  ll?: [number, number][][];
}

function frameLinear(f: GlobeFrame): { latScale: number; latOff: number; shift: number } {
  const nPad = Math.min(49, Math.max(0, Number.isFinite(f.north) ? f.north : 0)) / 100;
  const sPad = Math.min(49, Math.max(0, Number.isFinite(f.south) ? f.south : 0)) / 100;
  return { latScale: 1 - nPad - sPad, latOff: 90 * (sPad - nPad), shift: Number.isFinite(f.shift) ? f.shift : 0 };
}

/** Decodes, simplifies, densifies and converts a part straight into packed 3D unit vectors with minimal allocations. */
function decodePartToXYZ(part: Part, k: "a" | "l", q: number, zMin: number, step: number, latScale: number, latOff: number, shift: number): GlobePartGeom | null {
  const isArea = k === "a";
  const minPts = isArea ? 3 : 2;
  const invQ = 1 / q;
  const invStep = 1 / step;
  let outLen = 0;
  let ringEnds: number[] | null = null;
  let ringCount = 0;

  for (let ri = 0; ri < part.length; ri++) {
    const r = part[ri];
    const z = r.z;
    const c = r.c;
    const n = z.length;
    const pts = ensurePts(n * 2);
    let kept = 0;
    let ix = 0;
    let iy = 0;
    for (let i = 0; i < n; i++) {
      ix += c[2 * i];
      iy += c[2 * i + 1];
      if (z[i] >= zMin) {
        pts[kept * 2] = ix * invQ;
        pts[kept * 2 + 1] = iy * invQ;
        kept++;
      }
    }
    if (kept < minPts) {
      if (ri === 0) return null;
      continue;
    }

    const lastEdge = isArea ? kept : kept - 1;
    for (let i = 0; i < kept; i++) {
      const aLon = pts[i * 2];
      const aLat = pts[i * 2 + 1];
      const emit = (lonImg: number, latImg: number) => {
        const buf = ensureOut(outLen + 3);
        const lon = (lonImg + shift) * DEG;
        let latDeg = latOff + latImg * latScale;
        if (latDeg > POLE_LAT) latDeg = POLE_LAT;
        else if (latDeg < -POLE_LAT) latDeg = -POLE_LAT;
        const lat = latDeg * DEG;
        const cl = Math.cos(lat);
        buf[outLen++] = cl * Math.cos(lon);
        buf[outLen++] = Math.sin(lat);
        buf[outLen++] = -cl * Math.sin(lon);
      };
      emit(aLon, aLat);
      if (i >= lastEdge) continue;
      const ni = i + 1 === kept ? 0 : i + 1;
      const bLon = pts[ni * 2];
      const bLat = pts[ni * 2 + 1];
      const dLon = bLon - aLon;
      const dLat = bLat - aLat;
      const span = Math.max(Math.abs(dLon), Math.abs(dLat));
      if (span > step) {
        const steps = Math.ceil(span * invStep);
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          emit(aLon + dLon * t, aLat + dLat * t);
        }
      }
    }

    ringCount++;
    if (part.length > 1) (ringEnds ??= []).push(outLen);
  }

  if (!ringCount) return null;
  const xyz = scratchOut.slice(0, outLen);
  return { xyz, ends: ringCount > 1 && ringEnds ? Int32Array.from(ringEnds) : null };
}

interface GlobeCaps {
  cx: Float32Array;
  cy: Float32Array;
  cz: Float32Array;
  r: Float32Array;
  cosR: Float32Array;
  sinR: Float32Array;
}

/** The view and frame a globe frame was drawn for. */
const globeKey = (v: GlobeView, f: GlobeFrame, d: number) => `${v.yaw}|${v.pitch}|${v.distance}|${v.fov}|${v.w}|${v.h}|${d}|${f.north}|${f.south}|${f.shift}`;

export function createVectorGlobe(stage: HTMLElement, before: Element, map: VectorMap, pole: string, dpr: () => number): VectorGlobe {
  const { canvas, g } = makeCanvas(stage, before, "vmap-globe");
  const { layers: runs, count: totalParts } = numberParts(runsOf(map));
  const all = runs.flat();
  const { bounds: rawBounds, inverted: rawInverted } = rawPartBounds(all, totalParts, map.q);
  const { projection, fit } = globeProjection();
  // Input is densified along the map's grid already: no adaptive resampling (the slow part of projecting).
  projection.precision(0);
  const pathOf: GeoPath<unknown, GeoPermissibleObjects> = geoPath(projection, g);
  /** Artboard units per degree of longitude (strokes, dashes and text are in artboard units). */
  const artPerDeg = map.w / 360;

  /**
   * Where each part is on the globe for a frame: conservative spherical bounding cap built in O(1) from the part's
   * image-frame bounding box (plus geoArea only for the rare inverted/whole-world candidates), stored in flat typed arrays.
   */
  const capsFor = levelCache((key): GlobeCaps => {
    const frame = JSON.parse(key) as GlobeFrame;
    const { latScale, latOff, shift } = frameLinear(frame);
    const cx = new Float32Array(totalParts);
    const cy = new Float32Array(totalParts);
    const cz = new Float32Array(totalParts);
    const r = new Float32Array(totalParts);
    const cosR = new Float32Array(totalParts);
    const sinR = new Float32Array(totalParts);
    for (const { run, ids } of all) {
      const isArea = run.k === "a";
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const o = id * 4;
        const minLon = rawBounds[o];
        const maxLon = rawBounds[o + 2];
        if (minLon > maxLon) {
          cx[id] = 1;
          r[id] = -10;
          continue;
        }
        const lon0 = minLon + shift;
        const lon1 = maxLon + shift;
        const lat0 = Math.max(-POLE_LAT, Math.min(POLE_LAT, latOff + rawBounds[o + 1] * latScale));
        const lat1 = Math.max(-POLE_LAT, Math.min(POLE_LAT, latOff + rawBounds[o + 3] * latScale));
        const lonSpan = lon1 - lon0;

        let ux = 1;
        let uy = 0;
        let uz = 0;
        let rad = Math.PI;
        if (rawInverted[id]) {
          const rings = partsOnGlobe([run.parts[i]], "a", map.q, 0, 1, frame)[0];
          if (rings && geoArea({ type: "Polygon", coordinates: rings }) > 2 * Math.PI) {
            rad = Math.PI;
          } else if (lonSpan < 180) {
            const cLon = ((lon0 + lon1) * 0.5) * DEG;
            const cLat = ((lat0 + lat1) * 0.5) * DEG;
            const cc = Math.cos(cLat);
            ux = cc * Math.cos(cLon);
            uy = Math.sin(cLat);
            uz = -cc * Math.sin(cLon);
            const cosDL = Math.cos(((lonSpan * 0.5) * DEG));
            const d0 = Math.sin(lat0 * DEG) * uy + Math.cos(lat0 * DEG) * cc * cosDL;
            const d1 = Math.sin(lat1 * DEG) * uy + Math.cos(lat1 * DEG) * cc * cosDL;
            rad = Math.acos(Math.max(-1, Math.min(1, Math.min(d0, d1))));
          }
        } else if (lonSpan >= 180) {
          if (isArea && lat1 - lat0 > 90) {
            rad = Math.PI;
          } else if (lat1 <= 0) {
            ux = 0;
            uy = -1;
            uz = 0;
            rad = (90 + lat1) * DEG;
          } else if (lat0 >= 0) {
            ux = 0;
            uy = 1;
            uz = 0;
            rad = (90 - lat0) * DEG;
          } else {
            rad = Math.PI;
          }
        } else {
          const cLon = ((lon0 + lon1) * 0.5) * DEG;
          const cLat = ((lat0 + lat1) * 0.5) * DEG;
          const cc = Math.cos(cLat);
          ux = cc * Math.cos(cLon);
          uy = Math.sin(cLat);
          uz = -cc * Math.sin(cLon);
          const cosDL = Math.cos((lonSpan * 0.5) * DEG);
          const d0 = Math.sin(lat0 * DEG) * uy + Math.cos(lat0 * DEG) * cc * cosDL;
          const d1 = Math.sin(lat1 * DEG) * uy + Math.cos(lat1 * DEG) * cc * cosDL;
          rad = Math.acos(Math.max(-1, Math.min(1, Math.min(d0, d1))));
        }

        cx[id] = ux;
        cy[id] = uy;
        cz[id] = uz;
        r[id] = rad;
        cosR[id] = Math.cos(rad);
        sinR[id] = Math.sin(rad);
      }
    }
    return { cx, cy, cz, r, cosR, sinR };
  });

  /** A zoom level's geometry, decoded part by part as parts come into view. */
  const levelFor = levelCache(() => [] as (GlobePartGeom | null)[]);

  let pole0 = pole;
  let last: { v: GlobeView; frame: GlobeFrame } | null = null;
  let drawn = "";

  function draw(tolPx: number, moving: boolean): DrawMetrics {
    if (!last) return { verts: 0 };
    const { v, frame } = last;
    const baseD = dpr();
    const d = moving ? Math.min(baseD, 1) : baseD;
    prepare(canvas, g, v.w, v.h, d);

    const { scale, horizon, cap } = fit(v);
    // 2D canvas clips natively to the viewport; skipping d3's post-clip rectangle speeds up crossing polygons.
    projection.clipExtent(null);

    const P = Math.max(1.0001, v.distance);
    const f = v.h / 2 / Math.tan((v.fov * DEG) / 2);
    const halfW = v.w * 0.5;
    const halfH = v.h * 0.5;
    const cyYaw = Math.cos(v.yaw);
    const syYaw = Math.sin(v.yaw);
    const cp = Math.cos(v.pitch);
    const sp = Math.sin(v.pitch);
    // 3×3 rotation matrix Rx(pitch) * Ry(yaw) matching Three.js Euler(pitch, yaw, 0, "XYZ").
    const m00 = cyYaw;
    const m02 = syYaw;
    const m10 = sp * syYaw;
    const m11 = cp;
    const m12 = -sp * cyYaw;
    const m20 = -cp * syYaw;
    const m21 = sp;
    const m22 = cp * cyYaw;

    const pxPerDeg = scale * DEG;
    const pxPerArt = pxPerDeg / artPerDeg;
    const lv = Math.round(Math.log2(tolPx / pxPerDeg) * 2);
    const frameKey = JSON.stringify({ north: frame.north, south: frame.south, shift: frame.shift });
    const caps = capsFor(frameKey);
    const geom = levelFor(`${lv}|${frameKey}`);
    const tolDeg = 2 ** (lv / 2);
    const zMin = zThreshold(tolDeg);
    // Long straight edges in the image are curves on the sphere: split them finely enough not to show (1°/0.5° at rest,
    // proportionally wider when coarse motion simplification is active).
    const step = tolDeg > 0.25 ? Math.min(4, tolDeg * 4) : tolDeg > 0.01 ? 1 : 0.5;
    const { latScale, latOff, shift } = frameLinear(frame);

    const capMargin = cap + 0.01;
    const cosCapM = Math.cos(capMargin);
    const sinCapM = Math.sin(capMargin);
    const horMargin = horizon - 0.005;
    const cosHorM = Math.cos(horMargin);
    const sinHorM = Math.sin(horMargin);
    const hLim = 1 / P + 1e-6;
    const kf = f / (P - hLim);
    // While moving, skip tiny parts whose screen diameter is under tolPx CSS pixels.
    const minRad = moving ? (tolPx * 0.5) / scale : 0;
    // Skip redundant sub-pixel vertices (≤ 0.25 device px at rest, proportional to tolPx while moving).
    const minStep = moving ? tolPx * 0.55 : 0.25 / d;
    const minStep2 = minStep * minStep;
    const seamPx = moving ? 0 : SEAM_PX;

    const sphereR = f / Math.sqrt(P * P - 1);
    g.globalAlpha = 1;
    g.fillStyle = pole0;
    g.beginPath();
    g.arc(halfW, halfH, sphereR, 0, Math.PI * 2);
    g.fill();

    const { cx: capX, cy: capY, cz: capZ, r: capR, cosR: capCosR, sinR: capSinR } = caps;
    let totalVerts = 0;

    for (let li = 0; li < runs.length; li++) {
      const layer = runs[li];
      for (let ri = 0; ri < layer.length; ri++) {
        const { run, ids } = layer[ri];
        const isArea = run.k === "a";
        // While moving, skip sub-quarter-pixel hairline line runs (e.g. minor streams zoomed all the way out);
        // they still draw at full detail once the view rests and while moving whenever zoomed in enough to see them.
        if (moving && !isArea && (run.style.sw ?? 1) * pxPerArt < 0.25) continue;
        let any = false;
        let crossingAreas: [number, number][][][] | null = null;

        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          const rad = capR[id];
          if (rad < minRad) continue;
          const dot = capX[id] * m20 + capY[id] * m21 + capZ[id] * m22;
          if (capMargin + rad < Math.PI && dot < cosCapM * capCosR[id] - sinCapM * capSinR[id]) continue;

          let partGeom = geom[id];
          if (partGeom === undefined) {
            partGeom = decodePartToXYZ(run.parts[i], run.k, map.q, zMin, step, latScale, latOff, shift);
            geom[id] = partGeom;
          }
          if (!partGeom) continue;

          const insideHorizon = rad < horMargin && dot > cosHorM * capCosR[id] + sinHorM * capSinR[id];
          if (insideHorizon) {
            if (!any) {
              g.beginPath();
              any = true;
            }
            const xyz = partGeom.xyz;
            const ends = partGeom.ends;
            const rCount = ends ? ends.length : 1;
            let start = 0;
            for (let rIdx = 0; rIdx < rCount; rIdx++) {
              const end = ends ? ends[rIdx] : xyz.length;
              const filter = end - start > 12;
              let ux = xyz[start];
              let uy = xyz[start + 1];
              let uz = xyz[start + 2];
              let kk = f / (P - (m20 * ux + m21 * uy + m22 * uz));
              let px = halfW + kk * (m00 * ux + m02 * uz);
              let py = halfH - kk * (m10 * ux + m11 * uy + m12 * uz);
              g.moveTo(px, py);
              totalVerts++;
              for (let j = start + 3; j < end; j += 3) {
                ux = xyz[j];
                uy = xyz[j + 1];
                uz = xyz[j + 2];
                kk = f / (P - (m20 * ux + m21 * uy + m22 * uz));
                const sx = halfW + kk * (m00 * ux + m02 * uz);
                const sy = halfH - kk * (m10 * ux + m11 * uy + m12 * uz);
                if (!filter || j === end - 3) {
                  g.lineTo(sx, sy);
                  px = sx;
                  py = sy;
                  totalVerts++;
                } else {
                  const dx = sx - px;
                  const dy = sy - py;
                  if (dx * dx + dy * dy >= minStep2) {
                    g.lineTo(sx, sy);
                    px = sx;
                    py = sy;
                    totalVerts++;
                  }
                }
              }
              if (isArea) g.closePath();
              start = end;
            }
          } else if (!isArea) {
            // Line crossing the horizon: clip directly in 3D against vz >= hLim.
            if (!any) {
              g.beginPath();
              any = true;
            }
            const xyz = partGeom.xyz;
            const end = xyz.length;
            let prevIn = false;
            let pvx = 0;
            let pvy = 0;
            let pvz = 0;
            let px = 0;
            let py = 0;
            for (let j = 0; j < end; j += 3) {
              const ux = xyz[j];
              const uy = xyz[j + 1];
              const uz = xyz[j + 2];
              const vx = m00 * ux + m02 * uz;
              const vy = m10 * ux + m11 * uy + m12 * uz;
              const vz = m20 * ux + m21 * uy + m22 * uz;
              const curIn = vz >= hLim;
              if (j === 0) {
                if (curIn) {
                  const kk = f / (P - vz);
                  px = halfW + kk * vx;
                  py = halfH - kk * vy;
                  g.moveTo(px, py);
                  totalVerts++;
                }
              } else if (curIn && prevIn) {
                const kk = f / (P - vz);
                const sx = halfW + kk * vx;
                const sy = halfH - kk * vy;
                const dx = sx - px;
                const dy = sy - py;
                if (dx * dx + dy * dy >= minStep2 || j === end - 3) {
                  g.lineTo(sx, sy);
                  px = sx;
                  py = sy;
                  totalVerts++;
                }
              } else if (prevIn && !curIn) {
                const t = (hLim - pvz) / (vz - pvz);
                g.lineTo(halfW + kf * (pvx + (vx - pvx) * t), halfH - kf * (pvy + (vy - pvy) * t));
                totalVerts++;
              } else if (!prevIn && curIn) {
                const t = (hLim - pvz) / (vz - pvz);
                g.moveTo(halfW + kf * (pvx + (vx - pvx) * t), halfH - kf * (pvy + (vy - pvy) * t));
                const kk = f / (P - vz);
                px = halfW + kk * vx;
                py = halfH - kk * vy;
                g.lineTo(px, py);
                totalVerts += 2;
              }
              prevIn = curIn;
              pvx = vx;
              pvy = vy;
              pvz = vz;
            }
          } else {
            // Area crossing the horizon: use d3-geo's spherical polygon clipper for exact limb arcs & whole-map oceans.
            partGeom.ll ??= partsOnGlobe([run.parts[i]], "a", map.q, zMin, step, frame)[0];
            if (partGeom.ll) {
              (crossingAreas ??= []).push(partGeom.ll);
              // Roughly half of a horizon-straddling polygon's vertices survive clipping.
              totalVerts += partGeom.xyz.length / 6;
            }
          }
        }

        if (crossingAreas) {
          if (!any) {
            g.beginPath();
            any = true;
          }
          pathOf({ type: "MultiPolygon", coordinates: crossingAreas });
        }
        if (any) paintRun(g, run, pxPerArt, seamPx, moving, 1, () => g.fill(), () => g.stroke());
      }
    }

    if (map.labels.length) {
      const cosLabelLim = Math.cos(horizon - 0.03);
      for (const t of map.labels) {
        const size = t.size * pxPerArt;
        if (size < MIN_TEXT_PX) continue;
        const [lonDeg, latDeg] = imageToGlobe(t.at, frame);
        const lon = lonDeg * DEG;
        const lat = latDeg * DEG;
        const cl = Math.cos(lat);
        const ux = cl * Math.cos(lon);
        const uy = Math.sin(lat);
        const uz = -cl * Math.sin(lon);
        const vz = m20 * ux + m21 * uy + m22 * uz;
        if (vz <= cosLabelLim) continue;
        const kk = f / (P - vz);
        const sx = halfW + kk * (m00 * ux + m02 * uz);
        const sy = halfH - kk * (m10 * ux + m11 * uy + m12 * uz);
        drawLabel(g, t, sx, sy, size, (t.ls ?? 0) * pxPerArt);
      }
    }

    // The globe's lighting, as the WebGL scene had it: lit from the upper right, darker towards the lower left, over
    // the whole sphere's disc (cx/cy/r relative to its bounding box, as the texture shader's falloff had it).
    const lx = halfW - sphereR + 0.68 * 2 * sphereR;
    const ly = halfH - sphereR + 0.3 * 2 * sphereR;
    const shade = g.createRadialGradient(lx, ly, 0, lx, ly, 0.85 * 2 * sphereR);
    shade.addColorStop(0, "rgba(255,244,224,0.1)");
    shade.addColorStop(0.42, "rgba(0,0,0,0)");
    shade.addColorStop(1, "rgba(0,0,0,0.42)");
    g.globalAlpha = 1;
    g.fillStyle = shade;
    g.beginPath();
    g.arc(halfW, halfH, sphereR, 0, Math.PI * 2);
    g.fill();

    return { verts: totalVerts };
  }

  const pace = pacer(draw);
  // A 2D canvas whose backing store the browser dropped (GPU reset, memory pressure) comes back blank: draw it again.
  canvas.addEventListener("contextrestored", () => {
    drawn = "";
    if (last) pace.frame(true, false);
  });
  return {
    setPole(color) {
      pole0 = color;
      drawn = "";
    },
    settle() {
      pace.settle();
    },
    render(v, frame, motion = false) {
      last = { v, frame };
      const key = globeKey(v, frame, dpr());
      pace.frame(key !== drawn, motion);
      drawn = key;
    },
  };
}

/* ── Flat ── */

export interface FlatViewState {
  /** Centre of the view, image frame degrees. */
  cx: number;
  cy: number;
  /** CSS pixels per degree of longitude. */
  k: number;
  /** Latitude stretch (2 / aspect). */
  ky: number;
  w: number;
  h: number;
  /** Copies of the map sideways, in degrees (multiples of 360). */
  offsets: number[];
}

export interface VectorFlat {
  render(v: FlatViewState, moving?: boolean): void;
}

interface FlatPartGeom {
  xy: Float32Array;
  ends: Int32Array | null;
}

/** Decodes a part directly into artboard-unit (x, y) floats with zero intermediate [lon, lat] arrays. */
function decodePartFlat(part: Part, k: "a" | "l", q: number, zMin: number, mapW: number, mapH: number): FlatPartGeom | null {
  const minPts = k === "a" ? 3 : 2;
  const sx = mapW / (360 * q);
  const sy = mapH / (180 * q);
  const ox = 180 * q;
  const oy = 90 * q;
  let outLen = 0;
  let ringEnds: number[] | null = null;
  let ringCount = 0;

  for (let ri = 0; ri < part.length; ri++) {
    const r = part[ri];
    const z = r.z;
    const c = r.c;
    const n = z.length;
    const start = outLen;
    let ix = 0;
    let iy = 0;
    let kept = 0;
    for (let i = 0; i < n; i++) {
      ix += c[2 * i];
      iy += c[2 * i + 1];
      if (z[i] >= zMin) {
        const buf = ensureOut(outLen + 2);
        buf[outLen++] = (ix + ox) * sx;
        buf[outLen++] = (oy - iy) * sy;
        kept++;
      }
    }
    if (kept < minPts) {
      outLen = start;
      if (ri === 0) return null;
      continue;
    }
    ringCount++;
    if (part.length > 1) (ringEnds ??= []).push(outLen);
  }

  if (!ringCount) return null;
  const xy = scratchOut.slice(0, outLen);
  return { xy, ends: ringCount > 1 && ringEnds ? Int32Array.from(ringEnds) : null };
}

interface FlatTileCache {
  mode: "world" | "view";
  k: number;
  ky: number;
  d: number;
  canvas: HTMLCanvasElement;
  /** World mode: CSS span/height. View mode: centre (cx, cy), CSS size (w, h), and padding (pad). */
  cx: number;
  cy: number;
  w: number;
  h: number;
  pad: number;
  /** View mode: the view size (CSS px) the bitmap was centred for. */
  vw: number;
  vh: number;
}

export function createVectorFlat(stage: HTMLElement, before: Element, map: VectorMap, dpr: () => number): VectorFlat {
  const { canvas, g } = makeCanvas(stage, before, "vmap-flat");
  const { layers: runs, count: totalParts } = numberParts(runsOf(map));
  const ax = (lon: number) => ((lon + 180) / 360) * map.w;
  const ay = (lat: number) => ((90 - lat) / 180) * map.h;

  /** Each part's bounding box in artboard units at full detail: packed [x0, y0, x1, y1] per part. */
  const boxes = new Float32Array(totalParts * 4);
  const bxScale = map.w / (360 * map.q);
  const byScale = map.h / (180 * map.q);
  const oxQ = 180 * map.q;
  const oyQ = 90 * map.q;
  for (const { run, ids } of runs.flat()) {
    for (let i = 0; i < run.parts.length; i++) {
      const id = ids[i];
      const o = id * 4;
      const r0 = run.parts[i][0];
      const n = r0 ? r0.z.length : 0;
      if (!n) {
        boxes[o] = 1;
        boxes[o + 2] = -1;
        continue;
      }
      const c = r0.c;
      let x = 0;
      let y = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let j = 0; j < n; j++) {
        x += c[2 * j];
        y += c[2 * j + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      boxes[o] = (minX + oxQ) * bxScale;
      boxes[o + 1] = (oyQ - maxY) * byScale;
      boxes[o + 2] = (maxX + oxQ) * bxScale;
      boxes[o + 3] = (oyQ - minY) * byScale;
    }
  }

  const levelFor = levelCache(() => [] as (FlatPartGeom | null)[]);
  let tile: FlatTileCache | null = null;
  let last: FlatViewState | null = null;
  let drawn = "";

  function drawVectors(
    ctx: Ctx,
    sx: number,
    sy: number,
    tx: number,
    ty: number,
    d: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    k: number,
    tolPx: number,
    moving: boolean,
    withLabels: boolean,
  ): number {
    const lv = Math.round(Math.log2(tolPx / k) * 2);
    const geom = levelFor(String(lv));
    const zMin = zThreshold(2 ** (lv / 2));
    const minArtX = moving ? tolPx / sx : 0;
    const minArtY = moving ? tolPx / sy : 0;
    const seamPx = moving ? 0 : SEAM_PX / sx;
    let totalVerts = 0;

    ctx.setTransform(d * sx, 0, 0, d * sy, d * tx, d * ty);
    for (let li = 0; li < runs.length; li++) {
      const layer = runs[li];
      for (let ri = 0; ri < layer.length; ri++) {
        const { run, ids } = layer[ri];
        const isArea = run.k === "a";
        // While moving, skip sub-quarter-pixel hairline line runs (e.g. minor streams zoomed all the way out);
        // they still draw at full detail once the view rests and while moving whenever zoomed in enough to see them.
        if (moving && !isArea && (run.style.sw ?? 1) * sx < 0.25) continue;
        const pad = (run.style.sw ?? 1) / 2 + 1;
        let any = false;
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          const o = id * 4;
          const b0 = boxes[o];
          const b2 = boxes[o + 2];
          if (b2 < b0) continue;
          const b1 = boxes[o + 1];
          const b3 = boxes[o + 3];
          if (b2 < x0 - pad || b0 > x1 + pad || b3 < y0 - pad || b1 > y1 + pad) continue;
          if (moving && b2 - b0 < minArtX && b3 - b1 < minArtY) continue;

          let p = geom[id];
          if (p === undefined) {
            p = decodePartFlat(run.parts[i], run.k, map.q, zMin, map.w, map.h);
            geom[id] = p;
          }
          if (!p) continue;
          if (!any) {
            ctx.beginPath();
            any = true;
          }
          const xy = p.xy;
          const ends = p.ends;
          const rCount = ends ? ends.length : 1;
          let start = 0;
          for (let rIdx = 0; rIdx < rCount; rIdx++) {
            const end = ends ? ends[rIdx] : xy.length;
            ctx.moveTo(xy[start], xy[start + 1]);
            for (let j = start + 2; j < end; j += 2) ctx.lineTo(xy[j], xy[j + 1]);
            if (isArea) ctx.closePath();
            totalVerts += (end - start) >> 1;
            start = end;
          }
        }
        if (any) paintRun(ctx, run, 1, seamPx, moving, sx, () => ctx.fill(), () => ctx.stroke());
      }
    }
    if (withLabels && map.labels.length) {
      for (const t of map.labels) {
        if (t.size * sx < MIN_TEXT_PX) continue;
        drawLabel(ctx, t, ax(t.at[0]), ay(t.at[1]), t.size, t.ls ?? 0);
      }
    }
    ctx.globalAlpha = 1;
    return totalVerts;
  }

  /** Builds a cached full-detail offscreen bitmap for zero-cost panning at the current zoom. */
  function buildTile(v: FlatViewState, d: number): FlatTileCache | null {
    const span = 360 * v.k;
    const height = 180 * v.k * v.ky;
    const spanPx = Math.max(1, Math.round(span * d));
    const heightPx = Math.max(1, Math.round(height * d));
    const sx = span / map.w;
    const sy = height / map.h;

    if (spanPx <= FLAT_TILE_MAX_SIDE && heightPx <= FLAT_TILE_MAX_SIDE && spanPx * heightPx <= FLAT_TILE_MAX_PIXELS) {
      const c = tile?.canvas ?? document.createElement("canvas");
      c.width = spanPx;
      c.height = heightPx;
      const cg = c.getContext("2d")!;
      cg.setTransform(1, 0, 0, 1, 0, 0);
      cg.clearRect(0, 0, spanPx, heightPx);
      drawVectors(cg, sx, sy, 0, 0, d, 0, 0, map.w, map.h, v.k, TOL_PX, false, false);
      return { mode: "world", k: v.k, ky: v.ky, d, canvas: c, cx: 0, cy: 0, w: span, h: height, pad: 0, vw: v.w, vh: v.h };
    }

    // Zoomed in: render a padded viewport bitmap so drags within ±pad CSS px blit directly.
    const pad = Math.min(256, Math.round(Math.max(v.w, v.h) * 0.35));
    const tw = v.w + pad * 2;
    const th = v.h + pad * 2;
    const W = Math.max(1, Math.round(tw * d));
    const H = Math.max(1, Math.round(th * d));
    if (W * H > FLAT_TILE_MAX_PIXELS) return null;
    const c = tile?.canvas ?? document.createElement("canvas");
    c.width = W;
    c.height = H;
    const cg = c.getContext("2d")!;
    cg.setTransform(1, 0, 0, 1, 0, 0);
    cg.clearRect(0, 0, W, H);
    const ty = (v.cy - 90) * v.k * v.ky + th / 2;
    const y0 = -ty / sy;
    const y1 = (th - ty) / sy;
    const firstOff = Math.floor((-tw / 2 - (-180 - v.cx) * v.k) / span);
    const lastOff = Math.floor((tw / 2 - (-180 - v.cx) * v.k) / span);
    for (let n = firstOff; n <= lastOff; n++) {
      const tx = (-180 + n * 360 - v.cx) * v.k + tw / 2;
      const x0 = -tx / sx;
      const x1 = (tw - tx) / sx;
      drawVectors(cg, sx, sy, tx, ty, d, x0, y0, x1, y1, v.k, TOL_PX, false, true);
    }
    return { mode: "view", k: v.k, ky: v.ky, d, canvas: c, cx: v.cx, cy: v.cy, w: tw, h: th, pad, vw: v.w, vh: v.h };
  }

  /** Blits the cached bitmap if it covers the current pan view; returns true if handled. */
  function tryBlit(v: FlatViewState, d: number): boolean {
    if (!tile || tile.k !== v.k || tile.ky !== v.ky || tile.d !== d) return false;
    if (tile.mode === "world") {
      prepare(canvas, g, v.w, v.h, d);
      const span = 360 * v.k;
      const height = 180 * v.k * v.ky;
      const ty = (v.cy - 90) * v.k * v.ky + v.h / 2;
      const sx = span / map.w;
      const sy = height / map.h;
      const tileW = tile.canvas.width / d;
      const tileH = tile.canvas.height / d;
      for (const off of v.offsets) {
        const tx = (-180 + off - v.cx) * v.k + v.w / 2;
        g.drawImage(tile.canvas, tx, ty, tileW, tileH);
      }
      if (map.labels.length) {
        for (const off of v.offsets) {
          const tx = (-180 + off - v.cx) * v.k + v.w / 2;
          g.setTransform(d * sx, 0, 0, d * sy, d * tx, d * ty);
          for (const t of map.labels) {
            if (t.size * sx < MIN_TEXT_PX) continue;
            drawLabel(g, t, ax(t.at[0]), ay(t.at[1]), t.size, t.ls ?? 0);
          }
        }
        g.globalAlpha = 1;
      }
      return true;
    }
    // View-mode padded cache: centred for the view's size (a resize misses), and the shift must stay inside its margin.
    if (tile.vw !== v.w || tile.vh !== v.h) return false;
    const dLon = ((((tile.cx - v.cx + 180) % 360) + 360) % 360) - 180;
    const dx = dLon * v.k;
    const dy = (v.cy - tile.cy) * v.k * v.ky;
    if (Math.abs(dx) > tile.pad || Math.abs(dy) > tile.pad) return false;
    prepare(canvas, g, v.w, v.h, d);
    g.drawImage(tile.canvas, dx - tile.pad, dy - tile.pad, tile.w, tile.h);
    return true;
  }

  function draw(tolPx: number, moving: boolean): DrawMetrics {
    if (!last) return { verts: 0 };
    const v = last;
    const baseD = dpr();

    // Panning at fixed zoom: blit cached offscreen bitmap (building it once on the first pan at this zoom).
    if (moving) {
      if (tryBlit(v, baseD)) return { verts: 0 };
      if (!tile || tile.k !== v.k || tile.ky !== v.ky || tile.d !== baseD) {
        // Only build a full-detail world/view tile when panning (zoom stays constant across frames);
        // during active wheel/pinch zoom k changes every frame, so fall through to fast coarse vectors.
        if (lastK === v.k && lastKy === v.ky) {
          tile = buildTile(v, baseD);
          if (tryBlit(v, baseD)) return { verts: 0 };
        }
      } else if (tile.mode === "view") {
        // Panned past the padded margin: re-centre the padded cache.
        tile = buildTile(v, baseD);
        if (tryBlit(v, baseD)) return { verts: 0 };
      }
    }

    const d = moving ? Math.min(baseD, 1) : baseD;
    prepare(canvas, g, v.w, v.h, d);
    const sx = (v.k * 360) / map.w;
    const sy = (v.k * v.ky * 180) / map.h;
    const ty = (v.cy - 90) * v.k * v.ky + v.h / 2;
    const y0 = -ty / sy;
    const y1 = (v.h - ty) / sy;
    let totalVerts = 0;
    for (const off of v.offsets) {
      const tx = (-180 + off - v.cx) * v.k + v.w / 2;
      const x0 = -tx / sx;
      const x1 = (v.w - tx) / sx;
      totalVerts += drawVectors(g, sx, sy, tx, ty, d, x0, y0, x1, y1, v.k, tolPx, moving, true);
    }
    return { verts: totalVerts };
  }

  let lastK = -1;
  let lastKy = -1;
  const pace = pacer(draw);
  // A 2D canvas whose backing store the browser dropped comes back blank, and so may the pan bitmap: draw again.
  canvas.addEventListener("contextrestored", () => {
    drawn = "";
    tile = null;
    if (last) pace.frame(true, false);
  });
  return {
    render(v, moving = false) {
      const prevK = last?.k ?? -1;
      const prevKy = last?.ky ?? -1;
      lastK = prevK;
      lastKy = prevKy;
      last = v;
      const key = `${v.cx}|${v.cy}|${v.k}|${v.ky}|${v.w}|${v.h}|${dpr()}|${v.offsets.join(",")}`;
      pace.frame(key !== drawn, moving ? "drag" : false);
      drawn = key;
    },
  };
}
