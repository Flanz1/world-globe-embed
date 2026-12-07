/**
 * Health tab, "Broken embeds": embeds in published Obsidian notes (from usage.json) that point at a slot or region that no
 * longer exists. It reads what the page has already loaded, so it costs no requests. Kept apart from health.ts, which only
 * calls `brokenEmbedsSection` once.
 */
import { h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { regionEntries } from "./regions.ts";
import { usageAge, usageFile } from "./usage.ts";
import { PIN_KINDS } from "../shared/pins.ts";
import { brokenEmbeds, type BrokenEmbed } from "../shared/usage.ts";
import type { SlotsFile } from "../shared/types.ts";

const KINDS = new Set<string>(PIN_KINDS.map((k) => k.id));

/** The embeds that point at something gone, given what exists now. */
export function currentBrokenEmbeds(slots: SlotsFile): BrokenEmbed[] {
  return brokenEmbeds(usageFile(), {
    slots: new Set(Object.keys(slots.slots)),
    regions: new Set(regionEntries().map((e) => e.id)),
    pinKinds: KINDS,
  });
}

const GONE: Record<BrokenEmbed["kind"], string> = { slot: "slot", region: "map" };

function row(b: BrokenEmbed): HTMLElement {
  const href = /^https:\/\//i.test(b.note.url) ? b.note.url : null;
  return h(
    "li",
    { className: "hl-row", dataset: { severity: "problem", brokenNote: b.note.path, brokenId: b.id } },
    h("span", { className: "hl-kind small", textContent: `Problem · ${GONE[b.kind]}` }),
    h(
      "span",
      { className: "hl-what" },
      href ? h("a", { href, target: "_blank", rel: "noopener", textContent: b.note.title, title: b.note.path }) : h("strong", { textContent: b.note.title, title: b.note.path }),
      " ",
      h("span", { className: "muted" }, `embeds ${GONE[b.kind]} `, h("code", { textContent: b.id }), " which doesn't exist any more"),
    ),
  );
}

/** The section for the Health tab (open when fewer than ten, like the other groups): the broken embeds, or a quiet line when there is nothing to show. */
export function brokenEmbedsSection(slots: SlotsFile): HTMLElement {
  if (!usageFile())
    return h("p", { className: "muted small", dataset: { brokenEmbeds: "unavailable" }, textContent: "Broken embeds: not checked yet. The notes are read from Obsidian when the site is built, and there is no list of them yet." });
  const broken = currentBrokenEmbeds(slots);
  if (!broken.length) return h("p", { className: "muted small", dataset: { brokenEmbeds: "none" }, textContent: `✓ No broken embeds in the published notes · ${usageAge()}.` });
  return h(
    "details",
    { className: "hl-group", open: broken.length < 10, dataset: { check: "broken-embeds", brokenEmbeds: String(broken.length) } },
    h("summary", {}, "Broken embeds", h("span", { className: "badge", textContent: String(broken.length) })),
    h("p", { className: "muted small", textContent: `${plural(broken.length, "embed")} in published notes ${broken.length === 1 ? "points" : "point"} at something that was deleted or renamed, so readers see a broken embed. ${usageAge()}.` }),
    h("ul", { className: "hl-list" }, ...broken.map(row)),
  );
}
