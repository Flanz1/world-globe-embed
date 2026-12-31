/**
 * "Warp regions…": moves every region, pin and route of a slot from the map they were drawn on onto a redrawn map.
 *
 * Opt-in: only opened from the slot card's More… menu (maps + edit-others permission). Nothing opens it or
 * suggests it when a map changes, and the Regions tab's "drawn on a different map" badge is left alone.
 *
 * The admin clicks matching spots on the old map (left pane) and the new map (right pane); from 3+ pairs
 * shared/warp.ts fits the warp. The new pane previews every ticked region and pin warped, with the old outlines
 * as an onion-skin overlay (warp-preview.ts, its panes in warp-pane.ts). Apply writes the warped files in batches
 * (warp-apply.ts; the admin API takes a limited number of region files per save), each region and pin re-read fresh
 * so a save made meanwhile isn't lost.
 * The placed points are kept in this browser (localStorage) until applied.
 */
import { h } from "./dom.ts";
import { plural } from "./helpers.ts";
import { modal } from "./region-dialogs.ts";
import { canEdit, currentUser } from "./session.ts";
import { regionEntries } from "./regions.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { linesOf, routeColor, routePath } from "../shared/routes.ts";
import type { GitHub } from "./github.ts";
import type { MapMeta, Placement, Slot } from "../shared/types.ts";
import { mapPosition, placementPairs, unmapPosition, SURE_SCORE } from "../shared/align.ts";
import { MATCH_WIDTH, createAligner, grayOf, type Aligner } from "./align-client.ts";
import { scoreWords } from "./align-math.ts";
import { confirmBox } from "./region-dialogs.ts";
import { pinPath } from "../shared/pins.ts";
import { round, type Position, type RegionGeometry } from "../shared/geo.ts";
import { MIN_PAIRS, fitWarp, type WarpFit, type WarpPair } from "../shared/warp.ts";
import { colourOf, createWarpPreview, styled } from "./warp-preview.ts";
import { createWarpApply, heldText } from "./warp-apply.ts";
import { tryStorage } from "../shared/storage.ts";

/**
 * How the tool starts when it isn't opened from a slot's menu: the review of a re-upload (align-card.ts) opens it with
 * the map's previous image on the left, the placement's point pairs already in, and only the flagged items ticked.
 */
export interface WarpStart {
  /** The base map everything moves onto (default: the slot's own). */
  toMap?: string;
  /** The left pane's picture, instead of a From base map (the content is drawn on `toMap` and was already moved onto it). */
  from?: { image: string; label: string };
  /** Point pairs to start with (when no draft was kept). */
  pairs?: WarpPair[];
  /** The placement the content was moved by: the left pane shows it back at its old positions, and the pairs' left points are mapped forward by it to meet the content as it is now. */
  moved?: Placement;
  /** Items ticked at the start, as `<kind>:<id>` (the others start unticked). */
  only?: Set<string>;
}

export interface WarpDeps {
  gh: () => GitHub;
  maps: () => MapMeta[];
  /** After the last save: status, run polling and a reload of the page's data. */
  afterCommit: (sha: string) => Promise<void>;
}

/** A pair as it is being placed: one side may still be missing. */
export interface Spot {
  from?: Position;
  to?: Position;
}

export interface Item {
  kind: "region" | "pin" | "route";
  id: string;
  path: string;
  name: string;
  /** Why this one can't be moved by this person (empty = can). */
  why: string;
  on: boolean;
  geometry?: RegionGeometry;
  provinceBorders?: Position[][];
  at?: Position;
  /** A route's sections. */
  lines?: Position[][];
  color: string;
}

const DRAFT = (slug: string, from: string, to: string) => `wge-warp:${slug}:${from}:${to}`;

interface Draft {
  spots: Spot[];
  straight: boolean;
  smooth: number;
}

function loadDraft(key: string): Draft | null {
  // Anything odd in what was stored (or no storage) reads as no draft.
  return tryStorage(() => {
    const j = JSON.parse(localStorage.getItem(key) ?? "null") as { spots?: Spot[]; straight?: boolean; smooth?: number } | null;
    if (!j || !Array.isArray(j.spots)) return null;
    const ok = (p: unknown): p is Position => Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number" && Number.isFinite(v));
    return { spots: j.spots.map((s) => ({ ...(ok(s.from) ? { from: s.from } : {}), ...(ok(s.to) ? { to: s.to } : {}) })), straight: !!j.straight, smooth: Number(j.smooth) || 0 };
  }, null);
}
function saveDraft(key: string, d: Draft | null): void {
  // No storage: points just aren't kept.
  tryStorage(() => (!d || !d.spots.length ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(d))), undefined);
}

/* ── The dialog ── */

/** Regions and pins of a slot, as the warp list shows them. */
function itemsOf(slug: string, fromMap: string, only?: Set<string>): Item[] {
  const out: Item[] = [];
  for (const e of regionEntries()) {
    const f = e.feature;
    if (!f || f.properties.slot !== slug || f.properties.map !== fromMap) continue;
    const why = canEdit(f) ? "" : "You can't edit this map (someone else made it).";
    out.push({ kind: "region", id: e.id, path: e.path, name: f.properties.name || e.id, why, on: !why, geometry: f.geometry, provinceBorders: f.properties.provinceBorders, color: f.properties.color || "#c33" });
  }
  for (const e of pinEntries()) {
    const f = e.feature;
    if (!f || f.properties.slot !== slug || f.properties.map !== fromMap) continue;
    const why = canEdit(f) ? "" : "You can't edit this pin (someone else placed it).";
    out.push({ kind: "pin", id: e.id, path: pinPath(e.id), name: f.properties.name || e.id, why, on: !why, at: f.geometry.coordinates, color: f.properties.color || "#fff" });
  }
  for (const e of routeEntries()) {
    const f = e.feature;
    if (!f || f.properties.slot !== slug || f.properties.map !== fromMap) continue;
    const why = canEdit(f) ? "" : "You can't edit this route (someone else drew it).";
    out.push({ kind: "route", id: e.id, path: routePath(e.id), name: f.properties.name || e.id, why, on: !why, lines: linesOf(f.geometry), color: routeColor(f.properties) });
  }
  if (only) for (const it of out) it.on = it.on && only.has(`${it.kind}:${it.id}`);
  const order = { region: 0, pin: 1, route: 2 };
  out.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : order[a.kind] - order[b.kind]));
  return out;
}

/** The maps this slot's regions and pins were drawn on, most used first (the slot's own map last). */
function fromMaps(slug: string, slotMap: string): { id: string; n: number }[] {
  const count = new Map<string, number>();
  for (const e of regionEntries()) if (e.feature?.properties.slot === slug) count.set(e.feature.properties.map, (count.get(e.feature.properties.map) ?? 0) + 1);
  for (const e of pinEntries()) if (e.feature?.properties.slot === slug) count.set(e.feature.properties.map, (count.get(e.feature.properties.map) ?? 0) + 1);
  for (const e of routeEntries()) if (e.feature?.properties.slot === slug) count.set(e.feature.properties.map, (count.get(e.feature.properties.map) ?? 0) + 1);
  if (!count.has(slotMap)) count.set(slotMap, 0);
  return [...count].map(([id, n]) => ({ id, n })).sort((a, b) => (a.id === slotMap ? 1 : b.id === slotMap ? -1 : b.n - a.n));
}

/** Who may open the tool. */
export const canWarp = (): boolean => {
  const me = currentUser();
  return !!me && (me.owner || (me.permissions.includes("maps") && me.permissions.includes("editOthers")));
};

export function openWarp(deps: WarpDeps, slug: string, slot: Slot, start?: WarpStart): void {
  const maps = deps.maps();
  const mapOf = (id: string) => maps.find((m) => m.id === id);
  const toMap = start?.toMap ?? slot.map;
  const reviewing = !!start?.from;
  const choices = reviewing ? [{ id: toMap, n: 0 }] : fromMaps(slug, toMap);
  let fromMap = choices[0].id;
  /** Draft key part: a review's previous image is its own "from", apart from the map's own. */
  const fromKey = (id: string) => (reviewing ? `${id}~previous` : id);

  const m = modal("Warp maps", "warp-dlg");
  const dlg = m.dlg;
  dlg.classList.remove("small-dlg");
  dlg.classList.add("warp");

  // ── Head bar: maps and fit options ──
  const fromSel = h(
    "select",
    { name: "from-map", ariaLabel: "Base map the maps were drawn on" },
    ...choices.map((c) => h("option", { value: c.id, textContent: `${mapOf(c.id)?.name ?? c.id} (${c.id})${c.id === toMap ? ", the slot's own base map" : ""} · ${c.n}`, selected: c.id === fromMap })),
  );
  const straight = h("button", { type: "button", className: "ghost", textContent: "Straight only", dataset: { action: "straight" }, title: "Only move, turn, scale and shear: no bending" });
  straight.setAttribute("aria-pressed", "false");
  const autoBtn = h("button", { type: "button", className: "ghost", textContent: "Auto-match", dataset: { action: "auto-match" }, title: "Find where the old map sits in the new one" });
  const autoNote = h("span", { className: "small wp-auto-note", role: "status", dataset: { role: "auto-note" } });
  const smooth = h("input", { type: "range", min: "0", max: "100", step: "1", value: "0", name: "smoothness", id: "wp-smooth" });
  const smoothVal = h("output", { className: "small", textContent: "0" });
  const bar = h(
    "div",
    { className: "wp-bar" },
    reviewing
      ? h("div", { className: "wp-field" }, h("span", { className: "small muted", textContent: "From (drawn on)" }), h("strong", { textContent: start!.from!.label }))
      : h("label", { className: "wp-field" }, h("span", { className: "small muted", textContent: "From base map (drawn on)" }), fromSel),
    h("span", { className: "wp-arrow", ariaHidden: "true", textContent: "→" }),
    h("div", { className: "wp-field" }, h("span", { className: "small muted", textContent: "To base map (the slot shows)" }), h("strong", { textContent: `${mapOf(toMap)?.name ?? toMap} (${toMap})` })),
    autoBtn,
    autoNote,
    straight,
    h("label", { className: "wp-smooth" }, h("span", { className: "small", textContent: "Smoothness" }), smooth, smoothVal),
  );

  // ── Segmented switch for narrow screens ──
  const views = ["old", "new", "points", "preview"] as const;
  type View = (typeof views)[number];
  let view: View = "old";
  const seg = h("div", { className: "wp-seg seg", role: "group", ariaLabel: "Show" });
  const segBtn = new Map<View, HTMLButtonElement>();
  for (const v of views) {
    const b = h("button", { type: "button", className: "ghost", textContent: v === "old" ? "Old" : v === "new" ? "New" : v === "points" ? "Points" : "Preview", dataset: { view: v } });
    b.addEventListener("click", () => setView(v));
    segBtn.set(v, b);
    seg.append(b);
  }

  // ── State ──
  let key = DRAFT(slug, fromKey(fromMap), toMap);
  const draft = loadDraft(key);
  let spots: Spot[] = draft?.spots ?? (start?.pairs ?? []).map((p) => ({ from: p.from, to: p.to }));
  let selected = -1;
  let items = itemsOf(slug, fromMap, start?.only);
  let fit: WarpFit | null = null;
  let fitWhy = "";
  let busy = false;
  if (draft) {
    straight.setAttribute("aria-pressed", String(draft.straight));
    smooth.value = String(draft.smooth);
  }
  const options = () => ({ straight: straight.getAttribute("aria-pressed") === "true", smoothness: Number(smooth.value) });
  // In a review the left points are spots of the previous image; the content has been moved off it already, so the
  // warp starts from where that spot is now.
  const nowAt = (q: Position): Position => (start?.moved ? mapPosition(start.moved, q) : q);
  const pairs = (): { pair: WarpPair; spot: number }[] => spots.flatMap((s, i) => (s.from && s.to ? [{ pair: { from: nowAt(s.from), to: s.to }, spot: i }] : []));

  // ── Panes ──
  let previewOnly = false;
  const preview = createWarpPreview({
    toMap,
    toMeta: mapOf(toMap),
    mapOf,
    fromMap: () => fromMap,
    ...(reviewing ? { fromImage: { url: start!.from!.image, label: start!.from!.label } } : {}),
    ...(start?.moved ? { oldFrame: (q: Position) => unmapPosition(start.moved!, q) } : {}),
    items: () => items,
    fit: () => fit,
    spots: () => spots,
    selected: () => selected,
    busy: () => busy,
    previewOnly: () => previewOnly,
    place: (side, p) => place(side, p),
    select: (i) => select(i),
    remove: (i) => remove(i),
    setSpot: (i, side, p) => void (spots[i] = { ...spots[i], [side]: p }),
    setSelected: (i) => void (selected = i),
    changed: () => changed(),
  });

  // ── Side strip: points and what moves ──
  const hint = h("p", { className: "small muted wp-hint" });
  const list = h("ol", { className: "wp-points", ariaLabel: "Point pairs" });
  const clear = h("button", { type: "button", className: "ghost text", textContent: "Clear points", dataset: { action: "clear" } });
  const fitNote = h("p", { className: "small wp-fit-note", role: "status" });
  const whatList = h("ul", { className: "wp-items" });
  const what = h("details", { className: "wp-what" }, h("summary", { textContent: "What moves" }), whatList);
  const side = h(
    "aside",
    { className: "wp-side", ariaLabel: "Points" },
    h("div", { className: "wp-side-head" }, h("h3", { textContent: "Points" }), clear),
    hint,
    list,
    fitNote,
    what,
  );
  const grid = h("div", { className: "wp-grid", dataset: { view } }, preview.oldCol, preview.newCol, side);

  // ── Footer ──
  const status = h("p", { className: "wp-status small", ariaLive: "polite" });
  const alert = h("div", { className: "wp-alert", role: "alert", hidden: true });
  const cancel = h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: () => m.close() });
  const apply = h("button", { type: "button", textContent: "Apply warp", dataset: { action: "apply" } });
  m.body.replaceWith(h("div", { className: "wp-body" }, bar, seg, grid));
  m.foot.append(h("div", { className: "wp-foot-text" }, status, alert), cancel, apply);
  const closeBtn = dlg.querySelector<HTMLButtonElement>(".pv-head button")!;
  dlg.addEventListener("cancel", (e) => {
    if (busy) e.preventDefault();
  });

  function setView(v: View): void {
    view = v;
    grid.dataset.view = v;
    previewOnly = v === "preview";
    grid.classList.toggle("previewing", previewOnly);
    for (const [k, b] of segBtn) b.setAttribute("aria-pressed", String(k === v));
    preview.renderMarks();
  }

  function place(side: "from" | "to", p: Position): void {
    if (busy) return;
    // Fill the missing side of the selected pair, else of the newest unfinished pair, else start a new one.
    let i = selected >= 0 && !spots[selected]?.[side] ? selected : spots.findIndex((s) => !s[side] && (s.from || s.to));
    if (i < 0) {
      spots.push({});
      i = spots.length - 1;
    }
    spots[i] = { ...spots[i], [side]: p };
    selected = i;
    // On a phone, flip to the other map for the matching spot.
    if (window.matchMedia("(max-width: 767px)").matches && !(spots[i].from && spots[i].to)) setView(side === "from" ? "new" : "old");
    changed();
  }

  function remove(i: number): void {
    if (busy) return;
    spots.splice(i, 1);
    selected = Math.min(selected, spots.length - 1);
    changed();
  }

  function changed(refit = true, persist = true): void {
    if (persist) saveDraft(key, { spots, straight: options().straight, smooth: options().smoothness });
    if (refit) {
      const ps = pairs();
      const r = ps.length >= MIN_PAIRS ? fitWarp(ps.map((p) => p.pair), options()) : null;
      fit = r?.ok ? r.fit : null;
      fitWhy = !r ? `Add at least ${MIN_PAIRS} point pairs.` : r.ok ? "" : r.why;
      preview.rewarp();
    }
    renderList();
    preview.renderMarks();
    renderFoot();
    preview.draw();
  }

  const radius = slot.radius ?? 0;
  const toMeta = mapOf(toMap);
  /** An error in degrees on the sphere, in words: km when the slot has a world radius, else pixels of the new map. */
  const errText = (deg: number) => (radius ? `${round((deg * Math.PI * radius) / 180, deg * radius > 5000 ? 0 : 1)} km` : `${round((deg * (toMeta?.width ?? 4096)) / 360, 1)} px`);

  function renderList(): void {
    const ps = pairs();
    const checks = new Map<number, number | null>();
    if (fit) ps.forEach((p, k) => checks.set(p.spot, fit!.check[k]));
    const vals = [...checks.values()].filter((v): v is number => v !== null);
    const worst = vals.length >= 2 ? Math.max(...vals) : -1;
    list.replaceChildren(
      ...spots.map((s, i) => {
        const c = checks.get(i);
        const done = !!(s.from && s.to);
        // Only worth naming when it's more than rounding (a perfect fit has every error at 0).
        const isWorst = c !== undefined && c !== null && c === worst && worst > 1e-4;
        const info = !done
          ? h("span", { className: "small muted", textContent: s.from ? "Now click the same spot on the new base map" : "Now click the same spot on the old base map" })
          : c === undefined || c === null
            ? h("span", { className: "small muted", textContent: fit ? "Error shows from 4 pairs" : "" })
            : h(
                "span",
                { className: `small${isWorst ? " wp-worst" : ""}` },
                isWorst ? h("span", { className: "wp-warn-icon", ariaHidden: "true", textContent: "⚠ " }) : null,
                `${isWorst ? "Largest error: " : "Error "}${errText(c)}`,
              );
        const row = h(
          "li",
          { className: `wp-point${i === selected ? " selected" : ""}${done ? "" : " open"}`, dataset: { index: String(i) } },
          styled(h("button", { type: "button", className: "wp-num ghost", textContent: String(i + 1), ariaLabel: `Select point ${i + 1}`, ariaPressed: String(i === selected), onclick: () => select(i) }), { "--wp-c": colourOf(i) }),
          info,
          h("button", { type: "button", className: "ghost danger tiny", textContent: "Delete", ariaLabel: `Delete point pair ${i + 1}`, disabled: busy, onclick: () => remove(i) }),
        );
        return row;
      }),
    );
    clear.disabled = !spots.length || busy;
    hint.textContent = spots.length
      ? ps.length < MIN_PAIRS
        ? `Place ${MIN_PAIRS - ps.length} more pair${MIN_PAIRS - ps.length > 1 ? "s" : ""}: a spot on the old base map, then on the new.`
        : "Add pairs where the maps differ most. A pair with a much bigger error is probably misplaced."
      : "Click a landmark (cape, river mouth, city) on the old base map, then the same spot on the new one. Place 3 or more pairs, spread out.";
    fitNote.textContent = ps.length >= MIN_PAIRS && fitWhy ? fitWhy : "";
    fitNote.classList.toggle("error", !!fitWhy && ps.length >= MIN_PAIRS);
  }

  function select(i: number): void {
    selected = selected === i ? -1 : i;
    renderList();
    preview.renderMarks();
  }

  function renderItems(): void {
    whatList.replaceChildren(
      ...(items.length
        ? items.map((it) => {
            const box = h("input", { type: "checkbox", checked: it.on, disabled: !!it.why || busy, name: `move-${it.kind}-${it.id}` });
            box.addEventListener("change", () => {
              if (busy) return void (box.checked = it.on);
              it.on = box.checked;
              changed();
            });
            return h(
              "li",
              {},
              h(
                "label",
                { title: it.why },
                box,
                styled(h("span", { className: "wp-swatch", ariaHidden: "true" }), { background: it.color }),
                ` ${it.name} `,
                h("span", { className: "small muted", textContent: it.kind === "region" ? it.id : it.kind }),
                it.why ? h("span", { className: "small muted", textContent: ` · ${it.why}` }) : null,
              ),
            );
          })
        : [h("li", { className: "muted small", textContent: "Nothing on this slot was drawn on that base map." })]),
    );
    const r = items.filter((i) => i.kind === "region");
    const p = items.filter((i) => i.kind === "pin");
    const rt = items.filter((i) => i.kind === "route");
    (what.firstElementChild as HTMLElement).textContent = `What moves (${r.filter((i) => i.on).length} of ${r.length} maps, ${p.filter((i) => i.on).length} of ${p.length} pins${rt.length ? `, ${rt.filter((i) => i.on).length} of ${rt.length} routes` : ""})`;
  }

  function counts(): { regions: number; pins: number; held: string } {
    const on = items.filter((i) => i.on);
    return { regions: on.filter((i) => i.kind === "region").length, pins: on.filter((i) => i.kind !== "region").length, held: heldText(on) };
  }

  function renderFoot(): void {
    renderItems();
    const c = counts();
    const n = c.regions + c.pins;
    const why = busy ? "Saving…" : !fit ? fitWhy || `Add at least ${MIN_PAIRS} point pairs.` : !n ? "Tick at least one map, pin or route under What moves." : "";
    apply.disabled = !!why;
    apply.title = why || "Move the ticked maps, pins and routes onto the new base map";
    if (!busy) status.textContent = fit ? `${plural(c.regions, "map")} and ${c.held} will move onto ${toMap}.` : why;
  }

  fromSel.addEventListener("change", () => {
    if (busy) return void (fromSel.value = fromMap);
    if (activeAligner) {
      activeAligner.destroy();
      activeAligner = null;
      matching = false;
      autoBtn.disabled = busy;
      autoNote.textContent = "";
    }
    fromMap = fromSel.value;
    key = DRAFT(slug, fromKey(fromMap), toMap);
    const d = loadDraft(key);
    spots = d?.spots ?? [];
    if (d) {
      straight.setAttribute("aria-pressed", String(d.straight));
      smooth.value = String(d.smooth);
      smoothVal.textContent = smooth.value;
    }
    smooth.disabled = options().straight;
    selected = -1;
    items = itemsOf(slug, fromMap, start?.only);
    void preview.loadOld();
    changed();
  });
  straight.addEventListener("click", () => {
    if (busy) return;
    const on = straight.getAttribute("aria-pressed") !== "true";
    straight.setAttribute("aria-pressed", String(on));
    smooth.disabled = on;
    changed();
  });
  smooth.addEventListener("input", () => {
    if (busy) return;
    smoothVal.textContent = smooth.value;
    changed();
  });
  clear.addEventListener("click", () => {
    if (busy) return;
    spots = [];
    selected = -1;
    changed();
  });

  void preview.loadOld();
  preview.loadNew();

  /** Auto-match: finds where the old picture sits in the new one (in a worker) and fills the points from that placement. */
  autoBtn.addEventListener("click", () => void autoMatch());
  let matching = false;
  let activeAligner: Aligner | null = null;
  async function autoMatch(): Promise<void> {
    if (busy || matching) return;
    const { old, neu } = preview.images();
    if (!old || !neu) {
      autoNote.textContent = "Both pictures must load first.";
      return;
    }
    const startFrom = fromMap;
    if (spots.length && !(await confirmBox("Replace the points?", `Replaces your ${plural(spots.length, "point")}.`, "Replace", "Keep mine"))) return;
    if (!dlg.open || busy || matching || fromMap !== startFrom) return;
    matching = true;
    autoBtn.disabled = true;
    autoNote.textContent = "Comparing…";
    const aligner = (activeAligner = createAligner());
    try {
      const reg = await aligner.register(grayOf(old, MATCH_WIDTH), grayOf(neu, MATCH_WIDTH));
      if (!dlg.open || busy || fromMap !== startFrom) return;
      spots = placementPairs(reg.placement).map((p) => ({ from: p.from, to: p.to }));
      selected = -1;
      changed();
      autoNote.textContent = `${scoreWords(reg.score, reg.score >= SURE_SCORE && reg.sure)}: ${spots.length} points placed. Check them.`;
    } catch (e) {
      if (dlg.open && !busy && fromMap === startFrom) autoNote.textContent = `Couldn't compare: ${(e as Error).message}`;
    } finally {
      aligner.destroy();
      if (activeAligner === aligner) {
        activeAligner = null;
        matching = false;
        autoBtn.disabled = busy;
      }
    }
  }

  smoothVal.textContent = smooth.value;
  smooth.disabled = options().straight;
  setView("old");
  changed();
  dlg.addEventListener("close", () => {
    activeAligner?.destroy();
    activeAligner = null;
    matching = false;
    preview.destroy();
  });

  /* ── Apply ── */

  const warpApply = createWarpApply({
    deps,
    toMap,
    status,
    alert,
    fit: () => fit,
    busy: () => busy,
    fromMap: () => fromMap,
    draftKey: () => key,
    items: () => items,
    pairCount: () => pairs().length,
    setItems: (next) => void (items = next),
    lock: (on) => lock(on),
    changed: (refit, persist) => changed(refit, persist),
    resetWarped: () => preview.resetWarped(),
    clearDraft: (k) => saveDraft(k, null),
  });

  apply.addEventListener("click", () => void warpApply.run(items.filter((i) => i.on)));

  /** Locks what changes the warp (the From base map, the fit options, the points, what moves) while it is saving. */
  function lock(on: boolean): void {
    busy = on;
    fromSel.disabled = on;
    autoBtn.disabled = on || matching;
    straight.disabled = on;
    smooth.disabled = on || options().straight;
    closeBtn.disabled = on;
    closeBtn.title = on ? "Wait until the warp is saved" : "";
    cancel.disabled = on;
  }
}
