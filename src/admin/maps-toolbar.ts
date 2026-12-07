/**
 * The Maps tab's one toolbar row: New map (a menu of slots only when there are several), + Folder, search, Filter
 * (created by, has notices; the Slot filter joins the row when there are several slots), Sort, the List / Grid switch
 * and the ⋮ menu. regions.ts reads the values and draws the list; this file wires the controls, remembers List / Grid
 * per browser.
 */
import { $, h, svg } from "./dom.ts";
import { moreMenu, type MoreItem } from "./more-menu.ts";

export type ViewMode = "list" | "grid";
const VIEW_KEY = "globe-admin-maps-view";
/**
 * Below this width of the list, the row goes compact: Sort moves into the Filter popup and + Folder into the ⋮ menu,
 * so the row keeps New map, search, Filter, the view switch and ⋮ on one line.
 */
const COMPACT_BELOW = 760;
let compact = false;

let view: ViewMode = (() => {
  try {
    return localStorage.getItem(VIEW_KEY) === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
})();

export const viewMode = (): ViewMode => view;
export const noticesOnly = (): boolean => $<HTMLInputElement>("#r-notices").checked;

const ICONS = {
  list: ["M8 6h12", "M8 12h12", "M8 18h12", "M4 6h.01", "M4 12h.01", "M4 18h.01"],
  grid: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  more: ["M12 6h.01", "M12 12h.01", "M12 18h.01"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "M20 20l-4-4"],
  filter: ["M4 6h16", "M7 12h10", "M10 18h4"],
  plus: ["M12 5v14", "M5 12h14"],
};
const icon = (k: keyof typeof ICONS, cls = "r-ico") => svg(ICONS[k], { "aria-hidden": "true", class: cls }, { fill: "none", stroke: "currentColor", "stroke-width": k === "more" ? "3" : "2", "stroke-linecap": "round", "stroke-linejoin": "round" });

function setView(next: ViewMode, onChange: () => void): void {
  view = next;
  try {
    localStorage.setItem(VIEW_KEY, next);
  } catch {
    /* remembering is a convenience */
  }
  $("#r-view-list").setAttribute("aria-pressed", String(next === "list"));
  $("#r-view-grid").setAttribute("aria-pressed", String(next === "grid"));
  onChange();
}

/** Places a popover under its button, inside the window (left-aligned, flipped above when there's no room below). */
function placeUnder(pop: HTMLElement, btn: HTMLElement, align: "left" | "right" = "left"): void {
  const r = btn.getBoundingClientRect();
  const w = Math.min(pop.offsetWidth || 280, innerWidth - 16);
  const left = align === "right" ? r.right - w : r.left;
  pop.style.left = `${Math.round(Math.max(8, Math.min(left, innerWidth - w - 8)))}px`;
  const need = pop.offsetHeight || 200;
  pop.style.top = `${Math.round(innerHeight - r.bottom - 8 >= need || r.top < need ? r.bottom + 4 : r.top - 4 - need)}px`;
}

/** Wires the row's controls once. `onChange` redraws the list. */
export function initToolbar(onChange: () => void): void {
  const list = $<HTMLButtonElement>("#r-view-list");
  const grid = $<HTMLButtonElement>("#r-view-grid");
  list.append(icon("list"));
  grid.append(icon("grid"));
  list.addEventListener("click", () => setView("list", onChange));
  grid.addEventListener("click", () => setView("grid", onChange));
  list.setAttribute("aria-pressed", String(view === "list"));
  grid.setAttribute("aria-pressed", String(view === "grid"));
  $(".r-search").prepend(icon("search"));
  const search = $<HTMLInputElement>("#r-search");
  search.title = "Search maps (press / to come here)";
  search.setAttribute("aria-keyshortcuts", "/");

  const btn = $<HTMLButtonElement>("#r-filter");
  const pop = $("#r-filter-pop");
  btn.prepend(icon("filter"));
  btn.addEventListener("click", () => pop.togglePopover());
  pop.addEventListener("beforetoggle", (ev) => {
    if ((ev as ToggleEvent).newState === "open") requestAnimationFrame(() => placeUnder(pop, btn));
  });
  pop.addEventListener("toggle", (ev) => {
    const open = (ev as ToggleEvent).newState === "open";
    btn.setAttribute("aria-expanded", String(open));
    if (open) pop.querySelector<HTMLElement>("select, input")?.focus();
    else if (pop.contains(document.activeElement) || document.activeElement === document.body) btn.focus();
  });
  $("#r-notices").addEventListener("change", onChange);
  $("#r-filter-clear").addEventListener("click", () => {
    $<HTMLSelectElement>("#r-creator").value = "";
    $<HTMLInputElement>("#r-notices").checked = false;
    $<HTMLSelectElement>("#r-slot").value = "";
    onChange();
  });

  // A narrow list (phones, tablets, a small window beside the pane): the compact row.
  const col = $(".r-listcol");
  const fit = () => {
    const w = col.getBoundingClientRect().width;
    const next = w > 0 && w < COMPACT_BELOW;
    if (next === compact) return;
    compact = next;
    $(".r-bar").classList.toggle("compact", compact);
    const sort = $("#r-sort-l");
    if (compact) $("#r-sort-home").append(sort);
    else $("#r-filter").closest(".r-pop-wrap")!.after(sort);
    onChange();
  };
  new ResizeObserver(fit).observe(col);
}

/** Whether the row is compact (the ⋮ menu then also holds + Folder). */
export const isNarrow = (): boolean => compact;

/** The Filter button names how many filters are on, so a short list never looks like missing maps. */
export function showFilterCount(n: number): void {
  const b = $("#r-filter");
  const label = n ? `Filter · ${n}` : "Filter";
  const text = [...b.childNodes].find((c) => c.nodeType === Node.TEXT_NODE);
  if (text) text.textContent = label;
  else b.append(label);
  b.classList.toggle("on", n > 0);
  b.setAttribute("aria-label", n ? `Filter (${n} on)` : "Filter");
}

let newKey = "";

/**
 * New map: one slot, a plain button; several, a menu of the slots. `why` disables it (no permission). Rebuilt only when
 * the slots or the permission change, so an open menu survives a redraw of the list.
 */
export function renderNewMap(slots: [slug: string, title: string][], why: string, onNew: (slug: string) => void): void {
  const key = JSON.stringify([slots, why]);
  const wrap = $("#r-new-wrap");
  if (key === newKey && wrap.firstChild) return;
  newKey = key;
  const style = (b: HTMLButtonElement) => {
    b.id = "r-new";
    b.className = "r-new";
    b.replaceChildren(icon("plus"), h("span", { className: "r-new-l", textContent: "New map" }));
    b.disabled = !!why;
    b.title = why || (slots.length > 1 ? "Pick the slot the new map goes on (N)" : "Draw a new map (N)");
    b.setAttribute("aria-keyshortcuts", "N");
    b.dataset.action = "new-map";
  };
  if (slots.length <= 1) {
    const b = h("button", { type: "button", onclick: () => slots[0] && onNew(slots[0][0]) });
    style(b);
    wrap.replaceChildren(b);
    return;
  }
  const menu = moreMenu(
    "New map on slot",
    slots.map(([slug, title]): MoreItem => ({ text: title === slug ? slug : `${title} (${slug})`, action: `new-on-${slug}`, onclick: () => onNew(slug) })),
    { wrap: "r-new-menu" },
  );
  const b = menu.querySelector<HTMLButtonElement>("button[data-action=more]")!;
  style(b);
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-label", "New map");
  // On a phone New map hides while the folder sheet is open, and "New map here" clicks it unseen: the menu has nowhere
  // to hang from, so it opens above the control that has the focus (that button) instead of in the top-left corner.
  const pop = menu.querySelector<HTMLElement>(".rmenu")!;
  pop.addEventListener("beforetoggle", (ev) => {
    if ((ev as ToggleEvent).newState !== "open" || b.getClientRects().length) return;
    const from = document.activeElement;
    const r = from instanceof HTMLElement && from !== document.body && from.getClientRects().length ? from.getBoundingClientRect() : new DOMRect(window.innerWidth - 8, window.innerHeight / 2, 0, 0);
    const need = slots.length * 40 + 16;
    pop.style.top = `${Math.max(8, Math.round(r.top - 4 - need >= 8 ? r.top - 4 - need : Math.min(r.bottom + 4, window.innerHeight - need - 8)))}px`;
    pop.style.left = `${Math.max(8, Math.round(Math.min(r.left, window.innerWidth - 198)))}px`;
  });
  for (const [slug] of slots) menu.querySelector<HTMLElement>(`[data-action="new-on-${CSS.escape(slug)}"]`)?.setAttribute("data-new-slot", slug);
  wrap.replaceChildren(menu);
}

let moreKey = "";

/** The ⋮ menu at the end of the row (rebuilt only when its items change, so an open menu survives a redraw). */
export function renderMoreMenu(items: readonly (MoreItem | null)[]): void {
  const key = JSON.stringify(items.map((x) => x && [x.text, x.why ?? ""]));
  if (key === moreKey && $("#r-more").firstChild) return;
  moreKey = key;
  const m = moreMenu("More map actions", items, { wrap: "rmore r-kebab" });
  const b = m.querySelector<HTMLButtonElement>("button[data-action=more]")!;
  b.className = "text r-kebab-btn";
  b.title = "More map actions";
  b.replaceChildren(icon("more"));
  $("#r-more").replaceChildren(m);
}
