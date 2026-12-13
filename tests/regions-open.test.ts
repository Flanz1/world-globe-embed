import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorOptions } from "../src/admin/editor/editor.ts";

/** The editor is a chunk of its own: what opens when more happens while it is being fetched (regions-open.ts openIn). */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location };
const location = { hash: "", pathname: "/admin/", search: "", href: "http://localhost/admin/" };
g.window = new EventTarget();
g.location = location;
afterAll(() => Object.assign(g, saved));

const openEditor = vi.fn<(o: EditorOptions) => void>();
vi.mock("../src/admin/editor/editor.ts", () => ({ openEditor }));

const { editorOpening, openIn } = await import("../src/admin/regions-open.ts");
const { setDeps } = await import("../src/admin/regions-state.ts");
setDeps({ gh: () => ({}), maps: () => [], slots: () => ({ slots: {} }), act: async () => {}, afterCommit: async () => {} } as unknown as Parameters<typeof setDeps>[0]);

const open = (slot: string) => openIn({ slot, sha: null, isNew: true, neighbours: [] });
const slots = () => openEditor.mock.calls.map(([o]) => o.slot);

describe("opening the editor", () => {
  beforeEach(() => {
    openEditor.mockClear();
    location.hash = "";
  });

  it("opens one editor, the one asked for last", async () => {
    const first = open("a");
    const second = open("b");
    expect(editorOpening()).not.toBeNull();
    await Promise.all([first, second]);
    expect(slots()).toEqual(["b"]);
    expect(editorOpening()).toBeNull();
  });

  it("opens none after the person went to another tab", async () => {
    location.hash = "#health";
    const done = open("a");
    location.hash = "#users";
    await done;
    expect(slots()).toEqual([]);
  });

  it("opens none after Back left the editor's address", async () => {
    location.hash = "#regions/kingdom/edit";
    const done = open("a");
    location.hash = "#regions";
    await done;
    expect(slots()).toEqual([]);
  });

  it("still opens when the Maps tab picks a row meanwhile", async () => {
    const done = open("a");
    location.hash = "#regions/kingdom";
    await done;
    expect(slots()).toEqual(["a"]);
  });
});
