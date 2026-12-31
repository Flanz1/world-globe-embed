/**
 * Framing a region: where the globe faces and how far in for a region or some pins, the inline index entry, and the
 * flat view's fit (shared by the boot script's poster and the flat renderer). Re-exported from region.ts.
 */
import { BASE_DISTANCE, FOV_DEG, ZOOM_MAX, ZOOM_MIN, clamp } from "./params.ts";
import {
  angleBetween,
  boundingCap,
  geometryBounds,
  imageToGlobe,
  lonBounds,
  toLonLat,
  toVec,
  mapGeometry,
  polygonsOf,
  type GlobeFrame,
  type Position,
  type RegionGeometry,
} from "./geo.ts";
import type { RegionIndexEntry } from "./region.ts";

/* ── Framing ── */

/** Fraction of the view's shorter side the region's bounding cap should fill. */
export const FIT_FRACTION = 0.6;

/** Zoom at which a bounding cap of `radiusDeg` fills FIT_FRACTION of the view. */
export function zoomForCap(radiusDeg: number): number {
  const r = clamp(radiusDeg, 0.05, 180) * (Math.PI / 180);
  if (r >= Math.PI / 2) return ZOOM_MIN;
  // A cap point at angle r from the centre, seen from distance d: tan α = sin r / (d − cos r).
  const d = Math.cos(r) + Math.sin(r) / (FIT_FRACTION * Math.tan(((FOV_DEG / 2) * Math.PI) / 180));
  return clamp(BASE_DISTANCE / d, ZOOM_MIN, ZOOM_MAX);
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Where the globe should face, and how far in, to frame the region (globe frame, after padding and shift). A region without parts is framed zoomed all the way out. */
export function regionFit(g: RegionGeometry, frame: GlobeFrame): { lon: number; lat: number; zoom: number; centre: Position; radius: number } {
  if (!polygonsOf(g).length) return { lon: 0, lat: 0, zoom: ZOOM_MIN, centre: [0, 0], radius: 180 };
  const onGlobe = mapGeometry(g, (p) => imageToGlobe(p, frame));
  const { centre, radius } = boundingCap(onGlobe);
  return { lon: r2(centre[0]), lat: r2(centre[1]), zoom: Math.round(zoomForCap(radius) * 1000) / 1000, centre, radius };
}

/** Least angular radius (degrees) a pins-only region is framed at, so one pin (or two close ones) doesn't zoom in to the limit. */
export const PINS_FIT_MIN_RADIUS = 12;
/** Least width and height (degrees of the map image) a pins-only region's flat bounds have, for the same reason. */
export const PINS_FIT_MIN_SPAN = 20;

/**
 * Where the globe should face, and how far in, to frame some pins ([lon, lat] in the map image's frame): the middle of
 * the pins and the cap that holds them, never tighter than PINS_FIT_MIN_RADIUS. No pins: the whole globe.
 */
export function pinsFit(pins: readonly Position[], frame: GlobeFrame): { lon: number; lat: number; zoom: number } {
  if (!pins.length) return { lon: 0, lat: 0, zoom: ZOOM_MIN };
  const vs = pins.map((p) => toVec(imageToGlobe(p, frame)));
  const sum = vs.reduce<[number, number, number]>((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]);
  // Pins that cancel out (opposite sides of the globe): face the first one and zoom all the way out.
  const centre = Math.hypot(...sum) > 1e-9 ? toLonLat(sum) : toLonLat(vs[0]);
  // A loop, not Math.max(...): a map framed on its layers' outlines can bring tens of thousands of points.
  let radius = PINS_FIT_MIN_RADIUS;
  for (const v of vs) radius = Math.max(radius, angleBetween(centre, toLonLat(v)));
  return { lon: r2(centre[0]), lat: r2(centre[1]), zoom: Math.round(zoomForCap(radius) * 1000) / 1000 };
}

/** Flat bounds [west, south, east, north] (east may exceed 180) around some pins, at least PINS_FIT_MIN_SPAN wide and high. No pins: the whole map. */
export function pinsBounds(pins: readonly Position[]): [number, number, number, number] {
  if (!pins.length) return [-180, -90, 180, 90];
  let [west, east] = lonBounds(pins.map((p) => p[0]));
  let south = Infinity;
  let north = -Infinity;
  for (const p of pins) {
    south = Math.min(south, p[1]);
    north = Math.max(north, p[1]);
  }
  const padLon = Math.max(0, PINS_FIT_MIN_SPAN - (east - west)) / 2;
  const padLat = Math.max(0, PINS_FIT_MIN_SPAN - (north - south)) / 2;
  west -= padLon;
  east += padLon;
  south = Math.max(-90, south - padLat);
  north = Math.min(90, north + padLat);
  return [r2(west), r2(south), r2(east), r2(north)];
}

/**
 * The inline index entry of a region. A region without parts is framed on `ownPins` ([lon, lat] in the map image's
 * frame: its own pins, and the outlines and pins of its layers when it has some), and with none of those on `whole`
 * (the slot's own view; the whole map when not given). When `customFrame` is set, it overrides the flat bounds `b`.
 */
export function regionIndexEntry(
  g: RegionGeometry,
  frame: GlobeFrame,
  ownPins: readonly Position[] = [],
  whole?: { lon: number; lat: number; zoom: number },
  customFrame?: [number, number, number, number],
): RegionIndexEntry {
  const frameB = customFrame ? (customFrame.map(r2) as [number, number, number, number]) : undefined;
  if (!polygonsOf(g).length) {
    if (!ownPins.length) {
      const w = whole ?? { lon: 0, lat: 0, zoom: ZOOM_MIN };
      return { c: [w.lon, w.lat], z: w.zoom, b: frameB ?? [-180, -90, 180, 90] };
    }
    const fit = pinsFit(ownPins, frame);
    return { c: [fit.lon, fit.lat], z: fit.zoom, b: frameB ?? pinsBounds(ownPins) };
  }
  const fit = regionFit(g, frame);
  const b = frameB ?? (geometryBounds(g).map(r2) as [number, number, number, number]);
  return { c: [fit.lon, fit.lat], z: fit.zoom, b };
}

/* ── Flat view framing, shared by the boot script's poster and the flat renderer so they line up ── */

export const FLAT_MARGIN = 0.15;
/** Most screen pixels per degree of longitude in the flat view (matches the editor's 400 px/deg deep zoom). */
export const FLAT_K_MAX = 400;
/** Default auto-fit ceiling for unframed regions; custom `frame` and interactive zoom go up to FLAT_K_MAX. */
export const FLAT_FIT_K_MAX = 60;

export interface FlatView {
  /** Map-image-frame lon/lat at the centre of the screen (lon may leave ±180; the map repeats). */
  cx: number;
  cy: number;
  /** Screen pixels per degree of longitude. Latitude uses k * 2 / aspect, so the image keeps its proportions. */
  k: number;
}

/** Smallest k that still shows the whole map. */
export const flatMinK = (aspect: number, vw: number, vh: number): number => Math.min(vw / 360, vh / (180 * (2 / aspect)));

/** Frames the bounds [west, south, east, north] with `margin` on every side (defaults to FLAT_MARGIN). */
export function flatFit(b: [number, number, number, number], aspect: number, vw: number, vh: number, margin = FLAT_MARGIN, maxK = margin === 0 ? FLAT_K_MAX : FLAT_FIT_K_MAX): FlatView {
  const ky = 2 / aspect;
  const bw = Math.max(0.5, b[2] - b[0]) * (1 + 2 * margin);
  const bh = Math.max(0.5, b[3] - b[1]) * (1 + 2 * margin);
  const k = clamp(Math.min(vw / bw, vh / (bh * ky)), flatMinK(aspect, vw, vh), maxK);
  return { cx: (b[0] + b[2]) / 2, cy: (b[1] + b[3]) / 2, k };
}
