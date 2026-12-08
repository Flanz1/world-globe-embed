/** The inspector's side panel: the Legend tab's map groups (cards, members, fill, the map's own switch) and the Parts tab's colour folders, part rows and the dock that follows the selected part. The part actions (colour, layer, lock, label, centre) stay in the editor: the dock's buttons, the keys and the context menu share them. */
import { h, switchCtl, switchRow } from "../dom.ts";
import { moreMenu } from "../more-menu.ts";
import { plural } from "../helpers.ts";
import { icon, type IconName } from "./icons.ts";
import { pinEntries } from "../pins.ts";
import { LEGEND_LABEL_MAX, LEGEND_MAX, UNDER_FILL_MIN, underFill, DEFAULT_FILL_OPACITY, OWN_COLOUR, PART_LABEL_MAX, type RegionFeature } from "../../shared/region.ts";
import { GROUPS_MAX, GROUP_NAME_MAX, GROUP_REGIONS_MAX, groupRegionIds, type LayerGroup } from "../../shared/groups.ts";
import { removeLiveEntry } from "./live.ts";
import { isOccupied, moveLegendEntry, nextLegendColour, removeLegendEntry, setLabelsHidden, type EditorState, type History } from "./model.ts";

export interface GroupsPanelOptions {
  hist: History;
  /** Editing several maps together: their ids (the first is the map the editor opened), else null. */
  live: { id: string }[] | null;
  /** A linked map being edited together, else null. */
  link: object | null;
  /** The other maps of the slot (and, reviewing a suggestion, the current map as "current"). */
  neighbours: RegionFeature[];
  legendCap: number;
  /** The editor's plain button maker. */
  btn: (text: string, title: string, onclick: () => void, data?: string) => HTMLButtonElement;
  /* The Legend tab's controls (built by the editor, in its DOM order). */
  lgList: HTMLElement;
  underClipIn: HTMLInputElement;
  ownToggleIn: HTMLInputElement;
  layerLabelIn: HTMLInputElement;
  layerFillIn: HTMLInputElement;
  layerFillOut: HTMLOutputElement;
  layerFillAuto: HTMLButtonElement;
  layerFillBox: HTMLElement;
  underSec: { count: HTMLElement };
  ownSec: { count: HTMLElement };
  ownBox: HTMLElement;
  /* The Parts tab's controls: the Default colour folder uses the map's own colour and label fields. */
  colorIn: HTMLInputElement;
  colorLabelIn: HTMLInputElement;
  folders: HTMLElement;
  foldAllBtn: HTMLButtonElement;
  partsSum: HTMLElement;
  addKeyBtn: HTMLButtonElement;
  /* The dock. */
  dock: HTMLElement;
  dockBadge: HTMLElement;
  dockTitle: HTMLElement;
  dockLive: HTMLElement;
  dockColour: HTMLSelectElement;
  dockOwner: HTMLSelectElement | null;
  dockCentre: HTMLButtonElement;
  dockOcc: HTMLButtonElement;
  dockLock: HTMLButtonElement;
  dockDel: HTMLButtonElement;
  dockLabelIn: HTMLInputElement;
  /** The map's id (a new map's follows its name until the first save). */
  id: () => string;
  selPart: () => number;
  hoverPart: () => number;
  setPicked: (p: number[]) => void;
  /* What the next part drawn from a colour folder gets. */
  setNewPartStyle: (k: number) => void;
  setNewPartOwner: (owner: string | null) => void;
  setNewPartOccupied: (on: boolean) => void;
  pickedNow: () => number[];
  /** The part the dock acts on, or -1. */
  dockPart: () => number;
  partColour: (p: number) => string;
  /** A colour's name: its label, or "Colour 2" (OWN_COLOUR: the map's own colour). */
  entryName: (k: number) => string;
  groupsNow: () => LayerGroup[];
  setProp: <K extends keyof EditorState["props"]>(k: K, v: EditorState["props"][K], label: string) => void;
  setTool: (t: "select") => void;
  startDraw: (t: "part", setup?: () => void) => void;
  selectPart: (p: number) => void;
  togglePick: (p: number) => void;
  setHoverPart: (p: number) => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  changed: () => void;
  typed: () => void;
}

export interface GroupsPanel {
  addGroup: () => void;
  addLegendEntry: () => void;
  /** Brings the group cards and the Legend tab's switches up to date (rebuilt only when the groups or their maps change). */
  renderGroups: () => void;
  /** Brings the colour folders, part rows and dock up to date (rebuilt only when their structure changes). */
  syncColours: () => void;
  syncDock: () => void;
}

export function createGroupsPanel(o: GroupsPanelOptions): GroupsPanel {
  const { hist, live, link, neighbours, legendCap, btn, lgList, underClipIn, ownToggleIn, layerLabelIn, layerFillIn, layerFillOut, layerFillAuto, layerFillBox, underSec, ownSec, ownBox } = o;
  const { colorIn, colorLabelIn, folders, foldAllBtn, partsSum, addKeyBtn } = o;
  const { dock, dockBadge, dockTitle, dockLive, dockColour, dockOwner, dockCentre, dockOcc, dockLock, dockDel, dockLabelIn } = o;
  const { pickedNow, dockPart, partColour, entryName, groupsNow, setProp, setTool, startDraw, selectPart, togglePick, setHoverPart, setMsg, changed, typed } = o;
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

  /* ── Colours and legend: the colour folders and their part rows ── */
  function setLegend(label: string, legend: EditorState["props"]["legend"], merge?: string, typing = false): void {
    hist.apply(label, { ...hist.state, props: { ...hist.state.props, legend } }, merge);
    if (typing) typed();
    else changed();
  }
  function addLegendEntry(): void {
    const l = hist.state.props.legend;
    if (l.length >= legendCap) return setMsg(`A legend can have at most ${LEGEND_MAX} colours.`, "error");
    setLegend("Add legend colour", [...l.map((e) => ({ ...e })), { label: "", color: nextLegendColour([hist.state.props.color, ...l.map((e) => e.color)]) }]);
    folders.querySelector<HTMLInputElement>(`.ed-folder[data-key="${l.length}"] input[type=text]`)?.focus();
  }
  /** Switches the labels of every part in one colour folder off, or on when they are all off. */
  function toggleFolderLabels(members: number[]): void {
    const withText = members.filter((p) => hist.state.labels[p]?.trim());
    if (!withText.length) return;
    const hide = withText.some((p) => hist.state.labelHidden[p] !== true);
    hist.apply(hide ? "Hide labels" : "Show labels", setLabelsHidden(hist.state, members, hide));
    setMsg(hide ? "Labels of this colour are hidden in the embed." : "Labels of this colour are shown in the embed.", "ok");
    changed();
  }
  /** Colour folders the user folded away (by legend index, OWN_COLOUR for the region's own colour). */
  const folded = new Set<number>();
  function moveFolder(k: number, d: number): void {
    const j = k + d;
    if (j < 0 || j >= hist.state.props.legend.length) return;
    // The folded and ⋯-open states go with their colours.
    for (const set of [folded, moreOpen]) {
      const a = set.has(k);
      const b = set.has(j);
      set.delete(k);
      set.delete(j);
      if (a) set.add(j);
      if (b) set.add(k);
    }
    hist.apply("Reorder colours", moveLegendEntry(hist.state, k, d));
    changed();
  }
  function removeFolder(k: number): void {
    for (const set of [folded, moreOpen]) {
      const shifted = [...set].filter((v) => v !== k).map((v) => (v > k ? v - 1 : v));
      set.clear();
      for (const v of shifted) set.add(v);
    }
    const n = hist.state.styles.filter((v) => v === k).length;
    hist.apply("Remove colour", live ? removeLiveEntry(hist.state, k) : removeLegendEntry(hist.state, k));
    setMsg(n ? `Colour removed; its ${n === 1 ? "part goes" : `${n} parts go`} to ${live ? "their map's own colour" : entryName(OWN_COLOUR)}.` : "Colour removed.", "ok");
    changed();
  }
  /** Clicks on a part row (not on its inputs): select that part; Shift or Ctrl/Cmd+click picks several. */
  function rowClick(p: number, ev: MouseEvent): void {
    setTool("select");
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) togglePick(p);
    else {
      o.setPicked([]);
      selectPart(p);
    }
  }
  /**
   * One part's row, always one line: number badge, label field, and small state icons (locked, label hidden,
   * contested), each with a text alternative. Its colour, region and actions are in the dock while it is selected.
   */
  function partRow(p: number): HTMLElement {
    const s = hist.state;
    const rings = s.parts[p];
    const sw = h("i", { className: "ed-swatch ed-badge", textContent: String(p + 1), ariaHidden: "true" });
    const lbl = h("input", {
      type: "text",
      maxLength: PART_LABEL_MAX,
      placeholder: `Part ${p + 1} label`,
      value: s.labels[p] ?? "",
      ariaLabel: `Label for part ${p + 1}`,
      title: `${rings[0]?.length ?? 0} vertices${rings.length > 1 ? `, ${rings.length - 1} hole(s)` : ""}`,
      dataset: { partLabel: String(p) },
    });
    lbl.addEventListener("input", () => {
      const labels = [...hist.state.labels];
      labels[p] = lbl.value.slice(0, PART_LABEL_MAX);
      hist.apply("Part label", { ...hist.state, labels }, `part-label:${p}`);
      typed();
    });
    // Keyboard: moving into a part's label field selects that part, so the dock (and the map) follow the focus.
    lbl.addEventListener("focus", () => {
      if (o.selPart() !== p) selectPart(p);
    });
    const st = (ic: IconName, kind: string, text: string): HTMLElement => {
      const e = h("span", { className: "ed-st", role: "img", ariaLabel: text, title: text, hidden: true, dataset: { state: kind } });
      e.append(icon(ic));
      return e;
    };
    const state = h("span", { className: "ed-part-state" }, st("lock", "locked", "Locked"), st("label-off", "label-off", "Label hidden in the embed"), st("contested", "contested", "Contested area"));
    const row: HTMLElement = h("div", { className: "ed-part-row", dataset: { row: String(p) } }, sw, lbl, state);
    // Shift/Ctrl+click picks parts: don't let the browser start a text selection across the rows.
    row.addEventListener("mousedown", (ev) => {
      if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && !(ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement)) ev.preventDefault();
    });
    row.addEventListener("click", (ev) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement || ev.target instanceof HTMLButtonElement) return;
      rowClick(p, ev);
    });
    row.addEventListener("pointerenter", () => setHoverPart(p));
    row.addEventListener("pointerleave", () => setHoverPart(-1));
    return row;
  }
  /** One colour folder: a header (fold, colour, label, part count, + Add part, ⋯ menu), its ⋯ line (labels, + Contested, and for added colours Move up, Move down, Remove colour), and its parts. */
  const moreOpen = new Set<number>(); // folders whose ⋯ line (labels, contested, order, remove) is open
  function folder(k: number, members: number[]): HTMLElement {
    const s = hist.state;
    const own = k === OWN_COLOUR;
    let colour: HTMLInputElement;
    let name: HTMLInputElement;
    if (own) {
      colour = colorIn;
      name = colorLabelIn;
    } else {
      const e = s.props.legend[k];
      colour = h("input", { type: "color", value: e.color, ariaLabel: `Colour ${k + 1}`, dataset: { key: String(k) } });
      name = h("input", { type: "text", maxLength: LEGEND_LABEL_MAX, placeholder: `Colour ${k + 1}`, value: e.label, ariaLabel: `Label for colour ${k + 1}`, dataset: { key: String(k) } });
      colour.addEventListener("input", () => {
        const legend = hist.state.props.legend.map((x) => ({ ...x }));
        legend[k].color = colour.value.toLowerCase();
        setLegend("Legend colour", legend, `key-colour:${k}`);
      });
      name.addEventListener("input", () => {
        const legend = hist.state.props.legend.map((x) => ({ ...x }));
        legend[k].label = name.value.slice(0, LEGEND_LABEL_MAX);
        setLegend("Legend label", legend, `key-label:${k}`, true);
      });
    }
    const open = !folded.has(k);
    const body = h("div", { className: "ed-folder-body", hidden: !open });
    const fold = h("button", {
      type: "button",
      className: "ghost tiny ed-fold",
      textContent: open ? "▾" : "▸",
      title: open ? "Fold this colour's parts away" : "Show this colour's parts",
      ariaExpanded: String(open),
      dataset: { act: "fold" },
      onclick: () => {
        if (folded.has(k)) folded.delete(k);
        else folded.add(k);
        colourSig = "";
        syncColours();
      },
    });
    const count = h("span", { className: "muted small ed-count", textContent: String(members.length), title: `${members.length} part${members.length === 1 ? "" : "s"} in this colour` });
    const add = h("button", {
      type: "button",
      className: "ghost tiny ed-plus",
      textContent: "+",
      ariaLabel: "Add part",
      title: "Draw a new part in this colour",
      dataset: { act: "folder-add-part" },
      onclick: () =>
        startDraw("part", () => {
          o.setNewPartStyle(k);
          o.setNewPartOwner(live && !own ? (s.props.legend[k]?.src ?? null) : null);
          o.setNewPartOccupied(false);
        }),
    });
    const addOcc = h("button", {
      type: "button",
      className: "ghost tiny",
      textContent: "+ Contested",
      title: "Draw a contested (occupied) area in this colour: striped and dash-bordered in its colour and the colours under it, which keep their own borders",
      dataset: { act: "folder-add-occupied" },
      onclick: () =>
        startDraw("part", () => {
          o.setNewPartStyle(k);
          o.setNewPartOccupied(true);
          o.setNewPartOwner(live && !own ? (s.props.legend[k]?.src ?? null) : null);
          setMsg(`Contested area in ${entryName(k)}: draw its outline (Enter or a double-click finishes it).`);
        }),
    });
    const labelsBtn = switchRow(
      "Show labels",
      h("input", { type: "checkbox", title: "Show or hide the labels of every part in this colour", dataset: { act: "folder-labels" }, onchange: () => toggleFolderLabels(members) }),
      { className: "ed-switch-line" },
    );
    const menu = h("div", { className: "ed-folder-more", hidden: !moreOpen.has(k) }, labelsBtn, addOcc);
    const moreBtn = h("button", {
      type: "button",
      className: "ghost tiny ed-more",
      textContent: "⋯",
      ariaLabel: "More for this colour",
      title: "More: labels, contested area, order, remove",
      ariaExpanded: String(moreOpen.has(k)),
      dataset: { act: "folder-more" },
      onclick: () => {
        if (moreOpen.has(k)) moreOpen.delete(k);
        else moreOpen.add(k);
        menu.hidden = !moreOpen.has(k);
        moreBtn.setAttribute("aria-expanded", String(moreOpen.has(k)));
      },
    });
    const labelsOff = h("span", { className: "muted small ed-labels-off", textContent: "labels off", title: "The labels of this colour's parts are hidden in the embed", hidden: true });
    const head = h("div", { className: "ed-folder-head" }, fold, colour, name, count, labelsOff, add, moreBtn);
    if (live) {
      const e = own ? null : s.props.legend[k];
      const from = own ? live[0].id : e?.src;
      menu.append(h("span", { className: "badge ed-src", textContent: from ?? "new", title: from ? (own || e?.own ? `${from}'s own colour` : `A colour of ${from}`) : "Added here: saved into the legend of each map whose parts use it" }));
    }
    if (!own)
      menu.append(
        Object.assign(btn("Move up", "Move this colour up", () => moveFolder(k, -1), "key-up"), { disabled: k === 0 }),
        Object.assign(btn("Move down", "Move this colour down", () => moveFolder(k, 1), "key-down"), { disabled: k === s.props.legend.length - 1 }),
        Object.assign(btn("Remove colour", `Remove this colour (its parts go to ${entryName(OWN_COLOUR)})`, () => removeFolder(k), "key-remove"), { className: "ghost danger" }),
      );
    body.append(...members.map((p) => partRow(p)));
    if (!members.length) body.append(h("p", { className: "muted small ed-empty", textContent: "No parts yet · + to draw one" }));
    return h("section", { className: `ed-folder${open ? "" : " folded"}`, dataset: { key: String(k) } }, head, menu, body);
  }
  /** Collapse all folders, or expand them all when every one is already collapsed. */
  foldAllBtn.addEventListener("click", () => {
    const keys = [OWN_COLOUR, ...hist.state.props.legend.map((_, i) => i)];
    if (keys.every((k) => folded.has(k))) folded.clear();
    else for (const k of keys) folded.add(k);
    colourSig = "";
    syncColours();
  });
  /** Rebuilds the folders and part rows only when their structure changes, so typing keeps focus. */
  let colourSig = "";
  function syncColours(): void {
    const s = hist.state;
    const sig = JSON.stringify([s.props.legend.length, s.styles, s.parts.map((r) => [r[0]?.length ?? 0, r.length]), [...folded], s.owners ?? null]);
    if (sig !== colourSig) {
      colourSig = sig;
      const keys = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)];
      folders.replaceChildren(...keys.map((k) => folder(k, s.parts.flatMap((_, p) => ((s.styles[p] ?? OWN_COLOUR) === k ? [p] : [])))));
    }
    const allFolded = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)].every((k) => folded.has(k));
    foldAllBtn.textContent = allFolded ? "Expand all" : "Collapse all";
    foldAllBtn.title = allFolded ? "Show every colour's parts" : "Fold every colour's parts away";
    // Values that change without changing the structure.
    folders.querySelectorAll<HTMLInputElement>(".ed-folder-head input[data-key]").forEach((el) => {
      const e = s.props.legend[Number(el.dataset.key)];
      if (!e || document.activeElement === el) return;
      if (el.type === "color") el.value = e.color;
      else el.value = e.label;
    });
    folders.querySelectorAll<HTMLElement>(".ed-folder").forEach((fo) => {
      const b = fo.querySelector<HTMLInputElement>("input[data-act=folder-labels]");
      if (!b) return;
      const members = s.parts.flatMap((_, p) => ((s.styles[p] ?? OWN_COLOUR) === Number(fo.dataset.key) ? [p] : []));
      const withText = members.filter((p) => s.labels[p]?.trim());
      const allOff = withText.length > 0 && withText.every((p) => s.labelHidden[p] === true);
      b.disabled = !withText.length;
      b.checked = !allOff;
      const tag = fo.querySelector<HTMLElement>(".ed-labels-off");
      if (tag) tag.hidden = !allOff;
    });
    const picks = pickedNow();
    folders.querySelectorAll<HTMLDivElement>(".ed-part-row").forEach((row) => {
      const p = Number(row.dataset.row);
      const lbl = row.querySelector<HTMLInputElement>("input[type=text]")!;
      if (document.activeElement !== lbl) lbl.value = s.labels[p] ?? "";
      const badge = row.querySelector(".ed-swatch") as HTMLElement;
      badge.style.borderColor = partColour(p);
      row.classList.toggle("hot", p === o.hoverPart());
      row.classList.toggle("sel", p === o.selPart());
      // Selecting a part (on the map or here) brings its row into view; the row itself never grows.
      if (p === o.selPart() && !row.classList.contains("sel-seen")) row.scrollIntoView?.({ block: "nearest" });
      row.classList.toggle("sel-seen", p === o.selPart());
      row.classList.toggle("pick", picks.includes(p));
      const lblOff = s.labelHidden[p] === true;
      const locked = s.locked[p] !== false;
      const occ = isOccupied(s, p);
      row.classList.toggle("label-off", lblOff);
      row.classList.toggle("locked", locked);
      row.classList.toggle("occupied", occ);
      for (const [kind, on] of [["locked", locked], ["label-off", lblOff], ["contested", occ]] as const) {
        const e = row.querySelector<HTMLElement>(`.ed-st[data-state="${kind}"]`);
        if (e) e.hidden = !on;
      }
    });
    partsSum.textContent = `${plural(s.props.legend.length + 1, "colour")} · ${plural(s.parts.length, "part")}`;
    syncDock();
    addKeyBtn.disabled = s.props.legend.length >= legendCap;
  }

  /** The dock follows the selected part: its name, colour (and region), the state of Contested, Lock and its label. */
  let dockShown = -1;
  function syncDock(): void {
    const s = hist.state;
    const p = dockPart();
    // Colour menu: the region's own colour, then the legend's (texts follow the labels as they're typed).
    const keys = [OWN_COLOUR, ...s.props.legend.map((_, i) => i)];
    if (dockColour.options.length !== keys.length) dockColour.replaceChildren(...keys.map((k) => h("option", { value: String(k) })));
    keys.forEach((k, i) => {
      const o = dockColour.options[i];
      o.value = String(k);
      const t = entryName(k);
      if (o.textContent !== t) o.textContent = t;
    });
    dock.hidden = p < 0;
    if (p < 0) {
      dockShown = -1;
      return;
    }
    const picks = pickedNow();
    const many = picks.length > 1 && picks.includes(p);
    const label = s.labels[p]?.trim() ?? "";
    dockTitle.textContent = `Part ${p + 1}${label ? ` · ${label}` : ""}`;
    dockTitle.title = many ? `${picks.length} parts picked: the colour${dockOwner ? " and map" : ""} menu changes all of them; the buttons act on part ${p + 1}` : "";
    if (many) dockTitle.textContent += ` (+${picks.length - 1} picked)`;
    if (p !== dockShown) {
      dockShown = p;
      dockLive.textContent = `Part ${p + 1}${label ? `, ${label}` : ""}: its actions are at the bottom of the panel.`;
    }
    dockBadge.textContent = String(p + 1);
    dockBadge.style.borderColor = partColour(p);
    dockColour.dataset.part = String(p);
    dockColour.setAttribute("aria-label", many ? `Colour of the ${picks.length} picked parts` : `Colour of part ${p + 1}`);
    if (document.activeElement !== dockColour) dockColour.value = String(s.styles[p] ?? OWN_COLOUR);
    if (dockOwner) {
      dockOwner.dataset.partOwner = String(p);
      dockOwner.setAttribute("aria-label", many ? `Map of the ${picks.length} picked parts` : `Map of part ${p + 1}`);
      if (document.activeElement !== dockOwner) dockOwner.value = s.owners?.[p] ?? "";
    }
    dockCentre.title = `Show part ${p + 1} on the map and the globe`;
    const occ = isOccupied(s, p);
    dockOcc.setAttribute("aria-pressed", String(occ));
    dockOcc.title = occ
      ? `Part ${p + 1} is a contested (occupied) area: the borders of the parts under it stay as they were. Click to make it a normal part.`
      : `Make part ${p + 1} a contested (occupied) area: striped and dash-bordered where it lies over other colours, while the borders of the parts under it stay as they were.`;
    const locked = s.locked[p] !== false;
    dockLock.setAttribute("aria-pressed", String(locked));
    (dockLock.querySelector(".ed-lbl") as HTMLElement).textContent = locked ? "Locked" : "Lock";
    dockLock.title = locked ? `Unlock part ${p + 1} so it can be moved again (L)` : `Lock part ${p + 1}: it can't be moved, but its vertices and midpoints still edit (L)`;
    dockDel.title = `Delete part ${p + 1} (asks first)`;
    const lblOff = s.labelHidden[p] === true;
    dockLabelIn.checked = !lblOff;
    dockLabelIn.title = lblOff ? `Show part ${p + 1}'s label in the embed again` : `Hide part ${p + 1}'s label in the embed (the text is kept)`;
  }

  return { addGroup, addLegendEntry, renderGroups, syncColours, syncDock };
}
