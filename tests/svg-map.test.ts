// Vector base maps from an uploaded SVG (scripts/lib/svg-map.ts): parsing an Illustrator-style export into the vector map
// the viewers draw (src/shared/vector.ts), its winding as d3-geo reads it, and the raster rendered from it.
import { geoArea, geoContains } from "d3-geo";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { contentPaths } from "../scripts/lib/paths.ts";
import { inspect, processImage } from "../scripts/lib/process.ts";
import { convertSvg, flattenPath, importance, isSvg, parseTransform, rasterize, svgSize, vectorToSvg } from "../scripts/lib/svg-map.ts";
import { decodeRing, densify, parseVectorMap, zThreshold, type VectorMap } from "../src/shared/vector.ts";
import { tempDir } from "./temp.ts";

/** An Illustrator-like export: class styles, layers as top-level groups, a compound path with a hole, a curve, a shape
 * across the artboard's east edge, text, and things that can't be carried over. */
const ILLUSTRATOR = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
]>
<svg id="Layer_1" data-name="Layer 1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 3600 1800">
  <defs>
    <style>
      .cls-1 { fill: #2b5d8a; }
      .cls-2, .cls-3 { fill: #c9b27c; }
      .cls-3 { stroke: #3a2a1a; stroke-miterlimit: 10; stroke-width: 4px; }
      .cls-4 { fill: none; stroke: #7a1f1f; stroke-dasharray: 10 5; stroke-width: 2px; }
      .cls-5 { font-family: Cinzel-Regular, Cinzel; font-size: 48px; fill: #1a1a1a; }
    </style>
    <linearGradient id="grad"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#00ff00"/></linearGradient>
  </defs>
  <g id="Ocean">
    <rect class="cls-1" width="3600" height="1800"/>
  </g>
  <g id="Land_x5F_Masses" data-name="Land Masses">
    <path class="cls-3" d="M1000,600 L1400,600 L1400,1000 L1000,1000 Z M1100,700 L1100,900 L1300,900 L1300,700 Z"/>
    <path class="cls-2" d="M3500,800 C3550,700 3700,700 3700,900 L3500,900 Z"/>
    <g transform="translate(200 300)"><circle class="cls-2" cx="100" cy="100" r="50"/></g>
    <rect x="2000" y="1200" width="100" height="100" fill="url(#grad)"/>
  </g>
  <g id="Borders">
    <polyline class="cls-4" points="500 500 600 550 700 500"/>
  </g>
  <g id="Labels">
    <text class="cls-5" transform="translate(1200 560)"><tspan x="0" y="0">Inara</tspan></text>
  </g>
  <image href="data:image/png;base64,AAAA" width="10" height="10"/>
</svg>`;

const ring = (m: VectorMap, layer: string, item: number, part = 0, r = 0) => {
  const it = m.layers.find((l) => l.n === layer)!.items[item];
  return decodeRing(it.p[part][r], m.q, 0, 2)!;
};
/** A decoded area as GeoJSON, closed. */
const polygon = (m: VectorMap, layer: string, item: number, part = 0) => {
  const it = m.layers.find((l) => l.n === layer)!.items[item];
  return { type: "Polygon" as const, coordinates: it.p[part].map((r) => densify(decodeRing(r, m.q, 0, 3)!, 1, true)).map((r) => [...r, r[0]]) };
};

describe("sniffing and size", () => {
  it("knows an SVG by its contents, prolog and DOCTYPE subset included", () => {
    expect(isSvg(Buffer.from(ILLUSTRATOR))).toBe(true);
    expect(isSvg(Buffer.from("\uFEFF<svg viewBox='0 0 2 1'/>"))).toBe(true);
    expect(isSvg(Buffer.from("<html><svg/></html>"))).toBe(false);
    expect(isSvg(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });
  it("reads the artboard from the root's viewBox, else width and height", () => {
    expect(svgSize(ILLUSTRATOR)).toEqual({ width: 3600, height: 1800 });
    expect(svgSize(`<svg width="2000" height="1000"/>`)).toEqual({ width: 2000, height: 1000 });
    expect(svgSize(`<svg width="100%"/>`)).toBeNull();
  });
});

describe("geometry", () => {
  it("parses transforms", () => {
    expect(parseTransform("translate(10 20) scale(2)")).toEqual([2, 0, 0, 2, 10, 20]);
    const r = parseTransform("rotate(90)");
    expect(r[0]).toBeCloseTo(0);
    expect(r[1]).toBeCloseTo(1);
  });
  it("flattens curves and arcs within the tolerance, relative commands included", () => {
    const [s] = flattenPath("m0 0 c0 -100 100 -100 100 0 a50 50 0 0 1 -100 0z", 0.1);
    expect(s.closed).toBe(true);
    expect(s.pts.length).toBeGreaterThan(20);
    const ys = s.pts.map((p) => p[1]);
    expect(Math.min(...ys)).toBeCloseTo(-75, 0); // the cubic's peak
    expect(Math.max(...ys)).toBeCloseTo(50, 0); // the arc's bottom
    // Compact arc flags ("0 01") and implicit line-tos after a move.
    const [t] = flattenPath("M0 0 10 0 10 10a5 5 0 015 5", 0.5);
    expect(t.pts[2]).toEqual([10, 10]);
    expect(t.pts[t.pts.length - 1]).toEqual([15, 15]);
  });
  it("handles truncated arc and line commands without throwing or emitting NaN points", () => {
    for (const d of ["M0 0 A5 5 0", "M0 0 A5 5 0 0 1 10", "M0 0 L10", "M0 0 C1 2 3 4", "M5"]) {
      const subs = flattenPath(d, 0.5);
      for (const s of subs) for (const [x, y] of s.pts) expect(Number.isFinite(x) && Number.isFinite(y), d).toBe(true);
    }
    // Truncated C/S/Q/T commands must not poison qx/qy with NaN for a following smooth S/T curve.
    for (const [d, end] of [
      ["M0 0 C1 2 3 4 S10 10 20 20", [20, 20]],
      ["M0 0 S1 2 S10 10 20 20", [20, 20]],
      ["M0 0 Q1 2 T10 10", [10, 10]],
      ["M0 0 T1 T10 10", [10, 10]],
    ] as const) {
      const subs = flattenPath(d, 0.5);
      expect(subs.length, d).toBe(1);
      for (const [x, y] of subs[0].pts) expect(Number.isFinite(x) && Number.isFinite(y), d).toBe(true);
      expect(subs[0].pts[subs[0].pts.length - 1], d).toEqual(end);
    }
  });
  it("ranks vertices so a threshold simplifies consistently, keeping a ring's last three", () => {
    const pts: [number, number][] = [[0, 0], [5, 0.01], [10, 0], [10, 10], [0, 10]];
    const a = importance(pts, true);
    expect(a.filter((x) => x === Infinity)).toHaveLength(3);
    expect(Math.min(...a)).toBe(a[1]); // the near-collinear vertex goes first
  });
});

describe("convertSvg", () => {
  const { map, warnings } = convertSvg(ILLUSTRATOR);

  it("keeps the artboard, the layers by name and the styles", () => {
    expect(parseVectorMap(JSON.parse(JSON.stringify(map)))).not.toBeNull();
    expect([map.w, map.h]).toEqual([3600, 1800]);
    expect(map.layers.map((l) => l.n)).toEqual(["Ocean", "Land Masses", "Borders"]);
    const land = map.layers[1].items;
    expect(map.styles[land[0].s]).toMatchObject({ f: "#c9b27c", s: "#3a2a1a", sw: 4 });
    expect(map.styles[map.layers[2].items[0].s]).toMatchObject({ s: "#7a1f1f", sw: 2, d: [10, 5] });
    expect(map.styles[map.layers[2].items[0].s].f).toBeUndefined();
  });

  it("converts the artboard to the image frame (lon −180..180, lat 90..−90)", () => {
    const ocean = map.layers[0].items[0].p.flatMap((_, i) => ring(map, "Ocean", 0, i));
    const lons = ocean.map((p) => p[0]);
    const lats = ocean.map((p) => p[1]);
    expect([Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)]).toEqual([-180, 180, -90, 90]);
    // The transformed circle: centre (300, 400) of 3600×1800 → lon −150, lat 50.
    const c = ring(map, "Land Masses", 2);
    const cx = c.reduce((s, p) => s + p[0], 0) / c.length;
    const cy = c.reduce((s, p) => s + p[1], 0) / c.length;
    expect(cx).toBeCloseTo(-150, 1);
    expect(cy).toBeCloseTo(50, 1);
  });

  it("winds outlines and holes so d3-geo fills the shape, not the rest of the sphere", () => {
    const square = polygon(map, "Land Masses", 0);
    expect(square.coordinates).toHaveLength(2); // outline + hole
    expect(geoArea(square)).toBeGreaterThan(0.3); // a 40° frame less its 20° hole, about 0.35 sr, not the rest of the sphere
    expect(geoArea(square)).toBeLessThan(0.4);
    expect(geoContains(square, [-60, 10])).toBe(false); // in the hole
    expect(geoContains(square, [-78, 15])).toBe(true); // in the frame
    // The whole-artboard ocean covers the sphere (pole to pole, all the way round), in strips no wider than 120° (a
    // single ring would meet itself at the ±180° edge, which d3-geo's horizon clipping can't follow).
    const ocean = map.layers[0].items[0];
    expect(ocean.p).toHaveLength(3);
    expect(ocean.p.reduce((a, _, i) => a + geoArea(polygon(map, "Ocean", 0, i)), 0)).toBeCloseTo(4 * Math.PI, 1);
  });

  it("cuts shapes at the artboard, drawing the stroke of a cut shape as lines so the cut edge isn't outlined", () => {
    const east = ring(map, "Land Masses", 1);
    expect(Math.max(...east.map((p) => p[0]))).toBeCloseTo(180, 6);
    // The stroked square inside the artboard keeps its stroke on the area itself.
    expect(map.layers[1].items.filter((i) => i.k === "l")).toHaveLength(0);
  });

  it("keeps text as labels and says what it left out", () => {
    expect(map.labels).toEqual([expect.objectContaining({ t: "Inara", size: 48, f: "#1a1a1a", ff: "Cinzel-Regular, Cinzel" })]);
    expect(map.labels[0].at[0]).toBeCloseTo(-60, 6);
    expect(warnings.some((w) => /images/.test(w))).toBe(true);
    expect(warnings.some((w) => /gradients/.test(w))).toBe(true);
    // The gradient's middle stop.
    expect(map.styles[map.layers[1].items[3].s].f).toBe("#00ff00");
  });

  it("drops vertices by importance at a coarse threshold, never below a ring's minimum", () => {
    const it = map.layers[1].items[2]; // the circle
    const full = decodeRing(it.p[0][0], map.q, 0, 3)!;
    const coarse = decodeRing(it.p[0][0], map.q, zThreshold(5), 3)!;
    expect(coarse.length).toBeLessThan(full.length);
    expect(coarse.length).toBeGreaterThanOrEqual(3);
    expect(decodeRing(it.p[0][0], map.q, 1000, 3)).toBeNull();
  });

  it("refuses an SVG without a size or anything to draw", () => {
    expect(() => convertSvg(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>`)).toThrow(/viewBox/);
    expect(() => convertSvg(`<svg viewBox="0 0 20 10"><rect width="5" height="5" fill="none"/></svg>`)).toThrow(/no shapes/);
  });

  it("never copies anything from the upload into the raster's SVG but what it parsed", () => {
    const evil = convertSvg(`<svg viewBox="0 0 20 10"><script>alert(1)</script><rect width="20" height="10" fill="#123456" onload="x()"/><text x="5" y="5">&lt;b&gt;"hi"</text></svg>`);
    const out = vectorToSvg(evil.map, 200);
    expect(out).not.toMatch(/script|onload/);
    expect(out).toContain("&#60;b&#62;&#34;hi&#34;");
  });
});

describe("text as Illustrator writes it", () => {
  const BG = `<rect width="3600" height="1800" fill="#224466"/>`;
  const labelsOf = (body: string) => convertSvg(`<svg viewBox="0 0 3600 1800">${BG}${body}</svg>`);

  it("joins kerned pieces of a word without adding spaces", () => {
    const { map } = labelsOf(`<text transform="translate(1800 900)" font-size="40"><tspan x="0" y="0">T</tspan><tspan x="22.4" y="0">okyo</tspan><tspan x="110" y="0"> Bay</tspan></text>`);
    expect(map.labels.map((l) => l.t)).toEqual(["Tokyo Bay"]);
    expect(map.labels[0].at[0]).toBeCloseTo(0, 6);
  });

  it("keeps each line of multi-line text as its own label, where it sits", () => {
    const { map } = labelsOf(
      `<text transform="translate(1800 900)" font-size="40"><tspan x="0" y="0">North</tspan><tspan x="10" y="48">Sea</tspan></text>` +
        `<text x="900" y="450" font-size="20">Far<tspan x="900" dy="1.5em">Isles</tspan></text>`,
    );
    expect(map.labels.map((l) => l.t)).toEqual(["North", "Sea", "Far", "Isles"]);
    // 48 user units = 4.8° lower on a 10-units-per-degree artboard; 1.5em of 20 = 3°.
    expect(map.labels[1].at[1]).toBeCloseTo(map.labels[0].at[1] - 4.8, 6);
    expect(map.labels[1].at[0]).toBeCloseTo(map.labels[0].at[0] + 1, 6);
    expect(map.labels[3].at[1]).toBeCloseTo(map.labels[2].at[1] - 3, 6);
  });

  it("drops indentation between pieces but keeps the spaces the text has", () => {
    const { map } = labelsOf(`<text x="100" y="100">
      <tspan x="100" y="100">Rive</tspan>
      <tspan x="160" y="100">r  Ash</tspan>
    </text>`);
    expect(map.labels.map((l) => l.t)).toEqual(["River Ash"]);
  });

  it("takes the first line's position and style from its <tspan>", () => {
    const { map } = convertSvg(`<svg viewBox="0 0 3600 1800"><style>.c1{font-size:40px;fill:#ffffff;text-anchor:middle}</style>${BG}<text transform="matrix(1 0 0 1 1800 900)"><tspan x="10" y="0" class="c1">Pacific</tspan><tspan x="10" y="48" class="c1">Ocean</tspan></text></svg>`);
    expect(map.labels).toEqual([expect.objectContaining({ t: "Pacific", size: 40, f: "#ffffff", a: "middle" }), expect.objectContaining({ t: "Ocean", size: 40, f: "#ffffff", a: "middle" })]);
    expect(map.labels[0].at[0]).toBeCloseTo(1, 6);
  });

  it("says when text on a path is left out", () => {
    const { map, warnings } = labelsOf(`<path id="arc" d="M0 0 L100 0" fill="none"/><text><textPath href="#arc">Along</textPath></text>`);
    expect(map.labels).toEqual([]);
    expect(warnings.some((w) => /text on a path/.test(w))).toBe(true);
  });
});

describe("files that never end", () => {
  it("leaves out a <use> of itself", () => {
    const { map, warnings } = convertSvg(`<svg viewBox="0 0 20 10"><rect width="20" height="10" fill="#123456"/><g id="a"><rect width="2" height="2" fill="#ff0000"/><use href="#a"/><use href="#a"/></g></svg>`);
    expect(map.layers.flatMap((l) => l.items)).toHaveLength(2);
    expect(warnings.some((w) => /refers to itself/.test(w))).toBe(true);
  });

  it("refuses <use> copies that multiply past the element budget", () => {
    let defs = `<g id="g0"><rect width="1" height="1" fill="#ff0000"/></g>`;
    for (let i = 1; i <= 24; i++) defs += `<g id="g${i}"><use href="#g${i - 1}"/><use href="#g${i - 1}"/></g>`;
    const t0 = Date.now();
    expect(() => convertSvg(`<svg viewBox="0 0 20 10"><defs>${defs}</defs><use href="#g24"/></svg>`)).toThrow(/more than 2,000,000 elements/);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it("counts <use> copies hidden deep in <defs> or behind a loop", () => {
    let bomb = `<g id="g0"><rect width="1" height="1" fill="#ff0000"/></g>`;
    for (let i = 1; i <= 24; i++) bomb += `<g id="g${i}"><use href="#g${i - 1}"/><use href="#g${i - 1}"/></g>`;
    const deep = "<g>".repeat(63) + bomb + "</g>".repeat(63);
    expect(() => convertSvg(`<svg viewBox="0 0 20 10"><defs>${deep}</defs><use href="#g24"/></svg>`)).toThrow(/more than 2,000,000 elements/);
    const loop = `<g id="a"><use href="#b"/><use href="#g20"/></g><g id="b"><use href="#a"/></g>`;
    expect(() => convertSvg(`<svg viewBox="0 0 20 10"><defs>${bomb}${loop}</defs>${'<use href="#b"/>'.repeat(100)}</svg>`)).toThrow(/more than 2,000,000 elements/);
  });

  it("draws nothing for an arc to its own start, keeping the rest of the path", () => {
    const [s] = flattenPath("M0 0 L10 0 A5 5 0 0 1 10 0 L10 10 Z", 0.1);
    expect(s.pts).toEqual([[0, 0], [10, 0], [10, 10]]);
  });
});

describe("rasterize", () => {
  it("renders the vector map at the raster width with the artboard's proportions", async () => {
    const { map } = convertSvg(ILLUSTRATOR);
    const png = await rasterize(map, 720);
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([720, 360]);
    // The ocean colour at a corner, the land colour inside the square's frame.
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
    expect(px(5, 5)).toEqual([0x2b, 0x5d, 0x8a]);
    expect(px(205, 125)).toEqual([0xc9, 0xb2, 0x7c]);
    expect(px(240, 160)).toEqual([0x2b, 0x5d, 0x8a]); // the hole
  });
});

describe("processImage with an SVG upload", () => {
  const project = () => {
    const paths = contentPaths(tempDir("wge-svg-"));
    for (const d of [paths.incomingDir, paths.mapsDir, paths.publicDir]) mkdirSync(d, { recursive: true });
    return paths;
  };

  it("inspects the artboard's proportions, not its units", async () => {
    const paths = project();
    const f = path.join(paths.incomingDir, "tall.svg");
    writeFileSync(f, `<svg viewBox="0 0 100 200"><rect width="100" height="200"/></svg>`);
    const i = await inspect(f);
    expect(i.kind).toBe("svg");
    expect(i.errors.join()).toMatch(/at least as wide/);
    writeFileSync(f, `<svg viewBox="0 0 360 180"><rect width="360" height="180"/></svg>`);
    expect(await inspect(f)).toMatchObject({ kind: "svg", width: 8192, height: 4096, errors: [] });
  });

  it("writes the vector map, the textures rendered from it, and names both in the map's metadata", async () => {
    const paths = project();
    const f = path.join(paths.incomingDir, "Vector World.svg");
    writeFileSync(f, ILLUSTRATOR);
    const warned: string[] = [];
    const meta = await processImage(f, { paths, uploadedBy: "t", coast: false, onWarnings: (w) => warned.push(...w) });
    expect(meta.id).toBe("vector-world");
    expect(meta.vector).toBe(`maps/vector-world/${meta.hash}-vector.json`);
    expect([meta.width, meta.height, meta.aspect]).toEqual([8192, 4096, 2]);
    expect(Object.keys(meta.sizes)).toEqual(["1024", "2048", "4096", "8192"]);
    expect(meta.tiles).toBeUndefined();
    const vec = parseVectorMap(JSON.parse(readFileSync(path.join(paths.publicDir, meta.vector!), "utf8")));
    expect(vec?.layers.map((l) => l.n)).toEqual(["Ocean", "Land Masses", "Borders"]);
    expect(warned.some((w) => /images/.test(w))).toBe(true);
    expect(existsSync(f)).toBe(false);
    // The 1024 texture shows the ocean colour (rendered from the vector map, not the upload).
    const { data } = await sharp(path.join(paths.publicDir, meta.sizes["1024"]!)).raw().toBuffer({ resolveWithObject: true });
    expect(Math.abs(data[0] - 0x2b) + Math.abs(data[1] - 0x5d) + Math.abs(data[2] - 0x8a)).toBeLessThan(12);
    // A re-upload as an image drops the vector map (and its file).
    const png = path.join(paths.incomingDir, "vector-world.png");
    await sharp({ create: { width: 2048, height: 1024, channels: 3, background: "#336699" } }).png().toFile(png);
    const next = await processImage(png, { paths, uploadedBy: "t", coast: false });
    expect(next.vector).toBeUndefined();
    expect(existsSync(path.join(paths.publicDir, meta.vector!))).toBe(false);
  }, 60_000);
});
