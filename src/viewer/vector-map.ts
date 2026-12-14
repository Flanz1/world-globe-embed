/**
 * Vector base maps (an SVG upload, shared/vector.ts) drawn as SVG instead of the map texture, so the map is sharp at
 * every zoom. Loaded only by embeds whose map has one (cfg.vector); the viewers keep drawing everything else (grid,
 * pole caps, regions, pins, routes, the ruler) exactly as for a raster map, on their canvas above this layer.
 *
 * Globe: the SVG sits under the WebGL canvas, which keeps the globe mesh for depth only (so the grid's far side stays
 * hidden) and no longer shows its texture. The projection is the camera's own: a vertical perspective from
 * view.distance radii, scaled by the camera's focal length, so a point lands on the same pixel either way.
 *
 * Flat: the SVG sits under the flat canvas, drawn in artboard units with one transform per view (copies sideways as
 * the map repeats), so strokes and text scale with the map like the art does.
 *
 * Both draw only the vertices that matter at the current zoom (shared/vector.ts importance) and rebuild that geometry
 * only when the zoom crosses a level; the globe also leaves out shapes wholly outside the visible cap.
 */
import { geoArea, geoPath, geoProjectionMutator, type GeoProjection, type GeoRawProjection } from "d3-geo";
import { imageToGlobe, type GlobeFrame } from "../shared/geo.ts";
import { decodeRing, densify, parseVectorMap, zThreshold, type VectorLabel, type VectorMap, type VectorStyle } from "../shared/vector.ts";

const DEG = Math.PI / 180;
const NS = "http://www.w3.org/2000/svg";
/** Geometry is simplified to about this many CSS pixels (well under what anyone can see). */
const TOL_PX = 0.35;
/** Width of the hairline drawn round fill-only shapes in their own colour, so neighbouring shapes meet without a seam. */
const SEAM_PX = 0.6;
/** Text smaller than this on screen isn't drawn. */
const MIN_TEXT_PX = 3.5;
/** Geometry levels kept (one per zoom level visited recently). */
const CACHE = 4;

/** Fetches and checks a vector map; null when it can't be had (the viewer then keeps its texture). */
export async function loadVectorMap(first: Promise<unknown> | undefined, url: string): Promise<VectorMap | null> {
  try {
    const json = (await first) ?? (await fetch(url).then((r) => (r.ok ? r.json() : null)));
    return parseVectorMap(json);
  } catch {
    return null;
  }
}

const el = <K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

function makeSvg(stage: HTMLElement, before: Element, cls: string): SVGSVGElement {
  const svg = el("svg", { class: `vmap ${cls}`, "aria-hidden": "true", focusable: "false" });
  stage.insertBefore(svg, before);
  return svg;
}

/** Items drawn as one <path>: consecutive items of a layer with the same style and kind. */
interface Run {
  style: VectorStyle;
  k: "a" | "l";
  parts: VectorMap["layers"][number]["items"][number]["p"];
  /** Fill-only, opaque: gets a seam hairline in its fill colour. */
  seam: boolean;
}
function runsOf(map: VectorMap): { layer: string; runs: Run[] }[] {
  return map.layers.map((l) => {
    const runs: Run[] = [];
    let last: { s: number; k: string } | null = null;
    for (const it of l.items) {
      if (last && last.s === it.s && last.k === it.k) runs[runs.length - 1].parts = runs[runs.length - 1].parts.concat(it.p);
      else {
        const style = map.styles[it.s];
        runs.push({ style, k: it.k, parts: it.p, seam: it.k === "a" && !!style.f && !style.s && (style.fo ?? 1) >= 1 && (style.o ?? 1) >= 1 });
      }
      last = { s: it.s, k: it.k };
    }
    return { layer: l.n, runs };
  });
}

/** Paint attributes of a style; widths in `unit` pixels per artboard unit (flat: 1, the transform scales them). */
function paint(path: SVGPathElement, r: Run): void {
  const s = r.style;
  path.setAttribute("fill", r.k === "a" && s.f ? s.f : "none");
  if (s.fo !== undefined) path.setAttribute("fill-opacity", String(s.fo));
  const stroke = s.s ?? (r.seam ? s.f : undefined);
  if (stroke) {
    path.setAttribute("stroke", stroke);
    if (s.so !== undefined) path.setAttribute("stroke-opacity", String(s.so));
    path.setAttribute("stroke-linecap", s.lc ?? "butt");
    path.setAttribute("stroke-linejoin", s.lj ?? "miter");
  }
  if (s.o !== undefined) path.setAttribute("opacity", String(s.o));
  if (r.k === "a") path.setAttribute("fill-rule", "nonzero");
}

function labelEl(t: VectorLabel): SVGTextElement {
  const e = el("text", { fill: t.f ?? "#000000" });
  if (t.ff) e.setAttribute("font-family", t.ff);
  if (t.fw) e.setAttribute("font-weight", t.fw);
  if (t.fs) e.setAttribute("font-style", t.fs);
  if (t.a) e.setAttribute("text-anchor", t.a);
  if (t.o !== undefined) e.setAttribute("opacity", String(t.o));
  e.textContent = t.t;
  return e;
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
  render(v: GlobeView, frame: GlobeFrame): void;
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

/** One built level of the globe's geometry: the runs' polygons and lines in globe degrees, with a bounding cap each. */
interface GlobeLevel {
  key: string;
  runs: { parts: { coords: [number, number][][]; c: [number, number, number]; r: number }[] }[][];
  labels: [number, number][];
}

const unit = ([lon, lat]: [number, number]): [number, number, number] => {
  const c = Math.cos(lat * DEG);
  return [c * Math.cos(lon * DEG), c * Math.sin(lon * DEG), Math.sin(lat * DEG)];
};

export function createVectorGlobe(stage: HTMLElement, before: Element, map: VectorMap, pole: string): VectorGlobe {
  const svg = makeSvg(stage, before, "vmap-globe");
  const defs = el("defs");
  // The globe's lighting, as the WebGL scene had it: lit from the upper right, darker towards the lower left.
  const shade = el("radialGradient", { id: "vmap-shade", cx: "0.68", cy: "0.3", r: "0.85", fx: "0.68", fy: "0.3" });
  for (const [o, c, a] of [[0, "#fff4e0", 0.1], [0.42, "#000000", 0], [1, "#000000", 0.42]] as const) shade.append(el("stop", { offset: o, "stop-color": c, "stop-opacity": a }));
  defs.append(shade);
  const sphere = el("path", { fill: pole });
  const lighting = el("path", { fill: "url(#vmap-shade)", "pointer-events": "none" });
  const runs = runsOf(map);
  const paths: { path: SVGPathElement; run: Run }[][] = [];
  const layers = runs.map(({ layer, runs: rs }) => {
    const g = el("g", { "data-layer": layer });
    paths.push(
      rs.map((run) => {
        const path = el("path");
        paint(path, run);
        g.append(path);
        return { path, run };
      }),
    );
    return g;
  });
  const labelG = el("g", { class: "vmap-labels" });
  const labels = map.labels.map((t) => {
    const e = labelEl(t);
    labelG.append(e);
    return e;
  });
  svg.append(defs, sphere, ...layers, labelG, lighting);

  const { projection, fit } = globeProjection();
  const pathOf = geoPath(projection);
  /** Artboard units per degree of longitude (strokes, dashes and text are in artboard units). */
  const artPerDeg = map.w / 360;
  const levels: GlobeLevel[] = [];

  /** The runs at a zoom level and frame: decoded, densified so edges follow the map's grid, and moved onto the globe. */
  function level(tolDeg: number, frame: GlobeFrame): GlobeLevel {
    const lv = Math.round(Math.log2(tolDeg) * 2);
    const key = `${lv}|${frame.north}|${frame.south}|${frame.shift}`;
    const hit = levels.find((l) => l.key === key);
    if (hit) return hit;
    const zMin = zThreshold(2 ** (lv / 2));
    // Long straight edges in the image are curves on the sphere: split them finely enough not to show.
    const step = 2 ** (lv / 2) > 0.01 ? 1 : 0.5;
    const built: GlobeLevel = {
      key,
      runs: runs.map(({ runs: rs }) =>
        rs.map((run) => ({
          parts: partsOnGlobe(run.parts, run.k, map.q, zMin, step, frame).map((rings) => {
            // Bounding cap of the outline (holes are inside it).
            const vs = rings[0].map(unit);
            const s = vs.reduce((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]);
            const n = Math.hypot(s[0], s[1], s[2]);
            const c: [number, number, number] = n > 1e-9 ? [s[0] / n, s[1] / n, s[2] / n] : [1, 0, 0];
            let r = n > 1e-9 ? 0 : Math.PI;
            for (const v of vs) r = Math.max(r, Math.acos(Math.max(-1, Math.min(1, v[0] * c[0] + v[1] * c[1] + v[2] * c[2]))));
            // An area over a hemisphere (an ocean covering the map) reaches beyond its outline's cap: never left out.
            if (run.k === "a" && geoArea({ type: "Polygon", coordinates: rings }) > 2 * Math.PI) r = Math.PI;
            return { coords: rings, c, r };
          }),
        })),
      ),
      labels: map.labels.map((t) => imageToGlobe(t.at, frame) as [number, number]),
    };
    levels.unshift(built);
    levels.length = Math.min(levels.length, CACHE);
    return built;
  }

  let lastScale = -1;
  return {
    setPole(color) {
      sphere.setAttribute("fill", color);
    },
    render(v, frame) {
      const { scale, horizon, cap, centre: c0 } = fit(v);
      const centre = unit(c0);
      const pxPerDeg = scale * DEG;
      const lv = level(TOL_PX / pxPerDeg, frame);
      const pxPerArt = pxPerDeg / artPerDeg;
      const sphereD = pathOf({ type: "Sphere" }) ?? "";
      sphere.setAttribute("d", sphereD);
      lighting.setAttribute("d", sphereD);
      const rescale = Math.abs(scale / lastScale - 1) > 1e-4;
      lastScale = rescale ? scale : lastScale;
      lv.runs.forEach((rs, li) =>
        rs.forEach((built, ri) => {
          const { path, run } = paths[li][ri];
          const shown: [number, number][][][] = [];
          for (const p of built.parts) {
            const d = Math.acos(Math.max(-1, Math.min(1, p.c[0] * centre[0] + p.c[1] * centre[1] + p.c[2] * centre[2])));
            if (d - p.r < cap + 0.01) shown.push(p.coords);
          }
          const d = shown.length ? (pathOf(run.k === "a" ? { type: "MultiPolygon", coordinates: shown } : { type: "MultiLineString", coordinates: shown.map((c) => c[0]) }) ?? "") : "";
          path.setAttribute("d", d);
          if (rescale) {
            const s = run.style;
            if (s.s) path.setAttribute("stroke-width", String((s.sw ?? 1) * pxPerArt));
            else if (run.seam) path.setAttribute("stroke-width", String(SEAM_PX));
            if (s.d) path.setAttribute("stroke-dasharray", s.d.map((x) => x * pxPerArt).join(" "));
          }
        }),
      );
      map.labels.forEach((t, i) => {
        const e = labels[i];
        const at = lv.labels[i];
        const size = t.size * pxPerArt;
        const c = unit(at);
        const facing = Math.acos(Math.max(-1, Math.min(1, c[0] * centre[0] + c[1] * centre[1] + c[2] * centre[2]))) < horizon - 0.03;
        const xy = facing && size >= MIN_TEXT_PX ? projection(at) : null;
        if (!xy) return e.setAttribute("display", "none");
        e.removeAttribute("display");
        e.setAttribute("x", xy[0].toFixed(1));
        e.setAttribute("y", xy[1].toFixed(1));
        e.setAttribute("font-size", size.toFixed(2));
        if (t.ls) e.setAttribute("letter-spacing", String(t.ls * pxPerArt));
        if (t.r) e.setAttribute("transform", `rotate(${t.r} ${xy[0].toFixed(1)} ${xy[1].toFixed(1)})`);
      });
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
  render(v: FlatViewState): void;
}

export function createVectorFlat(stage: HTMLElement, before: Element, map: VectorMap): VectorFlat {
  const svg = makeSvg(stage, before, "vmap-flat");
  const defs = el("defs");
  const art = el("g", { id: "vmap-art" });
  defs.append(art);
  const view = el("g");
  svg.append(defs, view);
  const runs = runsOf(map);
  const paths: { path: SVGPathElement; run: Run }[] = [];
  for (const { layer, runs: rs } of runs) {
    const g = el("g", { "data-layer": layer });
    for (const run of rs) {
      const path = el("path");
      paint(path, run);
      const s = run.style;
      if (s.s) {
        path.setAttribute("stroke-width", String(s.sw ?? 1));
        if (s.d) path.setAttribute("stroke-dasharray", s.d.join(" "));
      } else if (run.seam) {
        // The seam hairline stays the same width on screen whatever the zoom.
        path.setAttribute("stroke-width", String(SEAM_PX));
        path.setAttribute("vector-effect", "non-scaling-stroke");
      }
      g.append(path);
      paths.push({ path, run });
    }
    art.append(g);
  }
  for (const t of map.labels) {
    const e = labelEl(t);
    const x = ((t.at[0] + 180) / 360) * map.w;
    const y = ((90 - t.at[1]) / 180) * map.h;
    e.setAttribute("x", x.toFixed(2));
    e.setAttribute("y", y.toFixed(2));
    e.setAttribute("font-size", String(t.size));
    if (t.ls) e.setAttribute("letter-spacing", String(t.ls));
    if (t.r) e.setAttribute("transform", `rotate(${t.r} ${x.toFixed(2)} ${y.toFixed(2)})`);
    art.append(e);
  }
  const ax = (lon: number) => (((lon + 180) / 360) * map.w).toFixed(2);
  const ay = (lat: number) => (((90 - lat) / 180) * map.h).toFixed(2);
  let builtLevel = NaN;
  function build(tolDeg: number): void {
    const lv = Math.round(Math.log2(tolDeg) * 2);
    if (lv === builtLevel) return;
    builtLevel = lv;
    const zMin = zThreshold(2 ** (lv / 2));
    for (const { path, run } of paths) {
      let d = "";
      for (const part of run.parts) {
        let first = true;
        for (const r of part) {
          const pts = decodeRing(r, map.q, zMin, run.k === "a" ? 3 : 2);
          if (!pts) {
            if (first) break;
            continue;
          }
          first = false;
          d += pts.map(([lon, lat], i) => `${i ? "L" : "M"}${ax(lon)} ${ay(lat)}`).join("") + (run.k === "a" ? "Z" : "");
        }
      }
      path.setAttribute("d", d);
    }
  }
  const uses: SVGUseElement[] = [];
  return {
    render(v) {
      build(TOL_PX / v.k);
      // Artboard units → screen: x = (lon − cx)·k + w/2 with lon = x·360/W − 180; y likewise with ky.
      const sx = (v.k * 360) / map.w;
      const sy = (v.k * v.ky * 180) / map.h;
      const ty = (v.cy - 90) * v.k * v.ky + v.h / 2;
      while (uses.length < v.offsets.length) {
        const u = el("use");
        u.setAttribute("href", "#vmap-art");
        view.append(u);
        uses.push(u);
      }
      uses.forEach((u, i) => {
        const off = v.offsets[i];
        if (off === undefined) return u.setAttribute("display", "none");
        u.removeAttribute("display");
        const tx = (-180 + off - v.cx) * v.k + v.w / 2;
        u.setAttribute("transform", `matrix(${sx} 0 0 ${sy} ${tx} ${ty})`);
      });
    },
  };
}
