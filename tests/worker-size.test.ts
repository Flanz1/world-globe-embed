/**
 * The checks that keep a schema failure cheap (worker/src/http.ts): sizeProblem before the schema, schemaError's one
 * pass over the errors, and the generated validators gathering errors in linear time (scripts/build-worker-validators.ts).
 * The same hardening as fantasy-timeline's PR #50, with this repository's lists.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_VERTICES } from "../src/shared/geo.ts";
import { PROVINCE_BORDER_MAX } from "../src/shared/region.ts";
import { VALIDATORS_FILE, finishErrors } from "../scripts/build-worker-validators.ts";
import { ROOT } from "../scripts/lib/paths.ts";
import { SCHEMAS } from "../scripts/lib/schemas.ts";
import { validateCategories, validateRegion } from "../worker/src/generated/validators.js";
import { GEOMETRY_ITEMS, MAX_DEPTH, MAX_ENTRIES, MAX_FIELDS, MAX_ITEMS, MAX_KEYS, MAX_SCHEMA_ERRORS, schemaError, sizeProblem } from "../worker/src/http.ts";

const read = (p: string): unknown => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
const FILE = "content/regions/x.json";

/** A schema-valid region with this geometry and these extra properties. */
const region = (coordinates: unknown, extra: Record<string, unknown> = {}, type = "MultiPolygon") => ({
  type: "Feature",
  id: "x",
  properties: { slot: "aerthos", map: "globe-map", color: "#5881ad", ...extra },
  geometry: { type, coordinates },
});

/** A closed ring of `n` vertices (n + 1 positions), counter-clockwise round (lon, lat). */
const ring = (n: number, lon = 0, lat = 0): number[][] => {
  const r = Array.from({ length: n }, (_, i) => [lon + Math.cos((2 * Math.PI * i) / n) * 0.01, lat + Math.sin((2 * Math.PI * i) / n) * 0.01]);
  return [...r, r[0]];
};

describe("sizeProblem", () => {
  it("passes every real file in content/", () => {
    const files: string[] = [];
    const scan = (dir: string) => {
      for (const f of readdirSync(path.join(ROOT, dir))) {
        const p = `${dir}/${f}`;
        if (statSync(path.join(ROOT, p)).isDirectory()) scan(p);
        else if (f.endsWith(".json")) files.push(p);
      }
    };
    scan("content");
    expect(files.length).toBeGreaterThan(100);
    for (const f of files) expect(sizeProblem(read(f)), f).toBeNull();
  });

  it("holds each list the schemas know to its cap, wherever it is", () => {
    const legend = (n: number) => Array.from({ length: n }, () => ({ label: "a", color: "#123456" }));
    expect(sizeProblem(region([], { legend: legend(MAX_ITEMS.legend) }))).toBeNull();
    expect(sizeProblem(region([], { legend: legend(MAX_ITEMS.legend + 1) }))).toBe(`properties.legend has more than ${MAX_ITEMS.legend} entries`);
    expect(sizeProblem({ users: [{ id: 1, login: "a", permissions: Array(21).fill("maps") }] })).toBe("users.0.permissions has more than 20 entries");
    expect(sizeProblem({ categories: Array(201).fill({}) })).toBe("categories has more than 200 entries");
    // A list in a list's item, under a field name of another file's list: "regions" is a category's list and a layer group's.
    expect(sizeProblem(region([], { layerGroups: [{ name: "a", regions: Array(MAX_ITEMS.regions + 1).fill({ id: "b" }) }] }))).toBe(
      `properties.layerGroups.0.regions has more than ${MAX_ITEMS.regions} entries`,
    );
  });

  it("holds each object to MAX_KEYS fields, and the slots map to its own", () => {
    const fields = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 1]));
    expect(sizeProblem({ properties: fields(MAX_KEYS) })).toBeNull();
    expect(sizeProblem({ properties: fields(MAX_KEYS + 1) })).toBe(`properties has more than ${MAX_KEYS} fields`);
    expect(sizeProblem(fields(MAX_KEYS + 1))).toBe(`(top level) has more than ${MAX_KEYS} fields`);
    const slots = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`s${i}`, { map: "m" }]));
    expect(sizeProblem({ slots: slots(MAX_FIELDS.slots) })).toBeNull();
    expect(sizeProblem({ slots: slots(MAX_FIELDS.slots + 1) })).toBe(`slots has more than ${MAX_FIELDS.slots} fields`);
  });

  it(`counts nothing deeper than ${MAX_DEPTH} levels`, () => {
    const nest = (levels: number, inner: unknown): unknown => (levels === 0 ? inner : { a: nest(levels - 1, inner) });
    const big = { legend: Array(MAX_ITEMS.legend + 1).fill(0) };
    // The list's field is at depth `levels` and the list itself one deeper.
    expect(sizeProblem(nest(MAX_DEPTH - 1, big))).toMatch(/has more than 192 entries$/);
    expect(sizeProblem(nest(MAX_DEPTH, big))).toBeNull();
  });

  it(`refuses more than ${MAX_ENTRIES} list entries and fields in all`, () => {
    // 20 categories of 5,000 regions: each list is under its cap, together they are not.
    const categories = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, regions: Array(5000).fill("r") }));
    expect(sizeProblem({ categories: categories(19) })).toBeNull();
    expect(sizeProblem({ categories: categories(20) })).toBe(`(top level) has more than ${MAX_ENTRIES} list entries and fields in all`);
  });

  it("skips lists and objects under a field no schema knows: the schema refuses those without looking inside", () => {
    expect(sizeProblem({ bogus: Array(1_000_000).fill([1, 2]) })).toBeNull();
    expect(sizeProblem({ bogus: Array(1000).fill({ legend: Array(1000).fill(0) }) })).toBeNull();
    // Nor a list in a list that isn't geometry (a part label must be text).
    expect(sizeProblem(region([], { partLabels: [Array(1_000_000).fill(0)] }))).toBeNull();
    // Nor an object in a geometry list.
    expect(sizeProblem(region([{ a: Array(1_000_000).fill(0) }]))).toBeNull();
  });

  describe("geometry", () => {
    it("counts a position once, not its numbers, and the lists inside a geometry list", () => {
      // Two rings of 45,000 vertices: 90,000 positions (270,000 if their numbers counted, as the timeline counts).
      expect(sizeProblem(region([[ring(45_000)], [ring(45_000)]]))).toBeNull();
      // A ring over the most positions a ring may have.
      expect(sizeProblem(region([[ring(MAX_VERTICES + 1)]]))).toBe(`geometry.coordinates.0.0 has more than ${MAX_VERTICES + 1} entries`);
      expect(sizeProblem(region([ring(MAX_VERTICES + 1)], {}, "Polygon"))).toBe(`geometry.coordinates.0 has more than ${MAX_VERTICES + 1} entries`);
      // Rings over the budget, though each is small.
      expect(sizeProblem(region([Array(30_000).fill(ring(3))]))).toBe(`(top level) has more than ${MAX_ENTRIES} list entries and fields in all`);
      // A province border over the schema's maxItems for one line, and over its 500 lines.
      const line = (n: number) => Array.from({ length: n }, (_, i) => [i / n, 0]);
      expect(sizeProblem(region([], { provinceBorders: [line(PROVINCE_BORDER_MAX + 1)] }))).toBe(`properties.provinceBorders.0 has more than ${PROVINCE_BORDER_MAX} entries`);
      expect(sizeProblem(region([], { provinceBorders: Array(501).fill(line(2)) }))).toBe("properties.provinceBorders has more than 500 entries");
    });

    it(`passes a region at MAX_VERTICES (${MAX_VERTICES}) in 5,600 rings with every other list full, as the schema does`, () => {
      // 5,600 parts of 12 or 13 vertices: 70,000 vertices.
      const parts = Array.from({ length: 5600 }, (_, i) => [ring(i < 2800 ? 12 : 13, (i % 70) * 2 - 70, Math.floor(i / 70) - 40)]);
      expect(parts.reduce((n, p) => n + p[0].length - 1, 0)).toBe(MAX_VERTICES);
      const full = <T>(n: number, v: (i: number) => T) => Array.from({ length: n }, (_, i) => v(i));
      const id = (i: number) => `r${i}`;
      const props = {
        name: "Big",
        legend: full(96, () => ({ label: "a", color: "#123456" })),
        partLegend: full(1000, () => 0),
        partLabels: full(1000, () => "a"),
        partLabelHidden: full(1000, () => false),
        partContested: full(1000, () => -1),
        partOccupied: full(1000, () => false),
        partLocked: full(1000, () => false),
        linked: full(23, id),
        linkedNames: { legendTitle: "a", colorLabel: "b", legend: full(192, () => ({ color: "#123456", from: "a", label: "b" })) },
        layerGroups: full(8, (g) => ({ name: `g${g}`, on: true, fill: 0.5, regions: full(16, (i) => ({ id: id(i), label: "a" })) })),
        under: full(8, (i) => ({ id: id(i), label: "a", on: true, fill: 0.5 })),
        pinLegend: { title: "Pins", kinds: { city: "a", town: "a", fortress: "a", port: "a", temple: "a", ruin: "a", battle: "a", landmark: "a", mountain: "a", other: "a" } },
        provinceBorders: full(500, (l) => full(PROVINCE_BORDER_MAX / 500, (i) => [l / 10 - 25, i / 10])),
      };
      const big = region(parts, props);
      expect(validateRegion(big), JSON.stringify(validateRegion.errors?.slice(0, 3))).toBe(true);
      expect(sizeProblem(big)).toBeNull();
      expect(schemaError(validateRegion, big, FILE)).toBeNull();
    });
  });
});

describe("schemaError", () => {
  it("answers a body too big to check as a schema failure of one line", () => {
    const bad = schemaError(validateCategories, { categories: Array(201).fill({}) }, "content/categories.json");
    expect(bad).toEqual({
      message: "content/categories.json doesn't match its schema: categories has more than 200 entries.",
      errors: ["content/categories.json: categories has more than 200 entries"],
    });
  });

  it("refuses 20,000 bad legend entries by their size, without running the schema", () => {
    const body = region([], { legend: Array(20_000).fill({ label: 1, color: 2, x: 3 }) });
    expect(schemaError(validateRegion, body, FILE)?.errors).toEqual([`${FILE}: properties.legend has more than ${MAX_ITEMS.legend} entries`]);
  });

  it("lists the first errors of a body failing in 60,000 places, counts them all and lets them go", () => {
    // 20,000 rings of one position out of range: each fails in 3 places (too few positions, and both numbers), and each
    // ring's errors are gathered from a referenced schema (the path that was quadratic).
    const body = region(Array(20_000).fill([[999, 999]]), {}, "Polygon");
    expect(sizeProblem(body)).toBeNull();
    const bad = schemaError(validateRegion, body, FILE)!;
    expect(bad.errors).toHaveLength(MAX_SCHEMA_ERRORS);
    expect(bad.errors[0]).toBe(`${FILE}: geometry.coordinates.0 has fewer than 4 positions; a ring needs at least 4 (3 corners plus the first one repeated at the end)`);
    expect(bad.message).toMatch(/, and 59999 more problems\.$/);
    expect(validateRegion.errors).toBeNull();
  });
});

describe("generated validators", () => {
  it("gather a referenced schema's errors with appendErrors, never by copying the list", () => {
    const code = readFileSync(VALIDATORS_FILE, "utf8");
    expect(code).toContain("const appendErrors = (into, more) => {");
    expect(code).toMatch(/vErrors = appendErrors\(vErrors, validate\d+\.errors\);/);
    expect(code).not.toContain(".concat(");
  });

  it("are refused when Ajv gathers errors in a form appendErrors doesn't replace", () => {
    const known = "if(!(validate3(x))){\nvErrors = vErrors === null ? validate3.errors : vErrors.concat(validate3.errors);\n}";
    expect(finishErrors(known)).toBe("if(!(validate3(x))){\nvErrors = appendErrors(vErrors, validate3.errors);\n}");
    expect(() => finishErrors("vErrors = vErrors.concat(validate3.errors);")).toThrow(/gather errors in a new way/);
    expect(() => finishErrors("vErrors = vErrors === null ? validate3.errors : [...vErrors, ...validate3.errors];")).toThrow(/gather errors in a new way/);
    expect(() => finishErrors('const f = require("ajv/dist/runtime/uri");')).toThrow(/require\(\) something new/);
  });
});

describe("the caps match the schemas", () => {
  /** Every property of every schema that is a list, with its maxItems and whether it holds lists itself. */
  const lists: { file: string; name: string; maxItems?: number; nested: boolean }[] = [];
  const maps: { file: string; name: string }[] = [];
  for (const file of Object.values(SCHEMAS)) {
    const schema = read(`schema/${file}`) as Record<string, unknown>;
    const resolve = (s: unknown): Record<string, unknown> => {
      const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
      return typeof o.$ref === "string" ? resolve(o.$ref.slice(2).split("/").reduce<unknown>((n, k) => (n as Record<string, unknown>)[k], schema)) : o;
    };
    const isList = (s: Record<string, unknown>) => s.type === "array" || "items" in s || "prefixItems" in s;
    const visit = (s: unknown, name: string): void => {
      if (!s || typeof s !== "object") return;
      if (Array.isArray(s)) return s.forEach((x) => visit(x, name));
      const o = s as Record<string, unknown>;
      const r = resolve(o);
      if (name && isList(r)) lists.push({ file, name, maxItems: r.maxItems as number | undefined, nested: isList(resolve(r.items)) });
      if (name && r.type === "object" && r.additionalProperties && typeof r.additionalProperties === "object") maps.push({ file, name });
      for (const [k, v] of Object.entries(o)) {
        if (k === "properties") for (const [pk, pv] of Object.entries(v as object)) visit(pv, pk);
        else visit(v, k === "items" || k === "prefixItems" || k === "additionalProperties" || k === "$defs" ? "" : name);
      }
    };
    visit(schema, "");
  }

  it("found the schemas' lists", () => {
    expect(lists.map((l) => l.name)).toEqual(expect.arrayContaining(["users", "categories", "legend", "coordinates", "provinceBorders", "months", "travel"]));
  });

  it.each(lists.map((l) => [`${l.file} ${l.name}`, l] as const))("%s has a cap at least its schema's maxItems", (_, l) => {
    expect(MAX_ITEMS[l.name], l.name).toBeDefined();
    if (l.maxItems !== undefined) expect(MAX_ITEMS[l.name]).toBeGreaterThanOrEqual(l.maxItems);
    // A list of lists is geometry: the lists inside it are counted too.
    if (l.nested) expect(GEOMETRY_ITEMS[l.name], l.name).toBeDefined();
  });

  it("gives every map (an object of any field names) its own field cap", () => {
    expect(maps.length).toBeGreaterThan(0);
    for (const m of maps) expect(MAX_FIELDS[m.name], `${m.file} ${m.name}`).toBeDefined();
  });
});
