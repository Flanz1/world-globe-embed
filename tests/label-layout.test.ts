import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A tiny DOM that logs layout reads and style writes in order. A read after a write in the same frame is a forced
 * synchronous layout: the per-label thrash makeLabels avoids.
 */
type Log = ("read" | "write")[];
function fakeDom(log: Log) {
  const style = () =>
    new Proxy({} as Record<string, string>, {
      set(t, k, v) {
        log.push("write");
        t[k as string] = v;
        return true;
      },
    });
  const rect = (x: number, y: number, w: number, h: number) => () => {
    log.push("read");
    return { left: x, top: y, right: x + w, bottom: y + h, width: w, height: h };
  };
  const element = () => {
    let hidden = false;
    return {
      className: "",
      textContent: "",
      style: style(),
      setAttribute() {},
      get hidden() {
        return hidden;
      },
      set hidden(v: boolean) {
        if (v !== hidden) log.push("write");
        hidden = v;
      },
      get offsetWidth() {
        log.push("read");
        return 80;
      },
      get offsetHeight() {
        log.push("read");
        return 16;
      },
      getBoundingClientRect: rect(0, 0, 80, 16),
    };
  };
  const ui = { hidden: false, getBoundingClientRect: rect(860, 10, 32, 100) };
  const stage = {
    append() {},
    get clientWidth() {
      log.push("read");
      return 900;
    },
    get clientHeight() {
      log.push("read");
      return 500;
    },
    getBoundingClientRect: rect(0, 0, 900, 500),
    querySelectorAll: () => [],
    querySelector: (s: string) => (s === "#ui" ? ui : null),
  };
  return {
    stage: stage as unknown as HTMLElement,
    document: { createElement: element, getElementById: (id: string) => (id === "ui" ? ui : null), querySelector: () => null },
  };
}

const log: Log = [];
let dom: ReturnType<typeof fakeDom>;
beforeEach(() => {
  log.length = 0;
  dom = fakeDom(log);
  vi.stubGlobal("document", dom.document);
  vi.stubGlobal("window", { innerWidth: 900 });
});
afterEach(() => vi.unstubAllGlobals());

/** No layout read may come after a style write within one frame. */
const noThrash = (l: Log) => l.lastIndexOf("read") < Math.max(0, l.indexOf("write")) || !l.includes("write");

describe("makeLabels: one layout read per frame, then the writes", () => {
  it("places several labels without a read after any write (once sizes are measured)", async () => {
    const { makeLabels } = await import("../src/viewer/region-ui.ts");
    const labels = makeLabels(dom.stage);
    labels.set(["North", "South", "East"]);
    const frame = (dx: number) => {
      labels.place(0, 100 + dx, 100, true);
      labels.place(1, 300 + dx, 200, true);
      labels.place(2, 500 + dx, 300, true);
      labels.settle(dom.stage);
    };
    frame(0); // the first frame measures each label's size once
    log.length = 0;
    frame(10);
    expect(log).toContain("write");
    expect(noThrash(log)).toBe(true);
    // The stage's size and the buttons' place are read once for the frame, not once per label.
    expect(log.filter((e) => e === "read").length).toBeLessThanOrEqual(6);
  });

  it("writes nothing when nothing moved", async () => {
    const { makeLabels } = await import("../src/viewer/region-ui.ts");
    const labels = makeLabels(dom.stage);
    labels.set(["North"]);
    labels.place(0, 100, 100, true);
    labels.settle(dom.stage);
    log.length = 0;
    labels.place(0, 100, 100, true);
    labels.settle(dom.stage);
    expect(log).not.toContain("write");
  });

  it("returns early, reading no layout, when no label is shown", async () => {
    const { makeLabels } = await import("../src/viewer/region-ui.ts");
    const labels = makeLabels(dom.stage);
    labels.set(["North", "South"]);
    labels.place(0, 100, 100, true);
    labels.settle(dom.stage);
    log.length = 0;
    labels.place(0, 0, 0, false);
    labels.place(1, 0, 0, false);
    labels.settle(dom.stage);
    expect(log).not.toContain("read");
    // …but the label that was showing is hidden.
    expect(log).toEqual(["write"]);
  });
});
