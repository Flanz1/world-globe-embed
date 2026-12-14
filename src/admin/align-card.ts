/**
 * The "Re-upload" section of a base map card: what the last re-upload moved (when, by whom, how the placement was
 * chosen, how well the maps matched, how many items moved), the items flagged for a look (links into the admin), older
 * re-uploads folded away, and Review… (when the old image was kept): the previous image laid over the current one at the
 * placement, with the content on top, and "Fix by hand…", which opens the Warp tool on those two pictures.
 */
import { h } from "./dom.ts";
import { SITE } from "./dom.ts";
import { modal } from "./region-dialogs.ts";
import { loadMapImage } from "./images.ts";
import { regionEntries } from "./regions.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { canWarp, openWarp, type WarpDeps } from "./warp.ts";
import { createAlignView } from "./align-view.ts";
import { contentWords, describePlacement, flagHref, flagWords, parseFlag, scoreWords, sourceWords, type Flag, type MapContent } from "./align-math.ts";
import { plural } from "./helpers.ts";
import { SURE_SCORE, placementPairs } from "../shared/align.ts";
import type { MapAlignment, MapMeta, SlotsFile } from "../shared/types.ts";

export interface AlignCardDeps extends WarpDeps {
  slots: () => SlotsFile;
  /** What is drawn on a map now (null while it is still being read). */
  content: (id: string) => MapContent | null;
}

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The map a pin or route belongs to in the admin (its region), or null when it is gone. */
function regionOf(kind: "pin" | "route", id: string): string | null {
  const f = kind === "pin" ? pinEntries().find((e) => e.id === id)?.feature : routeEntries().find((e) => e.id === id)?.feature;
  return f?.properties.region ?? null;
}

/** What a flagged item is called: its name when it is loaded, else its id. */
function flagName(f: Flag): string {
  const p = parseFlag(f.item);
  if (!p) return f.item;
  const name =
    p.kind === "region" ? regionEntries().find((e) => e.id === p.id)?.feature?.properties.name : p.kind === "pin" ? pinEntries().find((e) => e.id === p.id)?.feature?.properties.name : routeEntries().find((e) => e.id === p.id)?.feature?.properties.name;
  return `${p.kind === "region" ? "Map" : p.kind === "pin" ? "Pin" : "Route"} ${name?.trim() || p.id}`;
}

/** One flagged item: a link into the admin (when the item still exists) and why it was flagged, in words. */
function flagItem(f: Flag): HTMLElement {
  const href = flagHref(f, regionOf, (id) => regionEntries().some((e) => e.id === id));
  return h(
    "li",
    { dataset: { flag: f.item, why: f.why } },
    href ? h("a", { href, textContent: flagName(f), title: "Open it in the editor" }) : h("span", { textContent: flagName(f) }),
    h("span", { className: "small muted", textContent: ` — ${flagWords(f.why)}` }),
  );
}

/** The facts of one re-upload, as small print. */
function facts(a: MapAlignment): HTMLElement[] {
  const m = a.moved;
  return [
    h("p", { className: "small al-facts", textContent: `${when(a.date)} · by ${a.by} · placement ${sourceWords(a.source)} · ${scoreWords(a.score, a.score >= SURE_SCORE)}` }),
    h("p", { className: "small al-facts", textContent: `Moved: ${contentWords(m)}.` }),
  ];
}

const SHOWN = 5;

function flagList(a: MapAlignment): HTMLElement | null {
  if (!a.flagged.length) return null;
  const more = a.flagged.slice(SHOWN);
  return h(
    "div",
    { className: "al-flags" },
    h("p", { className: "small" }, h("strong", { textContent: `${plural(a.flagged.length, "item")} to check by hand` }), " (the old map's edge or the picture under them didn't line up):"),
    h("ul", { className: "small al-flaglist" }, ...a.flagged.slice(0, SHOWN).map(flagItem)),
    more.length ? h("details", {}, h("summary", { className: "small", textContent: `${more.length} more` }), h("ul", { className: "small al-flaglist" }, ...more.map(flagItem))) : null,
  );
}

/** The card's section, or null for a map that was never re-uploaded over. */
export function alignmentSection(m: MapMeta, deps: AlignCardDeps): HTMLElement | null {
  const list = m.alignments ?? [];
  if (!list.length) return null;
  const [latest, ...older] = list;
  const review = latest.reference ? h("button", { type: "button", className: "ghost", textContent: "Review…", title: "Compare the previous image with the current one, and fix items by hand", dataset: { action: "align-review", map: m.id }, onclick: () => openReview(m, latest, deps) }) : null;
  return h(
    "div",
    { className: "al-card", dataset: { role: "alignment", map: m.id } },
    h("h3", { className: "al-title", textContent: "Last re-upload" }),
    ...facts(latest),
    flagList(latest),
    review ? h("div", { className: "map-foot" }, review) : null,
    older.length
      ? h("details", { className: "al-history" }, h("summary", { className: "small", textContent: `History (${older.length})` }), ...older.map((a) => h("div", { className: "al-old" }, ...facts(a), flagList(a))))
      : null,
  );
}

/** Review…: the previous image over the current one at the placement, and a way to fix by hand. */
export function openReview(m: MapMeta, a: MapAlignment, deps: AlignCardDeps): void {
  const dlg = modal(`Review the re-upload of ${m.name}`, "al-review al-wide");
  const status = h("p", { className: "muted", role: "status", textContent: "Loading both images…" });
  dlg.body.append(
    h("p", { className: "small", textContent: `${when(a.date)} · by ${a.by}. The previous image is laid over the current one where its content was moved from (${sourceWords(a.source)}). The outlines are the content as it is now: they should sit on the same coasts in both.` }),
    h("p", { className: "small", textContent: describePlacement(a.placement, m.width, m.height) }),
    status,
  );
  const url = new URL(a.reference!, SITE).href;
  const ref = new Image();
  ref.decoding = "async";
  let view: ReturnType<typeof createAlignView> | null = null;
  dlg.dlg.addEventListener("close", () => view?.destroy());
  // The slots with content on this map: the Warp tool works on one slot at a time.
  // Each slot's count of flagged items: the one with the most is offered first, and a picker shows when there are several.
  const flaggedIn = new Map<string, number>();
  const flaggedItems = new Set(a.flagged.map((f) => f.item));
  const tally = (kind: string, f: { id?: string | number; properties: { map?: string; slot: string } } | null | undefined) => {
    if (!f || f.properties.map !== m.id) return;
    const n = flaggedIn.get(f.properties.slot) ?? 0;
    flaggedIn.set(f.properties.slot, n + (flaggedItems.has(`${kind}:${f.id}`) ? 1 : 0));
  };
  for (const e of regionEntries()) tally("region", e.feature);
  for (const e of pinEntries()) tally("pin", e.feature);
  for (const e of routeEntries()) tally("route", e.feature);
  const slotsFor = [...flaggedIn.keys()].sort((x, y) => flaggedIn.get(y)! - flaggedIn.get(x)! || x.localeCompare(y));
  const slotPick = h("select", { dataset: { role: "align-fix-slot" } });
  slotPick.setAttribute("aria-label", "Slot to fix");
  for (const slug of slotsFor) {
    const n = flaggedIn.get(slug)!;
    slotPick.append(h("option", { value: slug, textContent: `${deps.slots().slots[slug]?.title ?? slug}${n ? ` (${n} flagged)` : ""}` }));
  }
  const fix = h("button", { type: "button", textContent: "Fix by hand…", title: "Open the Warp tool with the previous image on the left, to correct items the match got wrong", dataset: { action: "align-fix" } });
  const why = !canWarp() ? "Fixing by hand needs the Maps and edit-others permissions." : !slotsFor.length ? "Nothing on this map belongs to a slot to fix." : "";
  fix.disabled = !!why;
  if (why) fix.title = why;
  fix.addEventListener("click", () => {
    dlg.close();
    const slug = slotPick.value || slotsFor[0];
    const slot = deps.slots().slots[slug] ?? { map: m.id };
    openWarp(deps, slug, slot, {
      toMap: m.id,
      from: { image: url, label: `Previous image of ${m.name}` },
      pairs: placementPairs(a.placement),
      moved: a.placement,
      only: new Set(a.flagged.map((f) => f.item)),
    });
  });
  dlg.foot.append(h("button", { type: "button", className: "ghost", textContent: "Close", onclick: dlg.close }), ...(slotsFor.length > 1 ? [slotPick] : []), fix);
  void Promise.all([
    new Promise<HTMLImageElement>((ok, fail) => {
      ref.onload = () => ok(ref);
      ref.onerror = () => fail(new Error("The previous image isn't available (its copy may have been deleted by a newer upload)."));
      ref.src = url;
    }),
    loadMapImage(m, 2048),
  ]).then(
    ([old, cur]) => {
      const c = deps.content(m.id);
      view = createAlignView({ oldName: "Previous image", newName: "Current image", neu: cur, old, placement: a.placement, shapes: c?.shapes ?? [], moveShapes: false, label: "The previous image laid over the current one, with the content outlined" });
      status.replaceWith(view.el);
      view.draw();
    },
    (e: Error) => {
      status.textContent = e.message;
      status.className = "error";
      status.setAttribute("role", "alert");
    },
  );
}
