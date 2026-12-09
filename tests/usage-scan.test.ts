import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchPrevious, refreshUsage, scanSite, withTimeout, type Fetcher } from "../scripts/lib/usage-scan.ts";
import type { UsageFile } from "../src/shared/usage.ts";

/** A small Quartz content index (tests/fixtures/wiki-content-index.json): four notes, one of them gone from the repository, a folder page Quartz made and a tag page. */
const INDEX = fs.readFileSync("tests/fixtures/wiki-content-index.json", "utf8");
const SITE = "https://wiki.example.test";
const RAW = "https://raw.githubusercontent.com/LoopSimon/Garmeley/HEAD/";

const iframe = (q: string) => `Text.\n\n<iframe src="https://editor.garmeley.com/v/inara/?${q}" width="100%" height="480"></iframe>\n`;

/** The notes' Markdown in the fixture's repository (the gate note and the folder page are missing: a 404). */
const MARKDOWN: Record<string, string | number> = {
  "Nation Entries/Vihr.md": `# Vihr\n\n${iframe("region=vihr&view=flat")}`,
  "Politics/Treaty of Uhl.md": iframe("regions=a,b") + `See [the pins](https://editor.garmeley.com/v/inara/?pins=holy-sites).\n`,
  "Glossary.md": "No embeds here, only https://editor.garmeley.com/ itself.\n",
};

/** A fake wiki: its content index on the site, and each note's Markdown on GitHub's raw host. */
function fakeWiki(index = INDEX, markdown = MARKDOWN, calls: string[] = []): Fetcher {
  return async (url) => {
    calls.push(url);
    if (url === `${SITE}/static/contentIndex.json`) return new Response(index);
    if (url.startsWith(RAW)) {
      const v = markdown[decodeURIComponent(url.slice(RAW.length))];
      if (v === undefined) return new Response("404: Not Found", { status: 404 });
      return typeof v === "number" ? new Response("", { status: v }) : new Response(v);
    }
    return new Response("", { status: 404 });
  };
}

/** A content index with `n` notes N0.md … N<n-1>.md. */
const indexOf = (n: number) => JSON.stringify(Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}`, { slug: `n${i}`, filePath: `N${i}.md`, title: `N${i}` }])));

describe("scanSite", () => {
  it("lists the notes from the content index, reads each one's Markdown and keeps the ones with embeds", async () => {
    const calls: string[] = [];
    const f = await scanSite({ siteUrl: `${SITE}/`, fetcher: fakeWiki(INDEX, MARKDOWN, calls), now: () => new Date("2026-12-05T10:00:00Z") });
    expect(f.generated).toBe("2026-12-05T10:00:00.000Z");
    expect(f.site).toBe(SITE);
    // Three notes read: the tag page has no file, the folder page isn't in the repository (skipped), and the gate note is gone
    // from it (a failure, within the limit).
    expect(f.scanned).toBe(3);
    expect(f.notes.map((n) => [n.path, n.title, n.url, n.embeds.map((e) => e.url)])).toEqual([
      ["Nation Entries/Vihr.md", "Vihr", `${SITE}/nation-entries/vihr`, ["https://editor.garmeley.com/v/inara/?region=vihr&view=flat"]],
      ["Politics/Treaty of Uhl.md", "The Treaty of Uhl", `${SITE}/politics/treaty-of-uhl`, ["https://editor.garmeley.com/v/inara/?regions=a,b", "https://editor.garmeley.com/v/inara/?pins=holy-sites"]],
    ]);
    expect(f.notes[0].embeds[0]).toMatchObject({ slot: "inara", region: "vihr", view: "flat" });
    expect(calls.filter((c) => c.startsWith(RAW)).map((c) => decodeURIComponent(c.slice(RAW.length))).sort()).toEqual([
      "Cities & Wonders/Old Gate.md",
      "Glossary.md",
      "Nation Entries/Vihr.md",
      "Politics/Treaty of Uhl.md",
      "Politics/index.md",
    ]);
    // Paths are encoded part by part.
    expect(calls).toContain(`${RAW}Cities%20%26%20Wonders/Old%20Gate.md`);
  });

  it("reads another repository or commit when asked", async () => {
    const calls: string[] = [];
    await scanSite({ siteUrl: SITE, repo: "o/r", ref: "abc123", fetcher: async (u) => (calls.push(u), u.endsWith("contentIndex.json") ? new Response(indexOf(1)) : new Response("")) });
    expect(calls).toContain("https://raw.githubusercontent.com/o/r/abc123/N0.md");
  });

  it("retries a note that fails once", async () => {
    let tries = 0;
    const base = fakeWiki();
    const f = await scanSite({ siteUrl: SITE, pause: 1, fetcher: async (u, i) => (u.endsWith("/Vihr.md") && tries++ === 0 ? new Response("", { status: 503 }) : base(u, i)) });
    expect(f.notes).toHaveLength(2);
  });

  it("fails when too many notes can't be read", async () => {
    const md = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`N${i}.md`, i < 6 ? 500 : iframe("region=a")]));
    await expect(scanSite({ siteUrl: SITE, fetcher: fakeWiki(indexOf(10), md), pause: 1, tries: 1 })).rejects.toThrow(/Couldn't read/);
  });

  it("tolerates a note or two that stay unreadable", async () => {
    const md = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`N${i}.md`, i === 3 ? 500 : iframe("region=a")]));
    const f = await scanSite({ siteUrl: SITE, fetcher: fakeWiki(indexOf(100), md), pause: 1, tries: 1 });
    expect(f.notes).toHaveLength(99);
    expect(f.scanned).toBe(99);
  });

  it("fails clearly when the wiki isn't a Quartz site or its index can't be read", async () => {
    await expect(scanSite({ siteUrl: SITE, pause: 1, fetcher: async () => new Response("<html></html>") })).rejects.toThrow(/isn't JSON/);
    await expect(scanSite({ siteUrl: SITE, pause: 1, fetcher: async () => new Response("down", { status: 500 }) })).rejects.toThrow(/content index answered 500/);
    await expect(scanSite({ siteUrl: SITE, pause: 1, fetcher: async () => new Response("[]") })).rejects.toThrow(/isn't what Quartz writes/);
    await expect(scanSite({ siteUrl: SITE, pause: 1, fetcher: async () => new Response("{}") })).rejects.toThrow(/lists no notes/);
  });

  it("retries the content index", async () => {
    let tries = 0;
    const base = fakeWiki();
    const f = await scanSite({ siteUrl: SITE, pause: 1, fetcher: async (u, i) => (u.endsWith("/contentIndex.json") && tries++ === 0 ? new Response("", { status: 502 }) : base(u, i)) });
    expect(tries).toBe(2);
    expect(f.notes).toHaveLength(2);
  });

  it("fails when the notes aren't in the repository (renamed, private, or another layout), rather than finding no embeds", async () => {
    await expect(scanSite({ siteUrl: SITE, fetcher: fakeWiki(indexOf(10), {}) })).rejects.toThrow(/^Couldn't read (\d+) of 10 notes \(\1 of them aren't in LoopSimon\/Garmeley@HEAD\)$/);
    // Folder pages alone may be missing.
    const folders = JSON.stringify(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i}`, { slug: `f${i}/index`, filePath: `F${i}/index.md` }])));
    const md = { "F0/index.md": iframe("region=a") };
    const f = await scanSite({ siteUrl: SITE, fetcher: fakeWiki(JSON.stringify({ ...JSON.parse(folders), n: { slug: "n", filePath: "N.md" } }), { ...md, "N.md": "x" }) });
    expect(f.scanned).toBe(2);
    expect(f.notes.map((n) => n.path)).toEqual(["F0/index.md"]);
  });

  it("skips index entries that aren't Markdown files in the repository", async () => {
    const odd = JSON.stringify({ a: { slug: "a", filePath: "../secret.md" }, b: { slug: "b", filePath: "Media/map.png" }, c: { slug: "c", filePath: "C.md" } });
    const f = await scanSite({ siteUrl: SITE, fetcher: fakeWiki(odd, { "C.md": iframe("region=c") }) });
    expect(f.scanned).toBe(1);
    expect(f.notes.map((n) => [n.title, n.url])).toEqual([["C", `${SITE}/c`]]);
  });

  it("sends a generic User-Agent and never more than `concurrency` requests at once", async () => {
    let live = 0;
    let most = 0;
    const agents = new Set<string>();
    const base = fakeWiki(indexOf(12), Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`N${i}.md`, iframe("region=a")])));
    await scanSite({
      siteUrl: SITE,
      concurrency: 2,
      fetcher: async (u, i) => {
        agents.add(String((i?.headers as Record<string, string>)?.["User-Agent"]));
        live++;
        most = Math.max(most, live);
        await new Promise((r) => setTimeout(r, 2));
        live--;
        return base(u, i);
      },
    });
    expect(most).toBeLessThanOrEqual(2);
    expect([...agents]).toEqual(["embed-usage-scan/1.0"]);
  });
});

const usage = (generated: string, n = 1): UsageFile => ({ version: 1, generated, site: "s", scanned: 5, notes: Array.from({ length: n }, (_, i) => ({ path: `N${i}.md`, title: `N${i}`, url: "u", embeds: [] })) });

describe("refreshUsage", () => {
  const now = () => new Date("2026-12-05T12:00:00Z");
  const fresh = usage("2026-12-05T12:00:00Z", 2);

  it("scans by default", async () => {
    const r = await refreshUsage({ scan: async () => fresh, previous: async () => usage("2026-12-05T11:59:00Z"), maxAgeHours: 0, now });
    expect(r).toMatchObject({ source: "scanned", file: fresh });
  });
  it("keeps a recent previous file without reading any note", async () => {
    let scanned = false;
    const prev = usage("2026-12-05T08:00:00Z");
    const r = await refreshUsage({ scan: async () => ((scanned = true), fresh), previous: async () => prev, maxAgeHours: 12, now });
    expect(r).toMatchObject({ source: "kept", file: prev });
    expect(scanned).toBe(false);
  });
  it("scans when the previous file is too old or missing", async () => {
    expect((await refreshUsage({ scan: async () => fresh, previous: async () => usage("2026-12-01T00:00:00Z"), maxAgeHours: 12, now })).source).toBe("scanned");
    expect((await refreshUsage({ scan: async () => fresh, previous: async () => null, maxAgeHours: 12, now })).source).toBe("scanned");
  });
  it("falls back to the previous file when the wiki can't be read", async () => {
    const prev = usage("2026-12-01T00:00:00Z");
    const r = await refreshUsage({ scan: async () => Promise.reject(new Error("The site answered 503")), previous: async () => prev, maxAgeHours: 0, now });
    expect(r).toEqual({ source: "previous", file: prev, warning: "The site answered 503" });
  });
  it("publishes nothing when there is nothing to fall back to, and never throws", async () => {
    const r = await refreshUsage({ scan: async () => Promise.reject(new Error("offline")), previous: async () => Promise.reject(new Error("also offline")), maxAgeHours: 0, now });
    expect(r).toEqual({ source: "none", file: null, warning: "offline" });
  });
});

describe("fetchPrevious", () => {
  it("reads the live file, and is null for a 404 or a file that isn't one", async () => {
    expect((await fetchPrevious("https://x.test/usage.json", async () => new Response(JSON.stringify(usage("2026-12-05T12:00:00Z")))))?.version).toBe(1);
    expect(await fetchPrevious("https://x.test/usage.json", async () => new Response("", { status: 404 }))).toBeNull();
    expect(await fetchPrevious("https://x.test/usage.json", async () => new Response("<html>"))).toBeNull();
    expect(await fetchPrevious("https://x.test/usage.json", async () => Promise.reject(new Error("net")))).toBeNull();
  });
});

describe("withTimeout", () => {
  it("gives up on a request that never answers", async () => {
    const stalled: Fetcher = (_url, init) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
    await expect(withTimeout(stalled, 20)("https://wiki.example.test/")).rejects.toThrow();
    const ok: Fetcher = async () => new Response("fine");
    expect(await (await withTimeout(ok, 1000)("https://wiki.example.test/")).text()).toBe("fine");
  });
});
