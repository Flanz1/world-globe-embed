/** The Parts tab's colour folders and their part rows (groups-panel.ts), and the legend entries they stand for. */
import { h, switchRow } from "../dom.ts";
import { plural } from "../helpers.ts";
import { icon, type IconName } from "./icons.ts";
import { LEGEND_LABEL_MAX, LEGEND_MAX, OWN_COLOUR, PART_LABEL_MAX } from "../../shared/region.ts";
import { removeLiveEntry } from "./live.ts";
import { isOccupied, moveLegendEntry, nextLegendColour, removeLegendEntry, setLabelsHidden, type EditorState } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

export function createColourFolders(c: EditorCtx, syncDock: () => void) {
  const { hist, doc, tsel, live, legendCap, btn, pickedNow, selectPart, togglePick, setHoverPart, setMsg, changed, typed } = c;
  const { colorIn, colorLabelIn, folders, foldAllBtn, partsSum, addKeyBtn } = c.ui;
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
    setMsg(n ? `Colour removed; its ${n === 1 ? "part goes" : `${n} parts go`} to ${live ? "their map's own colour" : c.entryName(OWN_COLOUR)}.` : "Colour removed.", "ok");
    changed();
  }
  /** Clicks on a part row (not on its inputs): select that part; Shift or Ctrl/Cmd+click picks several. */
  function rowClick(p: number, ev: MouseEvent): void {
    c.setTool("select");
    if (ev.shiftKey || ev.ctrlKey || ev.metaKey) togglePick(p);
    else {
      tsel.picked = [];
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
      if (tsel.selPart !== p) selectPart(p);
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
        c.startDraw("part", () => {
          tsel.newPartStyle = k;
          doc.newPartOwner = live && !own ? (s.props.legend[k]?.src ?? null) : null;
          tsel.newPartOccupied = false;
        }),
    });
    const addOcc = h("button", {
      type: "button",
      className: "ghost tiny",
      textContent: "+ Contested",
      title: "Draw a contested area: striped over the colours under it, which keep their borders",
      dataset: { act: "folder-add-occupied" },
      onclick: () =>
        c.startDraw("part", () => {
          tsel.newPartStyle = k;
          tsel.newPartOccupied = true;
          doc.newPartOwner = live && !own ? (s.props.legend[k]?.src ?? null) : null;
          setMsg(`Contested area in ${c.entryName(k)}: draw it, then Enter or double-click.`);
        }),
    });
    const labelsBtn = switchRow(
      "Show labels",
      h("input", { type: "checkbox", title: "Show or hide all labels in this colour", dataset: { act: "folder-labels" }, onchange: () => toggleFolderLabels(members) }),
      { className: "ed-switch-line" },
    );
    const curStripe = own ? s.props.colorStripe : s.props.legend[k]?.stripeColor;
    const stripeOn = h("input", { type: "checkbox", checked: !!curStripe, dataset: { act: "folder-stripe-on" }, ariaLabel: "Dual-colour striped swatch" });
    const stripeCol = h("input", { type: "color", value: curStripe ?? "#f1c40f", disabled: !curStripe, dataset: { act: "folder-stripe-color" }, ariaLabel: "Second stripe colour" });
    const applyStripe = () => {
      stripeCol.disabled = !stripeOn.checked;
      if (own) {
        const props = { ...hist.state.props };
        if (stripeOn.checked) props.colorStripe = stripeCol.value.toLowerCase();
        else delete props.colorStripe;
        hist.apply("Striped swatch", { ...hist.state, props }, "prop:colorStripe");
        changed();
      } else {
        const legend = hist.state.props.legend.map((x) => ({ ...x }));
        if (stripeOn.checked) legend[k].stripeColor = stripeCol.value.toLowerCase();
        else delete legend[k].stripeColor;
        setLegend("Striped swatch", legend, `key-stripe:${k}`);
      }
    };
    stripeOn.addEventListener("change", applyStripe);
    stripeCol.addEventListener("input", applyStripe);
    const stripeRow = h("div", { className: "ed-stripe-row" }, switchRow("Striped swatch", stripeOn, { className: "ed-switch-line" }), stripeCol);
    const menu = h("div", { className: "ed-folder-more", hidden: !moreOpen.has(k) }, labelsBtn, stripeRow, addOcc);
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
    const labelsOff = h("span", { className: "muted small ed-labels-off", textContent: "labels off", title: "Labels in this colour are hidden in the embed", hidden: true });
    const head = h("div", { className: "ed-folder-head" }, fold, colour, name, count, labelsOff, add, moreBtn);
    if (live) {
      const e = own ? null : s.props.legend[k];
      const from = own ? live[0].id : e?.src;
      menu.append(h("span", { className: "badge ed-src", textContent: from ?? "new", title: from ? (own || e?.own ? `${from}'s own colour` : `A colour of ${from}`) : "New here: added to the legend of each map using it" }));
    }
    if (!own)
      menu.append(
        Object.assign(btn("Move up", "Move this colour up", () => moveFolder(k, -1), "key-up"), { disabled: k === 0 }),
        Object.assign(btn("Move down", "Move this colour down", () => moveFolder(k, 1), "key-down"), { disabled: k === s.props.legend.length - 1 }),
        Object.assign(btn("Remove colour", `Remove colour (parts move to ${c.entryName(OWN_COLOUR)})`, () => removeFolder(k), "key-remove"), { className: "ghost danger" }),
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
      badge.style.borderColor = c.partColour(p);
      row.classList.toggle("hot", p === tsel.hoverPart);
      row.classList.toggle("sel", p === tsel.selPart);
      // Selecting a part (on the map or here) brings its row into view; the row itself never grows.
      if (p === tsel.selPart && !row.classList.contains("sel-seen")) row.scrollIntoView?.({ block: "nearest" });
      row.classList.toggle("sel-seen", p === tsel.selPart);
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

  return { addLegendEntry, syncColours };
}
