/**
 * The Maps tab's detail pane when nothing is picked: an overview of the slot (or of every slot) with its counts, what
 * needs a look (Health notices, suggestions waiting, open comments) and the latest saves. Built from what the page has
 * already loaded; picking a map from it shows that map.
 */
import { polygonsOf } from "../shared/geo.ts";
import type { HealthIssue } from "../shared/health.ts";
import type { PinFeature } from "../shared/pins.ts";
import type { SlotsFile } from "../shared/types.ts";
import { h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { mapThumb } from "./map-thumb.ts";
import { openCountFor } from "./comments.ts";
import { navigate } from "./router.ts";
import type { RegionEntry } from "./regions.ts";

export interface OverviewInput {
  entries: readonly RegionEntry[];
  /** The slot the list is filtered to ("" = all). */
  slot: string;
  slots: SlotsFile;
  folders: number;
  health: Map<string, HealthIssue[]>;
  /** Suggestions waiting for this person (the panel above the list). */
  suggestions: number;
  pins: (id: string) => PinFeature[];
  routes: (id: string) => number;
  title: (e: RegionEntry) => string;
  pick: (id: string) => void;
}

const when = (iso: string): string => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** A map as a small button: thumbnail, name and a quiet line; picking shows it in the pane. */
function mapLine(o: OverviewInput, e: RegionEntry, line: string, action: string): HTMLElement {
  return h(
    "button",
    { type: "button", className: "r-ov-map", dataset: { action, region: e.id }, title: "Show this map", onclick: () => o.pick(e.id) },
    mapThumb({ id: e.id, sha: e.sha, feature: e.feature, pins: o.pins(e.id) }),
    h("span", { className: "r-ov-name", textContent: o.title(e) }),
    h("span", { className: "muted small", textContent: line }),
  );
}

export function overviewPane(o: OverviewInput): HTMLElement {
  const all = o.entries.filter((e) => !o.slot || e.feature?.properties.slot === o.slot);
  const slugs = Object.keys(o.slots.slots);
  const one = o.slot || (slugs.length === 1 ? slugs[0] : "");
  const slot = one ? o.slots.slots[one] : undefined;
  const title = one ? (slot?.title ?? one) : "All slots";
  const parts = all.reduce((n, e) => n + (e.feature ? polygonsOf(e.feature.geometry).length : 0), 0);
  const pins = all.reduce((n, e) => n + o.pins(e.id).length, 0);
  const routes = all.reduce((n, e) => n + o.routes(e.id), 0);
  const kv = (k: string, v: string) => [h("dt", { textContent: k }), h("dd", { textContent: v })];

  const flagged = all.filter((e) => o.health.get(e.id)?.length);
  const commented = all.filter((e) => openCountFor(e.id)).sort((a, b) => openCountFor(b.id) - openCountFor(a.id));
  const look: HTMLElement[] = [];
  if (flagged.length) {
    const n = flagged.reduce((s, e) => s + o.health.get(e.id)!.length, 0);
    look.push(h("button", { type: "button", className: "r-ov-look", dataset: { action: "open-health" }, onclick: () => navigate("#health") }, h("span", { className: "badge warn", textContent: plural(n, "notice") }), ` on ${plural(flagged.length, "map")}: open Health`));
  }
  if (o.suggestions) {
    look.push(
      h("button", { type: "button", className: "r-ov-look", dataset: { action: "show-suggestions" }, onclick: () => document.querySelector<HTMLElement>("#suggestions")?.scrollIntoView({ block: "start" }) }, h("span", { className: "badge warn", textContent: plural(o.suggestions, "suggestion") }), " waiting for you"),
    );
  }
  for (const e of commented.slice(0, 5)) look.push(mapLine(o, e, plural(openCountFor(e.id), "open comment"), "show-commented"));
  const latest = all
    .filter((e) => e.feature)
    .map((e) => ({ e, at: e.commit?.date || e.feature!.properties.updated || "" }))
    .filter((x) => x.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 5);

  return h(
    "div",
    { className: "r-insp-body r-ov", dataset: { inspOverview: one || "all" } },
    h("div", { className: "r-insp-head" }, h("h3", { className: "r-insp-title", tabIndex: -1, textContent: title }), h("span", { className: "muted small r-ov-sub", textContent: one ? `Slot ${one}${slot ? ` · base map ${slot.map}` : ""}` : plural(slugs.length, "slot") })),
    h("dl", { className: "r-facts r-ov-counts" }, ...kv("Maps", String(all.length)), ...kv("Folders", String(o.folders)), ...kv("Parts", parts.toLocaleString()), ...kv("Pins", pins.toLocaleString()), ...kv("Routes", routes.toLocaleString())),
    h("h4", { className: "r-insp-h", textContent: "Needs a look" }),
    look.length ? h("div", { className: "r-ov-list" }, ...look) : h("p", { className: "muted small", dataset: { look: "none" }, textContent: "✓ Nothing waiting: no Health notices, suggestions or open comments." }),
    latest.length ? h("h4", { className: "r-insp-h", textContent: "Latest saves" }) : null,
    latest.length ? h("div", { className: "r-ov-list" }, ...latest.map(({ e, at }) => mapLine(o, e, `${e.feature!.properties.updatedBy?.login ?? e.commit?.author ?? ""}${e.feature!.properties.updatedBy?.login || e.commit?.author ? " · " : ""}${when(at)}`, "show-latest"))) : null,
    h("p", { className: "muted small r-ov-hint", textContent: "Pick a map or folder to see its actions. Double-click a map, or press Enter on it, to edit it." }),
  );
}
