/**
 * Embed usage: which Obsidian notes embed which slot, region (map) or route of this site. scripts/embed-usage.ts reads the published
 * notes at build time and writes usage.json; the admin page reads it to show "Used in 3 notes" on cards, to warn before a delete or an id
 * change, and to list embeds that point at something that no longer exists (Health tab). Pure: no DOM, no network, no Node imports.
 */
import { ID_PATTERN } from "./ids.ts";
import { REGION_SEL, parsePinsParam } from "./pins.ts";

/** Where embeds of this site can live (the site's own address, and its old GitHub Pages one). Lower case; `prefix` is the path before /v/. */
export const EMBED_HOSTS: readonly { host: string; prefix: string; legacy?: boolean }[] = [
  { host: "editor.garmeley.com", prefix: "" },
  { host: "flanz1.github.io", prefix: "/world-globe-embed", legacy: true },
];

/** One embed (an iframe or a link) of this site found in a note. */
export interface Embed {
  /** The address as the note has it (entities decoded). */
  url: string;
  slot: string;
  /** ?region= */
  region?: string;
  /** ?regions= */
  regions?: string[];
  /** ?pins=: "all" (pins=1) or the map ids and kinds listed. Absent when the embed shows no pins. */
  pins?: "all" | string[];
  /** ?routes= (a list of route ids). */
  routes?: string[];
  view?: "globe" | "flat";
  /** Every other query parameter as written, so an embed parameter added later is kept without a change here. */
  params?: Record<string, string>;
  /** On the old flanz1.github.io address. */
  legacy?: true;
}

export interface UsageNote {
  /** The note's path in the vault, e.g. "Nations/Vihr.md". */
  path: string;
  title: string;
  /** Where the published note lives. */
  url: string;
  embeds: Embed[];
}

/** usage.json: only notes that embed something are listed. */
export interface UsageFile {
  version: 1;
  /** ISO time the notes were read. */
  generated: string;
  /** The published site's address. */
  site: string;
  /** How many notes were read (embedding or not). */
  scanned: number;
  notes: UsageNote[];
}

const SLOT = ID_PATTERN;
const KNOWN = new Set(["region", "regions", "pins", "routes", "view"]);

/** `&amp;` and friends: the published notes come back as HTML, so addresses inside them are entity-encoded. */
export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&#0*38;|&#x0*26;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

const list = (v: string | null): string[] | undefined => {
  const out = (v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return out.length ? out : undefined;
};

/** An embed address of this site as an Embed, or null when it isn't one (another host, or no /v/<slot>/). */
export function parseEmbedUrl(raw: string): Embed | null {
  let u: URL;
  try {
    u = new URL(decodeEntities(raw.trim()));
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const site = EMBED_HOSTS.find((h) => h.host === u.hostname.toLowerCase());
  if (!site) return null;
  const m = /^\/v\/([^/]+)(?:\/|$)/.exec(u.pathname.startsWith(site.prefix + "/") ? u.pathname.slice(site.prefix.length) : "");
  if (!m) return null;
  let slot: string;
  try {
    slot = decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return null;
  }
  if (!SLOT.test(slot)) return null;
  const q = u.searchParams;
  const e: Embed = { url: decodeEntities(raw.trim()), slot };
  const region = q.get("region")?.trim();
  if (region) e.region = region;
  const regions = list(q.get("regions"));
  if (regions) e.regions = regions;
  const pins = parsePinsParam(q.get("pins"));
  if (pins) e.pins = pins === "all" ? "all" : [...pins];
  const routes = list(q.get("routes"));
  if (routes) e.routes = routes;
  const view = q.get("view");
  if (view === "globe" || view === "flat") e.view = view;
  const params: Record<string, string> = {};
  for (const [k, v] of q) if (!KNOWN.has(k) && !(k in params)) params[k] = v;
  if (Object.keys(params).length) e.params = params;
  if (site.legacy) e.legacy = true;
  return e;
}

const URL_IN_TEXT = new RegExp(
  `https?://(?:${EMBED_HOSTS.map((h) => h.host.replace(/\./g, "\\.") + h.prefix.replace(/\//g, "\\/")).join("|")})/v/[^\\s"'<>\\])]*`,
  "gi",
);

/**
 * Every embed of this site in a note's text, in order, each distinct address once. Works on the note's Markdown and on the HTML
 * Obsidian Publish serves for it: an `<iframe src>`, a link, or a bare address all count.
 */
export function findEmbeds(text: string): Embed[] {
  const out: Embed[] = [];
  const seen = new Set<string>();
  // `&amp;` and friends only end a match when they are quotes or angle brackets, so decode first.
  for (const m of decodeEntities(text).matchAll(URL_IN_TEXT)) {
    const e = parseEmbedUrl(m[0].replace(/[.,;:!?]+$/, ""));
    if (e && !seen.has(e.url)) {
      seen.add(e.url);
      out.push(e);
    }
  }
  return out;
}

/** The note's title: its file name without the extension, like Obsidian Publish shows it. */
export const noteTitle = (path: string): string => (path.split("/").pop() ?? path).replace(/\.md$/i, "");

/** Where a published note lives: spaces become "+", like Obsidian Publish's own addresses. */
export function noteUrl(site: string, path: string): string {
  const base = site.replace(/\/+$/, "");
  const p = path
    .replace(/\.md$/i, "")
    .split("/")
    .map((s) => encodeURIComponent(s).replace(/%20/g, "+"))
    .join("/");
  return `${base}/${p}`;
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

/** One embed from usage.json with every field checked: a field of the wrong type is dropped, and an embed without a slot or url is null. */
function cleanEmbed(v: unknown): Embed | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.slot !== "string" || typeof e.url !== "string") return null;
  const regions = strings(e.regions);
  const pins = e.pins === "all" ? "all" : strings(e.pins);
  const routes = strings(e.routes);
  const params =
    e.params && typeof e.params === "object" && !Array.isArray(e.params)
      ? Object.fromEntries(Object.entries(e.params).filter((p): p is [string, string] => typeof p[1] === "string"))
      : undefined;
  return {
    url: e.url,
    slot: e.slot,
    ...(typeof e.region === "string" ? { region: e.region } : {}),
    ...(regions ? { regions } : {}),
    ...(pins ? { pins } : {}),
    ...(routes ? { routes } : {}),
    ...(e.view === "globe" || e.view === "flat" ? { view: e.view } : {}),
    ...(params ? { params } : {}),
    ...(e.legacy === true ? { legacy: true as const } : {}),
  };
}

/** usage.json as parsed JSON, or null when it isn't one (an old or hand-edited file never breaks the page). */
export function parseUsage(v: unknown): UsageFile | null {
  if (!v || typeof v !== "object") return null;
  const f = v as Partial<UsageFile>;
  if (f.version !== 1 || typeof f.generated !== "string" || !Array.isArray(f.notes)) return null;
  const notes: UsageNote[] = [];
  for (const n of f.notes) {
    if (!n || typeof n !== "object" || typeof n.path !== "string" || typeof n.url !== "string" || !Array.isArray(n.embeds)) continue;
    const embeds = n.embeds.map(cleanEmbed).filter((e): e is Embed => !!e);
    notes.push({ path: n.path, title: typeof n.title === "string" ? n.title : noteTitle(n.path), url: n.url, embeds });
  }
  return { version: 1, generated: f.generated, site: typeof f.site === "string" ? f.site : "", scanned: typeof f.scanned === "number" ? f.scanned : notes.length, notes };
}

/** The region ids an embed shows (?region= and ?regions=). */
export const embedRegions = (e: Embed): string[] => [...(e.region ? [e.region] : []), ...(e.regions ?? [])];
/** The names ?pins= lists: map (region) ids and kinds, without the `region:` prefix (empty for pins=1 or no pins). */
export const embedPinNames = (e: Embed): string[] => (Array.isArray(e.pins) ? e.pins.map((x) => (x.startsWith(REGION_SEL) ? x.slice(REGION_SEL.length) : x)) : []);

/** Which notes embed what, by the id the admin page knows each thing by. Each list has a note once, sorted by title. */
export interface UsageIndex {
  slots: Map<string, UsageNote[]>;
  /** Regions (maps) by id: shown with ?region=, ?regions= or picked with ?pins=. */
  regions: Map<string, UsageNote[]>;
}

export function indexUsage(f: UsageFile | null): UsageIndex {
  const ix: UsageIndex = { slots: new Map(), regions: new Map() };
  if (!f) return ix;
  const add = (m: Map<string, UsageNote[]>, id: string, n: UsageNote) => {
    const l = m.get(id);
    if (!l) m.set(id, [n]);
    else if (l[l.length - 1] !== n) l.push(n);
  };
  for (const n of f.notes)
    for (const e of n.embeds) {
      add(ix.slots, e.slot, n);
      for (const r of new Set([...embedRegions(e), ...embedPinNames(e)])) add(ix.regions, r, n);
    }
  const byTitle = (a: UsageNote, b: UsageNote) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path);
  for (const m of [ix.slots, ix.regions]) for (const [k, l] of m) m.set(k, [...new Set(l)].sort(byTitle));
  return ix;
}

/** What exists now, to compare embeds against. */
export interface KnownContent {
  slots: ReadonlySet<string>;
  regions: ReadonlySet<string>;
  /** Pin kinds (?pins=city is fine without a map of that name). */
  pinKinds?: ReadonlySet<string>;
}

export interface BrokenEmbed {
  note: UsageNote;
  embed: Embed;
  /** What it points at that is gone. */
  kind: "slot" | "region";
  id: string;
}

/**
 * Embeds that point at a slot or region (map) that no longer exists. When the slot is gone the embed is reported once for the slot
 * (its regions can't show either way). A `?pins=` name is only reported when it is neither a map nor a pin kind.
 */
export function brokenEmbeds(f: UsageFile | null, known: KnownContent): BrokenEmbed[] {
  const out: BrokenEmbed[] = [];
  for (const note of f?.notes ?? [])
    for (const embed of note.embeds) {
      if (!known.slots.has(embed.slot)) {
        out.push({ note, embed, kind: "slot", id: embed.slot });
        continue;
      }
      for (const id of new Set(embedRegions(embed))) if (!known.regions.has(id)) out.push({ note, embed, kind: "region", id });
      // `region:<id>` names a map only, so a pin kind of that name doesn't excuse it.
      const pinNames = new Map<string, boolean>();
      for (const x of Array.isArray(embed.pins) ? embed.pins : []) {
        const mapOnly = x.startsWith(REGION_SEL);
        const id = mapOnly ? x.slice(REGION_SEL.length) : x;
        pinNames.set(id, pinNames.get(id) === true || mapOnly);
      }
      for (const [id, mapOnly] of pinNames)
        if (!known.regions.has(id) && (mapOnly || !known.pinKinds?.has(id)) && !embedRegions(embed).includes(id)) out.push({ note, embed, kind: "region", id });
    }
  return out.sort((a, b) => a.note.title.localeCompare(b.note.title) || a.id.localeCompare(b.id));
}

/** "Used in 3 notes", "Used in 1 note", or "Not used in any note". */
export const usedText = (n: number): string => (n ? `Used in ${n} note${n === 1 ? "" : "s"}` : "Not used in any note");

/** "These 3 notes will show a broken embed", for the warning before a delete or an id change. */
export const breakText = (n: number): string => `${n === 1 ? "This note" : `These ${n} notes`} will show a broken embed`;
