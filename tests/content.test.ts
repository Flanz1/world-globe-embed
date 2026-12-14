import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadContent, readAlignRequest } from "../scripts/lib/content.ts";
import { contentPaths } from "../scripts/lib/paths.ts";
import { ALIGNMENT_HISTORY, type MapAlignment, type MapMeta } from "../src/shared/types.ts";
import { tempDir } from "./temp.ts";

const LQIP = "data:image/webp;base64,UklGRg==";

function project(slots: unknown, maps: Partial<MapMeta>[] = [], { writeTextures = true } = {}) {
  const paths = contentPaths(tempDir("wge-c-"));
  mkdirSync(paths.mapsDir, { recursive: true });
  writeFileSync(paths.slotsFile, typeof slots === "string" ? slots : JSON.stringify(slots));
  for (const m of maps) {
    const meta: MapMeta = {
      id: m.id!,
      name: m.id!,
      uploadedBy: "t",
      date: "2026-01-01T00:00:00.000Z",
      aspect: 2,
      width: 2048,
      height: 1024,
      hash: "abcdef012345",
      sizes: { "1024": `maps/${m.id}/abcdef012345-1024.webp` },
      lqip: LQIP,
      ...m,
    };
    writeFileSync(path.join(paths.mapsDir, `${meta.id}.json`), JSON.stringify(meta));
    if (writeTextures) {
      mkdirSync(path.join(paths.publicDir, "maps", meta.id), { recursive: true });
      writeFileSync(path.join(paths.publicDir, meta.sizes["1024"]!), "x");
    }
  }
  return paths;
}

describe("content validation", () => {
  it("accepts valid content", () => {
    const r = loadContent(project({ slots: { inara: { map: "terra", grid: true, lat: 10 } } }, [{ id: "terra" }]));
    expect(r.errors).toEqual([]);
    expect(r.content?.maps.get("terra")?.id).toBe("terra");
  });

  it("rejects an LQIP with anything after the base64 data", () => {
    const r = loadContent(
      project({ slots: { inara: { map: "terra" } } }, [{ id: "terra", lqip: `${LQIP}")'><script>alert(1)</script>` }]),
    );
    expect(r.content).toBeNull();
    expect(r.errors.join("\n")).toMatch(/content\/maps\/terra\.json: lqip/);
  });

  it("catches a slot that points at a missing map, with a hint", () => {
    const r = loadContent(project({ slots: { inara: { map: "tera" } } }, [{ id: "terra" }, { id: "luna" }]));
    expect(r.content).toBeNull();
    expect(r.errors).toEqual([
      'content/slots.json: slot "inara" points at map "tera", which doesn\'t exist. Did you mean "terra"? Known maps: luna, terra.',
    ]);
  });

  it("reports schema problems readably", () => {
    const r = loadContent(project({ slots: { Bad_Name: { map: "terra" }, ok: { map: "terra", gird: true, lat: 200 } } }, [{ id: "terra" }]));
    const text = r.errors.join("\n");
    expect(text).toMatch(/slot names must be lowercase/);
    expect(text).toMatch(/slots\.ok has an unknown field "gird"/);
    expect(text).toMatch(/slots\.ok\.lat must be <= 90/);
  });

  it("accepts a flat default view and rejects anything but globe or flat", () => {
    expect(loadContent(project({ slots: { a: { map: "terra", view: "flat" } } }, [{ id: "terra" }])).errors).toEqual([]);
    const r = loadContent(project({ slots: { a: { map: "terra", view: "3d" } } }, [{ id: "terra" }]));
    expect(r.content).toBeNull();
    expect(r.errors.join("\n")).toMatch(/slots\.a\.view/);
  });

  it("reports broken JSON", () => {
    const r = loadContent(project('{ "slots": { "a": { "map": "terra" } ', [{ id: "terra" }]));
    expect(r.errors[0]).toMatch(/content\/slots\.json: is not valid JSON/);
  });

  it("catches map metadata whose textures are missing", () => {
    const r = loadContent(project({ slots: { a: { map: "terra" } } }, [{ id: "terra" }], { writeTextures: false }));
    expect(r.errors[0]).toMatch(/1024px texture "public\/maps\/terra\/abcdef012345-1024\.webp" is missing/);
  });

  it("catches map metadata whose coastline file is missing", () => {
    const coast = "maps/terra/abcdef012345-coast.bin";
    const paths = project({ slots: { a: { map: "terra" } } }, [{ id: "terra", coast }]);
    expect(loadContent(paths).errors.join("\n")).toMatch(/coastline file "public\/maps\/terra\/abcdef012345-coast\.bin" is missing/);
    writeFileSync(path.join(paths.publicDir, coast), "x");
    expect(loadContent(paths).errors).toEqual([]);
  });
});

describe("map alignments and alignment sidecars", () => {
  const SLOTS = { slots: { a: { map: "terra" } } };
  const alignment = (over: Partial<MapAlignment> = {}): MapAlignment => ({
    from: "0123456789ab",
    to: "abcdef012345",
    date: "2026-12-13T10:00:00.000Z",
    by: "someone",
    placement: { u0: 0, su: 0.866, v0: 0, sv: 1 },
    source: "confirmed",
    score: 0.97,
    moved: { regions: 3, pins: 2, routes: 1, slots: 1 },
    flagged: [{ item: "region:east-march", why: "seam" }],
    ...over,
  });
  const errorsWith = (alignments: unknown[]) => loadContent(project(SLOTS, [{ id: "terra", alignments: alignments as MapAlignment[] }])).errors.join("\n");

  it("accepts a map with a valid alignment record, and one without (the field is optional)", () => {
    expect(loadContent(project(SLOTS, [{ id: "terra", alignments: [alignment(), alignment({ source: "auto", flagged: [], placement: { u0: -0.25, su: 1, v0: 0.1, sv: 0.8 } })] }])).errors).toEqual([]);
    expect(loadContent(project(SLOTS, [{ id: "terra" }])).errors).toEqual([]);
  });

  it("rejects a bad placement", () => {
    expect(errorsWith([alignment({ placement: { u0: 0, su: 0, v0: 0, sv: 1 } })])).toMatch(/alignments\.0\.placement\.su must be > 0/);
    expect(errorsWith([alignment({ placement: { u0: 3, su: 1, v0: 0, sv: 1 } })])).toMatch(/alignments\.0\.placement\.u0 must be <= 2/);
    expect(errorsWith([alignment({ placement: { u0: 0, su: 1, v0: 0 } as never })])).toMatch(/alignments\.0\.placement must have required property 'sv'/);
    expect(errorsWith([alignment({ placement: { u0: 0, su: 1, v0: 0, sv: 1, rot: 0 } as never })])).toMatch(/has an unknown field "rot"/);
  });

  it("rejects a bad flagged item, source, score or count", () => {
    expect(errorsWith([alignment({ flagged: [{ item: "slot:a", why: "seam" }] })])).toMatch(/alignments\.0\.flagged\.0\.item/);
    expect(errorsWith([alignment({ flagged: [{ item: "pin:Bad_Id", why: "seam" }] })])).toMatch(/alignments\.0\.flagged\.0\.item/);
    expect(errorsWith([alignment({ flagged: [{ item: "pin:a", why: "moved" as never }] })])).toMatch(/alignments\.0\.flagged\.0\.why/);
    expect(errorsWith([alignment({ flagged: Array.from({ length: 201 }, (_, i) => ({ item: `pin:p${i}`, why: "drift" as const })) })])).toMatch(/flagged must NOT have more than 200 items/);
    expect(errorsWith([alignment({ source: "guess" as never })])).toMatch(/alignments\.0\.source/);
    expect(errorsWith([alignment({ score: 1.5 })])).toMatch(/alignments\.0\.score must be <= 1/);
    expect(errorsWith([alignment({ moved: { regions: 1.5, pins: 0, routes: 0, slots: 0 } })])).toMatch(/alignments\.0\.moved\.regions must be integer/);
    expect(errorsWith([alignment({ from: "nothex" })])).toMatch(/alignments\.0\.from/);
  });

  it(`keeps at most ${ALIGNMENT_HISTORY} entries`, () => {
    expect(errorsWith(Array.from({ length: ALIGNMENT_HISTORY }, () => alignment()))).toBe("");
    expect(errorsWith(Array.from({ length: ALIGNMENT_HISTORY + 1 }, () => alignment()))).toMatch(new RegExp(`alignments must NOT have more than ${ALIGNMENT_HISTORY} items`));
  });

  it("warns (only) when the kept previous image is missing", () => {
    const reference = "maps/terra/0123456789ab-ref.webp";
    const paths = project(SLOTS, [{ id: "terra", alignments: [alignment({ reference })] }]);
    const r = loadContent(paths);
    expect(r.errors).toEqual([]);
    expect(r.warnings.join("\n")).toMatch(/previous image "public\/maps\/terra\/0123456789ab-ref\.webp" .* is missing/);
    writeFileSync(path.join(paths.publicDir, reference), "x");
    expect(loadContent(paths).warnings).toEqual([]);
    expect(errorsWith([alignment({ reference: "maps/terra/0123456789ab-4096.webp" })])).toMatch(/alignments\.0\.reference/);
  });

  /** A project with these files in content/incoming/ (name → JSON value, or text for an image). */
  function incoming(files: Record<string, unknown>) {
    const paths = project(SLOTS, [{ id: "terra" }]);
    mkdirSync(paths.incomingDir, { recursive: true });
    for (const [name, v] of Object.entries(files)) writeFileSync(path.join(paths.incomingDir, name), typeof v === "string" ? v : JSON.stringify(v));
    return paths;
  }
  const P = { u0: 0, su: 0.866, v0: 0, sv: 1 };

  it("accepts a sidecar with a placement or with keep: true, next to its image (whole or in parts)", () => {
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { placement: P } })).errors).toEqual([]);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { keep: true } })).errors).toEqual([]);
    expect(loadContent(incoming({ "terra.jpg.part001": "x", "terra.jpg.parts.json": { parts: 1 }, "terra.jpg.align.json": { keep: true } })).errors).toEqual([]);
  });

  it("rejects a sidecar with both, neither, or a bad value", () => {
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { placement: P, keep: true } })).errors.join("\n")).toMatch(/content\/incoming\/terra\.png\.align\.json: .*must match exactly one schema in oneOf/);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": {} })).errors.join("\n")).toMatch(/must have required property 'placement'/);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { keep: false } })).errors.join("\n")).toMatch(/keep must be equal to constant/);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { placement: { ...P, sv: 0 } } })).errors.join("\n")).toMatch(/placement\.sv must be > 0/);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": { keep: true, note: "x" } })).errors.join("\n")).toMatch(/unknown field "note"/);
    expect(loadContent(incoming({ "terra.png": "PNG", "terra.png.align.json": "{ nope" })).errors.join("\n")).toMatch(/terra\.png\.align\.json: is not valid JSON/);
  });

  it("rejects a sidecar without its image", () => {
    const r = loadContent(incoming({ "terra.jpg": "JPG", "terra.png.align.json": { keep: true } }));
    expect(r.errors).toEqual([expect.stringMatching(/^content\/incoming\/terra\.png\.align\.json: there is no image "terra\.png"/)]);
  });

  it("reads a sidecar for process-maps", () => {
    const paths = incoming({ "terra.png": "PNG", "terra.png.align.json": { placement: P }, "bad.png.align.json": { keep: true, placement: P } });
    expect(readAlignRequest(path.join(paths.incomingDir, "terra.png.align.json"))).toEqual({ request: { placement: P }, errors: [] });
    const bad = readAlignRequest(path.join(paths.incomingDir, "bad.png.align.json"), "content/incoming/bad.png.align.json");
    expect(bad.request).toBeNull();
    expect(bad.errors.join("\n")).toMatch(/^content\/incoming\/bad\.png\.align\.json: /);
  });
});
