import { describe, expect, it } from "vitest";
import { base64ToBytes, type GitHub } from "../src/admin/github.ts";
import { ANN, client, head, mock, OWNER, region, SIMON, useAdminApi } from "./worker-harness.ts";

/**
 * The admin page's requests (src/admin/github.ts) leave caching to the admin API's answers, so the browser can reuse
 * its preflights. That is only safe while every answer that can change says "no-store" itself.
 */
useAdminApi();

const HASHED = /\/git\/(blobs|trees)\/[0-9a-f]{40}$/;

describe("what the browser may keep", () => {
  it("is only what is named by its hash, for everything the page asks the admin API", async () => {
    const seen: { what: string; asked: RequestCache | undefined; answer: string | null; status: number }[] = [];
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = await inner(input, init);
      seen.push({ what: `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`, asked: init?.cache, answer: r.headers.get("Cache-Control"), status: r.status });
      return r;
    }) as typeof fetch;
    const gh = await client(OWNER);
    const ann = await client(ANN);
    const path = "content/regions/ann-land.json";
    const feature = JSON.parse(region("simon-land", SIMON, ANN)) as unknown;
    const sent = await ann.suggest("simon-land", feature, "moved");
    const note = await gh.addComment("ann-land", "Here?", 1, 1);
    // Every read the client has, and one that is refused.
    const reads: Record<Exclude<ReadsOf<GitHub>, "whoAmI">, () => Promise<unknown>> = {
      lookupUser: () => gh.lookupUser("carto-ann"),
      waiting: () => gh.waiting(),
      suggestions: () => gh.suggestions(),
      suggestion: () => gh.suggestion(sent.id),
      comments: () => gh.comments("ann-land"),
      readText: () => gh.readText(path),
      readFile: () => gh.readFile(path),
      fileSha: () => gh.fileSha(path, head()),
      lastCommit: () => gh.lastCommit(path),
      history: () => gh.history({ path }),
      readFileAt: () => gh.readFileAt(path, head()!),
      listTree: () => gh.listTree("content/regions"),
      readBlob: async () => gh.readBlob((await gh.fileSha(path))!),
      listDir: () => gh.listDir("content/maps"),
      latestRuns: () => gh.latestRuns(),
    };
    for (const read of Object.values(reads)) await read();
    expect(await gh.fileSha("content/regions/nowhere.json")).toBeNull();
    await gh.setCommentStatus(note.id, "resolved");
    await gh.commit("Change ann-land", async () => [{ path, content: region("ann-land", ANN, OWNER, { name: "Ann's" }) }]);
    expect(mock.read("main", path)).toContain("Ann's");

    expect(seen.length).toBeGreaterThan(25);
    expect(seen.filter((x) => x.asked !== undefined)).toEqual([]);
    const loose = seen.filter((x) => x.answer !== "no-store");
    expect(loose.length).toBeGreaterThan(0);
    for (const x of loose) {
      expect(x.what).toMatch(HASHED);
      expect(x.answer).toBe("private, max-age=31536000, immutable");
    }
  });
});

/** The client's methods that read (what a new one adds to the list above). */
type ReadsOf<T> = Exclude<{ [K in keyof T]: T[K] extends (...a: never[]) => Promise<unknown> ? K : never }[keyof T], "refreshSession" | "request" | "createBlob" | "savePrefs" | "dismissWaiting" | "suggest" | "decideSuggestion" | "removeSuggestion" | "addComment" | "setCommentStatus" | "removeComment" | "commit">;

describe("base64 from GitHub", () => {
  const text = "Ærø, 地図, 🗺️\n".repeat(400);
  // GitHub breaks its base64 into lines.
  const lines = Buffer.from(text, "utf8").toString("base64").replace(/(.{60})/g, "$1\n") + "\n";
  const native = (Uint8Array as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;

  it("decodes the same with and without the browser's own decoder", () => {
    // Stands in for the decoder where Node hasn't got one yet.
    const own = native ?? ((s: string) => new Uint8Array(Buffer.from(s, "base64")));
    for (const decode of [own, null]) expect(new TextDecoder().decode(base64ToBytes(lines, decode))).toBe(text);
    expect(base64ToBytes("")).toEqual(new Uint8Array());
  });
});
