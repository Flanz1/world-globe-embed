/**
 * The pure parts of the self-aligning upload tools (align-upload.ts, align-view.ts, align-card.ts): placement ↔ preview
 * pixels, nudging, words for a placement and a match, the sidecar file, and the links of flagged items. No DOM, so
 * tests/align-admin.test.ts covers them directly. The matching itself is shared/align.ts.
 */
import { ALIGN_SUFFIX, type AlignRequest, type MapAlignment, type Placement, type PlacementSource } from "../shared/types.ts";
import { routeHash } from "./router.ts";
import { linesOf, routeColor, type RouteFeature } from "../shared/routes.ts";
import type { PinFeature } from "../shared/pins.ts";
import type { RegionFeature } from "../shared/region.ts";
import type { AlignShape } from "./align-view.ts";

/** Where the old image's rectangle is in a preview `w` × `h` px wide (the new image, shown whole). */
export interface PxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function placementRect(p: Placement, w: number, h: number): PxRect {
  return { x: p.u0 * w, y: p.v0 * h, w: p.su * w, h: p.sv * h };
}

export function rectPlacement(r: PxRect, w: number, h: number): Placement {
  return { u0: r.x / w, su: r.w / w, v0: r.y / h, sv: r.h / h };
}

/** Moves the old image by `dx`, `dy` preview px (right, down) of a preview `w` × `h` px. */
export function nudgePlacement(p: Placement, dx: number, dy: number, w: number, h: number): Placement {
  return { ...p, u0: p.u0 + dx / w, v0: p.v0 + dy / h };
}

export type ScaleAxis = "both" | "x" | "y";

/**
 * Grows (positive `px`) or shrinks the old image's width by `px` preview px about its centre; "both" keeps the pixels
 * square (the height changes by the same factor), "x" / "y" change one side only. Never below a pixel.
 */
export function scalePlacement(p: Placement, px: number, axis: ScaleAxis, w: number, h: number): Placement {
  const cur = axis === "y" ? p.sv * h : p.su * w;
  const f = Math.max(1, cur + px) / cur;
  const fx = axis === "y" ? 1 : f;
  const fy = axis === "x" ? 1 : f;
  return { u0: p.u0 + (p.su * (1 - fx)) / 2, su: p.su * fx, v0: p.v0 + (p.sv * (1 - fy)) / 2, sv: p.sv * fy };
}

/** Same placement up to `tolPx` preview px on every edge. */
export function samePlacement(a: Placement, b: Placement, w: number, h: number, tolPx = 0.01): boolean {
  return Math.abs(a.u0 - b.u0) * w <= tolPx && Math.abs(a.su - b.su) * w <= tolPx && Math.abs(a.v0 - b.v0) * h <= tolPx && Math.abs(a.sv - b.sv) * h <= tolPx;
}

/** The placement as written in a sidecar: u0 in [0, 1), numbers rounded to 8 places (far below a pixel of a 32768 px map). */
export function cleanPlacement(p: Placement): Placement {
  const r = (v: number) => Math.round(v * 1e8) / 1e8;
  let u0 = r(((p.u0 % 1) + 1) % 1);
  if (u0 >= 1) u0 = 0;
  return { u0, su: r(p.su), v0: r(p.v0), sv: r(p.sv) };
}

/** The request the upload dialog sends for a choice: the confirmed placement, or "leave everything where it is". */
export const alignRequest = (choice: Placement | "keep"): AlignRequest => (choice === "keep" ? { keep: true } : { placement: cleanPlacement(choice) });

/** The sidecar next to an image, in the commit's files: `content/incoming/<image name>.align.json` (same name for a split upload). */
export function alignSidecar(imagePath: string, choice: Placement | "keep"): { path: string; content: string } {
  return { path: `${imagePath}${ALIGN_SUFFIX}`, content: `${JSON.stringify(alignRequest(choice), null, 2)}\n` };
}

/* ── Words ── */

const nf = new Intl.NumberFormat("en-US");
const px = (n: number) => `${nf.format(Math.round(n))} px`;

/** "Strong match" / "Weak match — check carefully", with the number. */
export function scoreWords(score: number, sure: boolean): string {
  const n = `${Math.round(Math.max(0, Math.min(1, score)) * 100)}%`;
  return sure ? `Strong match (${n})` : `Weak match — check carefully (${n})`;
}

/**
 * What a placement means, in plain terms, for a new image `fullW` × `fullH` px (the real size; 0 when it isn't known:
 * percentages then). "The old map sits at the west edge and the top. New space: 4,800 px to the east."
 */
export function describePlacement(p: Placement, fullW: number, fullH: number): string {
  // A map narrower than the image that runs over its east edge wraps; a wider one is cut off.
  const u0 = p.su <= 1 ? ((p.u0 % 1) + 1) % 1 : p.u0;
  const wrapped = p.su <= 1 && u0 + p.su > 1 + 1e-6;
  const amount = (frac: number, size: number) => (size > 0 ? px(frac * size) : `${Math.round(frac * 1000) / 10}%`);
  const eps = 0.002;
  const west = u0;
  const east = 1 - u0 - p.su;
  const north = p.v0;
  const south = 1 - p.v0 - p.sv;
  const near = (v: number) => Math.abs(v) < eps;
  if (near(west) && near(east) && near(north) && near(south)) return "The old map fills the new image exactly: nothing was added or cut.";
  const horiz = wrapped
    ? "across the new image's east–west edge"
    : near(west) && near(east)
      ? "across the full width"
      : near(west)
        ? "at the west edge"
        : near(east)
          ? "at the east edge"
          : `${amount(west, fullW)} from the west edge`;
  const vert = near(north) && near(south) ? "full height" : near(north) ? "at the north edge" : near(south) ? "at the south edge" : `${amount(north, fullH)} below the north edge`;
  const added: string[] = [];
  if (!wrapped && east > eps) added.push(`${amount(east, fullW)} to the east`);
  if (!wrapped && west > eps) added.push(`${amount(west, fullW)} to the west`);
  if (north > eps) added.push(`${amount(north, fullH)} to the north`);
  if (south > eps) added.push(`${amount(south, fullH)} to the south`);
  if (!wrapped && (west < -eps || east < -eps)) added.push("some of the old map is cut off at the sides");
  if (north < -eps || south < -eps) added.push("some of the old map is cut off at the top or bottom");
  const scale = `Scaled to ${Math.round(p.su * 1000) / 10}% of the new width and ${Math.round(p.sv * 1000) / 10}% of its height.`;
  return `Old map placed ${horiz}, ${vert}. ${added.length ? `New space: ${added.join(", ")}.` : ""} ${scale}`.replace(/\s+/g, " ").trim();
}

/** "N regions, M pins, K routes (and S slots' views)" for the re-upload note. */
export function contentWords(n: { regions: number; pins: number; routes: number; slots: number }): string {
  const one = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
  const parts = [one(n.regions, "region"), one(n.pins, "pin"), one(n.routes, "route")];
  return n.slots ? `${parts.join(", ")} and the starting view of ${one(n.slots, "slot")}` : parts.join(", ");
}

/** How a placement was found, in words. */
export const sourceWords = (s: PlacementSource): string => (s === "confirmed" ? "confirmed by the uploader" : s === "auto" ? "found automatically" : "set by hand");

export type Flag = MapAlignment["flagged"][number];

/** Why an item was flagged, in words. */
export const flagWords = (why: Flag["why"]): string => (why === "seam" ? "crossed the old map's edge" : "may have drifted");

/** `region:<id>` → its kind and id (null for anything else). */
export function parseFlag(item: string): { kind: "region" | "pin" | "route"; id: string } | null {
  const m = /^(region|pin|route):(.+)$/.exec(item);
  return m ? { kind: m[1] as "region" | "pin" | "route", id: m[2] } : null;
}

/**
 * Where a flagged item opens in the admin: a region's own page; a pin or route lives in its map's editor, so its
 * region's address (`regionOf` finds it; null when the item is gone, then there is no link; `regionExists` likewise for a region).
 */
export function flagHref(f: Flag, regionOf: (kind: "pin" | "route", id: string) => string | null, regionExists: (id: string) => boolean = () => true): string | null {
  const p = parseFlag(f.item);
  if (!p) return null;
  if (p.kind === "region") return regionExists(p.id) ? routeHash("regions", p.id) : null;
  const region = regionOf(p.kind, p.id);
  return region ? routeHash("regions", region, "edit") : null;
}

/* ── What is drawn on a map ── */

/** What a re-upload of a map moves: counts for the notice, and the outlines for the preview. */
export interface MapContent {
  regions: number;
  pins: number;
  routes: number;
  /** Slots that show this map (their starting view moves too). */
  slots: number;
  shapes: AlignShape[];
}

/** The regions, pins and routes drawn on `mapId` (their `properties.map`) and the slots that show it. */
export function contentOn(
  mapId: string,
  data: { regions: (RegionFeature | null | undefined)[]; pins: (PinFeature | null | undefined)[]; routes: (RouteFeature | null | undefined)[]; slots: Record<string, { map: string }> },
): MapContent {
  const shapes: AlignShape[] = [];
  let regions = 0;
  let pins = 0;
  let routes = 0;
  for (const f of data.regions)
    if (f && f.properties.map === mapId) {
      regions++;
      shapes.push({ kind: "region", color: f.properties.color || "#e8b04a", geometry: f.geometry });
    }
  for (const f of data.routes)
    if (f && f.properties.map === mapId) {
      routes++;
      shapes.push({ kind: "route", color: routeColor(f.properties), lines: linesOf(f.geometry) });
    }
  for (const f of data.pins)
    if (f && f.properties.map === mapId) {
      pins++;
      shapes.push({ kind: "pin", color: f.properties.color || "#ffffff", at: f.geometry.coordinates });
    }
  return { regions, pins, routes, slots: Object.values(data.slots).filter((s) => s.map === mapId).length, shapes };
}
