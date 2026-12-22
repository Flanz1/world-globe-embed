// Re-uploading a map that has content (scripts/lib/process.ts + scripts/lib/realign.ts + scripts/process-maps.ts): the content
// moves with the new image, or the upload is refused and nothing changes. Synthetic worlds, temp folders.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { loadContent } from "../scripts/lib/content.ts";
import { contentPaths, type ContentPaths } from "../scripts/lib/paths.ts";
import { listIncoming, orphanSidecars, processImage, sidecarFor, sidecarOf } from "../scripts/lib/process.ts";
import { AlignRejected, alignmentEntry, describeOutcome, mergeAlignments, parsePlacement, planRealign, readContent, tidyPlacement, type AlignOutcome } from "../scripts/lib/realign.ts";
import { IDENTITY, mapPosition, type Gray } from "../src/shared/align.ts";
import { serialize } from "../src/shared/json.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RegionFeature } from "../src/shared/region.ts";
import type { RouteFeature } from "../src/shared/routes.ts";
import { ALIGNMENT_HISTORY, type AlignRequest, type MapMeta, type Placement, type SlotsFile } from "../src/shared/types.ts";
import { render } from "./align-world.ts";
import { tempDir } from "./temp.ts";

sharp.cache(false);

// Nothing here is about the coast lines (tests/coast.test.ts), which take longest to make: every upload leaves them out, but
// for the ones the process-maps script makes itself.

/** The old image shows the western 80% of the world; the new one is the whole world, same pixel density. */
const OLD_WINDOW: Placement = { u0: 0, su: 0.8, v0: 0, sv: 1 };
const oldImage = (seed = 1) => render(1600, 1000, OLD_WINDOW, seed);
const newImage = (seed = 1) => render(2000, 1000, IDENTITY, seed);

const png = (g: Gray): Promise<Buffer> =>
  sharp(Buffer.from(g.data.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255))), { raw: { width: g.width, height: g.height, channels: 1 } }).png().toBuffer();

const REGION: RegionFeature = {
  type: "Feature",
  id: "kingdom",
  properties: { name: "Kingdom", slot: "atlas", map: "world", color: "#831307" },
  geometry: { type: "Polygon", coordinates: [[[-100, 10], [-80, 10], [-80, 30], [-100, 30], [-100, 10]]] },
} as RegionFeature;
const PIN: PinFeature = {
  type: "Feature",
  id: "tower",
  properties: { slot: "atlas", map: "world", name: "Tower", kind: "temple", region: "kingdom" },
  geometry: { type: "Point", coordinates: [-90, 20] },
} as PinFeature;
const ROUTE: RouteFeature = {
  type: "Feature",
  id: "road",
  properties: { slot: "atlas", map: "world", name: "Road", kind: "road", region: "kingdom" },
  geometry: { type: "LineString", coordinates: [[-100, 12], [-90, 18], [-80, 25]] },
} as RouteFeature;
/** An item of another map: it must never be touched (nor its file rewritten). */
const OTHER_PIN: PinFeature = { ...PIN, id: "elsewhere", properties: { ...PIN.properties, map: "other" } } as PinFeature;
const SLOTS: SlotsFile = { slots: { atlas: { map: "world", lat: 20, lon: -30 }, elsewhere: { map: "other", lat: 5, lon: 5 } } };

function project(): ContentPaths {
  const paths = contentPaths(tempDir("wge-r-"));
  for (const d of [paths.incomingDir, paths.mapsDir, paths.publicDir, paths.regionsDir, paths.pinsDir, paths.routesDir!]) mkdirSync(d, { recursive: true });
  return paths;
}

/** A project whose map `world` was uploaded (the old image) with `kingdom`, `tower`, `road` and the slots on it. */
async function withWorld(content = true): Promise<{ paths: ContentPaths; meta: MapMeta }> {
  const paths = project();
  const file = path.join(paths.incomingDir, "world.png");
  writeFileSync(file, await png(oldImage()));
  const meta = await processImage(file, { paths, uploadedBy: "first", now: new Date("2026-01-01T00:00:00Z"), coast: false });
  if (content) {
    // A second map, so there is content that is not on `world`.
    const other = path.join(paths.incomingDir, "other.png");
    writeFileSync(other, await png(render(1100, 700, IDENTITY, 3)));
    await processImage(other, { paths, uploadedBy: "first", coast: false });
    writeFileSync(path.join(paths.regionsDir, "kingdom.json"), serialize(REGION));
    writeFileSync(path.join(paths.pinsDir, "tower.json"), serialize(PIN));
    writeFileSync(path.join(paths.pinsDir, "elsewhere.json"), serialize(OTHER_PIN));
    writeFileSync(path.join(paths.routesDir!, "road.json"), serialize(ROUTE));
    writeFileSync(paths.slotsFile, JSON.stringify(SLOTS, null, 2) + "\n");
  }
  return { paths, meta };
}

const upload = async (paths: ContentPaths, image: Buffer, sidecar?: AlignRequest, opts: { name?: string } = {}) => {
  const file = path.join(paths.incomingDir, opts.name ?? "world.png");
  writeFileSync(file, image);
  if (sidecar) writeFileSync(sidecarOf(file), JSON.stringify(sidecar));
  const outcomes: AlignOutcome[] = [];
  const meta = await processImage(file, { paths, uploadedBy: "second", now: new Date("2026-02-01T00:00:00Z"), coast: false, onAlign: (o) => outcomes.push(o) });
  return { meta, outcomes, file };
};

const read = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;
const pinOf = (paths: ContentPaths) => read<PinFeature>(path.join(paths.pinsDir, "tower.json")).geometry.coordinates;
/** Where the tower must end up: the old image sits at 0..0.8 of the new one. */
const EXPECTED_TOWER = mapPosition(OLD_WINDOW, [-90, 20]);
const snapshot = (paths: ContentPaths): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const d of [paths.regionsDir, paths.pinsDir, paths.routesDir!, paths.mapsDir, path.join(paths.publicDir, "maps", "world")])
    for (const f of readdirSync(d)) out[`${path.basename(d)}/${f}`] = readFileSync(path.join(d, f)).toString("base64");
  out["slots.json"] = readFileSync(paths.slotsFile, "utf8");
  return out;
};

describe("re-uploading a map with content", () => {
  it("applies a confirmed sidecar as given, scores it, moves only this map's items and keeps the previous image", async () => {
    const { paths, meta: before } = await withWorld();
    const otherBefore = readFileSync(path.join(paths.pinsDir, "elsewhere.json"), "utf8");
    const { meta, outcomes, file } = await upload(paths, await png(newImage()), { placement: OLD_WINDOW });

    expect(pinOf(paths)).toEqual(EXPECTED_TOWER);
    expect(readFileSync(path.join(paths.pinsDir, "elsewhere.json"), "utf8")).toBe(otherBefore);
    const slots = read<SlotsFile>(paths.slotsFile).slots;
    expect(slots.elsewhere).toEqual(SLOTS.slots.elsewhere);
    expect(slots.atlas.lon).not.toBe(-30);
    const road = read<RouteFeature>(path.join(paths.routesDir!, "road.json"));
    expect(road.geometry.coordinates[0]).toEqual(mapPosition(OLD_WINDOW, [-100, 12]));
    expect(road.properties).toEqual(ROUTE.properties); // no updated/updatedBy stamp: a re-upload is not a person's edit

    const entry = meta.alignments![0];
    expect(entry).toMatchObject({ from: before.hash, to: meta.hash, by: "second", date: "2026-02-01T00:00:00.000Z", source: "confirmed", placement: OLD_WINDOW, moved: { regions: 1, pins: 1, routes: 1, slots: 1 } });
    expect(entry.score).toBeGreaterThan(0.9);
    expect(entry.reference).toBe(`maps/world/${before.hash}-ref.webp`);
    // A 1600 px source has no 2048 texture: the reference is the largest there is (1024), which is also what the old picture was matched at.
    expect((await sharp(path.join(paths.publicDir, entry.reference!)).metadata()).width).toBe(1024);
    expect(read<MapMeta>(path.join(paths.mapsDir, "world.json"))).toEqual(meta);
    // Old textures are gone, the new ones and the reference are there.
    const files = readdirSync(path.join(paths.publicDir, "maps", "world"));
    expect(files.some((f) => f.startsWith(before.hash) && !f.endsWith("-ref.webp"))).toBe(false);
    expect(files).toContain(`${before.hash}-ref.webp`);
    expect(existsSync(file) || existsSync(sidecarOf(file))).toBe(false);
    expect(outcomes[0].action).toBe("moved");
    expect(describeOutcome(outcomes[0]).join("\n")).toMatch(/placement of the old image: x 0 to 1600 of 2000 px.*lon -180° to 108°/);
    // The result is valid content.
    expect(loadContent(paths).errors).toEqual([]);
  }, 90_000);

  it("writes the moved files exactly as the admin page does", async () => {
    const { paths } = await withWorld();
    await upload(paths, await png(newImage()), { placement: OLD_WINDOW });
    for (const [dir, f] of [[paths.regionsDir, "kingdom.json"], [paths.pinsDir, "tower.json"], [paths.routesDir!, "road.json"]] as const) {
      const text = readFileSync(path.join(dir, f), "utf8");
      expect(text).toBe(serialize(JSON.parse(text))); // compact positions, trailing newline
      expect(text).toMatch(/\[-?\d+(\.\d+)?, -?\d+(\.\d+)?\]/);
    }
    const slotsText = readFileSync(paths.slotsFile, "utf8");
    expect(slotsText).toBe(JSON.stringify(JSON.parse(slotsText), null, 2) + "\n");
  }, 90_000);

  it("finds a sure placement alone (source auto)", async () => {
    const { paths } = await withWorld();
    const { meta, outcomes } = await upload(paths, await png(newImage()));
    const entry = meta.alignments![0];
    expect(entry.source).toBe("auto");
    expect(entry.placement.su).toBeCloseTo(0.8, 2);
    expect(entry.placement.u0).toBeCloseTo(0, 2);
    expect(entry.score).toBeGreaterThanOrEqual(0.5);
    expect(outcomes[0].margin).toBeGreaterThanOrEqual(0.2);
    const [lon, lat] = pinOf(paths);
    expect(Math.abs(lon - EXPECTED_TOWER[0])).toBeLessThan(0.5);
    expect(Math.abs(lat - EXPECTED_TOWER[1])).toBeLessThan(0.5);
  }, 90_000);

  it("refuses an image it can't match: nothing changes, the message says what to do", async () => {
    const { paths } = await withWorld();
    const before = snapshot(paths);
    const file = path.join(paths.incomingDir, "world.png");
    writeFileSync(file, await png(newImage(7)));
    const err = await processImage(file, { paths, uploadedBy: "second", coast: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AlignRejected);
    expect((err as Error).message).toMatch(/score [\d.]+, margin [\d.]+.*Nothing changed.*npm run align/s);
    expect(snapshot(paths)).toEqual(before);
    expect(readdirSync(path.join(paths.publicDir, "maps", "world")).filter((f) => f.endsWith("-ref.webp"))).toEqual([]);
  }, 90_000);

  it("leaves everything in place for a keep sidecar, still replacing the image, with no alignment entry", async () => {
    const { paths, meta: before } = await withWorld();
    const textsBefore = snapshot(paths);
    const { meta, outcomes, file } = await upload(paths, await png(newImage(7)), { keep: true });
    expect(meta.hash).not.toBe(before.hash);
    expect(meta.alignments).toBeUndefined();
    for (const [k, v] of Object.entries(textsBefore)) if (/^(regions|pins|routes)\//.test(k) || k === "slots.json") expect(snapshot(paths)[k]).toBe(v);
    expect(outcomes[0]).toMatchObject({ action: "none" });
    expect(existsSync(sidecarOf(file))).toBe(false);
    expect(readdirSync(path.join(paths.publicDir, "maps", "world")).filter((f) => f.endsWith("-ref.webp"))).toEqual([]);
  }, 90_000);

  it("moves nothing when the new image has the old one's frame", async () => {
    const { paths } = await withWorld();
    const { meta } = await upload(paths, await png(oldImage()), { placement: IDENTITY });
    expect(meta.alignments).toBeUndefined();
    expect(pinOf(paths)).toEqual(PIN.geometry.coordinates);
  }, 90_000);

  it("rejects a sidecar that doesn't match the schema, before writing anything", async () => {
    const { paths } = await withWorld();
    const before = snapshot(paths);
    const file = path.join(paths.incomingDir, "world.png");
    writeFileSync(file, await png(newImage()));
    writeFileSync(sidecarOf(file), JSON.stringify({ placement: { u0: 0, su: 0, v0: 0, sv: 1 } }));
    await expect(processImage(file, { paths, uploadedBy: "x" })).rejects.toThrow(/world\.png\.align\.json/);
    expect(snapshot(paths)).toEqual(before);
  }, 90_000);

  it("just replaces a map that has no content (and drops a sidecar given anyway)", async () => {
    const { paths } = await withWorld(false);
    const { meta, outcomes, file } = await upload(paths, await png(newImage(7)), { placement: OLD_WINDOW });
    expect(meta.alignments).toBeUndefined();
    expect(outcomes).toEqual([]);
    expect(existsSync(sidecarOf(file))).toBe(false);
    expect(readdirSync(path.join(paths.publicDir, "maps", "world")).filter((f) => f.endsWith("-ref.webp"))).toEqual([]);
  }, 90_000);

  it("keeps at most ALIGNMENT_HISTORY entries, only the newest with a reference, and one reference file", async () => {
    const { paths } = await withWorld();
    let last: MapMeta | null = null;
    // Each upload is a window of the same world, so the confirmed placement is always plausible; the content just keeps moving.
    for (let i = 0; i < ALIGNMENT_HISTORY + 2; i++) {
      last = (await upload(paths, await png(render(1100 + i * 8, 700, IDENTITY, 1)), { placement: { u0: 0.05, su: 0.9, v0: 0, sv: 1 } })).meta;
    }
    const list = last!.alignments!;
    expect(list).toHaveLength(ALIGNMENT_HISTORY);
    expect(list.filter((a) => a.reference).map((a) => a.reference)).toEqual([list[0].reference]);
    expect(readdirSync(path.join(paths.publicDir, "maps", "world")).filter((f) => f.endsWith("-ref.webp"))).toEqual([path.basename(list[0].reference!)]);
    expect(list[0].from).not.toBe(list[1].from);
    expect(loadContent(paths).errors).toEqual([]);
  }, 180_000);

  it("carries the alignments over a later upload that moves nothing, dropping their reference copy", async () => {
    const { paths } = await withWorld();
    const first = (await upload(paths, await png(newImage()), { placement: OLD_WINDOW })).meta;
    const second = (await upload(paths, await png(newImage(7)), { keep: true })).meta;
    expect(second.alignments).toEqual([{ ...first.alignments![0], reference: undefined }].map((a) => JSON.parse(JSON.stringify(a))));
    expect(readdirSync(path.join(paths.publicDir, "maps", "world")).filter((f) => f.endsWith("-ref.webp"))).toEqual([]);
    expect(loadContent(paths).errors).toEqual([]);
  }, 90_000);
});

describe("realign helpers", () => {
  it("plans only the files that change", () => {
    const paths = project();
    writeFileSync(path.join(paths.pinsDir, "tower.json"), serialize(PIN));
    writeFileSync(path.join(paths.pinsDir, "elsewhere.json"), serialize(OTHER_PIN));
    writeFileSync(paths.slotsFile, JSON.stringify({ slots: { elsewhere: { map: "other", lat: 5 } } }, null, 2) + "\n");
    const plan = planRealign(readContent(paths), "world", OLD_WINDOW);
    expect(plan.writes.map((w) => path.basename(w.file))).toEqual(["tower.json"]);
    expect(plan.result.moved).toEqual({ regions: 0, pins: 1, routes: 0, slots: 0 });
    expect(planRealign(readContent(paths), "world", IDENTITY).writes).toEqual([]);
  });

  it("tidies and parses placements", () => {
    expect(tidyPlacement({ u0: -0.25, su: 0.8666666666, v0: 0, sv: 1 })).toEqual({ u0: 0.75, su: 0.866667, v0: 0, sv: 1 });
    expect(parsePlacement("0, 0.866, 0, 1")).toEqual({ u0: 0, su: 0.866, v0: 0, sv: 1 });
    expect(parsePlacement("1,2,3")).toMatch(/four numbers/);
    expect(parsePlacement("0,0,0,1")).toMatch(/above 0/);
    expect(parsePlacement("5,1,0,1")).toMatch(/u0 must be/);
  });

  it("keeps the newest ALIGNMENT_HISTORY entries and drops references of older ones", () => {
    const plan = planRealign({ regions: [], pins: [], routes: [], slotsFile: null, slotsPath: "", files: { regions: new Map(), pins: new Map(), routes: new Map() } }, "m", OLD_WINDOW);
    const mk = (n: number, reference?: string) => alignmentEntry({ from: "a".repeat(12), to: "b".repeat(12), date: new Date(n), by: "t", decision: { placement: OLD_WINDOW, source: "auto", score: 0.9 }, plan, reference });
    const older = Array.from({ length: ALIGNMENT_HISTORY }, (_, i) => mk(i, i === 0 ? "maps/m/aaaaaaaaaaaa-ref.webp" : undefined));
    const merged = mergeAlignments(older, mk(99, "maps/m/bbbbbbbbbbbb-ref.webp"));
    expect(merged).toHaveLength(ALIGNMENT_HISTORY);
    expect(merged.map((a) => a.reference)).toEqual(["maps/m/bbbbbbbbbbbb-ref.webp", ...Array(ALIGNMENT_HISTORY - 1).fill(undefined)]);
    expect(mergeAlignments(older, null, false)[0].reference).toBe("maps/m/aaaaaaaaaaaa-ref.webp");
  });
});

describe("sidecars in content/incoming", () => {
  it("listIncoming skips them, sidecarFor names the one of an image or of a split upload", () => {
    const paths = project();
    for (const f of ["a.png", "a.png.align.json", "b.png.parts.json", "b.png.part001", "README.md"]) writeFileSync(path.join(paths.incomingDir, f), "x");
    expect(listIncoming(paths).map((f) => path.basename(f))).toEqual(["a.png"]);
    const i = (f: string) => path.join(paths.incomingDir, f);
    expect(sidecarFor(i("a.png"))).toBe(i("a.png.align.json"));
    expect(sidecarFor(i("b.png.parts.json"))).toBe(i("b.png.align.json"));
    expect(sidecarFor(i("b.png.part001"))).toBe(i("b.png.align.json"));
  });

  it("finds sidecars without an image, whole or in parts", () => {
    const paths = project();
    for (const f of ["a.png", "a.png.align.json", "gone.png.align.json", "split.png.parts.json", "split.png.align.json"]) writeFileSync(path.join(paths.incomingDir, f), "x");
    const o = orphanSidecars(paths);
    expect(o.files.map((f) => path.basename(f))).toEqual(["gone.png.align.json"]);
    expect(o.errors[0]).toMatch(/no image "gone\.png"/);
  });
});

describe("process-maps (the script) removes sidecars on every path", () => {
  it("success, rejected image, unsure re-upload, orphan sidecar", async () => {
    const { paths: src } = await withWorld();
    // A copy of the repository's scripts next to the project, so the script runs on that project (it works on its own root).
    const root = src.root;
    for (const d of ["scripts", "src", "schema"]) cpSync(path.resolve(d), path.join(root, d), { recursive: true });
    cpSync(path.resolve("package.json"), path.join(root, "package.json"));
    symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"));
    const inc = (f: string) => path.join(src.incomingDir, f);
    const run = () => execFileSync(process.execPath, [path.resolve("node_modules/tsx/dist/cli.mjs"), "scripts/process-maps.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_STEP_SUMMARY: path.join(root, "summary.md") } });

    // 1. a good confirmed re-upload.
    writeFileSync(inc("world.png"), await png(newImage()));
    writeFileSync(inc("world.png.align.json"), JSON.stringify({ placement: OLD_WINDOW }));
    // 2. an image that is no image, with a sidecar; 3. an orphan sidecar.
    writeFileSync(inc("junk.png"), "not an image");
    writeFileSync(inc("junk.png.align.json"), JSON.stringify({ keep: true }));
    writeFileSync(inc("orphan.png.align.json"), JSON.stringify({ keep: true }));
    const out = run();
    expect(out).toMatch(/content moved onto the new image \(confirmed\)/);
    expect(readdirSync(src.incomingDir).filter((f) => f !== "README.md")).toEqual([]);
    expect(pinOf(src)).toEqual(EXPECTED_TOWER);
    const summary = readFileSync(path.join(root, "summary.md"), "utf8");
    expect(summary).toMatch(/Re-uploaded maps: content moved/);
    expect(summary).toMatch(/orphan\.png: |orphan\.png\.align\.json: there is no image "orphan\.png"/);

    // 4. an unsure re-upload: removed with its sidecar, the content stays.
    const after = snapshot(src);
    writeFileSync(inc("world.png"), await png(newImage(7)));
    writeFileSync(inc("world.png.align.json"), "{ not json");
    run();
    expect(readdirSync(src.incomingDir).filter((f) => f !== "README.md")).toEqual([]);
    expect(snapshot(src)).toEqual(after);
    writeFileSync(inc("world.png"), await png(newImage(7)));
    run();
    expect(readdirSync(src.incomingDir).filter((f) => f !== "README.md")).toEqual([]);
    expect(snapshot(src)).toEqual(after);
    expect(readFileSync(path.join(root, "summary.md"), "utf8")).toMatch(/not sure the new image matches map/);
  }, 240_000);
});
