/**
 * Warp dialog autoMatch() guards (src/admin/warp.ts):
 * - switching fromMap while confirmBox or aligner.register is pending does not overwrite points/draft;
 * - busy becoming true before register completes does not mutate state;
 * - closing the dialog destroys any active aligner immediately.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Registration } from "../src/shared/align.ts";

class FakeEl extends EventTarget {
  tag: string;
  type = "";
  name = "";
  value = "";
  checked = false;
  disabled = false;
  hidden = false;
  open = true;
  textContent = "";
  title = "";
  className = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeEl[] = [];
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  constructor(tag: string) {
    super();
    this.tag = tag;
  }
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  getAttribute(k: string) {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string) {
    delete this.attrs[k];
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof FakeEl) {
        this.children.push(n);
        if (this.tag === "select" && n.tag === "option" && (this.value === "" || (n as unknown as { selected?: boolean }).selected)) this.value = n.value;
      }
    }
  }
  replaceChildren(...nodes: unknown[]) {
    this.children = [];
    this.append(...nodes);
  }
  replaceWith(...nodes: unknown[]) {
    this.children = [];
    this.append(...nodes);
  }
  querySelector(sel: string): FakeEl | null {
    return this.findAll((e) => (sel === ".pv-head button" ? e.tag === "button" : false))[0] ?? new FakeEl("button");
  }
  findAll(pred: (e: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
}

const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document, localStorage: g.localStorage };
const storage = new Map<string, string>();
g.localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
};
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }) });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = {
  createElement: (tag: string) => new FakeEl(tag),
  createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  createTextNode: (t: string) => ({ textContent: t }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
};
afterAll(() => Object.assign(g, saved));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let confirmDeferred: Deferred<boolean> | null = null;
let registerDeferred: Deferred<Registration> | null = null;
let alignerCreated = 0;
let alignerDestroyed = 0;
let lastDlg: FakeEl | null = null;
let lockFn: ((on: boolean) => void) | null = null;

vi.mock("../src/admin/region-dialogs.ts", () => ({
  modal: () => {
    const dlg = new FakeEl("dialog");
    const body = new FakeEl("div");
    const foot = new FakeEl("div");
    dlg.append(body, foot);
    lastDlg = dlg;
    return { dlg, body, foot, close: () => { dlg.open = false; dlg.dispatchEvent(new Event("close")); } };
  },
  confirmBox: () => {
    confirmDeferred = deferred<boolean>();
    return confirmDeferred.promise;
  },
}));

vi.mock("../src/admin/align-client.ts", () => ({
  MATCH_WIDTH: 64,
  grayOf: () => ({ data: new Uint8Array(64), width: 8, height: 8 }),
  createAligner: () => {
    alignerCreated++;
    registerDeferred = deferred<Registration>();
    return {
      register: () => registerDeferred!.promise,
      score: async () => 1,
      destroy: () => void alignerDestroyed++,
    };
  },
}));

vi.mock("../src/admin/warp-preview.ts", () => ({
  colourOf: () => "#c0392b",
  styled: <T>(el: T) => el,
  createWarpPreview: () => ({
    oldCol: new FakeEl("div"),
    newCol: new FakeEl("div"),
    loadOld: async () => {},
    loadNew: () => {},
    images: () => ({ old: {} as HTMLImageElement, neu: {} as HTMLImageElement }),
    rewarp: () => {},
    renderMarks: () => {},
    draw: () => {},
    resetWarped: () => {},
    destroy: () => {},
  }),
}));

vi.mock("../src/admin/warp-apply.ts", () => ({
  heldText: () => "0 pins",
  createWarpApply: (opts: { lock: (on: boolean) => void }) => {
    lockFn = opts.lock;
    return { run: async () => {} };
  },
}));

vi.mock("../src/admin/regions.ts", () => ({
  regionEntries: () => [
    { id: "r1", slot: "s", map: "m1", name: "R1", color: "#c0392b", path: "content/regions/r1.json", feature: { type: "Feature", id: "r1", properties: { slot: "s", map: "m1", name: "R1", color: "#c0392b" }, geometry: { type: "Polygon", coordinates: [] } } },
    { id: "r2", slot: "s", map: "m2", name: "R2", color: "#2980b9", path: "content/regions/r2.json", feature: { type: "Feature", id: "r2", properties: { slot: "s", map: "m2", name: "R2", color: "#2980b9" }, geometry: { type: "Polygon", coordinates: [] } } },
  ],
}));
vi.mock("../src/admin/pins.ts", () => ({ pinEntries: () => [] }));
vi.mock("../src/admin/routes.ts", () => ({ routeEntries: () => [] }));

const { openWarp } = await import("../src/admin/warp.ts");

const SAMPLE_REG: Registration = {
  placement: { u0: 0, su: 1, v0: 0, sv: 1 },
  score: 0.9,
  sure: true,
  margin: 0.5,
};

function openTestWarp(initialDraftForM1 = false) {
  storage.clear();
  if (initialDraftForM1) {
    storage.set(
      "wge-warp:s:m1:m3",
      JSON.stringify({ spots: [{ from: [0, 0], to: [1, 1] }], straight: false, smooth: 0.5 }),
    );
  }
  openWarp(
    {
      gh: () => ({}) as never,
      maps: () => [
        { id: "m1", name: "Map 1", uploadedBy: "admin", date: "2026-01-01T00:00:00Z", width: 1000, height: 500, aspect: 2, hash: "111111111111", sizes: {}, lqip: "" },
        { id: "m2", name: "Map 2", uploadedBy: "admin", date: "2026-01-01T00:00:00Z", width: 1000, height: 500, aspect: 2, hash: "222222222222", sizes: {}, lqip: "" },
        { id: "m3", name: "Map 3", uploadedBy: "admin", date: "2026-01-01T00:00:00Z", width: 1000, height: 500, aspect: 2, hash: "333333333333", sizes: {}, lqip: "" },
      ],
      afterCommit: async () => {},
    },
    "s",
    { map: "m3" },
  );
  const dlg = lastDlg!;
  const autoBtn = dlg.findAll((e) => e.tag === "button" && e.dataset.action === "auto-match")[0];
  const fromSel = dlg.findAll((e) => e.tag === "select" && e.name === "from-map")[0];
  const list = dlg.findAll((e) => e.tag === "ol" && e.className === "wp-points")[0];
  return { dlg, autoBtn, fromSel, list };
}

beforeEach(() => {
  confirmDeferred = null;
  registerDeferred = null;
  alignerCreated = 0;
  alignerDestroyed = 0;
  lastDlg = null;
  lockFn = null;
});

describe("warp dialog autoMatch() guards (warp.ts)", () => {
  it("ignores confirmBox acceptance if fromMap changed while waiting", async () => {
    const { autoBtn, fromSel, list } = openTestWarp(true);
    expect(fromSel.value).toBe("m1");
    expect(list.children).toHaveLength(1);

    autoBtn.click();
    expect(confirmDeferred).not.toBeNull();

    // Switch fromMap to m2 before confirmBox resolves.
    fromSel.value = "m2";
    fromSel.dispatchEvent(new Event("change"));
    expect(list.children).toHaveLength(0);

    confirmDeferred!.resolve(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(alignerCreated).toBe(0);
    expect(list.children).toHaveLength(0);
    expect(storage.get("wge-warp:s:m2:m3")).toBeUndefined();
  });

  it("ignores a late register() completion after fromMap changed and destroys the old aligner", async () => {
    const { autoBtn, fromSel, list } = openTestWarp(false);
    autoBtn.click();
    expect(alignerCreated).toBe(1);
    const pending = registerDeferred!;

    fromSel.value = "m2";
    fromSel.dispatchEvent(new Event("change"));
    expect(alignerDestroyed).toBe(1);

    // Even if the stale register promise resolves late, it must not overwrite m2's points/draft.
    pending.resolve(SAMPLE_REG);
    await Promise.resolve();
    await Promise.resolve();

    expect(list.children).toHaveLength(0);
    expect(storage.get("wge-warp:s:m2:m3")).toBeUndefined();
  });

  it("ignores register() completion if busy became true mid-flight", async () => {
    const { autoBtn, list } = openTestWarp(false);
    autoBtn.click();
    expect(alignerCreated).toBe(1);

    lockFn!(true);
    registerDeferred!.resolve(SAMPLE_REG);
    await Promise.resolve();
    await Promise.resolve();

    expect(list.children).toHaveLength(0);
    expect(storage.get("wge-warp:s:m1:m3")).toBeUndefined();
  });

  it("destroys any active aligner when the dialog closes", () => {
    const { dlg, autoBtn } = openTestWarp(false);
    autoBtn.click();
    expect(alignerCreated).toBe(1);
    expect(alignerDestroyed).toBe(0);

    dlg.open = false;
    dlg.dispatchEvent(new Event("close"));
    expect(alignerDestroyed).toBe(1);
  });
});
