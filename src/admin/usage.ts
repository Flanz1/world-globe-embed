/**
 * Embed usage on the admin page: which Obsidian notes embed a region, pin map or slot. The site's build writes usage.json (see
 * scripts/embed-usage.ts, parsing in src/shared/usage.ts); this reads it once per page load. It gives cards a "Used in 3 notes" line that
 * opens to the notes, and gives the delete and change-id dialogs a warning that names the notes. Without usage.json (a build that
 * couldn't reach Obsidian, or an old site) none of it shows and nothing is blocked.
 */
import { h, SITE } from "./dom.ts";
import { ago } from "../shared/activity.ts";
import { breakText, indexUsage, parseUsage, usedText, type UsageFile, type UsageIndex, type UsageNote } from "../shared/usage.ts";

export type UsageKind = "region" | "pinmap" | "slot";

let file: UsageFile | null = null;
let index: UsageIndex = indexUsage(null);
let changed: () => void = () => {};

export const initUsage = (onChange: () => void): void => void (changed = onChange);

/** The notes that embed `id`, or null while there is no usage file (unknown, not "none"). */
export function usageNotes(kind: UsageKind, id: string): UsageNote[] | null {
  if (!file) return null;
  const m = kind === "region" ? index.regions : kind === "pinmap" ? index.pinMaps : index.slots;
  return m.get(id) ?? [];
}

/** The notes that embed any of `ids`, each once. Null without a usage file. */
export function usageNotesOf(kind: UsageKind, ids: readonly string[]): UsageNote[] | null {
  if (!file) return null;
  const all = new Set<UsageNote>();
  for (const id of ids) for (const n of usageNotes(kind, id) ?? []) all.add(n);
  return [...all].sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
}

export const usageFile = (): UsageFile | null => file;

/** "Notes read 3 h ago" (when usage.json was made), or "" without one. */
export const usageAge = (): string => (file ? `Notes read ${ago(file.generated)}` : "");

/** Reads usage.json from the live site (quietly: no file is a normal state), then asks the page to redraw. */
export async function loadUsage(): Promise<void> {
  try {
    const r = await fetch(new URL("usage.json", SITE), { cache: "no-cache" });
    file = r.ok ? parseUsage(await r.json()) : null;
  } catch {
    file = null;
  }
  index = indexUsage(file);
  changed();
}

/** Only real web addresses become links (the file is data from the public site, not trusted markup). */
const safeHref = (u: string): string | null => (/^https:\/\/[^\s]+$/i.test(u) ? u : null);

const link = (n: UsageNote): HTMLElement => {
  const href = safeHref(n.url);
  return href ? h("a", { href, target: "_blank", rel: "noopener", textContent: n.title, title: n.path }) : h("span", { textContent: n.title, title: n.path });
};

const SHOWN = 40;

/** The notes as a list of links (capped, with "and N more"). */
function noteList(notes: readonly UsageNote[], cls = "usage-list"): HTMLElement {
  return h("ul", { className: cls }, ...notes.slice(0, SHOWN).map((n) => h("li", {}, link(n))), notes.length > SHOWN ? h("li", { className: "muted", textContent: `and ${notes.length - SHOWN} more` }) : null);
}

/**
 * "Used in 3 notes" for a card, opening to the notes that embed it (and when they were read). Null without a usage file, so a card
 * shows nothing rather than a wrong "not used".
 */
export function usageLine(kind: UsageKind, id: string): HTMLElement | null {
  const notes = usageNotes(kind, id);
  if (!notes) return null;
  const key = `${kind}:${id}`;
  if (!notes.length) return h("div", { className: "usage muted small", dataset: { usageFor: key, usageCount: "0" }, textContent: usedText(0), title: usageAge() });
  return h(
    "details",
    { className: "usage", dataset: { usageFor: key, usageCount: String(notes.length) } },
    h("summary", { className: "small" }, h("span", { className: "badge usage-badge", textContent: usedText(notes.length) })),
    noteList(notes),
    h("p", { className: "muted small usage-age", textContent: usageAge() }),
  );
}

/**
 * The warning before a delete or an id change: "These 3 notes will show a broken embed", naming them. Never blocks. Null when no note
 * uses it, or there is no usage file.
 */
export function usageWarning(kind: UsageKind, ids: readonly string[], what: string): HTMLElement | null {
  const notes = usageNotesOf(kind, ids);
  if (!notes?.length) return null;
  return h(
    "div",
    { className: "rename-note usage-warning", role: "note", dataset: { usageWarning: String(notes.length) } },
    h("span", { className: "rename-note-icon", ariaHidden: "true", textContent: "⚠" }),
    h(
      "div",
      {},
      h("strong", { textContent: `${breakText(notes.length)}.` }),
      ` ${what}`,
      noteList(notes, "usage-list usage-warn-list"),
      h("span", { className: "muted small", textContent: usageAge() }),
    ),
  );
}
