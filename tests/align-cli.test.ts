// `npm run align` (scripts/lib/align-cli.ts): argument parsing, and apply / undo / check on a temp project.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { HELP, inFootprint, parseCli, run, writePreview } from "../scripts/lib/align-cli.ts";
import { contentPaths, type ContentPaths } from "../scripts/lib/paths.ts";
import { processImage, sidecarOf } from "../scripts/lib/process.ts";
import { IDENTITY, mapPosition, type Gray } from "../src/shared/align.ts";
import { serialize } from "../src/shared/json.ts";
import type { PinFeature } from "../src/shared/pins.ts";
import type { MapMeta, Placement } from "../src/shared/types.ts";
import { render } from "./align-world.ts";
import { tempDir } from "./temp.ts";

sharp.cache(false);

const WINDOW: Placement = { u0: 0, su: 0.8, v0: 0, sv: 1 };
const png = (g: Gray): Promise<Buffer> =>
  sharp(Buffer.from(g.data.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255))), { raw: { width: g.width, height: g.height, channels: 1 } }).png().toBuffer();
const pin = (coordinates: [number, number]): PinFeature =>
  ({ type: "Feature", id: "tower", properties: { slot: "atlas", map: "world", name: "Tower", kind: "temple", region: "kingdom" }, geometry: { type: "Point", coordinates } }) as PinFeature;

async function project(): Promise<{ paths: ContentPaths; out: string[]; err: string[]; io: { log: (s: string) => void; error: (s: string) => void } }> {
  const paths = contentPaths(tempDir("wge-a-"));
  for (const d of [paths.incomingDir, paths.mapsDir, paths.publicDir, paths.pinsDir]) mkdirSync(d, { recursive: true });
  const file = path.join(paths.incomingDir, "world.png");
  writeFileSync(file, await png(render(1120, 700, WINDOW, 1)));
  await processImage(file, { paths, uploadedBy: "t", coast: false });
  writeFileSync(path.join(paths.pinsDir, "tower.json"), serialize(pin([-90, 20])));
  writeFileSync(paths.slotsFile, JSON.stringify({ slots: { atlas: { map: "world" } } }, null, 2) + "\n");
  const out: string[] = [];
  const err: string[] = [];
  return { paths, out, err, io: { log: (s) => out.push(s), error: (s) => err.push(s) } };
}
const pinAt = (paths: ContentPaths) => (JSON.parse(readFileSync(path.join(paths.pinsDir, "tower.json"), "utf8")) as PinFeature).geometry.coordinates;
const metaOf = (paths: ContentPaths) => JSON.parse(readFileSync(path.join(paths.mapsDir, "world.json"), "utf8")) as MapMeta;

describe("parseCli", () => {
  it("splits the command, its arguments and the options", () => {
    expect(parseCli(["apply", "world", "--placement", "0,0.866,0,1", "--dry-run"])).toEqual({
      command: "apply",
      positionals: ["world"],
      options: { placement: "0,0.866,0,1", "dry-run": true, strict: false, help: false },
    });
    expect(parseCli(["detect", "a.png", "b.png", "--preview", "o.png"]).options.preview).toBe("o.png");
    expect(parseCli(["--help"]).options.help).toBe(true);
    expect(parseCli([]).command).toBeNull();
  });
  it("rejects an unknown option", () => {
    expect(() => parseCli(["check", "world", "--bogus"])).toThrow(/bogus/);
  });
});

describe("run", () => {
  it("prints the help, and an error for unknown commands or options", async () => {
    const p = await project();
    expect(await run(["--help"], p.paths, p.io)).toBe(0);
    expect(p.out[0]).toBe(HELP);
    expect(await run(["frobnicate"], p.paths, p.io)).toBe(1);
    expect(p.err.join("\n")).toMatch(/Unknown command "frobnicate"/);
    expect(await run(["check", "world", "--bogus"], p.paths, p.io)).toBe(1);
    expect(await run(["apply", "world"], p.paths, p.io)).toBe(1);
    expect(await run(["apply", "world", "--placement", "nope"], p.paths, p.io)).toBe(1);
    expect(await run(["check", "missing"], p.paths, p.io)).toBe(1);
  }, 60_000);

  it("apply --dry-run reports and writes nothing; apply writes the files and a manual entry; undo goes back", async () => {
    const p = await project();
    const before = readFileSync(path.join(p.paths.pinsDir, "tower.json"), "utf8");
    expect(await run(["apply", "world", "--placement", "0,0.8,0,1", "--dry-run"], p.paths, p.io)).toBe(0);
    expect(readFileSync(path.join(p.paths.pinsDir, "tower.json"), "utf8")).toBe(before);
    expect(metaOf(p.paths).alignments).toBeUndefined();
    expect(p.out.join("\n")).toMatch(/Dry run: nothing written/);

    expect(await run(["apply", "world", "--placement", "0,0.8,0,1"], p.paths, p.io)).toBe(0);
    expect(pinAt(p.paths)).toEqual(mapPosition(WINDOW, [-90, 20]));
    const entry = metaOf(p.paths).alignments![0];
    expect(entry).toMatchObject({ source: "manual", placement: WINDOW, moved: { pins: 1, slots: 0 } });
    expect(entry.from).toBe(entry.to);

    expect(await run(["undo", "world", "--dry-run"], p.paths, p.io)).toBe(0);
    expect(pinAt(p.paths)).toEqual(mapPosition(WINDOW, [-90, 20]));
    expect(await run(["undo", "world"], p.paths, p.io)).toBe(0);
    const [lon, lat] = pinAt(p.paths);
    expect(lon).toBeCloseTo(-90, 2);
    expect(lat).toBeCloseTo(20, 2);
    expect(metaOf(p.paths).alignments).toHaveLength(2);
    expect(metaOf(p.paths).alignments![0].source).toBe("manual");
  }, 60_000);

  it("undo of a placement with u0 > su records its inverse with u0 back in [0, 1)", async () => {
    const p = await project();
    expect(await run(["apply", "world", "--placement", "0.55,0.4,0,1"], p.paths, p.io)).toBe(0);
    expect(await run(["undo", "world"], p.paths, p.io)).toBe(0);
    const inv = metaOf(p.paths).alignments![0].placement;
    // The raw inverse has u0 = -0.55 / 0.4 = -1.375, below the schema's minimum of -1.
    expect(inv.u0).toBeGreaterThanOrEqual(0);
    expect(inv.u0).toBeLessThan(1);
    expect(inv.su).toBeCloseTo(2.5, 6);
    const [lon, lat] = pinAt(p.paths);
    expect(lon).toBeCloseTo(-90, 2);
    expect(lat).toBeCloseTo(20, 2);
  }, 60_000);

  it("undo flags items outside the old footprint and refuses a footprint that crosses the seam", async () => {
    const p = await project();
    expect(await run(["apply", "world", "--placement", "0,0.8,0,1"], p.paths, p.io)).toBe(0);
    // A pin drawn afterwards on land the re-upload added (lon 150 is past the footprint's east edge at 108).
    writeFileSync(path.join(p.paths.pinsDir, "tower.json"), serialize(pin([150, 20])));
    expect(await run(["undo", "world"], p.paths, p.io)).toBe(0);
    expect(metaOf(p.paths).alignments![0].flagged).toEqual([{ item: "pin:tower", why: "seam" }]);

    const q = await project();
    expect(await run(["apply", "world", "--placement", "0.5,0.8,0,1"], q.paths, q.io)).toBe(0);
    expect(await run(["undo", "world"], q.paths, q.io)).toBe(1);
    expect(q.err.join("\n")).toMatch(/crosses the new image's east-west edge/);
  }, 60_000);

  it("check lists the record, passes for a good placement and fails for a wrong one", async () => {
    const p = await project();
    const file = path.join(p.paths.incomingDir, "world.png");
    writeFileSync(file, await png(render(1400, 700, IDENTITY, 1)));
    writeFileSync(sidecarOf(file), JSON.stringify({ placement: WINDOW }));
    await processImage(file, { paths: p.paths, uploadedBy: "t", coast: false });
    expect(await run(["check", "world"], p.paths, p.io)).toBe(0);
    expect(p.out.join("\n")).toMatch(/0 drifted/);
    const meta = metaOf(p.paths);
    // Tamper: a recorded placement that doesn't fit the images.
    meta.alignments![0].placement = { u0: 0.1, su: 0.8, v0: 0, sv: 1 };
    writeFileSync(path.join(p.paths.mapsDir, "world.json"), JSON.stringify(meta));
    expect(await run(["check", "world"], p.paths, p.io)).toBe(1);
    // A recorded flag fails only with --strict.
    meta.alignments![0].placement = WINDOW;
    meta.alignments![0].flagged = [{ item: "pin:tower", why: "seam" }];
    writeFileSync(path.join(p.paths.mapsDir, "world.json"), JSON.stringify(meta));
    expect(await run(["check", "world"], p.paths, p.io)).toBe(0);
    expect(await run(["check", "world", "--strict"], p.paths, p.io)).toBe(1);
  }, 60_000);

  it("detect finds the placement of two images and writes a preview", async () => {
    const p = await project();
    const a = path.join(p.paths.root, "old.png");
    const b = path.join(p.paths.root, "new.png");
    writeFileSync(a, await png(render(1120, 700, WINDOW, 1)));
    writeFileSync(b, await png(render(1400, 700, IDENTITY, 1)));
    const preview = path.join(p.paths.root, "preview.png");
    expect(await run(["detect", a, b, "--preview", preview], p.paths, p.io)).toBe(0);
    expect(p.out.join("\n")).toMatch(/sure yes/);
    expect(p.out.join("\n")).toMatch(/placement \(u0,su,v0,sv\): 0,0\.8\d*,0,1/);
    const m = await sharp(preview).metadata();
    expect([m.width, m.height]).toEqual([1400, 700]);
    // Unrelated images are not sure: exit 2.
    writeFileSync(a, await png(render(1120, 700, WINDOW, 9)));
    expect(await run(["detect", a, b], p.paths, p.io)).toBe(2);
    await writePreview(b, b, IDENTITY, path.join(p.paths.root, "same.png"), 400);
  }, 60_000);
});

describe("inFootprint", () => {
  it("wraps east-west", () => {
    const p = { u0: 0.9, su: 0.2, v0: 0, sv: 1 };
    expect(inFootprint(p, [-170, 0])).toBe(true); // u 0.03 = 0.9 + 0.13 mod 1
    expect(inFootprint(p, [0, 0])).toBe(false);
    expect(inFootprint({ ...p, sv: 0.5 }, [-170, -45])).toBe(false);
  });
});
