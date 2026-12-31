/**
 * Map pins: single places (a city, a ruin, a battle site…) on a slot's map. One file per pin in
 * content/pins/<id>.json, a GeoJSON Point Feature in the map image's own lon/lat frame, like regions.
 * Every pin belongs to one map (a region file, `properties.region`). The site build bundles each slot's pins into
 * pins/<slot>.json, which embeds fetch when asked with ?pins=1 (every pin) or ?pins=holy-sites,city (only the pins of
 * those maps, or of those kinds). A map's embed shows its own pins by default.
 */
import type { Account } from "./access.ts";
import { round } from "./geo.ts";
import { clamp } from "./params.ts";
import { checkDates, isYear } from "./timeline.ts";
import { ID_PATTERN } from "./ids.ts";

export const PIN_ID = ID_PATTERN;
export const PIN_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const PIN_NAME_MAX = 80;
export const PIN_DESCRIPTION_MAX = 300;
export const PIN_LINK_MAX = 400;
export const PIN_DATE_LABEL_MAX = 60;
/** Most pins one slot's embed will draw (keeps the bundle and the page light). */
export const MAX_PINS_PER_SLOT = 2000;

export const PIN_KINDS = [
  { id: "city", label: "City", color: "#d9a441" },
  { id: "town", label: "Town or village", color: "#c9a94e" },
  { id: "fortress", label: "Fortress or castle", color: "#8f7f6a" },
  { id: "port", label: "Port", color: "#3f8fbf" },
  { id: "temple", label: "Temple or shrine", color: "#9b6fc9" },
  { id: "ruin", label: "Ruin", color: "#8a8f7a" },
  { id: "battle", label: "Battle", color: "#c2453d" },
  { id: "siege", label: "Siege", color: "#b55233" },
  { id: "raid", label: "Raid", color: "#d4732a" },
  { id: "army", label: "Army or camp", color: "#5d7a99" },
  { id: "landmark", label: "Landmark", color: "#3fa56a" },
  { id: "mountain", label: "Mountain or cave", color: "#7a6a5a" },
  { id: "other", label: "Other", color: "#6b7280" },
] as const;
export type PinKind = (typeof PIN_KINDS)[number]["id"];

const KIND_IDS: readonly string[] = PIN_KINDS.map((k) => k.id);
export const isPinKind = (v: unknown): v is PinKind => typeof v === "string" && KIND_IDS.includes(v);
export const kindInfo = (k: PinKind) => PIN_KINDS.find((x) => x.id === k)!;

export const PIN_LEGEND_TITLE = "Pins";
export const LEGEND_TITLE_MAX = 30;
export const LEGEND_LABEL_MAX = 40;
/** A map's own words for the embed's pin legend (RegionProperties.pinLegend, set in the region editor): its title and a label per kind. Anything missing keeps the default. */
export interface PinLegend {
  title?: string;
  kinds?: Partial<Record<PinKind, string>>;
}
/** What a kind is called: the slot's own label for it, or the built-in one. Only the label changes, never the kind (icon, colour, ?pins= filters). */
export const kindLabel = (k: PinKind, legend?: PinLegend | null): string => legend?.kinds?.[k]?.trim() || kindInfo(k).label;
export const legendTitle = (legend?: PinLegend | null): string => legend?.title?.trim() || PIN_LEGEND_TITLE;
/** The colour a pin is drawn in: its own, or its kind's. */
export const pinColor = (p: { kind: PinKind; color?: string }): string => (p.color && PIN_COLOR.test(p.color) ? p.color : kindInfo(p.kind).color);

/** content/pins/<id>.json */
export interface PinFeature {
  $schema?: string;
  type: "Feature";
  id: string;
  properties: {
    slot: string;
    map: string;
    name: string;
    kind: PinKind;
    /** The map (a region file, content/regions/<id>.json, which may have no parts) this pin belongs to: that map's embed shows it by default. Every pin has one. */
    region: string;
    color?: string;
    description?: string;
    link?: string;
    /** The years the place exists: `from` inclusive, `to` exclusive (shared/timeline.ts). Missing: always. */
    from?: number;
    to?: number;
    /** Show this pin's caption permanently (not only on hover). */
    labelAlways?: boolean;
    /** Optional [lon, lat] position for a dragged pin caption (draws a leader line back to the pin). */
    labelAt?: [number, number];
    /** Caption pill theme. */
    labelStyle?: "dark" | "light" | "plain";
    /** Optional short date/subtitle shown alongside the pin caption. */
    dateLabel?: string;
    /** Marker badge theme: classic coloured disc or high-contrast light disc with dark rim. */
    badge?: "classic" | "contrast";
    /** Optional icon size scale factor (0.5..2). */
    scale?: number;
    /** Scale this marker dynamically with zoom and anti-overlap crowding. */
    dynamic?: boolean;
    createdBy?: Account;
    created?: string;
    updatedBy?: Account;
    updated?: string;
  };
  geometry: { type: "Point"; coordinates: [number, number] };
}

export const pinPath = (id: string) => `content/pins/${id}.json`;

/** What an embed needs of one pin (pins/<slot>.json). */
export interface PinData {
  id: string;
  name: string;
  kind: PinKind;
  /** [lon, lat] in the map image's frame. */
  at: [number, number];
  /** Id of the region (map) it belongs to. */
  region?: string;
  color?: string;
  description?: string;
  link?: string;
  /** The years it exists (shared/timeline.ts). Missing: always. */
  from?: number;
  to?: number;
  labelAlways?: boolean;
  labelAt?: [number, number];
  labelStyle?: "dark" | "light" | "plain";
  dateLabel?: string;
  badge?: "classic" | "contrast";
  scale?: number;
  dynamic?: boolean;
}

/** The https link of a pin as a clean URL, or null when it isn't a usable one. Never returns anything but https. */
export function safeLink(v: unknown): string | null {
  if (typeof v !== "string" || v.length > PIN_LINK_MAX) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !CONTROL.test(v);

/** Problems with a pin beyond what the JSON schema checks. */
export function checkPin(f: PinFeature, where = `pin "${f.id}"`): string[] {
  const out: string[] = [];
  const p = f.properties;
  if (!text(p.name, PIN_NAME_MAX) || !p.name.trim()) out.push(`${where}: the name must be 1–${PIN_NAME_MAX} characters of plain text`);
  if (!(typeof p.region === "string" && PIN_ID.test(p.region))) out.push(`${where}: the pin must belong to a map ("region", an id of lowercase letters, digits and dashes)`);
  if (p.description !== undefined && !(typeof p.description === "string" && p.description.length <= PIN_DESCRIPTION_MAX)) out.push(`${where}: the description is too long`);
  if (p.link !== undefined && safeLink(p.link) === null) out.push(`${where}: the link must be a full https:// address`);
  const [lon, lat] = f.geometry.coordinates;
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) out.push(`${where}: the position is outside the map`);
  out.push(...checkDates(p, where));
  return out;
}

/** A pin as the embed gets it. */
export function pinData(f: PinFeature): PinData {
  const p = f.properties;
  const [lon, lat] = f.geometry.coordinates;
  return {
    id: f.id,
    name: p.name,
    kind: p.kind,
    at: [round(lon), round(lat)],
    ...(p.region ? { region: p.region } : {}),
    ...(p.color ? { color: p.color } : {}),
    ...(p.description ? { description: p.description } : {}),
    ...(p.link ? { link: p.link } : {}),
    ...(isYear(p.from) ? { from: p.from } : {}),
    ...(isYear(p.to) ? { to: p.to } : {}),
    ...(p.labelAlways === true ? { labelAlways: true } : {}),
    ...(Array.isArray(p.labelAt) && p.labelAt.length === 2 && Number.isFinite(p.labelAt[0]) && Number.isFinite(p.labelAt[1]) ? { labelAt: [round(p.labelAt[0]), round(p.labelAt[1])] as [number, number] } : {}),
    ...(p.labelStyle === "dark" || p.labelStyle === "light" || p.labelStyle === "plain" ? { labelStyle: p.labelStyle } : {}),
    ...(p.dateLabel?.trim() ? { dateLabel: p.dateLabel.trim().slice(0, PIN_DATE_LABEL_MAX) } : {}),
    ...(p.badge === "classic" || p.badge === "contrast" ? { badge: p.badge } : {}),
    ...(typeof p.scale === "number" && Number.isFinite(p.scale) && p.scale >= 0.5 && p.scale <= 2 ? { scale: Math.round(p.scale * 100) / 100 } : {}),
    ...(typeof p.dynamic === "boolean" ? { dynamic: p.dynamic } : {}),
  };
}

/**
 * The body of pins/<slot>.json, minified. Stable order (by id) so rebuilds don't change the file for nothing. `names`
 * gives a map's name by id: the names of the maps the pins belong to go along, so a pin's card can say which map it is on.
 */
export function pinsJson(pins: readonly PinFeature[], names: (id: string) => string | undefined = () => undefined): string {
  const sorted = [...pins].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length > MAX_PINS_PER_SLOT) throw new Error(`a slot can show at most ${MAX_PINS_PER_SLOT} pins`);
  const used = [...new Set(sorted.map((p) => p.properties.region).filter((x): x is string => !!x))].sort();
  const regions = used.flatMap((id) => {
    const name = names(id)?.trim().slice(0, PIN_NAME_MAX);
    return name ? [{ id, name }] : [];
  });
  return JSON.stringify({ pins: sorted.map(pinData), regions });
}

/** What an embed reads from pins/<slot>.json: the pins and the names of the maps they belong to. */
export interface PinsFile {
  pins: PinData[];
  regions: { id: string; name: string }[];
}

/** The legend with only what is usable (known kinds, plain text, within the length limits); undefined when nothing is left. */
export function cleanLegend(v: unknown): PinLegend | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as { title?: unknown; kinds?: unknown };
  const out: PinLegend = {};
  if (text(r.title, LEGEND_TITLE_MAX) && r.title.trim()) out.title = r.title.trim();
  if (r.kinds && typeof r.kinds === "object") {
    const kinds: Partial<Record<PinKind, string>> = {};
    for (const [k, l] of Object.entries(r.kinds)) if (isPinKind(k) && text(l, LEGEND_LABEL_MAX) && l.trim()) kinds[k] = l.trim();
    if (Object.keys(kinds).length) out.kinds = kinds;
  }
  return out.title || out.kinds ? out : undefined;
}

/** Validates fetched pin data; anything that doesn't fit is dropped (never trusted as is). Null if the file isn't a pin file at all. */
export function parsePinsFile(j: unknown): PinsFile | null {
  const list = (j as { pins?: unknown } | null)?.pins;
  if (!Array.isArray(list)) return null;
  const out: PinData[] = [];
  for (const raw of list.slice(0, MAX_PINS_PER_SLOT)) {
    const r = raw as Partial<PinData> | null;
    if (!r || typeof r !== "object") continue;
    const at = r.at;
    if (typeof r.id !== "string" || !PIN_ID.test(r.id) || !isPinKind(r.kind) || !text(r.name, PIN_NAME_MAX) || !r.name.trim()) continue;
    if (!Array.isArray(at) || at.length !== 2 || !at.every((n) => typeof n === "number" && Number.isFinite(n)) || Math.abs(at[0]) > 180 || Math.abs(at[1]) > 90) continue;
    const link = r.link === undefined ? undefined : safeLink(r.link);
    const la = r.labelAt;
    const validLabelAt =
      Array.isArray(la) &&
      la.length === 2 &&
      la.every((n) => typeof n === "number" && Number.isFinite(n)) &&
      Math.abs(la[0]) <= 180 &&
      Math.abs(la[1]) <= 90
        ? ([la[0], la[1]] as [number, number])
        : undefined;
    out.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      at: [at[0], at[1]],
      ...(typeof r.region === "string" && PIN_ID.test(r.region) ? { region: r.region } : {}),
      ...(typeof r.color === "string" && PIN_COLOR.test(r.color) ? { color: r.color } : {}),
      ...(typeof r.description === "string" && r.description.length <= PIN_DESCRIPTION_MAX ? { description: r.description } : {}),
      ...(link ? { link } : {}),
      ...(isYear(r.from) ? { from: r.from } : {}),
      ...(isYear(r.to) ? { to: r.to } : {}),
      ...(r.labelAlways === true ? { labelAlways: true } : {}),
      ...(validLabelAt ? { labelAt: validLabelAt } : {}),
      ...(r.labelStyle === "dark" || r.labelStyle === "light" || r.labelStyle === "plain" ? { labelStyle: r.labelStyle } : {}),
      ...(text(r.dateLabel, PIN_DATE_LABEL_MAX) && r.dateLabel.trim() ? { dateLabel: r.dateLabel.trim() } : {}),
      ...(r.badge === "classic" || r.badge === "contrast" ? { badge: r.badge } : {}),
      ...(typeof r.scale === "number" && Number.isFinite(r.scale) && r.scale >= 0.5 && r.scale <= 2 ? { scale: r.scale } : {}),
      ...(typeof r.dynamic === "boolean" ? { dynamic: r.dynamic } : {}),
    });
  }
  const raw = (j as { regions?: unknown }).regions;
  const regions = (Array.isArray(raw) ? raw : [])
    .map((m) => m as { id?: unknown; name?: unknown })
    .filter((m): m is { id: string; name: string } => !!m && typeof m.id === "string" && PIN_ID.test(m.id) && text(m.name, PIN_NAME_MAX) && !!(m.name as string).trim());
  return { pins: out, regions };
}

/** What ?pins= asked for: every pin, or the pins of those maps (by region id) or of those kinds. */
export type PinSelection = "all" | Set<string>;

/** A selection entry that names a region only (never a kind): `region:<id>`. The embed uses it for a region's own default so a region called "city" doesn't select every city. */
export const REGION_SEL = "region:";

/**
 * ?pins= : "1"/"true"/"all" → every pin; a comma list → only the pins of those maps (a region's id such as
 * `holy-sites`, or `region:<id>` for the map only), or of those kinds (`city`, `battle`); "0", empty or missing →
 * none (null). A name that is no map or kind simply matches nothing.
 */
export function parsePinsParam(v: string | null | undefined): PinSelection | null {
  if (v == null) return null;
  const s = v.trim().toLowerCase();
  if (!s || s === "0" || s === "false" || s === "no") return null;
  if (s === "1" || s === "true" || s === "all") return "all";
  const names = s.split(",").map((x) => x.trim()).filter((x) => PIN_ID.test(x.startsWith(REGION_SEL) ? x.slice(REGION_SEL.length) : x));
  return names.length ? new Set(names) : null;
}

/** Whether a pin is in the selection: by kind, or by the id of the map (region) it belongs to. */
export const pinShown = (sel: PinSelection, p: { kind: PinKind; region?: string }): boolean =>
  sel === "all" || sel.has(p.kind) || (!!p.region && (sel.has(p.region) || sel.has(REGION_SEL + p.region)));

/** The ids (maps) a selection string lists, in order, without the `region:` prefix: what picks the legend words. */
export const selectionIds = (v: string | undefined): string[] =>
  v
    ? v
        .split(",")
        .map((x) => x.trim().toLowerCase())
        .map((x) => (x.startsWith(REGION_SEL) ? x.slice(REGION_SEL.length) : x))
    : [];

/** Pin markers shrink a little on small embeds so they don't swamp the map. */
export const markerSize = (stageMin: number): number => Math.round(clamp(stageMin / 18, 18, 28));

/** Per map (region) id: that map's own legend words (its `pinLegend`). */
export type LegendsByMap = Record<string, PinLegend>;
/** Most maps whose legend words one embed carries: the map itself and the regions in its layer groups. */
export const PIN_LEGENDS_MAX = 17;

/** The legends with only what is usable (valid map ids, clean words); undefined when nothing is left. */
export function cleanLegends(v: unknown): LegendsByMap | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: LegendsByMap = {};
  for (const [id, l] of Object.entries(v).slice(0, PIN_LEGENDS_MAX)) {
    const c = PIN_ID.test(id) ? cleanLegend(l) : undefined;
    if (c) out[id] = c;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The words one embed's legend uses, when the pins of several maps are shown: the title of the first map (in `order`)
 * that has one, and for each kind the label from the first map that has pins of that kind and gives it a label.
 */
export function resolveLegend(pins: readonly { kind: PinKind; region?: string }[], legends: LegendsByMap | undefined, order: readonly string[]): PinLegend | undefined {
  if (!legends) return undefined;
  const shown = new Set(pins.map((p) => p.region).filter((x): x is string => !!x));
  const ids = [...order, ...Object.keys(legends)].filter((id, i, all) => all.indexOf(id) === i && shown.has(id) && legends[id]);
  const out: PinLegend = {};
  for (const id of ids) if (!out.title && legends[id].title) out.title = legends[id].title;
  const kinds: Partial<Record<PinKind, string>> = {};
  for (const k of KIND_IDS as PinKind[])
    for (const id of ids) {
      const l = legends[id].kinds?.[k];
      if (l && pins.some((p) => p.kind === k && p.region === id)) {
        kinds[k] = l;
        break;
      }
    }
  if (Object.keys(kinds).length) out.kinds = kinds;
  return out.title || out.kinds ? out : undefined;
}
