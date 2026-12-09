/** The Legend tab's map groups (groups-panel.ts): their cards, members, the fill under them and the map's own switch. */
import { h, switchCtl } from "../dom.ts";
import { moreMenu } from "../more-menu.ts";
import { plural } from "../helpers.ts";
import { pinEntries } from "../pins.ts";
import { LEGEND_LABEL_MAX, UNDER_FILL_MIN, underFill, DEFAULT_FILL_OPACITY, type RegionFeature } from "../../shared/region.ts";
import { GROUPS_MAX, GROUP_NAME_MAX, GROUP_REGIONS_MAX, groupRegionIds, type LayerGroup } from "../../shared/groups.ts";
import type { GroupsPanelOptions } from "./groups-panel.ts";

export function createLayerGroups(o: GroupsPanelOptions) {
  const { hist, live, link, neighbours, btn, lgList, underClipIn, ownToggleIn, layerLabelIn, layerFillIn, layerFillOut, layerFillAuto, layerFillBox, underSec, ownSec, ownBox, groupsNow, setProp, setMsg, changed, typed } = o;
  const regionTitle = (rid: string) => neighbours.find((n) => n.id === rid)?.properties.name || rid;
  const n0 = (rid: string | undefined) => neighbours.find((x) => x.id === rid);
  let underKey = "";
  /** The group list's shape (groups and their maps) as last built: while it holds, the cards are updated in place. */
  let underShape = "";
  /** Per group card, as last built: brings its name, switch and fill up to date without rebuilding it. */
  let groupPatches: ((g: LayerGroup) => void)[] = [];
  const setGroups = (list: LayerGroup[], label: string) => setProp("layerGroups", list.length ? list : undefined, label);
  /** Folded state per group ("r0", "r1"…); undefined: the first starts open. */
  const groupOpen = new Map<string, boolean>();
  const isOpen = (key: string): boolean => groupOpen.get(key) ?? key.endsWith("0");
  const uniqueGroupName = (base: string, names: string[]): string => {
    let n = 1;
    let name = base;
    while (names.includes(name)) name = `${base} ${++n}`;
    return name;
  };
  function addGroup(): void {
    const gs = groupsNow();
    if (gs.length >= GROUPS_MAX) return setMsg(`A map can have at most ${GROUPS_MAX} groups.`, "error");
    groupOpen.set(`r${gs.length}`, true);
    setGroups([...gs, { name: uniqueGroupName("New group", gs.map((g) => g.name)), regions: [] }], "New map group");
    changed();
  }
  /**
   * One group card: fold arrow, name, count, the "Shown when the embed opens" switch and a ⋯ menu (Move up, Move down,
   * Delete group) in its header; its body (members, + Add, fill) hidden while folded.
   */
  function groupCard(key: string, name: string, count: string, onName: (v: string) => void, onIn: HTMLInputElement, menu: HTMLElement, body: HTMLElement[]): HTMLElement {
    const open = isOpen(key);
    const nameIn = h("input", { type: "text", maxLength: GROUP_NAME_MAX, value: name, placeholder: "Group name", name: "group-name", ariaLabel: "Group name" });
    nameIn.addEventListener("input", () => onName(nameIn.value));
    const fold = h("button", { type: "button", className: "ghost ed-group-fold", ariaExpanded: String(open), title: "Open or close this group", ariaLabel: "Open or close this group" }, h("span", { className: "rfolder-arrow", ariaHidden: "true", textContent: "▾" }));
    const bodyEl = h("div", { className: "ed-group-body" }, ...body);
    bodyEl.hidden = !open;
    const on = h("span", { className: "ed-group-on", title: "Shown when the embed opens: on, the group starts switched on in the embed's legend" }, switchCtl(onIn));
    const card = h("section", { className: `ed-group${open ? "" : " closed"}`, dataset: { group: key } }, h("div", { className: "ed-group-head" }, fold, nameIn, h("span", { className: "muted small", textContent: count }), on, menu), bodyEl);
    fold.addEventListener("click", () => {
      const now = bodyEl.hidden === true;
      bodyEl.hidden = !now;
      card.classList.toggle("closed", !now);
      fold.setAttribute("aria-expanded", String(now));
      groupOpen.set(key, now);
    });
    return card;
  }
  /** A group card's ⋯ menu: Move up, Move down (in the list) and Delete group. */
  const groupMenu = (label: string, gi: number, len: number, hints: [string, string], move: (d: -1 | 1) => void, del: () => void, act: string): HTMLElement => {
    const m = moreMenu(`More for ${label}`, [
      { text: "Move up", action: `${act}-up`, onclick: () => move(-1), hint: hints[0], why: gi <= 0 ? "Already the first group" : "" },
      { text: "Move down", action: `${act}-down`, onclick: () => move(1), hint: hints[1], why: gi >= len - 1 ? "Already the last group" : "" },
      { text: "Delete group", action: `${act}-delete`, onclick: del, hint: "Delete this group (its maps are not deleted)", danger: true },
    ], { wrap: "rmore ed-group-menu" });
    const b = m.querySelector<HTMLButtonElement>("button[data-action=more]")!;
    b.textContent = "⋯";
    b.className = "ghost tiny ed-more";
    b.title = "Move or delete this group";
    return m;
  };
  const arrowBtns = (i: number, len: number, titles: [string, string], move: (d: -1 | 1) => void): HTMLElement[] => [
    Object.assign(btn("↑", titles[0], () => move(-1)), { disabled: i <= 0 }),
    Object.assign(btn("↓", titles[1], () => move(1)), { disabled: i >= len - 1 }),
  ];
  /** A member row: what it is (swatch, name, count) on one line, and one ⋯ button that opens its actions (order, remove…) on a second line. */
  function memberRow(data: Record<string, string>, head: HTMLElement[], actions: HTMLElement[], label: string): HTMLElement {
    const more = h("div", { className: "ed-group-more", hidden: true }, ...actions);
    const toggle = h("button", { type: "button", className: "ghost tiny ed-more", textContent: "⋯", title: `Move or remove ${label}`, ariaLabel: `More for ${label}`, ariaExpanded: "false" });
    toggle.addEventListener("click", () => {
      const now = more.hidden === true;
      more.hidden = !now;
      toggle.setAttribute("aria-expanded", String(now));
    });
    return h("div", { className: "ed-group-row", dataset: data }, h("div", { className: "ed-group-line" }, ...head, toggle), more);
  }
  function renderGroups(): void {
    const p = hist.state.props;
    const lg = p.layerGroups ?? [];
    const key = JSON.stringify([lg, pinEntries().length, [...groupOpen]]);
    const shape = JSON.stringify([lg.map((g) => g.regions.map((e) => e.id)), pinEntries().length]);
    // Same groups and maps (a name typed, the switch, the Fill slider dragged, or their undo): the cards are updated in
    // place, so the control in use keeps its focus (and a slider its drag) and open menus stay open. Otherwise rebuilt.
    if (key !== underKey) {
      underKey = key;
      if (shape === underShape) lg.forEach((g, gi) => groupPatches[gi]?.(g));
      else {
        underShape = shape;
        renderRegionGroups(lg);
      }
    }
    underClipIn.checked = p.underClip !== false;
    if (document.activeElement !== layerLabelIn) layerLabelIn.value = p.layerLabel ?? "";
    // On a linked region only the groups count: the other settings belong to each region.
    const any = lg.some((g) => g.regions.length);
    // Not set reads Automatic (the slider then rests at the map's own fill, which a layer of pins or routes leaves).
    layerFillBox.hidden = !any || !!live;
    layerFillAuto.hidden = p.layerFill === undefined;
    layerFillOut.value = p.layerFill === undefined ? "Automatic" : `${Math.round(p.layerFill * 100)}%`;
    layerFillIn.value = String(p.layerFill ?? p.fillOpacity);
    (underClipIn.closest("label") as HTMLElement).hidden = !any || !!link;
    // The region's own switch belongs to one region: not shown when editing together (linked or not).
    ownBox.hidden = !any || !!live;
    ownToggleIn.checked = p.ownToggle === true;
    (layerLabelIn.closest("label") as HTMLElement).hidden = p.ownToggle !== true;
    // Each section's header says how much is in it while it is folded.
    underSec.count.textContent = lg.length ? String(lg.length) : "";
    ownSec.count.textContent = p.ownToggle === true ? "On" : "Off";
  }
  function renderRegionGroups(lg: LayerGroup[]): void {
    const used = new Set(groupRegionIds(lg));
    const total = used.size;
    const free = neighbours.filter((n) => n.id !== o.id() && !used.has(n.id));
    const colourCount = (n: RegionFeature | undefined) => {
      const q = n?.properties;
      return (q?.colorLabel?.trim() ? 1 : 0) + (q?.legend ?? []).filter((e) => e.label.trim()).length;
    };
    groupPatches = [];
    lgList.replaceChildren(
      ...lg.map((g, gi) => {
        const update = (fn: (x: LayerGroup) => LayerGroup, label: string) => setGroups(groupsNow().map((x, j) => (j === gi ? fn(x) : x)), label);
        const rows = g.regions.map((e, i) => {
          const n = neighbours.find((x) => x.id === e.id);
          const move = (d: -1 | 1) => {
            const cur = [...groupsNow()[gi].regions];
            [cur[i], cur[i + d]] = [cur[i + d], cur[i]];
            update((x) => ({ ...x, regions: cur }), "Group order");
            changed();
          };
          const swatch = h("i", { className: "ed-group-swatch", ariaHidden: "true" });
          swatch.style.background = n?.properties.color ?? "#7f8c8d";
          return memberRow(
            { region: e.id },
            [swatch, h("span", { className: "ed-group-name", textContent: regionTitle(e.id), title: `Map ${e.id}` }), h("span", { className: "muted small", textContent: colourCount(n) ? plural(colourCount(n), "colour") : "no legend", title: "Colours this map lists in its legend" })],
            [
              ...arrowBtns(i, g.regions.length, ["Move down a layer (drawn lower)", "Move up a layer (drawn higher)"], move).map((b, k) => Object.assign(b, { textContent: k ? "Move up" : "Move down" })),
              btn("Remove", `Take ${regionTitle(e.id)} out of this group`, () => {
                update((x) => ({ ...x, regions: x.regions.filter((_, j) => j !== i) }), "Remove from group");
                changed();
              }),
            ],
            regionTitle(e.id),
          );
        });
        const add = h("select", { name: "group-add", ariaLabel: `Add a map to ${g.name || "this group"}` });
        add.append(
          h("option", { value: "", textContent: total >= GROUP_REGIONS_MAX ? "(most reached)" : free.length ? "+ Add a map…" : "(no other maps on this slot)" }),
          ...free.map((n) => h("option", { value: n.id, textContent: n.properties.name ? `${n.properties.name} (${n.id})` : n.id })),
        );
        add.disabled = total >= GROUP_REGIONS_MAX || !free.length;
        add.addEventListener("change", () => {
          if (!add.value) return;
          update((x) => ({ ...x, regions: [...x.regions, { id: add.value }] }), "Add to group");
          changed();
        });
        const onIn = h("input", { type: "checkbox", checked: g.on ?? gi === 0, name: "group-on", ariaLabel: `Show ${g.name || "this group"} when the embed opens` });
        onIn.addEventListener("change", () => {
          fillIn.disabled = !onIn.checked;
          update((x) => ({ ...x, on: onIn.checked }), "Group starts shown");
          changed();
        });
        const firstOwn = n0(g.regions[0]?.id)?.properties.fillOpacity ?? DEFAULT_FILL_OPACITY;
        const own = underFill(g.fill) ?? firstOwn;
        const fillIn = h("input", { type: "range", min: String(UNDER_FILL_MIN), max: "1", step: "0.05", value: String(own), name: "group-fill", ariaLabel: `Fill for ${g.name}` });
        const fillOut = h("output", { ariaLive: "polite", textContent: `${Math.round(own * 100)}%` });
        fillIn.disabled = !(g.on ?? gi === 0);
        fillIn.addEventListener("input", () => {
          const v = underFill(Number(fillIn.value));
          fillOut.value = `${Math.round((v ?? 1) * 100)}%`;
          update((x) => ({ ...x, fill: v }), "Group fill");
          changed();
        });
        const fillLine = h("div", { className: "ed-under-fill" }, h("label", { className: "small", title: "How strongly the group's maps are filled: raise it to make them stand out" }, "Fill", fillIn, fillOut));
        const resetFill = btn("Reset", "Use each map's own fill again", () => {
          update((x) => ({ ...x, fill: undefined }), "Group fill");
          changed();
        });
        if (g.fill !== undefined) fillLine.append(resetFill);
        const menu = groupMenu(
          g.name || "this group",
          gi,
          lg.length,
          ["Listed first in the legend, drawn lower", "Listed later in the legend, drawn higher"],
          (d) => {
            const cur = [...groupsNow()];
            [cur[gi], cur[gi + d]] = [cur[gi + d], cur[gi]];
            groupOpen.clear();
            underShape = ""; // fold state was reset: rebuild even when the swapped groups have the same maps (two empty ones)
            setGroups(cur, "Group order");
            changed();
          },
          () => {
            setGroups(groupsNow().filter((_, j) => j !== gi), "Delete group");
            changed();
          },
          "group",
        );
        const card = groupCard(`r${gi}`, g.name, plural(g.regions.length, "map"), (v) => (update((x) => ({ ...x, name: v.slice(0, GROUP_NAME_MAX) }), "Group name"), typed()), onIn, menu, [
          ...(rows.length ? [h("div", { className: "ed-group-rows" }, ...rows)] : [h("p", { className: "muted small", textContent: "No maps yet." })]),
          add,
          fillLine,
        ]);
        const nameIn = card.querySelector<HTMLInputElement>("input[name=group-name]")!;
        groupPatches.push((x) => {
          if (document.activeElement !== nameIn) nameIn.value = x.name;
          for (const el of menu.querySelectorAll("button[data-action=more], .rmenu")) el.setAttribute("aria-label", `More for ${x.name || "this group"}`);
          add.setAttribute("aria-label", `Add a map to ${x.name || "this group"}`);
          onIn.setAttribute("aria-label", `Show ${x.name || "this group"} when the embed opens`);
          fillIn.setAttribute("aria-label", `Fill for ${x.name}`);
          onIn.checked = x.on ?? gi === 0;
          fillIn.disabled = !onIn.checked;
          const v = underFill(x.fill) ?? firstOwn;
          // Written only when it differs, so the slider being dragged isn't touched (undo still moves it).
          if (Number(fillIn.value) !== v) fillIn.value = String(v);
          fillOut.value = `${Math.round(v * 100)}%`;
          if (x.fill === undefined) resetFill.remove();
          else if (!resetFill.isConnected) fillLine.append(resetFill);
        });
        return card;
      }),
    );
  }
  layerFillIn.addEventListener("input", () => (setProp("layerFill", Number(layerFillIn.value), "Fill under layers"), changed()));
  underClipIn.addEventListener("change", () => (setProp("underClip", underClipIn.checked, "Groups inside only"), changed()));
  ownToggleIn.addEventListener("change", () => (setProp("ownToggle", ownToggleIn.checked, "Map's own toggle"), changed()));
  layerLabelIn.addEventListener("input", () => (setProp("layerLabel", layerLabelIn.value.slice(0, LEGEND_LABEL_MAX), "Own toggle name"), typed()));

  return { addGroup, renderGroups };
}
