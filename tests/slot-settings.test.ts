/**
 * Slot settings form (src/admin/slot-settings.ts): 3-digit #rgb pole colours expand cleanly to #rrggbb instead of
 * falling back to DEFAULT_VIEW.pole and silently overwriting the saved colour.
 */
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_VIEW } from "../src/shared/types.ts";
import type { SlotPatch } from "../src/admin/slot-settings.ts";

class FakeEl extends EventTarget {
  tag: string;
  id: string;
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  src = "";
  textContent = "";
  className = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  classes = new Set<string>();
  classList = {
    add: (...cs: string[]) => cs.forEach((c) => this.classes.add(c)),
    remove: (...cs: string[]) => cs.forEach((c) => this.classes.delete(c)),
    toggle: (c: string, on?: boolean) => (on === undefined ? (this.classes.has(c) ? this.classes.delete(c) : this.classes.add(c)) : on ? this.classes.add(c) : this.classes.delete(c)),
    contains: (c: string) => this.classes.has(c),
  };
  contentWindow = { postMessage() {} };
  children: FakeEl[] = [];
  constructor(tag: string, id = "") {
    super();
    this.tag = tag;
    this.id = id;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  removeAttribute(k: string) {
    delete this.attrs[k];
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) if (n instanceof FakeEl) this.children.push(n);
  }
  prepend(...nodes: unknown[]) {
    for (const n of nodes) if (n instanceof FakeEl) this.children.unshift(n);
  }
  after() {}
  replaceChildren(...nodes: unknown[]) {
    this.children = [];
    this.append(...nodes);
  }
  querySelector() {
    return null;
  }
}

const g = globalThis as Record<string, unknown>;
const saved = { location: g.location, document: g.document };
const els = new Map<string, FakeEl>();
const getEl = (id: string) => {
  let e = els.get(id);
  if (!e) els.set(id, (e = new FakeEl("div", id)));
  return e;
};
getEl("pv-view-globe").dataset.view = "globe";
getEl("pv-view-flat").dataset.view = "flat";

g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = {
  getElementById: getEl,
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  createTextNode: (t: string) => ({ textContent: t }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
};
afterAll(() => Object.assign(g, saved));

const { initSlotSettings } = await import("../src/admin/slot-settings.ts");

describe("slot settings pole colour handling (slot-settings.ts)", () => {
  it("expands a saved 3-digit #rgb pole colour to #rrggbb instead of falling back to DEFAULT_VIEW.pole", () => {
    const savedPatches: SlotPatch[] = [];
    const ui = initSlotSettings({
      maps: () => [{ id: "m1", name: "Map 1", uploadedBy: "admin", date: "2026-01-01T00:00:00Z", width: 2048, height: 1024, aspect: 2, hash: "000000000000", sizes: {}, lqip: "" }],
      save: (_slug, patch) => void savedPatches.push(patch),
    });

    ui.open("world", { map: "m1", pole: "#abc" });
    expect(getEl("pv-pole").value).toBe("#aabbcc");
    expect(ui.dirty()).toBe(false);

    // Triggering save keeps the expanded #aabbcc colour rather than DEFAULT_VIEW.pole.
    getEl("pv-save").dispatchEvent(new Event("click"));
    expect(savedPatches).toHaveLength(1);
    expect(savedPatches[0].pole).toBe("#aabbcc");

    // Invalid pole colour still falls back to DEFAULT_VIEW.pole.
    ui.open("world", { map: "m1", pole: "not-a-color" });
    expect(getEl("pv-pole").value).toBe(DEFAULT_VIEW.pole);
  });
});
