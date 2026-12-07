import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RulerHost } from "../src/viewer/ruler.ts";

/** The ruler button and a host, with just what lazyRuler touches. */
function setup() {
  const listeners = new Map<string, () => void>();
  const btn = {
    hidden: true,
    attrs: {} as Record<string, string>,
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    },
    addEventListener: (t: string, f: () => void) => void listeners.set(t, f),
    removeEventListener: (t: string) => void listeners.delete(t),
  };
  vi.stubGlobal("document", { getElementById: (id: string) => (id === "btn-ruler" ? btn : null) });
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  const host = { canvas: { dataset: {} }, stage: { dataset: {} }, pick: () => null, project: () => ({ x: 0, y: 0, ok: true }) } as unknown as RulerHost;
  return { btn, host, click: () => listeners.get("click")?.(), listening: () => listeners.has("click") };
}

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("lazyRuler", () => {
  it("shows the button for a slot with a radius without loading the ruler, and loads it on warm()", async () => {
    const { lazyRuler } = await import("../src/viewer/ruler-lazy.ts");
    const t = setup();
    const setupRuler = vi.fn(() => ({ redraw: vi.fn(), pick: t.host.pick, project: t.host.project }));
    const load = vi.fn(async () => ({ setupRuler }) as unknown as typeof import("../src/viewer/ruler.ts"));
    const r = lazyRuler({ radius: 6371, controls: true }, t.host, load);
    expect(t.btn.hidden).toBe(false);
    expect(load).not.toHaveBeenCalled();
    r.warm();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(setupRuler).toHaveBeenCalledWith({ radius: 6371, controls: true, travel: [] }, t.host, false);
    // The real ruler owns the button from now on.
    expect(t.listening()).toBe(false);
  });

  it("never loads it for a slot without a radius (the button stays hidden)", async () => {
    const { lazyRuler } = await import("../src/viewer/ruler-lazy.ts");
    const t = setup();
    const load = vi.fn();
    lazyRuler({ radius: 0, controls: true }, t.host, load).warm();
    await flush();
    expect(t.btn.hidden).toBe(true);
    expect(load).not.toHaveBeenCalled();
  });

  it("a press before it has loaded switches the tool on at once, and opens it when it lands", async () => {
    const { lazyRuler } = await import("../src/viewer/ruler-lazy.ts");
    const t = setup();
    let land: (m: unknown) => void = () => {};
    const setupRuler = vi.fn(() => ({ redraw: vi.fn(), pick: t.host.pick, project: t.host.project }));
    lazyRuler({ radius: 6371, controls: true }, t.host, () => new Promise((r) => (land = r as typeof land)));
    t.click();
    expect(t.btn.attrs["aria-pressed"]).toBe("true");
    // The map stops opening region cards (they check data-ruler) while it loads.
    expect((t.host.canvas as HTMLCanvasElement).dataset.ruler).toBe("on");
    land({ setupRuler });
    await flush();
    expect(setupRuler).toHaveBeenCalledWith(expect.anything(), t.host, true);
  });
});
