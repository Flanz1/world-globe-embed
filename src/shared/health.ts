/**
 * Content health check: problems the repository's content can have that nothing refuses to save, but that
 * someone should look at. Pure (no DOM, no network), so the admin page's Health tab and the weekly
 * scripts/content-health.ts run give the same answer from the same data.
 */
import { MAX_VERTICES, WARN_VERTICES, polygonsOf, vertexCount } from "./geo.ts";
import { placements, type CategoriesFile } from "./categories.ts";
import type { Spot } from "./gaps.ts";
import { spotIssues } from "./health-gaps.ts";
import type { PinFeature } from "./pins.ts";
import type { RouteFeature } from "./routes.ts";
import { OWN_COLOUR, type RegionFeature } from "./region.ts";
import type { SlotsFile } from "./types.ts";

export type HealthCode = "unreadable" | "older-map" | "no-region" | "missing-region" | "no-category" | "empty-colour" | "near-cap" | "gap" | "sliver";

/** "problem" is something that is probably wrong, "notice" something worth a look. */
export type HealthSeverity = "problem" | "notice";

/** Where a gap or sliver is (the Health tab opens the editor there). */
export interface HealthSpot extends Pick<Spot, "kind" | "regions" | "at" | "bounds" | "width"> {
  /** Share of the whole globe (0–1). */
  area: number;
  /** In km² when the slot has a world radius. */
  areaKm2?: number;
}

export interface HealthIssue {
  code: HealthCode;
  severity: HealthSeverity;
  /** What it is about; the admin page links region subjects to the region. */
  subject: { kind: "region" | "pin" | "route"; id: string };
  /** One plain sentence. */
  message: string;
  /** Gaps and slivers: the place on the map. */
  spot?: HealthSpot;
}

export interface HealthInput {
  regions: { id: string; feature: RegionFeature | null; problem?: string }[];
  pins: { id: string; feature: PinFeature | null; problem?: string }[];
  /** The routes (optional: none when left out). */
  routes?: { id: string; feature: RouteFeature | null; problem?: string }[];
  categories: CategoriesFile | null;
  slots: SlotsFile;
}

/** The checks, in the order the Health tab lists them. */
export const HEALTH_CHECKS: { code: HealthCode; title: string; help: string }[] = [
  { code: "unreadable", title: "Files that can't be read", help: "A map, pin or route file that is broken or has the wrong shape." },
  { code: "older-map", title: "Drawn on a different base map", help: "Drawn or placed on another base map than the one its slot shows now, so it may sit in the wrong place." },
  { code: "no-region", title: "Pins and routes in no map", help: "A pin or route that doesn't name the map it belongs to (its region field), so no map's embed shows it. It can't be saved like this; open its file and set its region field." },
  { code: "missing-region", title: "Map doesn't exist", help: "A pin or route names a map (its region field) as the one it belongs to, but that map isn't on its slot." },
  { code: "no-category", title: "Maps in no folder", help: "Maps that aren't in any folder of the Maps tab." },
  { code: "empty-colour", title: "Empty colour folders", help: "A colour (legend entry) that no part of the map is drawn in." },
  { code: "near-cap", title: "Close to the vertex limit", help: `Maps with ${WARN_VERTICES.toLocaleString("en")} or more of the ${MAX_VERTICES.toLocaleString("en")} vertices a map may have.` },
  { code: "gap", title: "Gaps between borders", help: "Small or thin strips of unclaimed land between the borders of maps in the same folder tree, where they look as if they should meet. Maps of different top-level folders are never compared." },
  { code: "sliver", title: "Slivers where borders overlap", help: "Thin or tiny overlaps of the borders of two different maps in the same folder tree, where they look as if they should meet. Big overlaps are left alone." },
];

/**
 * Every check. Gaps and slivers (health-gaps.ts) take a few hundred milliseconds, so they only run when asked:
 * `spots: true` finds them now, or pass the issues `spotIssues` found earlier (the Health tab keeps them between
 * renders and finds them after the first paint).
 */
export function checkHealth(input: HealthInput, opts: { spots?: boolean | readonly HealthIssue[] } = {}): HealthIssue[] {
  const out: HealthIssue[] = opts.spots === true ? spotIssues(input) : [...(opts.spots || [])];
  const add = (code: HealthCode, severity: HealthSeverity, kind: HealthIssue["subject"]["kind"], id: string, message: string) =>
    out.push({ code, severity, subject: { kind, id }, message });
  const slotMap = (slug: string) => input.slots.slots[slug]?.map;
  const regions = input.regions.filter((r) => r.feature);
  const pins = input.pins.filter((p) => p.feature);
  const routes = (input.routes ?? []).filter((p) => p.feature);

  for (const r of input.regions) if (!r.feature) add("unreadable", "problem", "region", r.id, r.problem ?? "This map file can't be read.");
  for (const p of input.pins) if (!p.feature) add("unreadable", "problem", "pin", p.id, p.problem ?? "This pin file can't be read.");
  for (const p of input.routes ?? []) if (!p.feature) add("unreadable", "problem", "route", p.id, p.problem ?? "This route file can't be read.");

  for (const { id, feature: f } of regions) {
    const p = f!.properties;
    const now = slotMap(p.slot);
    if (now === undefined) add("older-map", "problem", "region", id, `The slot "${p.slot}" it belongs to doesn't exist.`);
    else if (now !== p.map) add("older-map", "problem", "region", id, `Drawn on base map "${p.map}", but slot "${p.slot}" now shows "${now}".`);
  }
  for (const { id, feature: f } of pins) {
    const p = f!.properties;
    const now = slotMap(p.slot);
    if (now === undefined) add("older-map", "problem", "pin", id, `The slot "${p.slot}" it belongs to doesn't exist.`);
    else if (now !== p.map) add("older-map", "problem", "pin", id, `Placed on base map "${p.map}", but slot "${p.slot}" now shows "${now}".`);
  }
  for (const { id, feature: f } of routes) {
    const p = f!.properties;
    const now = slotMap(p.slot);
    if (now === undefined) add("older-map", "problem", "route", id, `The slot "${p.slot}" it belongs to doesn't exist.`);
    else if (now !== p.map) add("older-map", "problem", "route", id, `Drawn on base map "${p.map}", but slot "${p.slot}" now shows "${now}".`);
  }

  // Every pin and route belongs to a map; one without (a hand edit, or a file from before pin maps became maps) shows nowhere by default.
  const held = [...pins.map((x) => ({ kind: "pin" as const, id: x.id, f: x.feature! })), ...routes.map((x) => ({ kind: "route" as const, id: x.id, f: x.feature! }))];
  for (const { kind, id, f } of held) {
    if (f.properties.region) continue;
    const old = (f.properties as { pinMap?: unknown }).pinMap;
    add("no-region", "problem", kind, id, typeof old === "string" ? `Belongs to no map: it still names "${old}", from before pin maps became maps.` : "Belongs to no map.");
  }

  // A pin or route that belongs to a map (region): that map must exist, on its own slot.
  const regionSlot = new Map(input.regions.map((r) => [r.id, r.feature?.properties.slot]));
  for (const { kind, id, f } of held) {
    const rid = f.properties.region;
    if (!rid) continue;
    if (!regionSlot.has(rid)) add("missing-region", "problem", kind, id, `Belongs to the map "${rid}", which doesn't exist.`);
    else if (regionSlot.get(rid) !== undefined && regionSlot.get(rid) !== f.properties.slot) add("missing-region", "problem", kind, id, `Belongs to the map "${rid}", which is on another slot ("${regionSlot.get(rid)}", not "${f.properties.slot}").`);
  }

  const placed = placements(input.categories);
  if (input.categories?.categories.length)
    for (const { id } of regions) if (!placed.has(id)) add("no-category", "notice", "region", id, "Not in any folder.");

  for (const { id, feature: f } of regions) {
    const p = f!.properties;
    if (p.linked?.length) continue; // a linked region's colours come from the regions it links
    const parts = polygonsOf(f!.geometry).length;
    const inUse = new Set((p.partLegend ?? []).slice(0, parts));
    if (!p.partLegend) inUse.add(OWN_COLOUR);
    if (p.colorLabel?.trim() && !inUse.has(OWN_COLOUR) && p.partLegend) add("empty-colour", "notice", "region", id, `The folder "${p.colorLabel.trim()}" (the map's own colour) has no parts.`);
    (p.legend ?? []).forEach((e, i) => {
      if (!inUse.has(i)) add("empty-colour", "notice", "region", id, `The colour folder "${e.label || e.color}" has no parts.`);
    });
  }

  for (const { id, feature: f } of regions) {
    const n = vertexCount(f!.geometry);
    if (n > MAX_VERTICES) add("near-cap", "problem", "region", id, `${n.toLocaleString("en")} vertices, over the limit of ${MAX_VERTICES.toLocaleString("en")}.`);
    else if (n >= WARN_VERTICES) add("near-cap", "notice", "region", id, `${n.toLocaleString("en")} of ${MAX_VERTICES.toLocaleString("en")} vertices (${Math.round((n / MAX_VERTICES) * 100)}%).`);
  }

  const order = new Map(HEALTH_CHECKS.map((c, i) => [c.code, i]));
  // Gaps and slivers: the biggest first.
  return out.sort((a, b) => order.get(a.code)! - order.get(b.code)! || (b.spot?.area ?? 0) - (a.spot?.area ?? 0) || a.subject.id.localeCompare(b.subject.id));
}

/** Issues grouped by check, in the Health tab's order; checks with nothing to report are left out. */
export function groupIssues(issues: readonly HealthIssue[]): { check: (typeof HEALTH_CHECKS)[number]; issues: HealthIssue[] }[] {
  return HEALTH_CHECKS.map((check) => ({ check, issues: issues.filter((i) => i.code === check.code) })).filter((g) => g.issues.length);
}

/** The report as Markdown, for the weekly run's summary. */
export function healthMarkdown(issues: readonly HealthIssue[]): string {
  if (!issues.length) return "## Content health\n\nNo problems found.\n";
  const lines = ["## Content health", "", `${issues.length} thing${issues.length === 1 ? "" : "s"} to look at.`, ""];
  for (const g of groupIssues(issues)) {
    lines.push(`### ${g.check.title} (${g.issues.length})`, "", g.check.help, "");
    for (const i of g.issues) lines.push(i.spot ? `- ${i.message} At longitude ${i.spot.at[0].toFixed(3)}, latitude ${i.spot.at[1].toFixed(3)}.` : `- ${i.subject.kind === "region" ? "map" : i.subject.kind} \`${i.subject.id}\`: ${i.message}`);
    lines.push("");
  }
  return lines.join("\n");
}
