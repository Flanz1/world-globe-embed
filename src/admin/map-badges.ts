/**
 * What needs a look on the Maps tab: per map, its Health notices (the content health check of src/shared/health.ts,
 * without the slow gap and sliver search), the suggestions waiting for it and its open comments; and the same added up
 * for a folder. Read from what the page has already loaded, so it costs no requests. The Health tab keeps its own copy
 * of the check (src/admin/health.ts); this file only counts.
 */
import type { HealthIssue } from "../shared/health.ts";
import type { CategoriesFile } from "../shared/categories.ts";
import type { SlotsFile } from "../shared/types.ts";
import { h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { openCountFor } from "./comments.ts";
import { pendingFor } from "./suggestions.ts";
import { checkRead } from "./unread.ts";
import type { RegionEntry } from "./regions.ts";

export interface Look {
  /** Health findings about the map: problems and notices. */
  problems: number;
  notices: number;
  /** Suggestions waiting (only counted for maps the person may edit, as the review list does). */
  suggestions: number;
  /** Open reviewer comments. */
  comments: number;
}

const NONE: Look = { problems: 0, notices: 0, suggestions: 0, comments: 0 };

let cache: { key: unknown[]; issues: Map<string, HealthIssue[]> } | null = null;

/** The health findings per map id, worked out again only when the maps, pins, routes, folders or slots change. */
export function healthByMap(regions: readonly RegionEntry[], categories: CategoriesFile, slots: SlotsFile): Map<string, HealthIssue[]> {
  const key = [regions, pinEntries(), routeEntries(), categories, slots];
  if (cache && cache.key.every((k, i) => k === key[i])) return cache.issues;
  const out = new Map<string, HealthIssue[]>();
  try {
    const issues = checkRead({ regions: regions as RegionEntry[], pins: pinEntries(), routes: routeEntries(), categories, slots });
    for (const i of issues) {
      if (i.subject.kind !== "region") continue;
      const list = out.get(i.subject.id);
      if (list) list.push(i);
      else out.set(i.subject.id, [i]);
    }
  } catch {
    /* a check that throws on odd content must never break the list */
  }
  cache = { key, issues: out };
  return out;
}

/** What needs a look on one map. `mayEdit`: suggestions only count for maps the person may edit. */
export function lookOf(id: string, health: Map<string, HealthIssue[]>, mayEdit: boolean): Look {
  const list = health.get(id) ?? [];
  const problems = list.filter((i) => i.severity === "problem").length;
  return { problems, notices: list.length - problems, suggestions: mayEdit ? pendingFor(id) : 0, comments: openCountFor(id) };
}

export const addLooks = (a: Look, b: Look): Look => ({ problems: a.problems + b.problems, notices: a.notices + b.notices, suggestions: a.suggestions + b.suggestions, comments: a.comments + b.comments });
export const noLook = (): Look => ({ ...NONE });
export const needsLook = (l: Look): boolean => !!(l.problems || l.notices || l.suggestions || l.comments);

/** The badges for a row or a folder head: Health first, then suggestions, then comments. Words, never colour alone. */
export function lookBadges(l: Look, health: readonly HealthIssue[] = []): HTMLElement[] {
  const out: HTMLElement[] = [];
  const n = l.problems + l.notices;
  if (n) {
    const tip = health.length ? health.slice(0, 4).map((i) => i.message).join("\n") + (health.length > 4 ? `\n…and ${health.length - 4} more` : "") : "See the Health tab";
    out.push(h("span", { className: `badge ${l.problems ? "error" : "warn"} rlook`, textContent: l.problems ? plural(l.problems, "problem") : plural(l.notices, "notice"), title: tip, dataset: { look: "health" } }));
  }
  if (l.suggestions) out.push(h("span", { className: "badge warn rlook", textContent: plural(l.suggestions, "suggestion"), title: "Suggested changes waiting for you", dataset: { look: "suggestions" } }));
  if (l.comments) out.push(h("span", { className: "badge rlook", textContent: plural(l.comments, "comment"), title: "Open comments", dataset: { look: "comments" } }));
  return out;
}
