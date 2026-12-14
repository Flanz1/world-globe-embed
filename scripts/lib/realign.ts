/**
 * Moves a map's regions, pins, routes and slot cameras onto a re-uploaded image (src/shared/align.ts does the maths),
 * for process-maps and `npm run align`. Reading is raw JSON (a content error elsewhere doesn't stop a re-upload);
 * writing uses the serializers the admin page uses, so a moved file differs from the original only where it moved.
 *
 * `updated` / `updatedBy` are NOT stamped on moved items: they name a GitHub account (id + login) that edited the
 * item, and a re-upload is not an edit by that person; the commit (a bot commit by the uploader's push) and the map's
 * `alignments` entry already record what moved, when and why. The admin page's own bulk edits (Warp) do stamp, but
 * there the signed-in person is the author.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  SURE_MARGIN,
  SURE_SCORE,
  capFlags,
  isIdentity,
  mergeFlags,
  placementScore,
  realignContent,
  registerMaps,
  toGray,
  verifyContent,
  type AlignFlag,
  type AlignResult,
  type Gray,
  type VerifyResult,
} from "../../src/shared/align.ts";
import { serialize } from "../../src/shared/json.ts";
import type { PinFeature } from "../../src/shared/pins.ts";
import type { RegionFeature } from "../../src/shared/region.ts";
import type { RouteFeature } from "../../src/shared/routes.ts";
import { ALIGNMENT_HISTORY, TEXTURE_WIDTHS, type AlignRequest, type MapAlignment, type MapMeta, type Placement, type PlacementSource, type Slot, type SlotsFile } from "../../src/shared/types.ts";
import type { ContentPaths } from "./paths.ts";

/** Width of the old image's gray copy (its 2048 px texture) and the widest the new one is read at: registerMaps is meant for images up to about 2400 px. */
export const OLD_GRAY_WIDTH = 2048;
export const NEW_GRAY_WIDTH = 2400;
/** Width of the kept copy of the previous image (the 4096 px texture, or the largest below it). */
export const REFERENCE_WIDTH = 4096;

/** An upload that must not replace the map (and is removed from content/incoming/): the message says why and what to do. */
export class AlignRejected extends Error {
  override name = "AlignRejected";
}

/* ══════════════════════════════ Reading and writing content ══════════════════════════════ */

export interface MapContent {
  regions: RegionFeature[];
  pins: PinFeature[];
  routes: RouteFeature[];
  /** content/slots.json as parsed, null when missing. */
  slotsFile: SlotsFile | null;
  slotsPath: string;
  /** id → file, for writing back. */
  files: { regions: Map<string, string>; pins: Map<string, string>; routes: Map<string, string> };
}

function readDir<T extends { id: string }>(dir: string | undefined): { items: T[]; files: Map<string, string> } {
  const items: T[] = [];
  const files = new Map<string, string>();
  if (!dir || !existsSync(dir)) return { items, files };
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const file = path.join(dir, f);
    let data: T;
    try {
      data = JSON.parse(readFileSync(file, "utf8")) as T;
    } catch {
      continue; // `npm run validate` reports it; a broken file of another map must not block this one
    }
    if (!data || typeof data.id !== "string") continue;
    items.push(data);
    files.set(data.id, file);
  }
  return { items, files };
}

/** Everything that can sit on a map, read raw from content/. */
export function readContent(paths: ContentPaths): MapContent {
  const regions = readDir<RegionFeature>(paths.regionsDir);
  const pins = readDir<PinFeature>(paths.pinsDir);
  const routes = readDir<RouteFeature>(paths.routesDir);
  let slotsFile: SlotsFile | null = null;
  if (existsSync(paths.slotsFile)) {
    try {
      slotsFile = JSON.parse(readFileSync(paths.slotsFile, "utf8")) as SlotsFile;
    } catch {
      slotsFile = null;
    }
  }
  return { regions: regions.items, pins: pins.items, routes: routes.items, slotsFile, slotsPath: paths.slotsFile, files: { regions: regions.files, pins: pins.files, routes: routes.files } };
}

/** True when any region, pin, route or slot sits on map `id`. */
export function hasContent(c: MapContent, id: string): boolean {
  return (
    c.regions.some((f) => f.properties?.map === id) ||
    c.pins.some((f) => f.properties?.map === id) ||
    c.routes.some((f) => f.properties?.map === id) ||
    Object.values(c.slotsFile?.slots ?? {}).some((s) => s.map === id)
  );
}

export interface PlannedWrite {
  file: string;
  text: string;
}

export interface RealignPlan {
  placement: Placement;
  result: AlignResult;
  /** null when no images were given to check against. */
  verify: VerifyResult | null;
  /** Seam and drift flags together, capped. */
  flagged: AlignFlag[];
  /** Only the files that change. */
  writes: PlannedWrite[];
}

/** Moves the content of map `mapId` with `placement` in memory: the files to write, what moved, what to look at. Writes nothing. */
export function planRealign(c: MapContent, mapId: string, placement: Placement, images: { old: Gray | null; neu: Gray | null } = { old: null, neu: null }): RealignPlan {
  const slots: Record<string, Slot> = c.slotsFile?.slots ?? {};
  const result = realignContent(placement, mapId, { regions: c.regions, pins: c.pins, routes: c.routes, slots });
  // Drift is checked on the content as it was (points are taken in the old frame).
  const verify = images.old && images.neu ? verifyContent(images.old, images.neu, placement, mapId, { regions: c.regions, pins: c.pins, routes: c.routes }) : null;
  const flagged = capFlags(mergeFlags(result.flagged, verify?.flagged ?? []));
  const writes: PlannedWrite[] = [];
  const touch = <T extends { id: string }>(ids: string[], list: T[], files: Map<string, string>) => {
    const byId = new Map(list.map((f) => [f.id, f]));
    for (const id of ids) writes.push({ file: files.get(id)!, text: serialize(byId.get(id)) });
  };
  touch(result.touched.regions, result.regions, c.files.regions);
  touch(result.touched.pins, result.pins, c.files.pins);
  touch(result.touched.routes, result.routes, c.files.routes);
  if (result.touched.slots.length && c.slotsFile) {
    // slots.json is written by the admin page with plain JSON.stringify (src/admin/base-maps.ts).
    writes.push({ file: c.slotsPath, text: JSON.stringify({ ...c.slotsFile, slots: result.slots }, null, 2) + "\n" });
  }
  return { placement, result, verify, flagged, writes };
}

export const writePlan = (plan: RealignPlan): void => {
  for (const w of plan.writes) writeFileSync(w.file, w.text);
};

/* ══════════════════════════════ Images ══════════════════════════════ */

const LIMIT_PIXELS = 65535 * 32768;

/** An image (file or bytes) as a luminance image at most `width` px wide (never enlarged); EXIF orientation applied. */
export async function loadGray(input: string | Buffer, width: number): Promise<Gray> {
  const { data, info } = await sharp(input, { limitInputPixels: LIMIT_PIXELS })
    .rotate()
    .resize({ width, withoutEnlargement: true, kernel: "lanczos3" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return toGray(data, info.width, info.height, info.channels as 1 | 2 | 3 | 4);
}

/** The texture of `meta` nearest `want` px wide on disk: the largest not over it, else the smallest there is; null when none exists. */
export function pickTexture(paths: ContentPaths, meta: Pick<MapMeta, "sizes">, want: number): { width: number; file: string; rel: string } | null {
  const have = TEXTURE_WIDTHS.flatMap((w) => {
    const rel = meta.sizes[`${w}`];
    return rel && existsSync(path.join(paths.publicDir, rel)) ? [{ width: w as number, file: path.join(paths.publicDir, rel), rel }] : [];
  });
  if (!have.length) return null;
  const under = have.filter((t) => t.width <= want);
  return under.length ? under[under.length - 1] : have[0];
}

/* ══════════════════════════════ Deciding ══════════════════════════════ */

export interface Decision {
  placement: Placement;
  source: PlacementSource;
  score: number;
  /** Only for source "auto". */
  margin?: number;
}

export type Verdict = { action: "none"; note: string; score?: number; margin?: number } | { action: "move"; decision: Decision };

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
const round3 = (v: number) => Math.round(v * 1e3) / 1e3;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

/** u0 into [0, 1), every number rounded to 6 decimals (about 0.03 px at 32768 px): what is applied is exactly what is recorded. */
export function tidyPlacement(p: Placement): Placement {
  const u0 = round6(p.u0 - Math.floor(p.u0));
  return { u0: u0 >= 1 ? 0 : u0, su: round6(p.su), v0: round6(p.v0), sv: round6(p.sv) };
}

export const placementText = (p: Placement) => `${p.u0},${p.su},${p.v0},${p.sv}`;

/**
 * "0.12,0.8,0,1" → Placement (u0, su, v0, sv), or an error text. su and sv must be positive; the ranges are
 * the ones of schema/align.schema.json.
 */
export function parsePlacement(text: string): Placement | string {
  const parts = text.split(",").map((s) => s.trim());
  if (parts.length !== 4 || parts.some((s) => s === "" || !Number.isFinite(Number(s)))) return `"${text}" is not four numbers: u0,su,v0,sv`;
  const [u0, su, v0, sv] = parts.map(Number);
  if (!(su > 0 && su <= 100 && sv > 0 && sv <= 100)) return "su and sv must be above 0 (and at most 100)";
  if (u0 < -1 || u0 > 2 || v0 < -10 || v0 > 10) return "u0 must be within -1..2 and v0 within -10..10";
  return tidyPlacement({ u0, su, v0, sv });
}

/** What to do with a re-upload, from its sidecar and the images. Throws AlignRejected when it can't be placed with confidence. */
export async function decideUpload(o: {
  mapId: string;
  /** The image file's name, for messages. */
  name: string;
  request: AlignRequest | null;
  /** The old map's picture; null when its textures are gone. */
  old: Gray | null;
  neu: () => Promise<Gray>;
}): Promise<Verdict> {
  const { request } = o;
  if (request?.keep) return { action: "none", note: "the upload dialog asked to keep every item where it is (sidecar keep)" };
  if (request?.placement) {
    const placement = tidyPlacement(request.placement);
    if (isIdentity(placement)) return { action: "none", note: "the confirmed placement is the identity: the new image has the old one's frame" };
    const score = o.old ? clamp01(placementScore(o.old, await o.neu(), placement)) : 0;
    return { action: "move", decision: { placement, source: "confirmed", score: round3(score) } };
  }
  if (!o.old) {
    throw new AlignRejected(
      `${o.name}: replaces map "${o.mapId}", which has regions, pins or routes, but the old image's textures are missing so the new one can't be matched. ` +
        `Nothing was changed. Add a sidecar content/incoming/${o.name}.align.json with {"keep": true} or a "placement", then upload again.`,
    );
  }
  const reg = registerMaps(o.old, await o.neu());
  const score = round3(clamp01(reg.score));
  const margin = round3(clamp01(reg.margin));
  if (!reg.sure) {
    throw new AlignRejected(
      `${o.name}: replaces map "${o.mapId}", which has regions, pins or routes, but the new image could not be matched to the old one with confidence ` +
        `(match score ${score}, margin ${margin}; a sure match needs score at least ${SURE_SCORE} and margin at least ${SURE_MARGIN}). ` +
        `Nothing was changed: the map, its textures and its content are as before, and this upload was removed. ` +
        `Upload it again from the admin page's map upload dialog and confirm where the old map sits in the new one, ` +
        `or add a sidecar content/incoming/${o.name}.align.json with {"placement": {"u0": .., "su": .., "v0": .., "sv": ..}} ` +
        `(or {"keep": true} to leave everything where it is); \`npm run align -- detect <old image> <new image> --preview out.png\` shows what the matcher finds.`,
    );
  }
  const placement = tidyPlacement(reg.placement);
  if (isIdentity(placement)) return { action: "none", note: `the new image matches the old one in place (score ${score})`, score, margin };
  return { action: "move", decision: { placement, source: "auto", score, margin } };
}

/* ══════════════════════════════ The record ══════════════════════════════ */

export function alignmentEntry(o: { from: string; to: string; date: Date; by: string; decision: Decision; plan: RealignPlan; reference?: string }): MapAlignment {
  return {
    from: o.from,
    to: o.to,
    date: o.date.toISOString(),
    by: o.by,
    placement: o.decision.placement,
    source: o.decision.source,
    score: o.decision.score,
    moved: o.plan.result.moved,
    flagged: o.plan.flagged,
    ...(o.reference ? { reference: o.reference } : {}),
  };
}

/**
 * The new `alignments` of a map: `entry` first (when there is one), then the earlier ones, at most ALIGNMENT_HISTORY.
 * Earlier entries lose their `reference` when `dropReferences` (the kept image is replaced by every re-upload).
 */
export function mergeAlignments(previous: readonly MapAlignment[] | undefined, entry: MapAlignment | null, dropReferences = true): MapAlignment[] {
  const older = (previous ?? []).map((a) => {
    if (!dropReferences || !a.reference) return a;
    const rest = { ...a };
    delete rest.reference;
    return rest;
  });
  return [...(entry ? [entry] : []), ...older].slice(0, ALIGNMENT_HISTORY);
}

/** Reference file names of `previous` entries, for sweeps that must keep them. */
export const referencesOf = (previous: readonly MapAlignment[] | undefined): string[] => (previous ?? []).flatMap((a) => (a.reference ? [path.basename(a.reference)] : []));

/* ══════════════════════════════ Describing ══════════════════════════════ */

const fix = (v: number, d = 1) => `${Math.round(v * 10 ** d) / 10 ** d}`;

/** "x 0…28378 of 32768 px, y 0…18923 of 18923 px; lon -180…132°, lat 90…-90°" for a placement on a w × h image. */
export function describePlacement(p: Placement, w: number, h: number): string {
  const lon0 = p.u0 * 360 - 180;
  const lat0 = 90 - p.v0 * 180;
  return (
    `x ${fix(p.u0 * w)} to ${fix((p.u0 + p.su) * w)} of ${w} px (${fix(p.su * w)} px wide), y ${fix(p.v0 * h)} to ${fix((p.v0 + p.sv) * h)} of ${h} px (${fix(p.sv * h)} px high); ` +
    `lon ${fix(lon0)}° to ${fix(lon0 + p.su * 360)}° (u0 ${p.u0}, su ${p.su}), lat ${fix(lat0)}° to ${fix(lat0 - p.sv * 180)}° (v0 ${p.v0}, sv ${p.sv})`
  );
}

export interface AlignOutcome {
  mapId: string;
  /** The new image's size in px. */
  width: number;
  height: number;
  action: "none" | "moved";
  /** Why nothing moved. */
  note?: string;
  entry?: MapAlignment;
  margin?: number;
  checked?: number;
  inconclusive?: number;
}

/** A human summary, one line per fact. */
export function describeOutcome(o: AlignOutcome): string[] {
  if (o.action === "none" || !o.entry) return [`Map "${o.mapId}": nothing moved (${o.note ?? "no change"}).`];
  const e = o.entry;
  const m = e.moved;
  const lines = [
    `Map "${o.mapId}" re-uploaded (${e.from} → ${e.to}): content moved onto the new image (${e.source}).`,
    `  placement of the old image: ${describePlacement(e.placement, o.width, o.height)}`,
    e.source === "manual" ? "  match score not measured (placement given by hand)" : `  match score ${e.score}${o.margin !== undefined ? `, margin ${o.margin}` : ""}`,
    `  moved: ${m.regions} region(s), ${m.pins} pin(s), ${m.routes} route(s), ${m.slots} slot view(s)`,
  ];
  if (o.checked !== undefined) lines.push(`  drift check: ${o.checked} item(s) compared, ${o.inconclusive ?? 0} inconclusive (flat ocean)`);
  if (e.flagged.length) {
    lines.push(`  ${e.flagged.length} item(s) to look at by hand:`);
    for (const f of e.flagged) lines.push(`    - ${f.item}: ${f.why === "seam" ? "crossed the old map's ±180° edge" : "the image under it no longer matches"}`);
  } else lines.push("  no items flagged");
  if (e.reference) lines.push(`  previous image kept as public/${e.reference}`);
  return lines;
}
