/** The Maps tab's folder arrows (remembered open or shut), dragging maps and folders onto folders, and pinned maps' order. */
import { categories, canAddCategory, moveFolderTo, moveRegions, pin as pinRegion, reorderPin } from "./categories.ts";
import { h, svg } from "./dom.ts";
import { can } from "./session.ts";
import { moveTargets, placements, withDescendants, type Category } from "../shared/categories.ts";
import { dragging, setDragging } from "./regions-state.ts";
import type { RegionEntry } from "./regions-store.ts";

export const COLLAPSED_KEY = "globe-admin-collapsed-folders";
export const collapsed = new Set<string>(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  })(),
);
export const UNCATEGORIZED = "~uncategorized";


export function saveCollapsed(): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* remembering is a convenience */
  }
}

export function toggleFolder(id: string, el: HTMLElement): void {
  const open = collapsed.has(id);
  if (open) collapsed.delete(id);
  else collapsed.add(id);
  saveCollapsed();
  setFolderOpen(el, open);
}

export function setFolderOpen(el: HTMLElement, open: boolean): void {
  el.classList.toggle("closed", !open);
  el.querySelector(":scope > .rfolder-head .rfolder-toggle")?.setAttribute("aria-expanded", String(open));
  el.querySelector(":scope > .rfolder-head .rfolder-pick")?.setAttribute("aria-expanded", String(open));
  el.querySelector<HTMLElement>(".rfolder-body")!.hidden = !open;
}

/**
 * Dragging is for a mouse or pen: on touch a long press ticks a row (maps-keys.ts), and a draggable row would start a drag
 * instead. Move to… and Move up / down do the same from the pane and More….
 */
export const finePointer = (): boolean => window.matchMedia("(pointer: fine)").matches;

/** Whether the thing being dragged may be dropped on folder `target` (null = out to the top level / Uncategorized). */
function canDrop(target: string | null): boolean {
  if (!dragging) return false;
  const cats = categories();
  if (dragging.kind === "region") return (placements(cats).get(dragging.id) ?? null) !== target;
  const k = cats.categories.find((x) => x.id === dragging!.id);
  if (!k || !canAddCategory()) return false;
  if (target === null) return (k.parent ?? null) !== null;
  return withDescendants(cats, k.id).has(target) ? false : (k.parent ?? null) !== target && moveTargetIds(k.id).has(target);
}
const moveTargetIds = (id: string): Set<string> => new Set(moveTargets(categories(), id).map((k) => k.id));

function dropOn(target: string | null): void {
  const d = dragging;
  const ok = canDrop(target);
  setDragging(null);
  if (!d || !ok) return;
  if (d.kind === "region") void moveRegions([d.id], target);
  else {
    const k = categories().categories.find((x) => x.id === d.id);
    if (k) void moveFolderTo(k, target);
  }
}

/** Makes `el` a drop target for regions and folders. */
export function dropTarget(el: HTMLElement, target: string | null): void {
  el.addEventListener("dragover", (ev) => {
    if (!canDrop(target)) return;
    ev.preventDefault();
    el.classList.add("drop");
  });
  el.addEventListener("dragleave", (ev) => {
    if (!el.contains(ev.relatedTarget as Node | null)) el.classList.remove("drop");
  });
  el.addEventListener("drop", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    el.classList.remove("drop");
    dropOn(target);
  });
}

/**
 * Adds the pin controls to a region card inside a real folder: Pin / Unpin for everyone who may sort regions,
 * and, on a pinned card, ↑ ↓ (and dragging onto another pinned card) to change the order of the pins.
 */
export function pinnable(el: HTMLElement, e: RegionEntry, k: Category, ordered: readonly RegionEntry[]): HTMLElement {
  const pins = ordered.filter((x) => k.pinned?.includes(x.id));
  const at = pins.findIndex((x) => x.id === e.id);
  const on = at >= 0;
  const ok = can("regions");
  const why = ok ? "" : "You don't have permission to change folders.";
  const icon = (text: string, title: string, action: string, onclick: () => void, off = "", cls = "") =>
    h("button", { type: "button", className: `ghost rpin-btn ${cls}`.trim(), textContent: text, title: off || title, ariaLabel: title, disabled: !!off, onclick, dataset: { action } });
  if (on) el.classList.add("pinned");
  el.classList.add("has-pin");
  // A pin icon in the card's top right corner (filled when pinned); a pinned card also has ↑ ↓ beside it.
  const pinIcon = svg(["M16 3l5 5-3 1-3.5 3.5.5 4.5-1.5 1.5L10 14l-6 6-1-1 6-6-4.5-4.5L6 7.5l4.5.5L14 4.5z"], { width: "18", height: "18", "aria-hidden": "true" }, { fill: on ? "currentColor" : "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linejoin": "round" });
  const pinBtn = h("button", {
    type: "button",
    className: `ghost rpin-btn rpin-toggle${on ? " on" : ""}`,
    title: why || (on ? "Unpin: take it off the top of this folder" : "Pin: keep it at the top of this folder"),
    ariaLabel: on ? "Unpin" : "Pin",
    ariaPressed: String(on),
    disabled: !!why,
    onclick: () => void pinRegion(k, e.id, !on),
    dataset: { action: on ? "unpin" : "pin" },
  });
  pinBtn.append(pinIcon);
  el.append(
    h(
      "div",
      { className: "rpin-bar" },
      ...(on
        ? [
            icon("↑", "Move this pin up", "pin-up", () => void reorderPin(k, e.id, pins[at - 1].id), why || (at === 0 ? "Already first" : "")),
            icon("↓", "Move this pin down", "pin-down", () => void reorderPin(k, e.id, pins[at + 1].id, true), why || (at === pins.length - 1 ? "Already last" : "")),
          ]
        : []),
      pinBtn,
    ),
  );
  if (on && ok) {
    // Dropping another pinned card here puts it just before this one.
    const can_drop = () => !!dragging && dragging.kind === "region" && dragging.id !== e.id && !!k.pinned?.includes(dragging.id) && pins.some((x) => x.id === dragging!.id);
    el.addEventListener("dragover", (ev) => {
      if (!can_drop()) return;
      ev.preventDefault();
      el.classList.add("drop");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop"));
    el.addEventListener("drop", (ev) => {
      if (!can_drop()) return;
      ev.preventDefault();
      ev.stopPropagation();
      el.classList.remove("drop");
      const d = dragging!;
      setDragging(null);
      void reorderPin(k, d.id, e.id);
    });
  }
  return el;
}
