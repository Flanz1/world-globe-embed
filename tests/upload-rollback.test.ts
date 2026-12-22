// A failure at any step of an upload (scripts/lib/process.ts) or of `npm run align` leaves content, metadata and textures as
// they were (scripts/lib/replace-files.ts). The calls that change a file are made to fail, one per run.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../scripts/lib/align-cli.ts";
import { contentPaths, type ContentPaths } from "../scripts/lib/paths.ts";
import { processImage, sidecarOf } from "../scripts/lib/process.ts";
import { RollbackFailed, replaceFiles } from "../scripts/lib/replace-files.ts";
import { mapPosition } from "../src/shared/align.ts";
import { serialize } from "../src/shared/json.ts";
import type { MapMeta, Placement } from "../src/shared/types.ts";
import { tempDir } from "./temp.ts";

sharp.cache(false);

/** Called before every call that changes a file, with its name and path (but not for the tidying up, whose failures don't matter); a throw is that call failing. */
const disk = vi.hoisted(() => ({ before: null as ((op: string, file: string) => void) | null }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const trapped = Object.fromEntries(
    (["writeFileSync", "renameSync", "unlinkSync", "rmSync", "copyFileSync", "mkdirSync"] as const).map((op) => [
      op,
      (...args: unknown[]) => {
        const tidying = op === "rmSync" && (args[1] as { recursive?: boolean } | undefined)?.recursive;
        if (!tidying) disk.before?.(op, String(args[0]));
        return (real[op] as (...a: unknown[]) => unknown)(...args);
      },
    ]),
  );
  return { ...real, ...trapped };
});
afterEach(() => void (disk.before = null));

const PLACEMENT: Placement = { u0: 0, su: 0.8, v0: 0, sv: 1 };
const REGION = { type: "Feature", id: "kingdom", properties: { name: "Kingdom", slot: "atlas", map: "world" }, geometry: { type: "Polygon", coordinates: [[[-100, 10], [-80, 10], [-80, 30], [-100, 10]]] } };
const PIN = { type: "Feature", id: "tower", properties: { slot: "atlas", map: "world", name: "Tower", kind: "temple" }, geometry: { type: "Point", coordinates: [-90, 20] } };
const ROUTE = { type: "Feature", id: "road", properties: { slot: "atlas", map: "world", name: "Road", kind: "road" }, geometry: { type: "LineString", coordinates: [[-100, 12], [-80, 25]] } };

const image = (colour: string) => sharp({ create: { width: 1024, height: 512, channels: 3, background: colour } }).png().toBuffer();

/** Every file under content/ and public/, the upload included, with a hash of its bytes. */
function files(paths: ContentPaths): Record<string, string> {
  const out: Record<string, string> = {};
  for (const top of [paths.content, paths.publicDir])
    for (const e of readdirSync(top, { recursive: true, withFileTypes: true })) {
      const file = path.join(e.parentPath, e.name);
      if (e.isFile()) out[path.relative(paths.root, file)] = createHash("sha256").update(readFileSync(file)).digest("hex");
    }
  return out;
}

function project(): ContentPaths {
  const paths = contentPaths(tempDir("wge-x-"));
  for (const d of [paths.incomingDir, paths.mapsDir, paths.publicDir, paths.regionsDir, paths.pinsDir, paths.routesDir!]) mkdirSync(d, { recursive: true });
  return paths;
}

/** Puts `world.png` with its sidecar in content/incoming/. */
function drop(paths: ContentPaths, png: Buffer): string {
  const file = path.join(paths.incomingDir, "world.png");
  writeFileSync(file, png);
  writeFileSync(sidecarOf(file), JSON.stringify({ placement: PLACEMENT }));
  return file;
}
const work = (paths: ContentPaths) => processImage(path.join(paths.incomingDir, "world.png"), { paths, uploadedBy: "t", coast: false });

/** A project with the map `world`, re-uploaded once (so it keeps a copy of the image before), and things on it. */
async function withWorld(): Promise<{ paths: ContentPaths; png: Buffer }> {
  const paths = project();
  drop(paths, await image("#204060"));
  await work(paths);
  writeFileSync(path.join(paths.regionsDir, "kingdom.json"), serialize(REGION));
  writeFileSync(path.join(paths.pinsDir, "tower.json"), serialize(PIN));
  writeFileSync(path.join(paths.routesDir!, "road.json"), serialize(ROUTE));
  writeFileSync(paths.slotsFile, JSON.stringify({ slots: { atlas: { map: "world", lat: 20, lon: -30 } } }, null, 2) + "\n");
  const png = await image("#306040");
  drop(paths, png);
  await work(paths);
  return { paths, png };
}

/** The call the trap makes fail, as "op path". */
const step = (paths: ContentPaths, op: string, file: string) => `${op} ${path.relative(paths.root, file).replaceAll(path.sep, "/")}`;

/** Runs `go` with the first call that `fails` picks failing. That must leave `paths` as it was. Returns the call, or null when none failed. */
async function failOnce(paths: ContentPaths, go: () => Promise<unknown>, fails: (step: string, n: number) => boolean): Promise<string | null> {
  const before = files(paths);
  let n = 0;
  let failed: string | null = null;
  disk.before = (op, file) => {
    if (failed || !fails(step(paths, op, file), n++)) return;
    failed = step(paths, op, file);
    throw new Error(`disk trouble at ${failed}`);
  };
  const err = await go().then(() => null, (e: unknown) => e as Error);
  disk.before = null;
  if (!err) return null;
  expect(err.message).toBe(`disk trouble at ${failed}`);
  expect(files(paths), failed!).toEqual(before);
  return failed;
}

/** Fails the first call that changes a file, then in a new run the second, and so on until there are no more. Returns the ones that failed. */
async function failEachStep(paths: ContentPaths, prepare: () => void, go: () => Promise<unknown>): Promise<string[]> {
  const failed: string[] = [];
  for (;;) {
    prepare();
    const f = await failOnce(paths, go, (_, n) => n === failed.length);
    if (!f) return failed;
    failed.push(f);
  }
}

const meta = (paths: ContentPaths) => JSON.parse(readFileSync(path.join(paths.mapsDir, "world.json"), "utf8")) as MapMeta;
const textures = (paths: ContentPaths) => readdirSync(path.join(paths.publicDir, "maps", "world")).sort();

describe("an upload that fails", () => {
  it("leaves nothing of a new map, whichever step failed", async () => {
    const paths = project();
    const png = await image("#204060");
    const failed = await failEachStep(paths, () => drop(paths, png), () => work(paths));
    expect(failed).toContain("writeFileSync content/maps/world.json.new");
    expect(failed).toContain("renameSync content/maps/world.json.new");
    expect(failed).toContain("renameSync content/incoming/world.png.align.json"); // the last one
    expect(textures(paths)).toEqual([path.basename(meta(paths).sizes["1024"]!)]);
  }, 60_000);

  it("leaves the map, its textures and its content as they were on a re-upload", async () => {
    const { paths } = await withWorld();
    const old = meta(paths);
    const png = await image("#806020");
    const points = [
      "mkdirSync public/maps/.world.new",
      "writeFileSync content/pins/tower.json.new",
      "renameSync content/regions/kingdom.json.new",
      "renameSync content/pins/tower.json", // the region is moved, the pin isn't
      "renameSync content/slots.json.new",
      "renameSync content/maps/world.json", // all the content is moved, the metadata is the old one
      "renameSync content/maps/world.json.new",
      `renameSync public/${old.sizes["1024"]}`, // the old texture goes
      "renameSync content/incoming/world.png",
      "renameSync content/incoming/world.png.align.json",
    ];
    for (const point of points) {
      drop(paths, png);
      expect(await failOnce(paths, () => work(paths), (s) => s === point)).toBe(point);
    }
    drop(paths, png);
    await work(paths);
    const now = meta(paths);
    expect(now.hash).not.toBe(old.hash);
    expect(textures(paths)).toEqual([`${old.hash}-ref.webp`, path.basename(now.sizes["1024"]!)].sort());
    const tower = JSON.parse(readFileSync(path.join(paths.pinsDir, "tower.json"), "utf8")) as typeof PIN;
    expect(tower.geometry.coordinates).toEqual(mapPosition(PLACEMENT, mapPosition(PLACEMENT, [-90, 20])));
    // Nothing is left of the work.
    expect(Object.keys(files(paths)).filter((f) => /\.(new|old)$/.test(f))).toEqual([]);
    expect(readdirSync(path.join(paths.publicDir, "maps"))).toEqual(["world"]);
  }, 60_000);

  it("keeps the textures the map uses when the same image is uploaded again (the new files have their names)", async () => {
    const { paths, png } = await withWorld();
    const old = meta(paths);
    const texture = path.join(paths.publicDir, old.sizes["1024"]!);
    writeFileSync(texture, "the texture the map uses now");
    const failed = await failEachStep(paths, () => drop(paths, png), () => work(paths));
    expect(failed).toContain(`renameSync public/${old.sizes["1024"]}`);
    expect(failed).toContain("renameSync content/maps/world.json.new");
    expect(meta(paths).hash).toBe(old.hash);
    expect(readFileSync(texture).subarray(0, 4).toString()).toBe("RIFF");
    expect(textures(paths)).toEqual([path.basename(old.alignments![0].reference!), path.basename(texture)].sort());
  }, 60_000);

  it("leaves everything as it was when an image can't be made", async () => {
    const { paths, png } = await withWorld();
    writeFileSync(path.join(paths.publicDir, meta(paths).sizes["1024"]!), "the texture the map uses now");
    drop(paths, png);
    const before = files(paths);
    // The folder the images are made in goes missing under sharp, which writes past node:fs.
    disk.before = (op, file) => {
      if (op === "mkdirSync" && file.endsWith(".world.new")) queueMicrotask(() => rmSync(file, { recursive: true }));
    };
    await expect(work(paths)).rejects.toThrow();
    disk.before = null;
    expect(files(paths)).toEqual(before);
  }, 60_000);
});

describe("npm run align that fails", () => {
  it("has moved nothing and recorded nothing", async () => {
    const { paths } = await withWorld();
    const quiet = { log: () => {}, error: () => {} };
    const failed = await failEachStep(paths, () => {}, () => run(["apply", "world", "--placement", "0.1,0.8,0,1"], paths, quiet));
    expect(failed).toContain("renameSync content/regions/kingdom.json.new");
    expect(failed).toContain("renameSync content/maps/world.json.new");
    expect(meta(paths).alignments![0].source).toBe("manual");
  }, 60_000);
});

describe("replaceFiles", () => {
  it("says which files it could not put back, and keeps their old contents", () => {
    const dir = tempDir("wge-y-");
    const [a, b] = [path.join(dir, "a.json"), path.join(dir, "b.json")];
    writeFileSync(a, "old a");
    writeFileSync(b, "old b");
    disk.before = (op, file) => {
      if (op === "renameSync" && (file === `${b}.new` || file === `${a}.old`)) throw new Error(`no ${path.basename(file)}`);
    };
    let err: unknown;
    try {
      replaceFiles([{ file: a, text: "new a" }, { file: b, text: "new b" }]);
    } catch (e) {
      err = e;
    }
    disk.before = null;
    expect(err).toBeInstanceOf(RollbackFailed);
    expect((err as Error).message).toMatch(/no b\.json\.new.*could not be put back.*no a\.json\.old/);
    expect(readFileSync(`${a}.old`, "utf8")).toBe("old a");
    expect(readFileSync(b, "utf8")).toBe("old b");
  });
});

describe("process-maps (the script)", () => {
  it("fails when an upload could not be undone, so that the workflow commits nothing", async () => {
    const { paths } = await withWorld();
    const { root } = paths;
    // A copy of the repository's scripts next to the project, so the script runs on that project (it works on its own root).
    for (const d of ["scripts", "src", "schema"]) cpSync(path.resolve(d), path.join(root, d), { recursive: true });
    cpSync(path.resolve("package.json"), path.join(root, "package.json"));
    symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"));
    // No rename onto the metadata works: neither the new one's nor the old one's way back.
    writeFileSync(
      path.join(root, "trap.mjs"),
      `import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const real = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (/maps.world\\.json$/.test(to)) throw new Error("disk trouble");
        real(from, to);
      };
      syncBuiltinESMExports();`,
    );
    drop(paths, await image("#806020"));
    const r = spawnSync(process.execPath, ["--import", "./trap.mjs", "--import", "tsx", "scripts/process-maps.ts"], { cwd: root, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "", GITHUB_STEP_SUMMARY: "" } });
    expect(r.stderr).toMatch(/RollbackFailed: disk trouble; and these files could not be put back/);
    expect(r.status).toBe(1);
    expect(readdirSync(paths.incomingDir)).toContain("world.png");
  }, 60_000);
});
