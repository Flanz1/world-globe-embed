/** src/shared/ids.ts: what ID_PATTERN takes, and that every id pattern in schema/*.schema.json is the same one. */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ID_PATTERN } from "../src/shared/ids.ts";

const SCHEMA_DIR = path.join(import.meta.dirname, "../schema");

/** Every "pattern" string in a schema file, at any depth. */
function patterns(v: unknown, out: string[] = []): string[] {
  if (Array.isArray(v)) for (const x of v) patterns(x, out);
  else if (v && typeof v === "object")
    for (const [k, x] of Object.entries(v)) {
      if (k === "pattern" && typeof x === "string") out.push(x);
      else patterns(x, out);
    }
  return out;
}

describe("ID_PATTERN", () => {
  it("takes lowercase letters, digits and dashes, 1 to 64 long, not starting with a dash", () => {
    for (const ok of ["a", "0", "kings-road", "a-", "x".repeat(64), "r2-d2"]) expect(ID_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ["", "-a", "A", "a_b", "a b", "a.json", "../x", "x".repeat(65), "é", "a\n"]) expect(ID_PATTERN.test(bad), JSON.stringify(bad)).toBe(false);
  });

  it("is the pattern the schemas give every id", () => {
    const ids = readdirSync(SCHEMA_DIR)
      .filter((f) => f.endsWith(".schema.json"))
      .flatMap((f) => patterns(JSON.parse(readFileSync(path.join(SCHEMA_DIR, f), "utf8"))))
      .filter((p) => p.startsWith("^[a-z0-9]"));
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids)).toEqual(new Set([ID_PATTERN.source]));
  });
});
