/**
 * Selection mode for the admin lists (Regions, and the region editor's Pins list): tick cards, then act on all of them from a bar
 * docked at the bottom of the screen. This file holds the selection state and the bar; what each action does
 * (and who may do it) is passed in by the tab. The move and delete dialogs and the batched optimistic saves the
 * tabs' actions use are here too.
 */
import { TRASH_DAYS } from "../shared/trash.ts";
import { h } from "./dom.ts";
import { mapLimit, READS_AT_ONCE, type GitHub } from "./github.ts";
import { plural } from "./helpers.ts";
import { optimistic } from "./optimistic.ts";
import { modal } from "./region-dialogs.ts";
import { refusal } from "./session.ts";
import { serialize } from "../shared/json.ts";

export interface BulkAction {
  text: string;
  /** Machine name for tests (data-action). */
  action: string;
  /** Why this can't be done for the current selection ("" = fine). Shown as the button's tooltip. */
  why: (ids: string[]) => string;
  run: (ids: string[]) => void;
  danger?: boolean;
}

export class Selection {
  on = false;
  readonly ids = new Set<string>();
  has = (id: string) => this.ids.has(id);
  toggle(id: string, on = !this.ids.has(id)): void {
    if (on) this.ids.add(id);
    else this.ids.delete(id);
  }
  setMany(ids: Iterable<string>, on: boolean): void {
    for (const id of ids) this.toggle(id, on);
  }
  clear = () => this.ids.clear();
  /** Turns selection mode on or off; off also forgets what was ticked. */
  setMode(on: boolean): void {
    this.on = on;
    if (!on) this.clear();
  }
  /** Forgets ids that no longer exist (after a delete or a reload). */
  keepOnly(valid: Set<string>): void {
    for (const id of [...this.ids]) if (!valid.has(id)) this.ids.delete(id);
  }
}

const groups = new WeakMap<HTMLInputElement, string[]>();

/** Brings every checkbox under `root` (and the card highlight) in line with the selection, without rebuilding the list. */
export function refreshBoxes(root: ParentNode, sel: Selection): void {
  for (const box of root.querySelectorAll<HTMLInputElement>("input.bulk-box")) {
    const ids = groups.get(box);
    if (ids) {
      const n = ids.filter((id) => sel.has(id)).length;
      box.checked = ids.length > 0 && n === ids.length;
      box.indeterminate = n > 0 && n < ids.length;
      box.setAttribute("aria-checked", box.indeterminate ? "mixed" : String(box.checked));
    } else if (box.dataset.id) {
      box.checked = sel.has(box.dataset.id);
      box.closest(".rrow, .rcard, .pn-item, .r-tile")?.classList.toggle("selected", box.checked);
    }
  }
}

/** A tri-state "select these" checkbox for a group (a folder) of ids. */
export function groupBox(sel: Selection, ids: string[], label: string, rerender: () => void): HTMLInputElement {
  const n = ids.filter((id) => sel.has(id)).length;
  const box = h("input", { type: "checkbox", ariaLabel: label, title: label, className: "bulk-box", dataset: { action: "select-group" } });
  box.checked = ids.length > 0 && n === ids.length;
  box.indeterminate = n > 0 && n < ids.length;
  box.disabled = !ids.length;
  groups.set(box, ids);
  box.setAttribute("aria-checked", box.indeterminate ? "mixed" : String(box.checked));
  box.addEventListener("change", () => {
    sel.setMany(ids, box.checked);
    rerender();
  });
  return box;
}

let lastClicked: string | null = null;

/** The checkbox on a card. Shift+click ticks everything between this card and the one ticked before it (in list order). */
export function cardBox(sel: Selection, id: string, order: () => string[], rerender: () => void, cls = "rsel"): HTMLElement {
  const box = h("input", { type: "checkbox", className: "bulk-box", ariaLabel: `Select ${id}`, dataset: { action: "select", id } });
  box.checked = sel.has(id);
  let shift = false;
  box.addEventListener("click", (ev) => void (shift = ev.shiftKey));
  box.addEventListener("change", () => {
    const ids = order();
    const a = lastClicked ? ids.indexOf(lastClicked) : -1;
    const b = ids.indexOf(id);
    if (shift && a >= 0 && b >= 0) sel.setMany(ids.slice(Math.min(a, b), Math.max(a, b) + 1), box.checked);
    else sel.toggle(id, box.checked);
    lastClicked = id;
    rerender();
  });
  return h("label", { className: cls, title: `Select ${id}` }, box);
}

/**
 * The bar at the bottom of the screen. One element, kept up to date by `update()`. It's hidden when selection
 * mode is off, and its buttons scroll sideways inside it on a narrow screen (never wrap, never widen the page).
 * Order: the actions (outlined, Delete last and separated), then Select all shown / Clear, then Done.
 * `why` of an action is shown as the button's tooltip when it can't be done for the selection.
 */
export function selectionBar(sel: Selection, noun: string, actions: BulkAction[], shownIds: () => string[], rerender: () => void, done: () => void): { el: HTMLElement; update: () => void } {
  const count = h("strong", { className: "bulk-count", role: "status", ariaLive: "polite" });
  const all = h("button", { type: "button", className: "text", textContent: "Select all shown", dataset: { action: "select-all" }, onclick: () => (sel.setMany(shownIds(), true), rerender()) });
  const none = h("button", { type: "button", className: "text", textContent: "Clear", dataset: { action: "select-none" }, onclick: () => (sel.clear(), rerender()) });
  const buttons = actions.map((a) => h("button", { type: "button", className: a.danger ? "ghost danger" : "ghost", textContent: a.text, dataset: { action: a.action }, onclick: () => a.run([...sel.ids]) }));
  const sep = h("span", { className: "bulk-sep", ariaHidden: "true" });
  const close = h("button", { type: "button", className: "tonal", textContent: "Done", dataset: { action: "select-done" }, onclick: done });
  const plain = buttons.filter((_, i) => !actions[i].danger);
  const danger = buttons.filter((_, i) => actions[i].danger);
  const el = h("div", { className: "bulk-bar", role: "region", ariaLabel: `Actions for selected ${noun}s`, hidden: true }, count, h("div", { className: "bulk-actions" }, ...plain, sep, ...danger, sep.cloneNode() as HTMLElement, all, none));
  el.insertBefore(close, el.children[1]);
  close.classList.add("bulk-done");
  const update = () => {
    el.hidden = !sel.on;
    // Two bars exist (Regions, Pins): the page keeps its bottom padding while either is showing.
    document.body.classList.toggle("bulk-on", !!document.querySelector(".bulk-bar:not([hidden])"));
    const ids = [...sel.ids];
    const shown = new Set(shownIds());
    const hidden = ids.filter((id) => !shown.has(id)).length;
    count.textContent = ids.length ? `${ids.length} selected${hidden ? ` · ${hidden} hidden by filters` : ""}` : `Tick ${noun}s to act on them`;
    actions.forEach((a, i) => {
      const why = ids.length ? a.why(ids) : `Select at least one ${noun} first.`;
      buttons[i].disabled = !!why;
      buttons[i].title = why;
    });
    none.disabled = !ids.length;
  };
  return { el, update };
}

/** "You can't edit 2 of these regions (big-ring, rings-2)": names who is in the way, up to a few. */
export function blockedList(noun: string, verb: string, blocked: string[]): string {
  if (!blocked.length) return "";
  const names = blocked.length > 4 ? `${blocked.slice(0, 4).join(", ")} and ${blocked.length - 4} more` : blocked.join(", ");
  return `You can't ${verb} ${blocked.length} of these ${noun}s (${names}).`;
}

/** The ids on screen, top to bottom, read from the `data-<key>` of the elements `selector` matches (for "select all shown" and shift+click ranges). */
export const screenOrder =
  (root: () => ParentNode, selector: string, key: string) =>
  (): string[] =>
    [...root().querySelectorAll<HTMLElement>(selector)].map((c) => c.dataset[key] ?? "");

/** The loaded entries for ticked ids that have a usable file; ids that are gone are skipped. */
export const entriesFor = <E extends { feature: unknown }>(ids: string[], find: (id: string) => E | undefined): E[] => ids.map((id) => find(id)).filter((e): e is E => !!e?.feature);

/** What a save of a few of them is called: `region big-ring` or `3 regions`. `name` says how one is written. */
export const nameOf = <E>(part: E[], noun: string, name: (e: E) => string): string => (part.length === 1 ? `${noun} ${name(part[0])}` : `${part.length} ${noun}s`);

/**
 * The dialog behind "Move to…": pick the one place (`where`: "folder", "map") all the ticked items go to. `run` gets the
 * chosen value; `none` is a first option with the value "" (left out when not given).
 */
export function bulkMoveDialog(o: { title: string; ids: string[]; noun: string; where: string; field: string; none?: string; options: [value: string, text: string][]; perSave: number; run: (value: string) => void }): void {
  const m = modal(o.title);
  const label = o.where[0].toUpperCase() + o.where.slice(1);
  const select = h("select", { ariaLabel: label, dataset: { field: o.field } }, o.none === undefined ? null : h("option", { value: "", textContent: o.none }), ...o.options.map(([value, text]) => h("option", { value, textContent: text })));
  const go = h("button", { type: "button", textContent: `Move ${plural(o.ids.length, o.noun)}`, dataset: { action: "confirm-bulk-move" } });
  go.addEventListener("click", () => {
    m.close();
    o.run(select.value);
  });
  m.body.append(h("p", { className: "muted small", textContent: `Puts ${plural(o.ids.length, o.noun)} in one ${o.where}${o.ids.length > o.perSave ? ` (several saves, ${o.perSave} at a time)` : ""}. The ${o.noun}s themselves don't change.` }), h("label", {}, `${label} `, select));
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  select.focus();
}

/** The confirmation behind "Delete…": lists the ticked ids and what deleting does. `effect` finishes the warning about embeds. */
export function bulkDeleteDialog(o: { ids: string[]; noun: string; perSave: number; effect: string; run: (ids: string[]) => void; /** Shown under the warning (e.g. the notes that embed them). */ extra?: Node | null }): void {
  const { ids, noun } = o;
  const m = modal(`Delete ${plural(ids.length, noun)}`, "danger");
  const shown = ids.slice(0, 10);
  const go = h("button", { type: "button", className: "danger", textContent: `Delete ${plural(ids.length, noun)}`, dataset: { action: "confirm-bulk-delete" } });
  go.addEventListener("click", () => {
    m.close();
    o.run(ids);
  });
  const cancel = h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close });
  m.body.append(
    h("p", {}, `This deletes ${plural(ids.length, noun)}${ids.length > o.perSave ? ` (in several saves, ${o.perSave} at a time)` : " in one save"}:`),
    h("ul", { className: "bulk-list" }, ...shown.map((id) => h("li", {}, h("code", { textContent: id }))), ids.length > shown.length ? h("li", { className: "muted", textContent: `and ${ids.length - shown.length} more` }) : null),
    h(
      "div",
      { className: "rename-note", role: "note" },
      h("span", { className: "rename-note-icon", ariaHidden: "true", textContent: "⚠" }),
      h("div", {}, h("strong", { textContent: `Embeds that show these ${noun}s will stop showing them.` }), ` ${o.effect}`),
    ),
    ...(o.extra ? [o.extra] : []),
    h("p", { className: "muted small", textContent: `They stay in Recently deleted for ${TRASH_DAYS} days, where you can restore them.` }),
  );
  m.foot.append(cancel, go);
  cancel.focus();
}

interface Stored<F> {
  id: string;
  path: string;
  feature: F | null;
}

/**
 * Changes or deletes the ticked files, `size` per save: for each batch the change shows at once (optimistic), is checked against the
 * save rules first, and is one commit that re-reads each file and applies `change` to it (null: deletes them). Batches go one after another,
 * and the page reads everything back once, after the last.
 */
export async function saveInBatches<F, E extends Stored<F>>(o: {
  all: E[];
  size: number;
  /** The save's name for a batch: "Delete 3 regions". */
  label: (part: E[]) => string;
  /** What each file becomes; null deletes it. */
  change: ((f: F) => F) | null;
  /** What a refusal says it was about: "change the colour of", "delete". */
  verb: string;
  /**
   * Deleting only: other files that go with each item in the same save (a region's own pins), as they are now. A save then
   * holds as many items as fit in `size` files, the item's own file and these together.
   */
  along?: (e: E) => { path: string; text: string }[];
  /** Deleting only: throws when the file, as of the commit the save builds on, mustn't be deleted (someone else changed it). */
  checkDelete?: (e: E, head: string) => Promise<void>;
  entries: { get: () => E[]; set: (next: E[]) => void };
  gh: () => GitHub;
  render: () => void;
}): Promise<void> {
  const { all, size, change, entries } = o;
  const along = (e: E) => (change ? [] : (o.along?.(e) ?? []));
  const parts: E[][] = [];
  for (const e of all) {
    const last = parts[parts.length - 1];
    const files = (p: E[]) => p.reduce((n, x) => n + 1 + along(x).length, 0);
    if (last && files(last) + 1 + along(e).length <= size) last.push(e);
    else parts.push([e]);
  }
  for (const [i, part] of parts.entries()) {
    const partIds = new Set(part.map((x) => x.id));
    const label = o.label(part);
    // A batch that was refused or failed (and undone) stops the rest: they'd be saved without it, in a state nobody chose.
    const failed = await optimistic<E[]>({
      label,
      more: i < parts.length - 1,
      check: () => {
        for (const e of part) {
          const why = refusal({ path: e.path, before: serialize(e.feature), after: change ? serialize(change(e.feature!)) : null });
          if (why) return `Can't ${o.verb} ${e.id}: ${why}`;
          for (const x of along(e)) {
            const w = refusal({ path: x.path, before: x.text, after: null });
            if (w) return `Can't ${o.verb} ${e.id}: its pins go with it, and ${w.replace(/^You /, "you ")}`;
          }
          if (1 + along(e).length > size) return `Can't ${o.verb} ${e.id}: it holds ${along(e).length} pins, more than one save can delete. Move some to another map first.`;
        }
        return null;
      },
      apply: () => {
        const before = entries.get();
        entries.set(change ? before.map((e) => (partIds.has(e.id) && e.feature ? { ...e, feature: change(e.feature) } : e)) : before.filter((x) => !partIds.has(x.id)));
        return before;
      },
      undo: (before) => entries.set(before),
      render: o.render,
      commit: () =>
        o.gh().commit(label, async (head) => {
          if (!change && o.checkDelete) await mapLimit(part, READS_AT_ONCE, (e) => o.checkDelete!(e, head));
          if (!change) return part.flatMap((e) => [e, ...along(e)].map((x) => ({ path: x.path, content: "", delete: true })));
          return mapLimit(part, READS_AT_ONCE, async (e) => ({ path: e.path, content: serialize(change(JSON.parse((await o.gh().readFile(e.path)).text) as F)) }));
        }),
    });
    if (failed) break;
  }
}
