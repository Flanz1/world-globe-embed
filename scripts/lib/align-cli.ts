/**
 * `npm run align -- <command>`: look at and fix how a map's regions, pins and routes sit on its image after a re-upload
 * (process-maps does the same automatically). The commands are plain functions of (args, paths) so tests can drive them.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { DRIFT_SCORE, SURE_MARGIN, SURE_SCORE, capFlags, invertPlacement, prepareVerify, registerMaps, samplePoints, unmapPosition, verifyItem, type Gray } from "../../src/shared/align.ts";
import type { MapAlignment, MapMeta, Placement } from "../../src/shared/types.ts";
import { contentPaths, type ContentPaths } from "./paths.ts";
import {
  NEW_GRAY_WIDTH,
  OLD_GRAY_WIDTH,
  alignmentEntry,
  describeOutcome,
  describePlacement,
  hasContent,
  loadGray,
  mergeAlignments,
  parsePlacement,
  pickTexture,
  placementText,
  planRealign,
  readContent,
  tidyPlacement,
  type AlignOutcome,
  type MapContent,
} from "./realign.ts";
import { replaceFiles, type FileChange } from "./replace-files.ts";

export const HELP = `Usage: npm run align -- <command> [options]

Commands
  detect <old-image> <new-image> [--preview out.png]
      Finds where the old image sits inside the new one (the registration process-maps runs on a re-upload) and prints
      the placement (u0,su,v0,sv; pixels of the new image; degrees), the match score, the margin over the best other
      placement and whether that counts as sure (score >= ${SURE_SCORE}, margin >= ${SURE_MARGIN}). --preview writes the new image
      with the old one blended 50% on top at that placement, to check by eye. Exits 2 when the match is not sure.
  check <map-id> [--strict]
      Reads content/maps/<id>.json: lists the newest re-upload, the items it flagged (seam / drift) and, when the previous
      image is kept (public/maps/<id>/<hash>-ref.webp), compares the image under every region, pin and route with the
      previous image to find content that has drifted since. Exits 1 on drift (or on any recorded flag with --strict).
  apply <map-id> --placement u0,su,v0,sv [--dry-run]
      Moves the map's regions, pins, routes and slot cameras with a placement you give, as process-maps would, and records
      it (source "manual", no match score). u0 is the left edge of the old image in the new one (0..1, wraps), su its
      width as a fraction of the new image, v0 / sv the same for top and height. Widening 1.732:1 to 2:1 at the east edge
      is 0,0.866,0,1. Right after an undo it moves only what the undo moved back.
  undo <map-id> [--dry-run]
      Applies the inverse of the newest recorded placement (source "manual"). Exact for placements whose footprint does not
      cross the new image's east-west edge (refused otherwise). Items outside the old footprint (drawn on land added by
      the re-upload) can't go back: they are wrapped or clamped and flagged "seam". It moves content only: the image
      stays the new one, so items created after the placement were drawn where they belong: they stay, and are listed.
      Items saved after it are moved and listed to check by eye. Slot cameras carry no dates: they all move. To bring the
      old image back too, use apply with the inverse that undo --dry-run prints: that moves everything.

Run from the repository root. Writes only under content/ (apply, undo). --help prints this.`;

export interface Io {
  log: (s: string) => void;
  error: (s: string) => void;
}

const defaultIo: Io = { log: (s) => console.log(s), error: (s) => console.error(s) };

export interface ParsedCli {
  command: string | null;
  positionals: string[];
  options: { preview?: string; placement?: string; "dry-run": boolean; strict: boolean; help: boolean };
}

/** Splits argv into a command, its positional arguments and options; throws a readable error for an unknown option. */
export function parseCli(argv: string[]): ParsedCli {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      preview: { type: "string" },
      placement: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, ...rest] = positionals;
  return { command: command ?? null, positionals: rest, options: { ...values, "dry-run": values["dry-run"] ?? false, strict: values.strict ?? false, help: values.help ?? false } };
}

const actor = () => process.env.GITHUB_ACTOR || process.env.USER || process.env.USERNAME || "unknown";
const stamp = Date.now;

async function sizeOf(file: string): Promise<{ width: number; height: number }> {
  const m = await sharp(file, { limitInputPixels: false }).metadata();
  const swap = (m.orientation ?? 1) >= 5;
  return { width: (swap ? m.height : m.width) ?? 0, height: (swap ? m.width : m.height) ?? 0 };
}

/** The new image with the old one blended 50% at `p` (old taken mod 1 across the east-west edge), PNG, `width` px wide. */
export async function writePreview(oldFile: string, newFile: string, p: Placement, out: string, width = 1600): Promise<void> {
  const base = await sharp(newFile, { limitInputPixels: false }).rotate().resize({ width, withoutEnlargement: true }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  const W = base.info.width;
  const H = base.info.height;
  const fw = Math.max(1, Math.round(p.su * W));
  const fh = Math.max(1, Math.round(p.sv * H));
  const over = await sharp(oldFile, { limitInputPixels: false }).rotate().resize(fw, fh, { fit: "fill" }).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const x0 = Math.round(p.u0 * W);
  const y0 = Math.round(p.v0 * H);
  const px = Buffer.from(base.data);
  for (let y = 0; y < fh; y++) {
    const ty = y0 + y;
    if (ty < 0 || ty >= H) continue;
    for (let x = 0; x < fw; x++) {
      const tx = (((x0 + x) % W) + W) % W;
      const i = (ty * W + tx) * 3;
      const j = (y * fw + x) * 3;
      for (let c = 0; c < 3; c++) px[i + c] = (px[i + c] + over[j + c]) >> 1;
    }
  }
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toFile(out);
}

async function detect(args: ParsedCli, io: Io): Promise<number> {
  const [oldFile, newFile] = args.positionals;
  if (!oldFile || !newFile) {
    io.error("detect needs two images: npm run align -- detect <old-image> <new-image> [--preview out.png]");
    return 1;
  }
  for (const f of [oldFile, newFile]) if (!existsSync(f)) return (io.error(`${f}: no such file`), 1);
  const t0 = stamp();
  const [oldGray, newGray, size] = await Promise.all([loadGray(path.resolve(oldFile), OLD_GRAY_WIDTH), loadGray(path.resolve(newFile), NEW_GRAY_WIDTH), sizeOf(newFile)]);
  const t1 = stamp();
  const reg = registerMaps(oldGray, newGray);
  const t2 = stamp();
  const p = tidyPlacement(reg.placement);
  io.log(`placement (u0,su,v0,sv): ${placementText(p)}`);
  io.log(`on the new image (${size.width}x${size.height} px): ${describePlacement(p, size.width, size.height)}`);
  io.log(`score ${reg.score.toFixed(3)}  margin ${reg.margin.toFixed(3)}  sure ${reg.sure ? "yes" : "NO"} (needs score >= ${SURE_SCORE} and margin >= ${SURE_MARGIN})`);
  io.log(`time: ${t1 - t0} ms loading, ${t2 - t1} ms matching`);
  if (args.options.preview) {
    await writePreview(path.resolve(oldFile), path.resolve(newFile), p, args.options.preview);
    io.log(`preview: ${args.options.preview}`);
  }
  return reg.sure ? 0 : 2;
}

function readMeta(paths: ContentPaths, id: string, io: Io): MapMeta | null {
  const file = path.join(paths.mapsDir, `${id}.json`);
  if (!existsSync(file)) {
    io.error(`no map "${id}" (content/maps/${id}.json not found)`);
    return null;
  }
  return JSON.parse(readFileSync(file, "utf8")) as MapMeta;
}

const metaWrite = (paths: ContentPaths, meta: MapMeta): FileChange => ({ file: path.join(paths.mapsDir, `${meta.id}.json`), text: JSON.stringify(meta, null, 2) + "\n" });

/** Does the old image's footprint under `p` contain the position (longitude wraps)? */
export function inFootprint(p: Placement, [lon, lat]: [number, number] | number[]): boolean {
  const du = (((lon + 180) / 360 - p.u0) % 1 + 1) % 1;
  const v = (90 - lat) / 180;
  const eps = 1e-6;
  return du <= p.su + eps && v >= p.v0 - eps && v <= p.v0 + p.sv + eps;
}

const flagLine = (f: MapAlignment["flagged"][number]) => `    - ${f.item}: ${f.why === "seam" ? "crossed the ±180° edge (or outside the old image)" : "image under it differs"}`;

async function check(args: ParsedCli, paths: ContentPaths, io: Io): Promise<number> {
  const [id] = args.positionals;
  if (!id) return (io.error("check needs a map id: npm run align -- check <map-id>"), 1);
  const meta = readMeta(paths, id, io);
  if (!meta) return 1;
  const history = meta.alignments ?? [];
  if (!history.length) {
    io.log(`Map "${id}" has no recorded re-upload alignments: nothing to check.`);
    return 0;
  }
  const latest = history[0];
  io.log(`Newest alignment of "${id}": ${latest.date.slice(0, 10)} by ${latest.by}, ${latest.from} → ${latest.to}, ${latest.source}, placement ${placementText(latest.placement)}`);
  io.log(`  moved ${latest.moved.regions} region(s), ${latest.moved.pins} pin(s), ${latest.moved.routes} route(s), ${latest.moved.slots} slot view(s)`);
  if (latest.flagged.length) {
    io.log(`  recorded flags (${latest.flagged.length}):`);
    for (const f of latest.flagged) io.log(flagLine(f));
  } else io.log("  no recorded flags");
  let problems = args.options.strict ? latest.flagged.length : 0;

  const withRef = history.find((a) => a.reference);
  if (!withRef) {
    io.log("No previous image is kept for this map (it is replaced by every re-upload, and manual entries have none): drift not checked.");
    return problems ? 1 : 0;
  }
  const refFile = path.join(paths.publicDir, withRef.reference!);
  if (!existsSync(refFile)) {
    io.log(`The kept previous image public/${withRef.reference} is missing: drift not checked.`);
    return problems ? 1 : 0;
  }
  if (withRef !== latest) io.log(`  note: ${history.indexOf(withRef)} later manual entr${history.indexOf(withRef) === 1 ? "y" : "ies"} moved content since the re-upload that kept the previous image; items they moved show as drift.`);
  const cur = pickTexture(paths, meta, OLD_GRAY_WIDTH);
  if (!cur) return (io.error("the map's textures are missing"), 1);
  const p = withRef.placement;
  const [oldGray, newGray]: Gray[] = await Promise.all([loadGray(refFile, OLD_GRAY_WIDTH), loadGray(cur.file, NEW_GRAY_WIDTH)]);
  const ctx = prepareVerify(oldGray, newGray, p);
  const content = readContent(paths);
  const drift: string[] = [];
  let checked = 0;
  let inconclusive = 0;
  // The content is on the new image now: take each sample point back to the previous image (only those inside its footprint) and compare there.
  const probe = (item: string, pts: number[][]) => {
    const back = pts.filter((q) => inFootprint(p, q)).map((q) => unmapPosition(p, [q[0], q[1]]));
    const s = back.length ? verifyItem(oldGray, newGray, p, back, ctx) : null;
    if (s === null) return void inconclusive++;
    checked++;
    if (s < DRIFT_SCORE) drift.push(`${item} (match ${s.toFixed(2)})`);
  };
  for (const f of content.regions) if (f.properties.map === id) probe(`region:${f.id}`, samplePoints("region", f));
  for (const f of content.pins) if (f.properties.map === id) probe(`pin:${f.id}`, samplePoints("pin", f));
  for (const f of content.routes) if (f.properties.map === id) probe(`route:${f.id}`, samplePoints("route", f));
  io.log(`Drift check against the previous image: ${checked} item(s) compared, ${inconclusive} inconclusive (flat ocean, or drawn outside the old image), ${drift.length} drifted.`);
  for (const d of drift) io.log(`    - ${d}`);
  problems += drift.length;
  return problems ? 1 : 0;
}

/** The placement that takes `p` back, ready to be recorded, or an error text when it is out of the schema's ranges. */
const inverseOf = (p: Placement) => parsePlacement(placementText(tidyPlacement(invertPlacement({ ...p, u0: p.u0 - Math.floor(p.u0) }))));

/** Entries that `apply` and `undo` record: the image stayed the same. */
const byHand = (e: MapAlignment) => e.source === "manual" && e.from === e.to;

/** Is `history[i]` an undo of the entry before it? */
function isUndo(history: readonly MapAlignment[], i: number): boolean {
  const [e, undone] = [history[i], history[i + 1]];
  if (!e || !undone || !byHand(e)) return false;
  const inv = inverseOf(undone.placement);
  return typeof inv !== "string" && placementText(inv) === placementText(e.placement);
}

/**
 * The newest placement moved what was created up to this date; later items were drawn on the image as it is now.
 * An undo moves no more than the entry it undoes had moved, and neither does a placement given by hand after an undo.
 */
function movedUntil(history: readonly MapAlignment[]): string {
  let i = 0;
  while (isUndo(history, i) || (byHand(history[i]) && isUndo(history, i + 1))) i++;
  return history[i].date;
}

/** The content without the items of map `id` created after `date`. Lists those, and the ones that stay in but were saved after it. */
function withoutNewer(content: MapContent, id: string, date: string, io: Io): MapContent {
  const newer: string[] = [];
  const saved: string[] = [];
  const after = (when: string | undefined) => when !== undefined && Date.parse(when) > Date.parse(date);
  const older = <T extends { id: string; properties: { map?: string; created?: string; updated?: string } }>(kind: string, items: T[]): T[] =>
    items.filter((f) => {
      if (f.properties.map !== id) return true;
      const isNewer = after(f.properties.created);
      if (isNewer) newer.push(`${kind}:${f.id}`);
      else if (after(f.properties.updated)) saved.push(`${kind}:${f.id}`);
      return !isNewer;
    });
  const out = { ...content, regions: older("region", content.regions), pins: older("pin", content.pins), routes: older("route", content.routes) };
  const list = (title: string, items: string[]) => {
    if (items.length) io.log(`  ${items.length} item(s) ${title}:`);
    for (const item of items) io.log(`    - ${item}`);
  };
  list(`not moved: created after ${date.slice(0, 16)}Z, so drawn on the image as it is now`, newer);
  list(`moved but saved after ${date.slice(0, 16)}Z: check them by eye, a shape redrawn since then is off now`, saved);
  return out;
}

/** Moves the content of `meta` with `p`, records it and (unless dry) writes it. `extraFlags`: items to flag besides the seam flags. */
function movePlacement(paths: ContentPaths, meta: MapMeta, p: Placement, content: MapContent, extraFlags: MapAlignment["flagged"], dry: boolean, io: Io): number {
  const plan = planRealign(content, meta.id, p);
  // Re-capped: the extra flags can push the list past the schema's 200.
  plan.flagged = capFlags([...plan.flagged, ...extraFlags.filter((f) => !plan.flagged.some((g) => g.item === f.item))]);
  const entry = alignmentEntry({ from: meta.hash, to: meta.hash, date: new Date(), by: actor(), decision: { placement: p, source: "manual", score: 0 }, plan });
  const outcome: AlignOutcome = { mapId: meta.id, width: meta.width, height: meta.height, action: "moved", entry };
  for (const l of describeOutcome(outcome)) io.log(l);
  io.log(`  files to write: ${plan.writes.length}${plan.writes.length ? ` (${plan.writes.map((w) => path.relative(paths.root, w.file)).join(", ")})` : ""}`);
  if (dry) {
    io.log("Dry run: nothing written.");
    return 0;
  }
  replaceFiles([...plan.writes, metaWrite(paths, { ...meta, alignments: mergeAlignments(meta.alignments, entry, false) })]);
  io.log("Written. Run `npm run validate`, review the diff, then commit.");
  return 0;
}

async function apply(args: ParsedCli, paths: ContentPaths, io: Io): Promise<number> {
  const [id] = args.positionals;
  const text = args.options.placement;
  if (!id || !text) return (io.error("apply needs a map id and --placement: npm run align -- apply <map-id> --placement u0,su,v0,sv [--dry-run]"), 1);
  const p = parsePlacement(text);
  if (typeof p === "string") return (io.error(p), 1);
  const meta = readMeta(paths, id, io);
  if (!meta) return 1;
  let content = readContent(paths);
  const history = meta.alignments ?? [];
  if (isUndo(history, 0)) content = withoutNewer(content, id, movedUntil(history), io);
  if (!hasContent(content, id)) return (io.log(`Map "${id}" has no regions, pins, routes or slots: nothing to move.`), 0);
  return movePlacement(paths, meta, p, content, [], args.options["dry-run"], io);
}

async function undo(args: ParsedCli, paths: ContentPaths, io: Io): Promise<number> {
  const [id] = args.positionals;
  if (!id) return (io.error("undo needs a map id: npm run align -- undo <map-id> [--dry-run]"), 1);
  const meta = readMeta(paths, id, io);
  if (!meta) return 1;
  const last = meta.alignments?.[0];
  if (!last) return (io.error(`Map "${id}" has no recorded alignment to undo.`), 1);
  const p = last.placement;
  const u0 = p.u0 - Math.floor(p.u0);
  if (u0 + p.su > 1 + 1e-9) {
    io.error(`The newest placement (${placementText(p)}) crosses the new image's east-west edge, so its inverse can't be applied exactly; apply the placement you want by hand with --placement.`);
    return 1;
  }
  // Tidied (u0 back into [0, 1): -u0 / su can be below -1) and checked against the schema's ranges, so the record it writes validates.
  const inv = inverseOf(p);
  if (typeof inv === "string") return (io.error(`The inverse of the newest placement (${placementText(p)}) is out of range (${inv}); apply the placement you want by hand with --placement.`), 1);
  io.log(`Undoing the ${last.date.slice(0, 10)} ${last.source} placement ${placementText(p)} with its inverse ${placementText(inv)}.`);
  const content = withoutNewer(readContent(paths), id, movedUntil(meta.alignments!), io);
  if (!hasContent(content, id)) return (io.log(`Map "${id}" has no regions, pins, routes or slots to move back.`), 0);
  // Items drawn outside the footprint (on land the re-upload added) have no place on the old image.
  const outside: MapAlignment["flagged"] = [];
  const probe = (item: string, pts: number[][]) => {
    if (pts.some((q) => !inFootprint({ ...p, u0 }, q))) outside.push({ item, why: "seam" });
  };
  for (const f of content.regions) if (f.properties.map === id) probe(`region:${f.id}`, samplePoints("region", f));
  for (const f of content.pins) if (f.properties.map === id) probe(`pin:${f.id}`, samplePoints("pin", f));
  for (const f of content.routes) if (f.properties.map === id) probe(`route:${f.id}`, samplePoints("route", f));
  return movePlacement(paths, meta, inv, content, outside, args.options["dry-run"], io);
}

/** Runs the CLI; returns the exit code. */
export async function run(argv: string[], paths: ContentPaths = contentPaths(), io: Io = defaultIo): Promise<number> {
  let args: ParsedCli;
  try {
    args = parseCli(argv);
  } catch (e) {
    io.error(`${(e as Error).message}\n\n${HELP}`);
    return 1;
  }
  if (args.options.help || !args.command || args.command === "help") {
    io.log(HELP);
    return args.command || args.options.help ? 0 : 1;
  }
  switch (args.command) {
    case "detect":
      return detect(args, io);
    case "check":
      return check(args, paths, io);
    case "apply":
      return apply(args, paths, io);
    case "undo":
      return undo(args, paths, io);
    default:
      io.error(`Unknown command "${args.command}".\n\n${HELP}`);
      return 1;
  }
}
