import { afterAll, describe, expect, it, vi } from "vitest";

/** A browser history in miniature: entries of hashes, pushState / replaceState / back, popstate after back. */
const entries: string[] = [""];
let at = 0;
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, history: g.history };
// Set before the modules load (dom.ts reads location when it loads).
{
  const win = Object.assign(new EventTarget(), {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
  });
  g.window = win;
  g.location = {
    get hash() {
      return entries[at];
    },
    pathname: "/admin/",
    search: "",
    href: "http://localhost/admin/",
  };
  const hashOf = (url: string) => (url.startsWith("#") ? url : "");
  g.history = {
    state: null,
    pushState: (_s: unknown, _t: string, url: string) => {
      entries.splice(at + 1);
      entries.push(hashOf(url));
      at++;
    },
    replaceState: (_s: unknown, _t: string, url: string) => {
      entries[at] = hashOf(url);
    },
    back: () => {
      at--;
      queueMicrotask(() => win.dispatchEvent(new Event("popstate")));
    },
  };
}
afterAll(() => Object.assign(g, saved));
const go = (hash: string): void => {
  (g.history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(null, "", hash);
  (g.window as EventTarget).dispatchEvent(new Event("hashchange"));
};
const browserBack = async (): Promise<void> => {
  (g.history as { back: () => void }).back();
  await Promise.resolve();
};

describe("the editor's address", async () => {
  const { enterEditor, initEditorRoute, NO_FILE } = await import("../src/admin/editor-route.ts");
  const opened: string[] = [];
  let ready = false;
  let loading: Promise<void> | null = null;
  it("waits for the maps, then opens the map a reload or link names", async () => {
    vi.useFakeTimers();
    go("#regions/kingdom/edit");
    initEditorRoute((id) => (opened.push(id), id !== "gone"), () => ready, () => loading);
    expect(opened).toEqual([]);
    ready = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(opened).toEqual(["kingdom"]);
    vi.useRealTimers();
  });

  it("opening adds a history entry; Back returns to the map picked in the list", async () => {
    go("#regions/kingdom");
    const n = entries.length;
    const back = vi.fn();
    const a = enterEditor("kingdom", back);
    expect(location.hash).toBe("#regions/kingdom/edit");
    expect(entries.length).toBe(n + 1);
    a.closed("#regions/kingdom");
    await Promise.resolve();
    expect(location.hash).toBe("#regions/kingdom");
    expect(back).not.toHaveBeenCalled();
  });

  it("opened on its own address (a reload): closing replaces it with the list's", () => {
    // The page loaded on this address and the editor opened for it (no hashchange for the router to answer).
    (g.history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(null, "", "#regions/kingdom/edit");
    const n = entries.length;
    const a = enterEditor("kingdom", () => {});
    expect(entries.length).toBe(n);
    a.closed("#regions/kingdom");
    expect(location.hash).toBe("#regions/kingdom");
    expect(entries.length).toBe(n);
  });

  it("the browser's Back asks the editor first, and goes where Back was going once it closes", async () => {
    go("#health");
    let a: ReturnType<typeof enterEditor> | null = null;
    const back = vi.fn(() => a!.closed("#regions/kingdom"));
    a = enterEditor("kingdom", back);
    expect(location.hash).toBe("#regions/kingdom/edit");
    await browserBack();
    expect(back).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(location.hash).toBe("#health");
  });

  it("Back with unsaved changes kept: the editor keeps its address", async () => {
    go("#regions/kingdom");
    const back = vi.fn();
    const a = enterEditor("kingdom", back);
    await browserBack();
    expect(back).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#regions/kingdom/edit");
    // …and the editor's own Back later goes to the map in the list, not where the cancelled Back was going.
    go("#health");
    await Promise.resolve();
    await browserBack();
    await Promise.resolve();
    a.closed("#regions/kingdom");
    await Promise.resolve();
    expect(location.hash).toBe("#regions/kingdom");
  });

  it("a second browser Back while the editor is still asking does not ask again", async () => {
    go("#regions/kingdom");
    let settle: () => void = () => {};
    const back = vi.fn(() => new Promise<void>((r) => (settle = r)));
    const a = enterEditor("kingdom", back);
    go("#health");
    go("#maps");
    expect(back).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe("#regions/kingdom/edit");
    settle();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // Answered (kept editing): the next Back asks again.
    go("#health");
    await Promise.resolve();
    expect(back).toHaveBeenCalledTimes(2);
    settle();
    await Promise.resolve();
    await Promise.resolve();
    a.closed("#regions/kingdom");
  });

  it("reopening on other maps keeps the address, and Back still returns where the first one came from", async () => {
    go("#regions");
    const n = entries.length;
    const first = enterEditor(NO_FILE.together, () => {});
    first.handOver();
    first.closed("#regions");
    const back = vi.fn();
    const second = enterEditor(NO_FILE.together, back);
    await Promise.resolve();
    expect(location.hash).toBe("#regions/_together/edit");
    expect(back).not.toHaveBeenCalled();
    second.closed("#regions");
    await Promise.resolve();
    expect(location.hash).toBe("#regions");
    expect(entries.length).toBe(n + 1);
  });

  it("a map with no file of its own goes back to the Maps address it came from", async () => {
    go("#regions/linked-one");
    const a = enterEditor(NO_FILE.together, () => {});
    expect(location.hash).toBe("#regions/_together/edit");
    a.closed("#regions");
    await Promise.resolve();
    expect(location.hash).toBe("#regions/linked-one");
  });

  it("a linked map opened from its own address (a link or reload): its Back goes to the map in the list, in place", () => {
    go("#health");
    (g.history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(null, "", "#regions/linked-one/edit");
    const n = entries.length;
    const a = enterEditor(NO_FILE.together, () => {});
    expect(location.hash).toBe("#regions/_together/edit");
    expect(entries.length).toBe(n);
    a.closed("#regions");
    expect(location.hash).toBe("#regions/linked-one");
    expect(entries.length).toBe(n);
    expect(entries.at(-2)).toBe("#health");
  });

  it("a linked map opened from its own address: the browser's Back leaves the editor instead of reopening it", async () => {
    go("#health");
    (g.history as { pushState: (s: unknown, t: string, u: string) => void }).pushState(null, "", "#regions/linked-one/edit");
    const before = opened.length;
    let a: ReturnType<typeof enterEditor> | null = null;
    const back = vi.fn(() => a!.closed("#regions"));
    a = enterEditor(NO_FILE.together, back);
    expect(location.hash).toBe("#regions/_together/edit");
    await browserBack();
    expect(back).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(location.hash).toBe("#health");
    expect(opened.length).toBe(before);
  });

  it("a new map gets its real address when it is first saved", () => {
    go("#regions");
    const a = enterEditor(NO_FILE.new, () => {});
    expect(location.hash).toBe("#regions/_new/edit");
    a.rename("aerthos");
    expect(location.hash).toBe("#regions/aerthos/edit");
    a.closed("#regions/aerthos");
  });

  it("a map the person may not edit (no editor opened) leaves /edit for the map in the list", async () => {
    vi.useFakeTimers();
    go("#regions");
    go("#regions/locked/edit");
    await vi.advanceTimersByTimeAsync(300);
    expect(opened.at(-1)).toBe("locked");
    expect(location.hash).toBe("#regions/locked");
    vi.useRealTimers();
  });

  it("keeps /edit while the editor's code loads, and leaves it only if none opened", async () => {
    let loaded: () => void = () => {};
    loading = new Promise<void>((r) => (loaded = r));
    go("#regions");
    go("#regions/slow/edit");
    expect(opened.at(-1)).toBe("slow");
    expect(location.hash).toBe("#regions/slow/edit");
    loaded();
    await new Promise((r) => setTimeout(r));
    expect(location.hash).toBe("#regions/slow");
    loading = null;
  });

  it("a placeholder or a map that is gone lands on the list", async () => {
    go("#regions/_together/edit");
    await Promise.resolve();
    expect(location.hash).toBe("#regions");
    go("#regions/gone/edit");
    expect(opened.at(-1)).toBe("gone");
    expect(location.hash).toBe("#regions");
  });
});

describe("the hint bar's words", async () => {
  const { TOOL_HINTS, hintText } = await import("../src/admin/editor/hint.ts");
  it("names the tool first and reads keys as plain words", () => {
    expect(hintText({ tool: "Polygon", steps: TOOL_HINTS.polygon })).toBe("Polygon · click to add points · click the first point or Enter closes · Esc cancels");
  });
  it("has resting words for every tool and draw target", () => {
    for (const t of ["select", "polygon", "freehand", "fill", "cut", "split", "extend", "border", "pin", "route", "comment"]) expect(TOOL_HINTS[t]?.length).toBeGreaterThan(0);
  });
});
