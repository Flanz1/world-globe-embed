import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "../src/admin/github.ts";

/** Fetching the editor's chunk in the background after the page has loaded (regions-open.ts warmEditor). */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, requestIdleCallback: g.requestIdleCallback };
g.window = new EventTarget();
g.location = { hash: "", pathname: "/admin/", search: "", href: "http://localhost/admin/" };
g.requestIdleCallback = (cb: () => void) => void setTimeout(cb);
afterAll(() => Object.assign(g, saved));

let fetched = 0;
let offline = false;
const alertBox = vi.fn();
vi.mock("../src/admin/region-dialogs.ts", () => ({ alertBox, confirmBox: vi.fn() }));

const me = (permissions: string[]) => ({ id: 1, login: "someone", owner: false, permissions }) as unknown as Me;

/** The page as `permissions` sees it, once it has loaded and gone idle. */
async function idlePage(permissions: string[]) {
  vi.resetModules();
  vi.doMock("../src/admin/editor/editor.ts", () => {
    fetched++;
    if (offline) throw new Error("offline");
    return { openEditor: vi.fn() };
  });
  const { setMe } = await import("../src/admin/session.ts");
  const mod = await import("../src/admin/regions-open.ts");
  setMe(me(permissions));
  mod.warmEditor();
  expect(fetched).toBe(0); // not before the page is idle
  await new Promise((r) => setTimeout(r, 50));
  return mod;
}

describe("warmEditor", () => {
  beforeEach(() => {
    fetched = 0;
    offline = false;
    alertBox.mockClear();
  });

  it.each(["regions", "editOthers"])("fetches the editor for people who can edit (%s)", async (permission) => {
    await idlePage([permission]);
    expect(fetched).toBe(1);
  });

  it("fetches nothing for people who can't", async () => {
    await idlePage(["maps"]);
    expect(fetched).toBe(0);
  });

  it("says nothing when it fails", async () => {
    offline = true;
    const mod = await idlePage(["regions"]);
    expect(fetched).toBe(1);
    expect(alertBox).not.toHaveBeenCalled();
    expect(mod.editorOpening()).toBeNull();
  });
});
