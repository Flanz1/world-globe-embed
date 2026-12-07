import { describe, expect, it } from "vitest";
import { fetchPrevious, refreshUsage, scanSite, withTimeout, type Fetcher } from "../scripts/lib/usage-scan.ts";
import type { UsageFile } from "../src/shared/usage.ts";

const UID = "0123456789abcdef0123456789abcdef";
const PAGE = `<html><script>window.siteInfo={"uid":"${UID}","host":"files.example.test","status":"active","slug":null,"redirect":1,"customurl":"wiki.example.test"};
(function(){})();</script></html>`;

/** A fake Obsidian Publish site: its page, its file list and its notes. */
function fakePublish(notes: Record<string, string | number>, calls: string[] = []): Fetcher {
  return async (url) => {
    calls.push(url);
    if (url === "https://publish.example.test/site") return new Response(PAGE);
    if (url === `https://files.example.test/cache/${UID}`) return new Response(JSON.stringify({ "publish.css": null, "Media/map.png": null, ...Object.fromEntries(Object.keys(notes).map((p) => [p, { links: [] }])) }));
    const m = new RegExp(`^https://files\\.example\\.test/access/${UID}/(.+)$`).exec(url);
    if (m) {
      const v = notes[decodeURIComponent(m[1])];
      if (v === undefined) return new Response("", { status: 404 });
      return typeof v === "number" ? new Response("", { status: v }) : new Response(v);
    }
    return new Response("", { status: 404 });
  };
}

const iframe = (q: string) => `<p>text</p><iframe src="https://editor.garmeley.com/v/inara/?${q}" width="100%"></iframe>`;

describe("scanSite", () => {
  it("lists the notes, reads each one and keeps the ones with embeds", async () => {
    const calls: string[] = [];
    const f = await scanSite({
      siteUrl: "https://publish.example.test/site",
      fetcher: fakePublish({ "Nations/Vihr.md": iframe("region=vihr&amp;view=flat"), "Plain note.md": "<p>nothing</p>", "Treaties/Uhl treaty.md": iframe("regions=a,b") + iframe("pins=holy-sites") }, calls),
      now: () => new Date("2026-12-05T10:00:00Z"),
    });
    expect(f.generated).toBe("2026-12-05T10:00:00.000Z");
    expect(f.site).toBe("https://wiki.example.test");
    expect(f.scanned).toBe(3);
    expect(f.notes.map((n) => [n.path, n.title, n.url, n.embeds.length])).toEqual([
      ["Nations/Vihr.md", "Vihr", "https://wiki.example.test/Nations/Vihr", 1],
      ["Treaties/Uhl treaty.md", "Uhl treaty", "https://wiki.example.test/Treaties/Uhl+treaty", 2],
    ]);
    expect(f.notes[0].embeds[0]).toMatchObject({ slot: "inara", region: "vihr", view: "flat" });
    // Only .md files are read: not publish.css or the images.
    expect(calls.filter((c) => c.includes("/access/")).map((c) => decodeURIComponent(c.slice(c.lastIndexOf(`${UID}/`) + UID.length + 1))).sort()).toEqual(["Nations/Vihr.md", "Plain note.md", "Treaties/Uhl treaty.md"]);
    expect(calls.some((c) => c.includes("map.png"))).toBe(false);
  });

  it("retries a note that fails once", async () => {
    let tries = 0;
    const base = fakePublish({ "A.md": iframe("region=a") });
    const f = await scanSite({
      siteUrl: "https://publish.example.test/site",
      pause: 1,
      fetcher: async (u, i) => (u.endsWith("/A.md") && tries++ === 0 ? new Response("", { status: 503 }) : base(u, i)),
    });
    expect(f.notes).toHaveLength(1);
  });

  it("fails when too many notes can't be read", async () => {
    const notes = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`N${i}.md`, i < 6 ? 500 : iframe("region=a")]));
    await expect(scanSite({ siteUrl: "https://publish.example.test/site", fetcher: fakePublish(notes), pause: 1, tries: 1 })).rejects.toThrow(/Couldn't read/);
  });

  it("tolerates a note or two that stay unreadable", async () => {
    const notes = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`N${i}.md`, i === 3 ? 500 : iframe("region=a")]));
    const f = await scanSite({ siteUrl: "https://publish.example.test/site", fetcher: fakePublish(notes), pause: 1, tries: 1 });
    expect(f.notes).toHaveLength(99);
    expect(f.scanned).toBe(99);
  });

  it("fails clearly when the page isn't a Publish site or the list can't be read", async () => {
    await expect(scanSite({ siteUrl: "https://x.test/", fetcher: async () => new Response("<html></html>") })).rejects.toThrow(/site info/);
    await expect(scanSite({ siteUrl: "https://x.test/", fetcher: async () => new Response("down", { status: 500 }) })).rejects.toThrow(/500/);
    const noList: Fetcher = async (u) => (u.includes("/cache/") ? new Response("", { status: 503 }) : new Response(PAGE));
    await expect(scanSite({ siteUrl: "https://x.test/", fetcher: noList })).rejects.toThrow(/file list/);
  });

  it("sends a generic User-Agent and never more than `concurrency` requests at once", async () => {
    let live = 0;
    let most = 0;
    const agents = new Set<string>();
    const base = fakePublish(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`N${i}.md`, iframe("region=a")])));
    await scanSite({
      siteUrl: "https://publish.example.test/site",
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
  it("falls back to the previous file when Publish can't be read", async () => {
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
    await expect(withTimeout(stalled, 20)("https://publish.example.test/site")).rejects.toThrow();
    const ok: Fetcher = async () => new Response("fine");
    expect(await (await withTimeout(ok, 1000)("https://publish.example.test/site")).text()).toBe("fine");
  });
});
