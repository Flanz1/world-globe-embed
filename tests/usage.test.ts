import { describe, expect, it } from "vitest";
import { brokenEmbeds, breakText, findEmbeds, indexUsage, noteTitle, noteUrl, parseEmbedUrl, parseUsage, usedText, type UsageFile } from "../src/shared/usage.ts";

describe("parseEmbedUrl", () => {
  it("reads a slot, a region and the view", () => {
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara/?region=old-kingdom&view=flat")).toEqual({ url: "https://editor.garmeley.com/v/inara/?region=old-kingdom&view=flat", slot: "inara", region: "old-kingdom", view: "flat" });
  });
  it("reads a bare slot embed", () => {
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara/")).toEqual({ url: "https://editor.garmeley.com/v/inara/", slot: "inara" });
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara")?.slot).toBe("inara");
  });
  it("reads regions, pins and routes lists", () => {
    const e = parseEmbedUrl("https://editor.garmeley.com/v/inara/?regions=a,b,c&pins=holy-sites,city&routes=silk-road,sea-lane")!;
    expect(e.regions).toEqual(["a", "b", "c"]);
    expect(e.pins).toEqual(["holy-sites", "city"]);
    expect(e.routes).toEqual(["silk-road", "sea-lane"]);
  });
  it("reads pins=1 as every pin and pins=0 as none", () => {
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara/?pins=1")?.pins).toBe("all");
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara/?pins=0")?.pins).toBeUndefined();
  });
  it("keeps parameters it doesn't know, so a new one needs no change", () => {
    const e = parseEmbedUrl("https://editor.garmeley.com/v/inara/?region=a&era=1200&theme=dark")!;
    expect(e.params).toEqual({ era: "1200", theme: "dark" });
  });
  it("reads the old GitHub Pages address and marks it", () => {
    const e = parseEmbedUrl("https://flanz1.github.io/world-globe-embed/v/inara/?region=a")!;
    expect(e).toMatchObject({ slot: "inara", region: "a", legacy: true });
    expect(parseEmbedUrl("https://flanz1.github.io/other-repo/v/inara/")).toBeNull();
  });
  it("decodes entities from HTML", () => {
    expect(parseEmbedUrl("https://editor.garmeley.com/v/inara/?region=a&amp;view=globe")).toMatchObject({ region: "a", view: "globe" });
  });
  it("ignores other hosts, other paths and junk", () => {
    expect(parseEmbedUrl("https://example.com/v/inara/")).toBeNull();
    expect(parseEmbedUrl("https://editor.garmeley.com/admin/")).toBeNull();
    expect(parseEmbedUrl("https://editor.garmeley.com/v/Bad Slot!/")).toBeNull();
    expect(parseEmbedUrl("not a url")).toBeNull();
    expect(parseEmbedUrl("javascript:alert(1)")).toBeNull();
  });
});

describe("findEmbeds", () => {
  it("finds iframes in HTML, entity-encoded and over several lines", () => {
    const html = `<p>x</p><iframe src="https://editor.garmeley.com/v/inara/?region=kethregion&amp;view=globe"
        width="100%" height="480" title="kethregion (Inara)"></iframe><p>y</p>`;
    expect(findEmbeds(html)).toMatchObject([{ slot: "inara", region: "kethregion", view: "globe" }]);
  });
  it("finds markdown links and bare addresses, once per distinct address", () => {
    const md = "See [the map](https://editor.garmeley.com/v/inara/?region=a). Again https://editor.garmeley.com/v/inara/?region=a, and https://flanz1.github.io/world-globe-embed/v/inara/?regions=b,c.";
    const found = findEmbeds(md);
    expect(found.map((e) => e.region ?? e.regions?.join("+"))).toEqual(["a", "b+c"]);
  });
  it("finds nothing in a note without embeds", () => {
    expect(findEmbeds("Just <a href='https://example.com/v/x/'>words</a> and https://editor.garmeley.com/ alone.")).toEqual([]);
  });
});

describe("note addresses", () => {
  it("uses the file name as the title", () => {
    expect(noteTitle("Politics/International Treaties/Treaty of Uhl.md")).toBe("Treaty of Uhl");
  });
  it("is the wiki's address and the note's Quartz slug", () => {
    expect(noteUrl("https://wiki.garmeley.com/", "politics/international-treaties/treaty-of-uhl")).toBe("https://wiki.garmeley.com/politics/international-treaties/treaty-of-uhl");
    expect(noteUrl("https://wiki.garmeley.com", "a&b/c?")).toBe("https://wiki.garmeley.com/a%26b/c%3F");
    expect(noteUrl("https://wiki.garmeley.com", "cities,-locations--and--wonders/ćuro")).toBe("https://wiki.garmeley.com/cities,-locations--and--wonders/%C4%87uro");
  });
});

const file = (notes: UsageFile["notes"]): UsageFile => ({ version: 1, generated: "2026-12-05T12:00:00Z", site: "https://wiki.example", scanned: 10, notes });
const note = (title: string, ...urls: string[]) => ({ path: `${title}.md`, title, url: `https://wiki.example/${title}`, embeds: urls.map((u) => parseEmbedUrl(u)!) });

describe("indexUsage", () => {
  const f = file([
    note("Beta", "https://editor.garmeley.com/v/inara/?region=a", "https://editor.garmeley.com/v/inara/?region=a&view=flat"),
    note("Alpha", "https://editor.garmeley.com/v/inara/?regions=a,b", "https://editor.garmeley.com/v/inara/?pins=holy-sites"),
    note("Other", "https://editor.garmeley.com/v/second/"),
  ]);
  const ix = indexUsage(f);
  it("lists each note once per region, sorted by title", () => {
    expect(ix.regions.get("a")?.map((n) => n.title)).toEqual(["Alpha", "Beta"]);
    expect(ix.regions.get("b")?.map((n) => n.title)).toEqual(["Alpha"]);
    expect(ix.regions.get("c")).toBeUndefined();
  });
  it("lists notes per map picked with ?pins= (with the region: prefix too) and per slot", () => {
    expect(ix.regions.get("holy-sites")?.map((n) => n.title)).toEqual(["Alpha"]);
    expect(indexUsage(file([note("Own", "https://editor.garmeley.com/v/inara/?pins=region:x")])).regions.get("x")?.map((n) => n.title)).toEqual(["Own"]);
    expect(ix.slots.get("inara")?.map((n) => n.title)).toEqual(["Alpha", "Beta"]);
    expect(ix.slots.get("second")?.map((n) => n.title)).toEqual(["Other"]);
  });
  it("is empty without a file", () => {
    expect(indexUsage(null).regions.size).toBe(0);
  });
});

describe("brokenEmbeds", () => {
  const known = { slots: new Set(["inara"]), regions: new Set(["a", "holy-sites"]), pinKinds: new Set(["city"]) };
  it("reports a missing slot once, a missing region, and a ?pins= name that is no map or kind", () => {
    const f = file([
      note("Gone slot", "https://editor.garmeley.com/v/old/?region=a"),
      note("Gone region", "https://editor.garmeley.com/v/inara/?regions=a,zz"),
      note("Gone pins", "https://editor.garmeley.com/v/inara/?pins=holy-sites,battles,city"),
      note("Fine", "https://editor.garmeley.com/v/inara/?region=a&pins=1"),
    ]);
    expect(brokenEmbeds(f, known).map((b) => [b.note.title, b.kind, b.id])).toEqual([
      ["Gone pins", "region", "battles"],
      ["Gone region", "region", "zz"],
      ["Gone slot", "slot", "old"],
    ]);
  });
  it("finds nothing without a file", () => {
    expect(brokenEmbeds(null, known)).toEqual([]);
  });
});

describe("parseUsage", () => {
  it("accepts a good file and drops broken notes", () => {
    const f = parseUsage({ version: 1, generated: "2026-12-05T12:00:00Z", site: "s", scanned: 3, notes: [{ path: "A.md", url: "u", embeds: [{ slot: "inara", url: "x" }] }, { nope: 1 }] });
    expect(f?.notes).toHaveLength(1);
    expect(f?.notes[0].title).toBe("A");
  });
  it("refuses anything else", () => {
    expect(parseUsage(null)).toBeNull();
    expect(parseUsage({ version: 2, generated: "x", notes: [] })).toBeNull();
    expect(parseUsage("text")).toBeNull();
  });
});

describe("wording", () => {
  it("counts notes", () => {
    expect(usedText(0)).toBe("Not used in any note");
    expect(usedText(1)).toBe("Used in 1 note");
    expect(usedText(3)).toBe("Used in 3 notes");
    expect(breakText(1)).toBe("This note will show a broken embed");
    expect(breakText(3)).toBe("These 3 notes will show a broken embed");
  });
});
