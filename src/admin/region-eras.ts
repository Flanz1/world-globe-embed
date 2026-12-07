/**
 * Eras and dates on the Regions tab (see src/shared/eras.ts, timeline.ts): a region's years as a badge on its row and
 * card, and a region's later eras listed right under it, indented, in the order they start.
 */
import { eraGroup } from "../shared/eras.ts";
import type { RegionFeature } from "../shared/region.ts";
import { isYear, rangeText } from "../shared/timeline.ts";
import { h } from "./dom.ts";

type Entry = { id: string; feature?: RegionFeature | null };

const startOf = (e: Entry) => (isYear(e.feature?.properties.from) ? e.feature!.properties.from! : -Infinity);

/** The base of an era (when it exists among `all`), else undefined. */
export function baseOf(e: Entry, all: readonly Entry[]): string | undefined {
  const b = e.feature?.properties.eraOf;
  return b && all.some((x) => x.id === b && !x.feature?.properties.eraOf) ? b : undefined;
}

/** `list` with each base's eras moved right after it (by start year); an era whose base isn't in `list` stays where it is. */
export function eraOrder<T extends Entry>(list: readonly T[]): T[] {
  // As baseOf: only a base that isn't an era itself takes eras under it. An era of an era (or a loop of them) stays
  // where it is instead of being moved under a row that is itself moved, and dropped.
  const byId = new Map(list.map((e) => [e.id, e]));
  const baseIn = (e: T): string | undefined => {
    const b = e.feature?.properties.eraOf;
    return b && b !== e.id && byId.has(b) && !byId.get(b)!.feature?.properties.eraOf ? b : undefined;
  };
  const kids = new Map<string, T[]>();
  for (const e of list) {
    const b = baseIn(e);
    if (b) kids.set(b, [...(kids.get(b) ?? []), e]);
  }
  const out: T[] = [];
  for (const e of list) {
    if (baseIn(e)) continue;
    out.push(e, ...(kids.get(e.id) ?? []).sort((x, y) => startOf(x) - startOf(y) || x.id.localeCompare(y.id)));
  }
  return out;
}

/** The years badge of a row or card ("1200–1350"), or null for an undated region. */
export function datesBadge(e: Entry): HTMLElement | null {
  const t = rangeText(e.feature?.properties);
  return t ? h("span", { className: "badge rdates", textContent: t, title: "The years it exists (embeds with a timeline show it only then)" }) : null;
}

/** Marks a row as a later era of a base shown above it: indented, with a small "era" badge. */
export function markEra(row: HTMLElement, e: Entry, all: readonly Entry[]): void {
  const b = baseOf(e, all);
  if (!b) return;
  row.dataset.eraOf = b;
  row.style.marginInlineStart = "20px";
  row.querySelector(".rrow-name")?.before(h("span", { className: "badge", textContent: "era", title: `A later era of "${b}"` }));
}

/** The card's line about its era group ("Era of kingdom · eras: kingdom 1000–1200, kingdom-1200 from 1200"), or null. */
export function eraLine(e: Entry, all: readonly Entry[]): HTMLElement | null {
  const byId = new Map(all.map((x) => [x.id, x]));
  const group = eraGroup((id) => byId.get(id)?.feature?.properties, byId.keys(), e.id);
  if (!group.length) return null;
  const list = group.map((g) => `${g.id}${rangeText(g) ? ` (${rangeText(g)})` : ""}`).join(", ");
  return h("div", { className: "muted small reras", dataset: { eras: e.id } }, e.feature?.properties.eraOf ? `Era of ${e.feature.properties.eraOf} · ` : "", `Eras: ${list}`);
}
