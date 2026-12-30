/**
 * UI edge cases for alignment components (align-upload.ts, align-card.ts, align-view.ts):
 * - toggling fallback radios after alignment fails (no confirmBox yet) does not throw
 * - closing the Review dialog while images are still loading does not leak an AlignView / ResizeObserver
 * - dragging in AlignView ignores non-primary buttons, guards zero-sized rects, and ends on lostpointercapture
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MapMeta, Placement } from "../src/shared/types.ts";

class FakeEl extends EventTarget {
  tagName: string;
  className = "";
  textContent = "";
  hidden = false;
  disabled = false;
  checked = false;
  value = "";
  type = "";
  name = "";
  title = "";
  tabIndex = 0;
  width = 0;
  height = 0;
  min = "";
  max = "";
  step = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  classes = new Set<string>();
  rect = { left: 0, top: 0, width: 1000, height: 500 };
  classList = {
    add: (...cs: string[]) => cs.forEach((c) => this.classes.add(c)),
    remove: (...cs: string[]) => cs.forEach((c) => this.classes.delete(c)),
    toggle: (c: string, on?: boolean) => (on === undefined ? (this.classes.has(c) ? this.classes.delete(c) : this.classes.add(c)) : on ? this.classes.add(c) : this.classes.delete(c)),
    contains: (c: string) => this.classes.has(c),
  };
  style: Record<string, string> = {};
  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  append(...nodes: unknown[]) {
    for (const n of nodes) {
      if (n instanceof FakeEl) {
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  replaceChildren(...nodes: unknown[]) {
    this.children = [];
    this.append(...nodes);
  }
  replaceWith(node: FakeEl) {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) {
      node.parent = this.parent;
      this.parent.children[i] = node;
    }
  }
  closest() {
    return null;
  }
  setPointerCapture() {}
  getBoundingClientRect() {
    return this.rect;
  }
  getContext() {
    return {
      setTransform() {},
      clearRect() {},
      fillRect() {},
      drawImage() {},
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      clip() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      fill() {},
      arc() {},
      setLineDash() {},
      globalAlpha: 1,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    };
  }
  findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
}

const g = globalThis as Record<string, unknown>;
const saved = {
  window: g.window,
  document: g.document,
  location: g.location,
  ResizeObserver: g.ResizeObserver,
  HTMLImageElement: g.HTMLImageElement,
  Image: g.Image,
  requestAnimationFrame: g.requestAnimationFrame,
  cancelAnimationFrame: g.cancelAnimationFrame,
  createImageBitmap: g.createImageBitmap,
};

let observers = 0;
let disconnected = 0;
const images: FakeImage[] = [];

class FakeImage {
  naturalWidth = 1000;
  naturalHeight = 500;
  decoding = "";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = "";
  constructor() {
    images.push(this);
  }
  get src() {
    return this._src;
  }
  set src(v: string) {
    this._src = v;
  }
}

g.window = Object.assign(new EventTarget(), {
  setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
  clearTimeout: (id: number) => clearTimeout(id),
  devicePixelRatio: 1,
});
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = {
  createElement: (tag: string) => new FakeEl(tag),
  createTextNode: (t: string) => ({ textContent: t }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
};
g.ResizeObserver = class {
  constructor() {
    observers++;
  }
  observe() {}
  disconnect() {
    disconnected++;
  }
};
g.HTMLImageElement = FakeImage;
g.Image = FakeImage;
g.requestAnimationFrame = () => 1;
g.cancelAnimationFrame = () => {};

let mapImageResolve: ((img: FakeImage) => void) | null = null;
const resolveMapImage = (img: FakeImage) => mapImageResolve?.(img);
vi.mock("../src/admin/align-client.ts", () => ({
  MATCH_WIDTH: 512,
  createAligner: () => ({ register: async () => { throw new Error("boom"); }, score: async () => 0.5, destroy() {} }),
  grayOf: () => ({ width: 4, height: 2, data: new Float32Array(8) }),
}));
vi.mock("../src/admin/images.ts", () => ({
  loadMapImage: () => new Promise<FakeImage>((ok) => (mapImageResolve = ok)),
}));

let lastDialog: FakeEl | null = null;
vi.mock("../src/admin/region-dialogs.ts", () => ({
  modal: () => {
    const dlg = new FakeEl("dialog");
    const body = new FakeEl("div");
    const foot = new FakeEl("div");
    dlg.append(body, foot);
    lastDialog = dlg;
    return {
      dlg,
      body,
      foot,
      close: () => void dlg.dispatchEvent(new Event("close")),
    };
  },
}));

vi.mock("../src/admin/pins.ts", () => ({ pinEntries: () => [] }));
vi.mock("../src/admin/routes.ts", () => ({ routeEntries: () => [] }));
vi.mock("../src/admin/regions-state.ts", () => ({ entries: [] }));
vi.mock("../src/admin/warp.ts", () => ({ canWarp: () => false, openWarp: () => {} }));

afterAll(() => Object.assign(g, saved));

const { createUploadAlign } = await import("../src/admin/align-upload.ts");
const { openReview } = await import("../src/admin/align-card.ts");
const { createAlignView } = await import("../src/admin/align-view.ts");

const MAP: MapMeta = {
  id: "terra",
  name: "Terra",
  uploadedBy: "ann",
  date: "2026-01-01T00:00:00.000Z",
  aspect: 2,
  width: 2000,
  height: 1000,
  hash: "abcdef012345",
  sizes: { "1024": "maps/terra/abcdef012345-1024.webp" },
  lqip: "data:image/webp;base64,AAAA",
  alignments: [
    {
      from: "000000000000",
      to: "abcdef012345",
      date: "2026-01-01T00:00:00.000Z",
      by: "ann",
      source: "auto",
      score: 0.9,
      placement: { u0: 0, su: 0.8, v0: 0, sv: 1 },
      moved: { regions: 1, pins: 0, routes: 0, slots: 0 },
      flagged: [],
      reference: "maps/terra/000000000000-ref.webp",
    },
  ],
};

describe("align-upload failed fallback radios", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    g.createImageBitmap = vi.fn(async () => {
      throw new Error("decode failed");
    });
  });

  it("toggling fallback radios after comparison fails does not throw and updates decision()", async () => {
    const aligner = createUploadAlign({
      maps: () => [MAP],
      content: () => ({ regions: 1, pins: 0, routes: 0, slots: 0, shapes: [] }),
    });
    const fakeFile = {
      name: "terra.png",
      size: 16,
      lastModified: 1,
      slice: () => ({ arrayBuffer: async () => new ArrayBuffer(16) }),
    } as unknown as File;
    aligner.update(fakeFile, "terra");
    await vi.advanceTimersByTimeAsync(300);
    expect(aligner.decision()).toEqual({ active: true, choice: "auto" });

    const el = aligner.el as unknown as FakeEl;
    const radios = el.findAll((n) => n.tagName === "INPUT" && n.type === "radio");
    expect(radios.map((r) => r.value)).toEqual(["auto", "keep"]);

    expect(() => radios[1].dispatchEvent(new Event("change"))).not.toThrow();
    expect(aligner.decision()).toEqual({ active: true, choice: "keep" });
    expect(() => radios[0].dispatchEvent(new Event("change"))).not.toThrow();
    expect(aligner.decision()).toEqual({ active: true, choice: "auto" });
    aligner.reset();
    vi.useRealTimers();
  });
});

describe("align-card Review dialog closed while images load", () => {
  it("does not construct an orphaned AlignView or ResizeObserver after close", async () => {
    observers = 0;
    disconnected = 0;
    images.length = 0;
    mapImageResolve = null;

    openReview(MAP, MAP.alignments![0], {
      maps: () => [MAP],
      slots: () => ({ slots: {} }),
      content: () => ({ regions: 1, pins: 0, routes: 0, slots: 0, shapes: [] }),
      gh: () => ({}) as never,
      afterCommit: async () => {},
    });

    expect(lastDialog).not.toBeNull();
    // Close dialog before images finish loading.
    lastDialog!.dispatchEvent(new Event("close"));
    images[0].onload?.();
    resolveMapImage(new FakeImage());
    await Promise.resolve();
    await Promise.resolve();

    expect(observers).toBe(0);
    expect(disconnected).toBe(0);
  });
});

describe("align-view pointer drag guards", () => {
  it("ignores non-primary buttons, guards zero-size canvas rect, and ends drag on lostpointercapture", () => {
    const drags: [number, number][] = [];
    const placement: Placement = { u0: 0, su: 1, v0: 0, sv: 1 };
    const view = createAlignView({
      oldName: "Old",
      newName: "New",
      neu: { width: 1000, height: 500 } as ImageBitmap,
      old: { width: 1000, height: 500 } as ImageBitmap,
      placement,
      shapes: [],
      moveShapes: true,
      label: "test",
      onDrag: (dx, dy) => drags.push([dx, dy]),
    });
    const canvas = (view.el as unknown as FakeEl).findAll((n) => n.tagName === "CANVAS")[0];
    const ptr = (type: string, props: Record<string, unknown>) => Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: 0, clientY: 0, ...props });

    // Right-click must not drag.
    canvas.dispatchEvent(ptr("pointerdown", { button: 2, clientX: 10, clientY: 10 }));
    canvas.dispatchEvent(ptr("pointermove", { clientX: 30, clientY: 20 }));
    expect(drags).toEqual([]);

    // Zero-size rect must not pass NaN.
    canvas.rect = { left: 0, top: 0, width: 0, height: 0 };
    canvas.dispatchEvent(ptr("pointerdown", { button: 0, clientX: 10, clientY: 10 }));
    canvas.dispatchEvent(ptr("pointermove", { clientX: 30, clientY: 20 }));
    expect(drags).toEqual([]);

    // Normal drag works, and lostpointercapture ends it.
    canvas.rect = { left: 0, top: 0, width: 1000, height: 500 };
    canvas.dispatchEvent(ptr("pointermove", { clientX: 25, clientY: 20 }));
    expect(drags).toEqual([[15, 10]]);
    canvas.dispatchEvent(ptr("lostpointercapture", {}));
    canvas.dispatchEvent(ptr("pointermove", { clientX: 50, clientY: 50 }));
    expect(drags).toEqual([[15, 10]]);
    view.destroy();
  });
});
