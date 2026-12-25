import { mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkAspect, encoding, inspect, joinParts, makeLqip, mapIdFromFilename, pool, processImage, sniff, tierConcurrency } from "../scripts/lib/process.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { tempDir } from "./temp.ts";

// libvips keeps the files it has read open in its cache, and on Windows an open file can't be removed with its temp folder.
sharp.cache(false);

// Tracing the coast takes most of the time on a big or busy image, and tests/coast.test.ts checks it: the tests here that
// aren't about it pass `coast: false`. The 2400 px one keeps it, so the whole path runs once.
function tempProject() {
  const paths = contentPaths(tempDir("wge-"));
  mkdirSync(paths.incomingDir, { recursive: true });
  mkdirSync(paths.mapsDir, { recursive: true });
  mkdirSync(paths.publicDir, { recursive: true });
  return paths;
}

const gradient = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: { r: 30, g: 90, b: 160 } } }).composite([
    { input: Buffer.from(`<svg width="${w}" height="${h}"><circle cx="${w / 3}" cy="${h / 2}" r="${h / 4}" fill="#5a8a3c"/></svg>`) },
  ]);

describe("sniff", () => {
  it("recognises PNG, JPEG and WebP by magic bytes", async () => {
    const img = sharp({ create: { width: 4, height: 2, channels: 3, background: "#000" } });
    expect(sniff(await img.clone().png().toBuffer())).toBe("png");
    expect(sniff(await img.clone().jpeg().toBuffer())).toBe("jpeg");
    expect(sniff(await img.clone().webp().toBuffer())).toBe("webp");
  });
  it("recognises an SVG by its contents (a vector map, scripts/lib/svg-map.ts) and rejects other content regardless of extension", () => {
    expect(sniff(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe("svg");
    expect(sniff(Buffer.from("<html><svg/></html>"))).toBeNull();
    expect(sniff(Buffer.from("GIF89a......"))).toBeNull();
  });
});

describe("checkAspect", () => {
  it("accepts anything from square to 4:1, including the 6000×3465 map that used to fail", () => {
    expect(checkAspect(4096, 2048).ok).toBe(true);
    expect(checkAspect(6000, 3465).ok).toBe(true); // 1.73
    expect(checkAspect(2048, 2048).ok).toBe(true);
    expect(checkAspect(8000, 2000).ok).toBe(true);
  });
  it("rejects portrait and extremely wide images with a readable message", () => {
    const r = checkAspect(1000, 1500);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/at least as wide as it is tall/);
    expect(checkAspect(9000, 2000).ok).toBe(false); // 4.5
  });
});

describe("mapIdFromFilename", () => {
  it("slugifies the stem", () => {
    expect(mapIdFromFilename("My World (v2).PNG")).toBe("my-world-v2");
    expect(mapIdFromFilename("Ærthos Ñorth.jpg")).toBe("rthos-north");
  });
});

describe("encoding", () => {
  it("is quick for tests only: the site's maps get the full one, and no workflow or npm script turns the draft on", () => {
    expect(process.env.MAP_ENCODING).toBe("draft");
    expect(encoding(80, 5, {})).toEqual({ quality: 80, effort: 5, smartSubsample: true });
    expect(encoding(80, 5, { MAP_ENCODING: "full" })).toEqual(encoding(80, 5, {}));
    expect(encoding(80, 5, { MAP_ENCODING: "draft" })).toEqual({ quality: 80, effort: 0 });
    const root = path.join(import.meta.dirname, "..");
    const workflows = path.join(root, ".github/workflows");
    for (const f of [...readdirSync(workflows).map((f) => path.join(workflows, f)), path.join(root, "package.json")]) expect(readFileSync(f, "utf8"), f).not.toContain("MAP_ENCODING");
  });
});

describe("processImage", () => {
  afterEach(() => void vi.unstubAllEnvs());

  it("cuts sources at least 16384 wide into 2048 px tiles at 16384", async () => {
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "huge.jpg");
    await gradient(16384, 4096).jpeg({ quality: 70 }).toFile(src);
    const meta = await processImage(src, { paths, uploadedBy: "t", coast: false });
    expect(Object.keys(meta.sizes)).toEqual(["1024", "2048", "4096", "8192"]);
    expect(meta.tiles?.["16384"]).toEqual({ w: 16384, h: 4096, size: 2048, cols: 8, rows: 2, url: `maps/huge/${meta.hash}-16384` });
    expect(meta.tiles?.["32768"]).toBeUndefined();
    const t = await sharp(path.join(paths.publicDir, `maps/huge/${meta.hash}-16384-7-1.webp`)).metadata();
    expect([t.format, t.width, t.height]).toEqual(["webp", 2048, 2048]);
  }, 120_000);

  it("makes an 8192 texture only from sources at least 8192 wide", async () => {
    const paths = tempProject();
    const small = path.join(paths.incomingDir, "just-under.png");
    await gradient(8000, 4000).png().toFile(small);
    expect(Object.keys((await processImage(small, { paths, uploadedBy: "t", coast: false })).sizes)).toEqual(["1024", "2048", "4096"]);
    const big = path.join(paths.incomingDir, "big.png");
    await gradient(8192, 4096).png().toFile(big);
    const meta = await processImage(big, { paths, uploadedBy: "t", coast: false });
    expect(Object.keys(meta.sizes)).toEqual(["1024", "2048", "4096", "8192"]);
    const out = await sharp(path.join(paths.publicDir, meta.sizes["8192"]!)).metadata();
    expect([out.format, out.width, out.height]).toEqual(["webp", 8192, 4096]);
  }, 60_000);

  it("writes 1024/2048 WebPs, a small LQIP and metadata, strips EXIF and removes the source", async () => {
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "Test World.jpg");
    await gradient(2400, 1200).jpeg().withExif({ IFD0: { Copyright: "secret-gps-like-data" } }).toFile(src);
    expect((await sharp(src).metadata()).exif).toBeDefined();

    const meta = await processImage(src, { paths, uploadedBy: "tester", now: new Date("2026-01-02T03:04:05Z") });

    expect(meta.id).toBe("test-world");
    expect(meta.name).toBe("Test World");
    expect(meta.uploadedBy).toBe("tester");
    expect(meta.date).toBe("2026-01-02T03:04:05.000Z");
    expect(meta.hash).toMatch(/^[0-9a-f]{12}$/);
    // 2400px source: no 4096 upscale.
    expect(Object.keys(meta.sizes)).toEqual(["1024", "2048"]);
    for (const [w, rel] of Object.entries(meta.sizes)) {
      expect(rel).toBe(`maps/test-world/${meta.hash}-${w}.webp`);
      const out = await sharp(path.join(paths.publicDir, rel!)).metadata();
      expect(out.format).toBe("webp");
      expect(out.width).toBe(Number(w));
      expect(out.height).toBe(Number(w) / 2);
      expect(out.exif).toBeUndefined();
    }
    expect(meta.lqip).toMatch(/^data:image\/webp;base64,/);
    expect(Buffer.from(meta.lqip.split(",")[1], "base64").length).toBeLessThan(2048);
    expect(meta.coast).toBe(`maps/test-world/${meta.hash}-coast.bin`);
    expect(existsSync(path.join(paths.publicDir, meta.coast!))).toBe(true);
    expect(existsSync(src)).toBe(false);
    const written = JSON.parse(readFileSync(path.join(paths.mapsDir, "test-world.json"), "utf8"));
    expect(written.sizes).toEqual(meta.sizes);
  });

  it("makes the LQIP from the 1024 texture and encodes each tier as it would on its own", async () => {
    vi.stubEnv("MAP_ENCODING", undefined); // as on the site
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "tiers.png");
    await gradient(4096, 2048).png().toFile(src);
    const source = readFileSync(src);
    const meta = await processImage(src, { paths, uploadedBy: "t", coast: false });
    expect(Object.keys(meta.sizes)).toEqual(["1024", "2048", "4096"]);
    expect(meta.lqip).toBe(await makeLqip(sharp(readFileSync(path.join(paths.publicDir, meta.sizes["1024"]!))), 2));
    for (const [w, quality] of [[1024, 82], [2048, 82], [4096, 80]] as const) {
      const alone = await sharp(source).rotate().resize(w, w / 2, { fit: "fill", kernel: "lanczos3" }).webp({ quality, effort: 5, smartSubsample: true }).toBuffer();
      expect(readFileSync(path.join(paths.publicDir, meta.sizes[`${w}`]!)).equals(alone)).toBe(true);
    }
  }, 60_000);

  it("keeps a hand-edited name and replaces old textures on re-upload", async () => {
    const paths = tempProject();
    const a = path.join(paths.incomingDir, "terra.png");
    await gradient(2048, 1024).png().toFile(a);
    const first = await processImage(a, { paths, uploadedBy: "a", coast: false });
    const metaFile = path.join(paths.mapsDir, "terra.json");
    writeFileSync(metaFile, JSON.stringify({ ...first, name: "Terra Prime" }));

    await gradient(2048, 1024).modulate({ hue: 90 }).png().toFile(a);
    const second = await processImage(a, { paths, uploadedBy: "b", coast: false });
    expect(second.name).toBe("Terra Prime");
    expect(second.hash).not.toBe(first.hash);
    expect(existsSync(path.join(paths.publicDir, first.sizes["1024"]!))).toBe(false);
    expect(existsSync(path.join(paths.publicDir, second.sizes["1024"]!))).toBe(true);
  });

  it("keeps the source's proportions for maps that aren't 2:1", async () => {
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "tall.jpg");
    await gradient(2400, 1386).jpeg().toFile(src); // same ratio as 6000×3465
    const meta = await processImage(src, { paths, uploadedBy: "x" });
    expect(meta.aspect).toBeCloseTo(1.732, 2);
    const out = await sharp(path.join(paths.publicDir, meta.sizes["2048"]!)).metadata();
    expect([out.width, out.height]).toEqual([2048, 1183]);
  });

  it("rejects a portrait image without writing anything", async () => {
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "portrait.png");
    await gradient(1200, 1500).png().toFile(src);
    expect((await inspect(src)).errors[0]).toMatch(/portrait\.png: is 1200×1500/);
    await expect(processImage(src, { paths, uploadedBy: "x" })).rejects.toThrow(/at least as wide/);
    expect(existsSync(src)).toBe(true);
    expect(existsSync(path.join(paths.mapsDir, "portrait.json"))).toBe(false);
  });

  it("rejects files that are not images even with an image extension", async () => {
    const paths = tempProject();
    const src = path.join(paths.incomingDir, "fake.png");
    writeFileSync(src, "this is not an image");
    expect((await inspect(src)).errors[0]).toMatch(/not a PNG, JPEG, WebP or SVG/);
  });
});

describe("tier concurrency", () => {
  it("is 2 to 4, fewer for huge sources and never more than the cores", () => {
    expect(tierConcurrency(8192 * 4096, 12)).toBe(4);
    expect(tierConcurrency(16384 * 8192, 12)).toBe(4);
    expect(tierConcurrency(32768 * 16384, 12)).toBe(2);
    expect(tierConcurrency(8192 * 4096, 2)).toBe(2);
    expect(tierConcurrency(32768 * 16384, 1)).toBe(1);
  });

  const job = (log: string[], name: string, fail = false) => async () => {
    log.push(`start ${name}`);
    await new Promise((r) => setTimeout(r, 5));
    log.push(`end ${name}`);
    if (fail) throw new Error(name);
  };

  it("runs every job with no more than the limit in flight", async () => {
    const log: string[] = [];
    await pool(["a", "b", "c", "d", "e"].map((n) => job(log, n)), 2);
    let running = 0;
    let most = 0;
    for (const l of log) most = Math.max(most, (running += l.startsWith("start") ? 1 : -1));
    expect(most).toBe(2);
    expect(log.filter((l) => l.startsWith("end"))).toHaveLength(5);
  });

  it("rejects only after the jobs in flight are done, and starts no more", async () => {
    const log: string[] = [];
    await expect(pool([job(log, "a", true), job(log, "b"), job(log, "c")], 2)).rejects.toThrow("a");
    expect(log).toContain("end b");
    expect(log).not.toContain("start c");
  });
});

describe("joinParts edge cases", () => {
  it("rejects parts whose manifest never arrived, so they can't hold up every deploy", () => {
    const paths = tempProject();
    const orphan = path.join(paths.incomingDir, "lost.png.part001");
    writeFileSync(orphan, "abc");
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors[0]).toMatch(/manifest \(lost\.png\.parts\.json\) is missing/);
    expect(res.rejected).toEqual([orphan]);
  });

  it("rejects huge part counts before allocating", () => {
    const paths = tempProject();
    const manifest = path.join(paths.incomingDir, "dos.png.parts.json");
    writeFileSync(manifest, JSON.stringify({ parts: 1e9, bytes: 10, sha256: "0".repeat(64) }));
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors[0]).toMatch(/bad part count/);
    expect(res.rejected).toEqual([manifest]);
  });

  it("rejects a manifest that isn't valid JSON, with its parts", () => {
    const paths = tempProject();
    const manifest = path.join(paths.incomingDir, "torn.png.parts.json");
    const part = path.join(paths.incomingDir, "torn.png.part001");
    writeFileSync(manifest, '{"parts": 1, "bytes"');
    writeFileSync(part, "abc");
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors).toEqual(["torn.png.parts.json: is not valid JSON; upload the map again"]);
    expect(res.rejected.sort()).toEqual([manifest, part].sort());
    expect(existsSync(path.join(paths.incomingDir, "torn.png"))).toBe(false);
  });

  it("rejects null and array manifests cleanly", () => {
    const paths = tempProject();
    const nullManifest = path.join(paths.incomingDir, "null.png.parts.json");
    const arrManifest = path.join(paths.incomingDir, "arr.png.parts.json");
    writeFileSync(nullManifest, "null");
    writeFileSync(arrManifest, "[]");
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors).toHaveLength(2);
    expect(res.rejected).toEqual(expect.arrayContaining([nullManifest, arrManifest]));
  });

  it("rejects empty-stem .parts.json and dot-prefixed manifests without writing output", () => {
    const paths = tempProject();
    const emptyManifest = path.join(paths.incomingDir, ".parts.json");
    const dotManifest = path.join(paths.incomingDir, ".hidden.png.parts.json");
    writeFileSync(emptyManifest, JSON.stringify({ parts: 1, bytes: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }));
    writeFileSync(dotManifest, JSON.stringify({ parts: 1, bytes: 0, sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" }));
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors).toHaveLength(2);
    expect(res.rejected).toEqual(expect.arrayContaining([emptyManifest, dotManifest]));
    expect(existsSync(path.join(paths.incomingDir, ".hidden.png"))).toBe(false);
  });

  it("rejects README-prefixed manifests without writing or touching README.md", () => {
    const paths = tempProject();
    const readme = path.join(paths.incomingDir, "README.md");
    const manifest = path.join(paths.incomingDir, "README.png.parts.json");
    const part = path.join(paths.incomingDir, "README.png.part001");
    writeFileSync(readme, "keep me");
    writeFileSync(part, "abc");
    writeFileSync(manifest, JSON.stringify({ parts: 1, bytes: 3, sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }));
    const res = joinParts(paths);
    expect(res.joined.size).toBe(0);
    expect(res.errors[0]).toMatch(/invalid upload name/);
    expect(res.rejected).toEqual(expect.arrayContaining([manifest, part]));
    expect(res.rejected).not.toContain(readme);
    expect(existsSync(path.join(paths.incomingDir, "README.png"))).toBe(false);
    expect(readFileSync(readme, "utf8")).toBe("keep me");
  });
});
