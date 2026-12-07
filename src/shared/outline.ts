/**
 * A map drawn small: its outline as one SVG path, or its pins as dots, in a 160×100 box. Used by the atlas page's
 * tiles (built at build time) and by the admin page. Pure: no DOM, no Node-only imports, so the browser, the Worker
 * and the build can all use it.
 */
import { lonBounds, openRing, simplifyRing, unwrapRing } from "./geo.ts";
import type { RegionFeature } from "./region.ts";

/** Size of the box every outline and dot set is drawn in (an SVG viewBox of `0 0 OUTLINE_W OUTLINE_H`). */
export const OUTLINE_W = 160;
export const OUTLINE_H = 100;
const PAD = 8;

type Ring = [number, number][];

/** Outer and hole rings of a map's parts, as [lon, lat]. */
function polygons(r: RegionFeature): Ring[][] {
  const g = r.geometry as { type: string; coordinates: unknown };
  return (g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]) as Ring[][];
}

/** `lon` in the copy of the world nearest `near`. */
const nearLon = (lon: number, near: number): number => lon + 360 * Math.round((near - lon) / 360);

/**
 * The parts' rings, open and with continuous longitudes: each ring unwrapped, then moved into the copy of the world nearest
 * the middle of the smallest longitude interval that holds every outer ring, so a map across the antimeridian is drawn in
 * one piece and not stretched over the whole width of the world.
 */
function unwrapped(polys: Ring[][]): Ring[][] {
  const [w, e] = lonBounds(polys.flatMap((p) => (p[0] ?? []).map(([x]) => x)));
  const mid = (w + e) / 2;
  // The outer ring goes to the copy nearest `mid`; its holes follow the outer ring, not `mid` (a part on the
  // antimeridian of a map wider than 180° could otherwise get its hole drawn a world away).
  return polys.map((p) => {
    let near = mid;
    return p.map((ring, i) => {
      const u = unwrapRing(openRing(ring)) as Ring;
      if (!u.length) return u;
      let lo = Infinity;
      let hi = -Infinity;
      for (const [x] of u) [lo, hi] = [Math.min(lo, x), Math.max(hi, x)];
      const k = nearLon((lo + hi) / 2, near) - (lo + hi) / 2;
      if (i === 0) near = (lo + hi) / 2 + k;
      return k ? u.map(([x, y]) => [x + k, y] as [number, number]) : u;
    });
  });
}

const num = (n: number) => (Math.round(n * 10) / 10).toString();

/** How to fit a lon/lat box into the drawing box: shapes keep their proportions, longitude shrunk by cos(middle latitude). */
function fit(x0: number, y0: number, x1: number, y1: number) {
  const k = Math.max(0.2, Math.cos((((y0 + y1) / 2) * Math.PI) / 180));
  const w = Math.max((x1 - x0) * k, 1e-6);
  const h = Math.max(y1 - y0, 1e-6);
  const s = Math.min((OUTLINE_W - 2 * PAD) / w, (OUTLINE_H - 2 * PAD) / h);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  return { k, s, x: (lon: number): number => OUTLINE_W / 2 + (lon - cx) * k * s, y: (lat: number): number => OUTLINE_H / 2 - (lat - cy) * s };
}

/** The map's outline as one SVG path in a 160×100 box, fitted to its bounding box and simplified to a few points per ring. "" when it has no parts. */
export function outlinePath(r: RegionFeature): string {
  // A map with no parts (only pins) has no outline.
  if (!polygons(r).length) return "";
  const polys = unwrapped(polygons(r));
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of polys) for (const [x, y] of p[0]) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  const f = fit(x0, y0, x1, y1);
  const tol = 0.6 / f.s; // about 0.6 box units
  const d: string[] = [];
  for (const p of polys)
    for (const open of p) {
      if (open.length < 3) continue;
      const pts = simplifyRing(open, tol);
      if (pts.length < 3) continue;
      d.push(`M${pts.map(([x, y]) => `${num(f.x(x))} ${num(f.y(y))}`).join("L")}Z`);
    }
  return d.join("");
}

/**
 * Where a map's pins sit in the same 160×100 box, one [x, y] per pin in the order given, so a map that holds only
 * pins still gets a thumbnail. `at` is [lon, lat] as in a pin file. A single pin sits in the middle; pins very
 * close together are spread no further than a few degrees apart so the dots stay a recognisable cluster.
 */
export function pinDots(at: readonly (readonly [number, number])[]): [number, number][] {
  const valid = at.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
  if (!valid.length) return [];
  // Each pin in the copy of the world nearest the middle of the pins, so pins either side of the antimeridian stay together.
  const [w, e] = lonBounds(valid.map(([lon]) => lon));
  const pts = valid.map(([lon, lat]) => [nearLon(lon, (w + e) / 2), lat] as const);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  // Never zoom in past about 4° across, or two neighbours would fill the box.
  const grow = (lo: number, hi: number): [number, number] => (hi - lo < 4 ? [(lo + hi) / 2 - 2, (lo + hi) / 2 + 2] : [lo, hi]);
  [x0, x1] = grow(x0, x1);
  [y0, y1] = grow(y0, y1);
  const f = fit(x0, y0, x1, y1);
  return pts.map(([x, y]) => [Math.round(f.x(x) * 10) / 10, Math.round(f.y(y) * 10) / 10]);
}

/** What the admin card shows for a map: its name, else its first part label, else its id. */
export function displayName(r: RegionFeature): string {
  const p = r.properties;
  return p.name?.trim() || p.partLabels?.find((l) => l?.trim())?.trim() || r.id;
}

/** What a tile shows as its title: the map's name, else its first part label, else its id made readable ("niridya-religions" becomes "Niridya Religions"). */
export function tileTitle(r: RegionFeature): string {
  const p = r.properties;
  const own = p.name?.trim() || p.partLabels?.find((l) => l?.trim())?.trim();
  return own || r.id.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || r.id;
}
