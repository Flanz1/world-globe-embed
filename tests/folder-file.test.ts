import { afterAll, describe, expect, it } from "vitest";
import type { GitHub } from "../src/admin/github.ts";
import type { FolderFile } from "../src/admin/folder-dialogs.ts";

// The admin modules read the page address and listen on window when they load.
const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, window: g.window };
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.window = new EventTarget();
afterAll(() => void Object.assign(g, saved));
const { GitHubError } = await import("../src/admin/github.ts");
const { readFolderFile } = await import("../src/admin/folder-dialogs.ts");

type F = { categories: string[] };
const file = { path: "content/categories.json", empty: (): F => ({ categories: [] }), valid: (f: F) => Array.isArray(f?.categories) } as FolderFile<F>;
const reading = (r: () => Promise<string>) => ({ readText: r }) as unknown as GitHub;

describe("reading a folder file", () => {
  it("reads a good file", async () => {
    expect(await readFolderFile(file, reading(async () => '{"categories":["a"]}'))).toEqual({ categories: ["a"] });
  });
  it("a missing file (404) is empty", async () => {
    expect(await readFolderFile(file, reading(async () => Promise.reject(new GitHubError(404, "Not Found"))))).toEqual({ categories: [] });
  });
  // A save edits what this returns and writes it back: an empty stand-in would wipe every folder.
  it("refuses a file it can't read or parse instead of starting empty", async () => {
    await expect(readFolderFile(file, reading(async () => Promise.reject(new TypeError("Failed to fetch"))))).rejects.toThrow("Failed to fetch");
    await expect(readFolderFile(file, reading(async () => Promise.reject(new GitHubError(500, "Server error"))))).rejects.toThrow("Server error");
    await expect(readFolderFile(file, reading(async () => "{not json"))).rejects.toThrow(/isn't valid JSON/);
    await expect(readFolderFile(file, reading(async () => '{"folders":[]}'))).rejects.toThrow(/doesn't look like a folder file/);
  });
});
