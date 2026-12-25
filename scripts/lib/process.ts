/** Turns an uploaded equirectangular image into WebP textures + LQIP + metadata. */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import sharp, { type Sharp } from "sharp";
import { ALIGN_SUFFIX, TEXTURE_WIDTHS, type AlignRequest, type MapMeta, type TextureWidth } from "../../src/shared/types.ts";
import { readAlignRequest } from "./content.ts";
import {
  NEW_GRAY_WIDTH,
  OLD_GRAY_WIDTH,
  REFERENCE_WIDTH,
  alignmentEntry,
  decideUpload,
  hasContent,
  loadGray,
  mergeAlignments,
  pickTexture,
  planRealign,
  readContent,
  referencesOf,
  type AlignOutcome,
  type RealignPlan,
  type Verdict,
} from "./realign.ts";
import { COAST_WIDTH, buildCoast, coastFile, type Raster } from "./coast-build.ts";
import { TILE_LEVELS, tileGrid, tileRect, tileUrl, type TileLevel } from "../../src/shared/tiles.ts";
import { contentPaths, type ContentPaths } from "./paths.ts";
import { ID_PATTERN } from "../../src/shared/ids.ts";
import { discard, replaceFiles, type FileChange } from "./replace-files.ts";
import { SVG_MAX_BYTES, convertSvg, isSvg, rasterSize, rasterize, svgSize } from "./svg-map.ts";

export type ImageKind = "png" | "jpeg" | "webp" | "svg";

/** Identifies the image type from its first bytes, ignoring the file extension. */
export function sniff(buf: Uint8Array): ImageKind | null {
  const b = buf;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "webp";
  if (isSvg(b)) return "svg";
  return null;
}

/**
 * Any landscape image from square (1:1) up to 4:1 is accepted. The globe stretches it over the sphere,
 * so 2:1 looks undistorted; wider maps can use north/south pole padding to keep their proportions.
 */
export const MIN_ASPECT = 1;
export const MAX_ASPECT = 4;
export const MIN_WIDTH = 1024;
/** Largest source accepted: 65535 × 32768, about 2.1 gigapixels (enough for a 49152 px wide map). */
export const MAX_PIXELS = 65535 * 32768;
/** Tiles encoded at once. Measured: 4 is ~3x one-at-a-time, and more gains nothing (libvips threads too). */
const TILE_CONCURRENCY = Math.max(1, Math.min(4, availableParallelism()));

/**
 * Texture tiers encoded at once. Each is a separate resize of the source, which can hold the whole decoded image
 * (WebP sources, EXIF-rotated ones), so sources over 16384×8192 pixels get fewer.
 */
export const tierConcurrency = (pixels: number, cores = availableParallelism()): number =>
  Math.max(1, Math.min(pixels > 16384 * 8192 ? 2 : 4, cores));

/** Runs the jobs with at most `limit` in flight. After a failure no more are started, and it rejects once the rest are done. */
export async function pool(jobs: (() => Promise<unknown>)[], limit: number): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];
  await Promise.all(Array.from({ length: Math.min(limit, jobs.length) }, async () => {
    while (!failures.length && next < jobs.length) {
      try {
        await jobs[next++]();
      } catch (err: unknown) {
        failures.push(err);
      }
    }
  }));
  if (failures.length) throw failures[0];
}

export function checkAspect(width: number, height: number): { ok: boolean; aspect: number; message?: string } {
  const aspect = width / height;
  if (aspect >= MIN_ASPECT - 1e-9 && aspect <= MAX_ASPECT + 1e-9) return { ok: true, aspect };
  return {
    ok: false,
    aspect,
    message:
      `is ${width}×${height} (ratio ${aspect.toFixed(2)}:1). A globe map has to be at least as wide as it is tall ` +
      `and no more than 4 times as wide (2:1, e.g. 4096×2048, looks best).`,
  };
}

export function mapIdFromFilename(file: string): string {
  return path
    .basename(file, path.extname(file))
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const titleCase = (id: string) => id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export interface Inspection {
  file: string;
  id: string;
  kind: ImageKind | null;
  width: number;
  height: number;
  errors: string[];
}

/** Checks an incoming file without writing anything. */
export async function inspect(file: string): Promise<Inspection> {
  const name = path.basename(file);
  const id = mapIdFromFilename(file);
  const buf = readFileSync(file);
  const kind = sniff(buf);
  const out: Inspection = { file, id, kind, width: 0, height: 0, errors: [] };
  if (!id) out.errors.push(`${name}: the file name needs at least one letter or digit (it becomes the map id)`);
  if (!kind) {
    out.errors.push(`${name}: is not a PNG, JPEG, WebP or SVG image (checked by file contents, not extension)`);
    return out;
  }
  if (kind === "svg") {
    // A vector map: its proportions come from the artboard; process-maps renders the raster the rest of the pipeline uses.
    if (buf.length > SVG_MAX_BYTES) {
      out.errors.push(`${name}: the SVG is over ${SVG_MAX_BYTES / 1024 / 1024} MB`);
      return out;
    }
    const art = svgSize(buf.toString("utf8"));
    if (!art) {
      out.errors.push(`${name}: the SVG has no viewBox (or width and height), so its proportions are unknown`);
      return out;
    }
    const a = checkAspect(art.width, art.height);
    if (!a.ok) out.errors.push(`${name}: ${a.message}`);
    const r = rasterSize(art.width, art.height);
    out.width = r.width;
    out.height = r.height;
    return out;
  }
  let meta: Awaited<ReturnType<Sharp["metadata"]>>;
  try {
    meta = await sharp(buf, { limitInputPixels: MAX_PIXELS }).metadata();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    out.errors.push(`${name}: could not read image (${msg})`);
    return out;
  }
  // EXIF orientation 5–8 means the stored image is rotated 90°.
  const swap = (meta.orientation ?? 1) >= 5;
  out.width = (swap ? meta.height : meta.width) ?? 0;
  out.height = (swap ? meta.width : meta.height) ?? 0;
  const a = checkAspect(out.width, out.height);
  if (!a.ok) out.errors.push(`${name}: ${a.message}`);
  if (out.width < MIN_WIDTH) out.errors.push(`${name}: is only ${out.width}px wide; maps need to be at least ${MIN_WIDTH}px wide`);
  return out;
}

/**
 * The WebP encoder settings of a texture. With MAP_ENCODING=draft in the environment it is the quick kind for throwaway maps: the
 * same picture, size and quality setting in about a tenth of the time, but larger files. The unit tests (tests/temp.ts) and
 * the e2e suites (scripts/e2e/lib/fixture.mjs) set it; a map for the site never may (tests/process.test.ts checks the workflows).
 */
export const encoding = (quality: number, effort: number, env: Record<string, string | undefined> = process.env) =>
  env.MAP_ENCODING === "draft" ? { quality, effort: 0 } : { quality, effort, smartSubsample: true };

const LQIP_MAX_BYTES = 2048;

export async function makeLqip(img: Sharp, aspect = 2): Promise<string> {
  for (const [w, q] of [[48, 50], [40, 40], [32, 35], [24, 30]] as const) {
    const buf = await img.clone().resize(w, Math.max(1, Math.round(w / aspect)), { fit: "fill" }).blur(0.5).webp({ quality: q, effort: 6 }).toBuffer();
    if (buf.length <= LQIP_MAX_BYTES) return `data:image/webp;base64,${buf.toString("base64")}`;
  }
  throw new Error("could not make an LQIP under 2 KB");
}

export interface ProcessOptions {
  paths?: ContentPaths;
  uploadedBy: string;
  now?: Date;
  /** Delete the source from content/incoming afterwards (default true). */
  removeSource?: boolean;
  /** Map id to use instead of the one from the file name. */
  id?: string;
  /** Trace coast lines for the region editor (default true). */
  coast?: boolean;
  /** Called when the upload replaced a map that has content, with what was done to it. */
  onAlign?: (outcome: AlignOutcome) => void;
  /** SVG uploads: what couldn't be carried over into the vector map (embedded images, gradients, …), when anything. */
  onWarnings?: (warnings: string[]) => void;
}

/** The sidecar of an image: `globe-map.png` → `globe-map.png.align.json` (also the one of a split upload's joined file). */
export const sidecarOf = (file: string): string => `${file}${ALIGN_SUFFIX}`;

/**
 * Makes a map of an image, or replaces the image of the map it is named after. A failure at any step leaves the map, its
 * textures and its content as they were (RollbackFailed is the one exception, see replace-files.ts).
 */
export async function processImage(file: string, opts: ProcessOptions): Promise<MapMeta> {
  const work: { dir?: string } = {};
  try {
    return await processInto(work, file, opts);
  } finally {
    if (work.dir) discard(work.dir);
  }
}

/** processImage, with the new files made in `work.dir`: a folder of its own, set once the upload is accepted, removed by the caller. */
async function processInto(work: { dir?: string }, file: string, opts: ProcessOptions): Promise<MapMeta> {
  const paths = opts.paths ?? contentPaths();
  const info = await inspect(file);
  if (opts.id) {
    if (!ID_PATTERN.test(opts.id)) throw new Error(`"${opts.id}" isn't a valid map id: lowercase letters, digits and dashes only`);
    info.id = opts.id;
    info.errors = info.errors.filter((e) => !e.includes("the file name needs"));
  }
  if (info.errors.length) throw new Error(info.errors.join("\n"));
  const source = readFileSync(file);
  // The upload's own bytes name this version (an SVG and the raster made from it share one hash).
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  // A vector map (SVG): converted once; everything below works on the raster made from it, exactly as for an image upload.
  let vector: ReturnType<typeof convertSvg> | null = null;
  let buf: Buffer = source;
  if (info.kind === "svg") {
    vector = convertSvg(source.toString("utf8"));
    buf = await rasterize(vector.map, info.width);
    if (vector.warnings.length) opts.onWarnings?.(vector.warnings);
  }
  const metaFile = path.join(paths.mapsDir, `${info.id}.json`);
  const previous = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, "utf8")) as Partial<MapMeta>) : {};

  // A replacement of a map that has content: decide where its content goes BEFORE anything is written, so a refusal leaves
  // the map, its textures and its content exactly as they were.
  const sidecar = sidecarOf(file);
  let request: AlignRequest | null = null;
  if (existsSync(sidecar)) {
    const read = readAlignRequest(sidecar, path.basename(sidecar));
    if (read.errors.length) throw new Error(read.errors.join("\n"));
    request = read.request;
  }
  const replaces = previous.hash !== undefined && previous.hash !== hash && previous.sizes !== undefined;
  const loaded = replaces ? readContent(paths) : null;
  let verdict: Verdict = { action: "none", note: "the map has no regions, pins, routes or slots" };
  let plan: RealignPlan | null = null;
  let oldOutcome: Pick<AlignOutcome, "margin"> = {};
  if (loaded && hasContent(loaded, info.id)) {
    const oldTexture = pickTexture(paths, previous as Pick<MapMeta, "sizes">, OLD_GRAY_WIDTH);
    const oldGray = oldTexture ? await loadGray(oldTexture.file, OLD_GRAY_WIDTH) : null;
    let neuGray: Awaited<ReturnType<typeof loadGray>> | null = null;
    const neu = async () => (neuGray ??= await loadGray(buf, NEW_GRAY_WIDTH));
    verdict = await decideUpload({ mapId: info.id, name: path.basename(file), request, old: oldGray, neu });
    if (verdict.action === "move") {
      plan = planRealign(loaded, info.id, verdict.decision.placement, { old: oldGray, neu: oldGray ? await neu() : null });
      oldOutcome = { margin: verdict.decision.margin };
    } else oldOutcome = { margin: verdict.margin };
  }
  // .rotate() applies EXIF orientation; sharp drops EXIF/ICC/XMP metadata on output by default.
  const base = sharp(buf, { limitInputPixels: MAX_PIXELS }).rotate();
  // Outputs keep the source's proportions; the viewer maps them onto the sphere.
  const aspect = info.width / info.height;

  const outDir = path.join(paths.publicDir, "maps", info.id);
  mkdirSync(outDir, { recursive: true });
  // Everything new is made in here first. A re-upload of the same image makes files with the names the map uses now, so
  // writing them in place could leave the map with half an image.
  const dir = (work.dir = path.join(paths.publicDir, "maps", `.${info.id}.new`));
  discard(dir); // left by a run that was stopped
  mkdirSync(dir);
  /** Where the new version of a file of the map (a path under public/) is made. */
  const made = (rel: string) => path.join(dir, path.basename(rel));
  const sizes: MapMeta["sizes"] = {};
  const widths = TEXTURE_WIDTHS.filter((w) => w === 1024 || w <= info.width);
  for (const w of widths) sizes[`${w as TextureWidth}`] = `maps/${info.id}/${hash}-${w}.webp`;
  // Widest first, so the slowest encode doesn't start last.
  await pool(
    [...widths].reverse().map((w) => () =>
      base
        .clone()
        .resize(w, Math.round(w / aspect), { fit: "fill", kernel: "lanczos3" })
        .webp(encoding(w >= 8192 ? 76 : w === 4096 ? 80 : 82, 5))
        .toFile(made(sizes[`${w as TextureWidth}`]!)),
    ),
    tierConcurrency(info.width * info.height),
  );
  // Tile levels (16384, 32768) for sources at least that wide: resized once, then cut into 2048 px tiles.
  const tiles: NonNullable<MapMeta["tiles"]> = {};
  let coastRaster: Raster | null = null;
  for (const w of TILE_LEVELS.filter((w) => w <= info.width)) {
    const grid = tileGrid(w, aspect);
    const level: TileLevel = { ...grid, url: `maps/${info.id}/${hash}-${w}` };
    const { data, info: raw } = await base.clone().resize(grid.w, grid.h, { fit: "fill", kernel: "lanczos3" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    if (w === COAST_WIDTH) coastRaster = { data, width: raw.width, height: raw.height, channels: raw.channels };
    const jobs: (() => Promise<unknown>)[] = [];
    for (let r = 0; r < grid.rows; r++)
      for (let c = 0; c < grid.cols; c++) {
        const [u0, v0, u1, v1] = tileRect(grid, c, r);
        const left = Math.round(u0 * grid.w);
        const top = Math.round(v0 * grid.h);
        const file = tileUrl(level, c, r);
        jobs.push(() =>
          sharp(data, { raw: { width: raw.width, height: raw.height, channels: raw.channels }, limitInputPixels: MAX_PIXELS })
            .extract({ left, top, width: Math.round(u1 * grid.w) - left, height: Math.round(v1 * grid.h) - top })
            .webp(encoding(78, 4))
            .toFile(made(file)),
        );
      }
    // WebP encodes one image on one thread: encode several tiles at once (same bytes, ~3x faster on 4+ cores).
    await pool(jobs, TILE_CONCURRENCY);
    tiles[`${w}`] = level;
  }
  // Coast lines for snapping in the region editor, traced at up to 16384 px wide.
  let coast: string | undefined;
  if (opts.coast !== false) {
    if (!coastRaster) {
      const cw = Math.min(COAST_WIDTH, info.width);
      const { data, info: raw } = await base.clone().resize(cw, Math.round(cw / aspect), { fit: "fill", kernel: "lanczos3" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
      coastRaster = { data, width: raw.width, height: raw.height, channels: raw.channels };
    }
    coast = coastFile(info.id, hash);
    writeFileSync(made(coast), buildCoast(coastRaster).bytes);
  }
  // The previous image stays as a reference copy (and the content moves) when the upload moved content.
  let reference: string | undefined;
  if (plan && verdict.action === "move") {
    const src = pickTexture(paths, previous as Pick<MapMeta, "sizes">, REFERENCE_WIDTH);
    if (src) {
      reference = `maps/${info.id}/${previous.hash}-ref.webp`;
      copyFileSync(src.file, made(reference));
    }
  }
  // The vector map itself, next to the textures made from it.
  const vectorFile = vector ? `maps/${info.id}/${hash}-vector.json` : undefined;
  if (vector && vectorFile) writeFileSync(made(vectorFile), JSON.stringify(vector.map));
  const sameImage = previous.hash === hash;

  const meta: MapMeta = {
    $schema: "../../schema/map.schema.json",
    id: info.id,
    name: previous.name ?? titleCase(info.id),
    uploadedBy: opts.uploadedBy,
    date: (opts.now ?? new Date()).toISOString(),
    aspect: Math.round((info.width / info.height) * 1000) / 1000,
    width: info.width,
    height: info.height,
    hash,
    sizes,
    ...(Object.keys(tiles).length ? { tiles } : {}),
    ...(coast ? { coast } : {}),
    ...(vectorFile ? { vector: vectorFile } : {}),
    // From the 1024 texture just written: resizing the full source again for every attempt costs seconds on big maps.
    lqip: await makeLqip(sharp(readFileSync(made(sizes["1024"]!))), aspect),
  };
  // The record of past re-uploads carries over; the kept reference copy is only ever the newest one's.
  const entry = plan && verdict.action === "move" ? alignmentEntry({ from: previous.hash!, to: hash, date: opts.now ?? new Date(), by: opts.uploadedBy, decision: verdict.decision, plan, reference }) : null;
  const alignments = mergeAlignments(previous.alignments, entry, !sameImage);
  if (alignments.length) meta.alignments = alignments;
  mkdirSync(paths.mapsDir, { recursive: true });
  const files = readdirSync(dir);
  // Textures from earlier uploads of the same map id (and earlier reference copies) go.
  const keep = new Set([...files, ...(sameImage ? referencesOf(previous.alignments) : [])]);
  const changes: FileChange[] = [
    ...files.map((f) => ({ file: path.join(outDir, f), from: path.join(dir, f) })),
    ...(plan?.writes ?? []),
    { file: metaFile, text: JSON.stringify(meta, null, 2) + "\n" },
    ...readdirSync(outDir).filter((f) => !keep.has(f)).map((f) => ({ file: path.join(outDir, f), remove: true as const })),
    ...(opts.removeSource === false ? [] : [file, sidecar]).map((f) => ({ file: f, remove: true as const })),
  ];
  replaceFiles(changes);
  if (loaded && hasContent(loaded, info.id) && opts.onAlign) {
    const base = { mapId: info.id, width: info.width, height: info.height };
    opts.onAlign(
      entry && plan
        ? { ...base, action: "moved", entry, ...oldOutcome, checked: plan.verify?.checked, inconclusive: plan.verify?.inconclusive }
        : { ...base, action: "none", note: verdict.action === "none" ? verdict.note : undefined, ...oldOutcome },
    );
  }
  return meta;
}

/**
 * Big uploads arrive in parts (`<name>.part001`, … plus `<name>.parts.json` with the count, size and
 * SHA-256), because GitHub's API refuses single uploads of a few tens of MB. Joins each set back into
 * `<name>` and removes the parts. Returns joined file → manifest (for "who uploaded it"), and errors
 * for incomplete or corrupt sets (their files are listed in `rejected`).
 */
export function joinParts(paths: ContentPaths = contentPaths()): { joined: Map<string, string>; errors: string[]; rejected: string[] } {
  const joined = new Map<string, string>();
  const errors: string[] = [];
  /** Files of the sets that couldn't be joined (manifest and parts): the caller removes them so they don't block later uploads. */
  const rejected: string[] = [];
  if (!existsSync(paths.incomingDir)) return { joined, errors, rejected };
  const all = readdirSync(paths.incomingDir);
  for (const m of all.filter((f) => f.endsWith(".parts.json"))) {
    const name = m.slice(0, -".parts.json".length);
    const manifest = path.join(paths.incomingDir, m);
    const setFiles = [manifest, ...all.filter((f) => f.startsWith(`${name}.part`) && /\.part\d{3}$/.test(f)).map((f) => path.join(paths.incomingDir, f))];
    if (!name || name === "." || name === ".." || name.startsWith(".") || /^readme/i.test(name) || /[/\\]/.test(name)) {
      errors.push(`${m}: invalid upload name; upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(manifest, "utf8"));
    } catch {
      errors.push(`${m}: is not valid JSON; upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      errors.push(`${m}: is not a valid parts manifest; upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    const spec = parsed as { parts?: unknown; bytes?: number; sha256?: string };
    const n = typeof spec.parts === "number" ? spec.parts : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 999) {
      errors.push(`${name}: bad part count; upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    const files = Array.from({ length: n }, (_, i) => `${name}.part${String(i + 1).padStart(3, "0")}`);
    const missing = files.filter((f) => !all.includes(f));
    if (missing.length) {
      errors.push(`${name}: parts ${missing.join(", ")} are missing; upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    const buf = Buffer.concat(files.map((f) => readFileSync(path.join(paths.incomingDir, f))));
    const sha = createHash("sha256").update(buf).digest("hex");
    if (buf.length !== spec.bytes || sha !== spec.sha256) {
      errors.push(`${name}: the joined parts don't match what was uploaded (${buf.length} bytes); upload the map again`);
      rejected.push(...setFiles);
      continue;
    }
    const out = path.join(paths.incomingDir, name);
    writeFileSync(out, buf);
    for (const f of files) rmSync(path.join(paths.incomingDir, f));
    rmSync(manifest);
    joined.set(out, manifest);
  }
  // Parts without a manifest (the manifest comes in the same commit as its parts, so the set never fully arrived) can never be
  // joined, and Deploy waits while anything is in content/incoming/: reject them too.
  const sets = new Set(all.filter((f) => f.endsWith(".parts.json")).map((f) => f.slice(0, -".parts.json".length)));
  for (const f of all) {
    const m = /^(.*)\.part\d{3}$/.exec(f);
    if (!m || sets.has(m[1])) continue;
    errors.push(`${f}: part of an upload whose manifest (${m[1]}.parts.json) is missing; upload the map again`);
    rejected.push(path.join(paths.incomingDir, f));
  }
  return { joined, errors, rejected };
}

/** Image candidates in content/incoming (dotfiles, README and the `<image>.align.json` sidecars, which belong to an image, are ignored). */
export function listIncoming(paths: ContentPaths = contentPaths()): string[] {
  if (!existsSync(paths.incomingDir)) return [];
  return readdirSync(paths.incomingDir)
    .filter((f) => !f.startsWith(".") && !/^readme/i.test(f) && !/\.part\d{3}$|\.parts\.json$/.test(f) && !f.endsWith(ALIGN_SUFFIX))
    .sort()
    .map((f) => path.join(paths.incomingDir, f));
}

/** The sidecar that goes with an upload file: of the image itself, or of the split upload (`<name>.parts.json`, `<name>.part001`) it comes from. */
export const sidecarFor = (file: string): string => sidecarOf(file.replace(/\.parts\.json$|\.part\d{3}$/, ""));

/**
 * Sidecars (`<image>.align.json`) with no image, joined or in parts, next to them: they would never be used and would keep
 * Deploy waiting. Run after joinParts. Returns the files and one message each.
 */
export function orphanSidecars(paths: ContentPaths = contentPaths()): { files: string[]; errors: string[] } {
  const out = { files: [] as string[], errors: [] as string[] };
  if (!existsSync(paths.incomingDir)) return out;
  const all = readdirSync(paths.incomingDir);
  for (const f of all.filter((x) => x.endsWith(ALIGN_SUFFIX)).sort()) {
    const image = f.slice(0, -ALIGN_SUFFIX.length);
    if (image && (all.includes(image) || all.includes(`${image}.parts.json`))) continue;
    out.files.push(path.join(paths.incomingDir, f));
    out.errors.push(`${f}: there is no image "${image}" next to this alignment file; upload the image again together with it`);
  }
  return out;
}
