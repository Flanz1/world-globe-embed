import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { codeOnly, region, verdict } from "../scripts/check-copies.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("hand-kept copies: the code compared", () => {
  it("leaves out comments that start a line, blank lines and trailing spaces", () => {
    const a = ["/**", " * Ours.", " */", "const a = 1;   ", "", "// note", "  // indented note", "const b = 2;"];
    const b = ["// Theirs, two lines", "// of header.", "const a = 1;", "/* one-line block */", "const b = 2;"];
    expect(codeOnly(a)).toBe("const a = 1;   \nconst b = 2;");
    expect(region(a.join("\n"))?.code).toBe(region(b.join("\n"))?.code);
  });

  it("keeps code after a block's end and comments at the end of a code line", () => {
    expect(codeOnly(["/* lead */ const a = 1;", "const b = 2; // why"])).toBe(" const a = 1;\nconst b = 2; // why");
    expect(region("const url = 'https://example.test'; // x")?.code).toBe("const url = 'https://example.test'; // x");
  });

  it("a change in code is still a difference", () => {
    expect(region("// h\nconst a = 1;")?.code).not.toBe(region("// h\nconst a = 2;")?.code);
  });

  it("reads 'last compared at' from a whole file's copy header, not from other comments", () => {
    const text = "/** Theme. */\n/**\n * Hand-kept copy; last compared at 22c4fce (other#44).\n */\nexport const x = 1;\n// last compared at deadbee\n";
    expect(region(text)).toEqual({ code: "export const x = 1;", compared: "22c4fce", line: 1 });
    expect(region("export const x = 1;")?.compared).toBeNull();
  });

  it("finds one function, its code and the header right above it", () => {
    const text = [
      "import x from 'y';",
      "",
      "// Copied as f in other/file.ts, kept by hand; last compared at abc1234 (other#1).",
      "// Known difference: none.",
      "export async function f(a: number): Promise<number> {",
      "  // why",
      "  return a + 1;",
      "}",
      "",
      "export function g() {}",
    ].join("\n");
    expect(region(text, "f")).toEqual({
      code: "export async function f(a: number): Promise<number> {\n  return a + 1;\n}",
      compared: "abc1234",
      line: 5,
    });
    expect(region("export const f = () => {\n  return 1;\n};", "f")?.code).toBe("export const f = () => {\n  return 1;\n};");
    expect(region(text, "missing")).toBeNull();
    expect(region("function f() {\n  return 1;", "f")).toBeNull();
  });

  it("a name matches whole words only", () => {
    expect(region("function fx() {\n}\nfunction f() {\n}", "f")?.line).toBe(3);
  });
});

describe("hand-kept copies: the verdict", () => {
  const copy = { path: "worker/src/http.ts", name: "f", other: "worker/src/http.ts", repo: "Owner/other" };
  const at = (code: string, compared: string | null = null) => ({ code, compared, line: 1 });

  it("identical is ok, whatever the header says", () => {
    expect(verdict(copy, at("a"), at("a"), null).level).toBe("ok");
  });
  it("a difference unchanged since 'last compared at' is a notice", () => {
    const v = verdict(copy, at("a", "abc1234"), at("b"), at("b"));
    expect(v.level).toBe("notice");
    expect(v.text).toContain("abc1234");
  });
  it("a twin that changed since then is a warning", () => {
    expect(verdict(copy, at("a", "abc1234"), at("c"), at("b")).level).toBe("warning");
  });
  it("a difference without a commit to compare against is a warning", () => {
    expect(verdict(copy, at("a"), at("b"), null).level).toBe("warning");
    expect(verdict(copy, at("a", "abc1234"), at("b"), null).level).toBe("warning");
  });
  it("a missing copy or twin is a warning", () => {
    expect(verdict(copy, null, at("a"), null).text).toContain("hand-kept-copies.json");
    expect(verdict(copy, at("a"), null, null).text).toContain("wasn't found");
  });
});

describe("hand-kept copies: the list", () => {
  const list = JSON.parse(readFileSync(path.join(ROOT, "scripts/hand-kept-copies.json"), "utf8")) as {
    repo: string;
    branch: string;
    copies: { path: string; name?: string; other?: string }[];
  };

  it("names copies that are here, each with a header that says it is a hand-kept copy", () => {
    expect(list.repo).toMatch(/^[\w-]+\/[\w-]+$/);
    for (const c of list.copies) {
      const text = readFileSync(path.join(ROOT, c.path), "utf8");
      const r = region(text, c.name);
      expect(r, `${c.path} ${c.name ?? ""}`).not.toBeNull();
      expect(text, c.path).toMatch(/hand-kept copy|kept by hand/i);
    }
  });

  it("lists each copy once", () => {
    const keys = list.copies.map((c) => `${c.path}#${c.name ?? ""}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
