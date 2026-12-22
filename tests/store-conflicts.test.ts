import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PinFeature } from "../src/shared/pins.ts";
import type { GitHub } from "../src/admin/github.ts";
import { ANN, client, head, mock, OWNER, useAdminApi } from "./worker-harness.ts";

/**
 * Two people and one pin: a save, a delete or a bulk delete (src/admin/feature-store.ts) must notice what someone else
 * saved, also when their push lands while ours is under way (the commit is then built again on their state). A second
 * save of one's own must still go through. Runs the page's own client against the real admin API and a mock GitHub.
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { initOptimistic } = await import("../src/admin/optimistic.ts");
const { setMe } = await import("../src/admin/session.ts");
const pins = await import("../src/admin/pins.ts");

useAdminApi();

const PATH = "content/pins/port.json";
const at = (id: string) => `content/pins/${id}.json`;
const pin = (id: string, name: string, extra: Record<string, unknown> = {}): PinFeature => ({
  type: "Feature",
  id,
  properties: { slot: "aerthos", map: "globe-map", name, kind: "port", region: "ann-land", created: "2026-11-12T10:00:00Z", createdBy: ANN, updated: "2026-11-12T10:00:00Z", updatedBy: ANN, ...extra } as PinFeature["properties"],
  geometry: { type: "Point", coordinates: [5, 5] },
});
const text = (f: PinFeature) => `${JSON.stringify(f, null, 2)}\n`;
const nameAt = (path: string): string | undefined => {
  const t = mock.read("main", path);
  return t === null ? undefined : (JSON.parse(t) as PinFeature).properties.name;
};
const mine = (id: string): PinFeature => structuredClone(pins.pinEntries().find((e) => e.id === id)!.feature!);
const named = (id: string, name: string): PinFeature => {
  const f = mine(id);
  f.properties.name = name;
  return f;
};

let gh: GitHub;
let reloads = 0;
/** Runs `push` just before the page's next commit moves the branch: someone else's push, after ours was checked and built. */
function pushBeforeOurs(push: () => void): void {
  const inner = globalThis.fetch;
  let once = push as (() => void) | null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PATCH" && once) {
      const f = once;
      once = null;
      f();
    }
    return inner(input, init);
  }) as typeof fetch;
}

beforeAll(() => {
  setMe({ id: OWNER.id, login: OWNER.login, owner: true, permissions: ["regions"] });
  // Like main.ts: a save that was the last one waiting reloads.
  initOptimistic({ setCheck: () => {}, setStatus: () => {}, committed: async (_sha, last) => void (last && (reloads++, await pins.loadPins())), reload: () => pins.loadPins() });
});
beforeEach(async () => {
  mock.externalWrite("main", PATH, text(pin("port", "Port")));
  mock.externalWrite("main", at("cape"), text(pin("cape", "Cape")));
  gh = await client(OWNER);
  pins.initPins({ gh: () => gh });
  await pins.loadPins();
  reloads = 0;
});

describe("saving a pin someone else changed", () => {
  it("is refused when their save came first", async () => {
    mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
    expect(await pins.savePinFrom(named("port", "My Port"), false)).toMatch(/changed by someone else/);
    expect(nameAt(PATH)).toBe("Their Port");
  });

  it("is refused when their push lands between our check and our commit", async () => {
    pushBeforeOurs(() => mock.externalWrite("main", PATH, text(pin("port", "Their Port"))));
    expect(await pins.savePinFrom(named("port", "My Port"), false)).toMatch(/changed by someone else/);
    expect(nameAt(PATH)).toBe("Their Port");
  });

  it("goes through on their state when their push changed something else", async () => {
    pushBeforeOurs(() => mock.externalWrite("main", at("cape"), text(pin("cape", "Their Cape"))));
    expect(await pins.savePinFrom(named("port", "My Port"), false)).toBeNull();
    expect(nameAt(PATH)).toBe("My Port");
    expect(nameAt(at("cape"))).toBe("Their Cape");
  });

  it("doesn't replace a pin that took the new one's id meanwhile", async () => {
    pushBeforeOurs(() => mock.externalWrite("main", at("bay"), text(pin("bay", "Their Bay"))));
    expect(await pins.savePinFrom(pin("", "Bay"), true)).toMatch(/already exists/);
    expect(nameAt(at("bay"))).toBe("Their Bay");
  });
});

describe("one's own quick saves", () => {
  it("a second and third save queued behind the first one all land", async () => {
    const all = [pins.savePinFrom(named("port", "One"), false), pins.savePinFrom(named("port", "Two"), false), pins.savePinFrom(named("port", "Three"), false)];
    expect(await Promise.all(all)).toEqual([null, null, null]);
    expect(nameAt(PATH)).toBe("Three");
    expect(reloads).toBe(1);
  });

  it("a new pin can be saved again, and deleted, before it was read back", async () => {
    const placed = pins.savePinFrom(pin("", "Bay"), true);
    const renamed = pins.savePinFrom(named("bay", "Big Bay"), false);
    const gone = pins.deletePinById("bay");
    expect(await Promise.all([placed, renamed, gone])).toEqual([null, null, null]);
    expect(nameAt(at("bay"))).toBeUndefined();
  });

  it("a save made while the reload after the first one is still running lands too", async () => {
    let second: Promise<string | null> | undefined;
    const inner = globalThis.fetch;
    let patched = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (patched && !second && !init?.method) second = pins.savePinFrom(named("port", "Two"), false);
      const r = await inner(input, init);
      if (init?.method === "PATCH") patched = true;
      return r;
    }) as typeof fetch;
    expect(await pins.savePinFrom(named("port", "One"), false)).toBeNull();
    expect(second).toBeDefined();
    expect(await second).toBeNull();
    expect(nameAt(PATH)).toBe("Two");
  });

  it("but someone else's save between two of them is noticed", async () => {
    const inner = globalThis.fetch;
    let pushed = false;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = await inner(input, init);
      if (init?.method === "PATCH" && !pushed) {
        pushed = true;
        mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
      }
      return r;
    }) as typeof fetch;
    const both = [pins.savePinFrom(named("port", "One"), false), pins.savePinFrom(named("port", "Two"), false)];
    expect(await Promise.all(both)).toEqual([null, expect.stringMatching(/changed by someone else/)]);
    expect(nameAt(PATH)).toBe("Their Port");
  });
});

describe("a pin this page saved or deleted earlier, read back since", () => {
  it("isn't brought back when someone else placed it again and then deleted it", async () => {
    expect(await pins.deletePinById("port")).toBeNull();
    mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
    await pins.loadPins();
    const draft = named("port", "My Port");
    mock.externalWrite("main", PATH, null);
    expect(await pins.savePinFrom(draft, false)).toMatch(/changed by someone else/);
    expect(nameAt(PATH)).toBeUndefined();
  });

  it("isn't changed or deleted when someone else put back the version this page once saved", async () => {
    expect(await pins.savePinFrom(named("port", "My Port"), false)).toBeNull();
    const once = mock.read("main", PATH)!;
    mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
    await pins.loadPins();
    mock.externalWrite("main", PATH, once);
    expect(await pins.savePinFrom(named("port", "Mine Again"), false)).toMatch(/changed by someone else/);
    // (The refused save read the list again: back to the page as it was before someone put the old version back.)
    mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
    await pins.loadPins();
    mock.externalWrite("main", PATH, once);
    expect(await pins.deletePinById("port")).toMatch(/changed or deleted by someone else/);
    expect(nameAt(PATH)).toBe("My Port");
  });

  /** Holds back the first file list read from now on: `asked` once GitHub has answered it, `release` lets it through. */
  function holdList(): { asked: Promise<void>; release: () => void } {
    const inner = globalThis.fetch;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let reading = () => {};
    const asked = new Promise<void>((r) => (reading = r));
    let hold = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const r = await inner(input, init);
      if (hold && !init?.method && /\/git\/trees\//.test(String(input instanceof Request ? input.url : input))) {
        hold = false;
        reading();
        await held;
      }
      return r;
    }) as typeof fetch;
    return { asked, release };
  }
  const mineNow = (name: string) => [{ path: PATH, content: text(pin("port", name, { updatedBy: { id: OWNER.id, login: OWNER.login } })) }];

  it("can be saved again when the list was asked for before the last save and came after it", async () => {
    const list = holdList();
    // Something else moved the branch, so this list isn't the one already in memory.
    mock.externalWrite("main", at("cape"), text(pin("cape", "Their Cape")));
    const old = pins.loadPins();
    await list.asked;
    await gh.commit("Rename", async () => mineNow("One"));
    list.release();
    await old;
    expect(mine("port").properties.name).toBe("Port");
    expect(await pins.savePinFrom(named("port", "Two"), false)).toBeNull();
    expect(nameAt(PATH)).toBe("Two");
  });

  it("stays as it is, and can be saved again, when an older list comes after a newer one", async () => {
    await gh.commit("Rename", async () => mineNow("One"));
    const list = holdList();
    const older = pins.loadPins();
    await list.asked;
    await gh.commit("Rename again", async () => mineNow("Two"));
    await pins.loadPins();
    expect(mine("port").properties.name).toBe("Two");
    list.release();
    await older;
    expect(mine("port").properties.name).toBe("Two");
    expect(await pins.savePinFrom(named("port", "Three"), false)).toBeNull();
    expect(nameAt(PATH)).toBe("Three");
  });
});

describe("deleting a pin someone else changed", () => {
  it("one: is refused, also when their push lands during the delete, and works on the pin as it is now", async () => {
    pushBeforeOurs(() => mock.externalWrite("main", PATH, text(pin("port", "Their Port"))));
    expect(await pins.deletePinById("port")).toMatch(/changed or deleted by someone else/);
    expect(nameAt(PATH)).toBe("Their Port");
    // The refused delete read the list again, so the person sees their pin and may delete it now.
    expect(mine("port").properties.name).toBe("Their Port");
    expect(await pins.deletePinById("port")).toBeNull();
    expect(nameAt(PATH)).toBeUndefined();
  });

  it("several: none of the save is deleted when one was changed", async () => {
    const before = head();
    mock.externalWrite("main", at("cape"), text(pin("cape", "Their Cape")));
    const theirs = head();
    await pins.deletePins(["port", "cape"]);
    expect(head()).toBe(theirs);
    expect(theirs).not.toBe(before);
    await pins.deletePins(["port", "cape"]);
    expect([nameAt(PATH), nameAt(at("cape"))]).toEqual([undefined, undefined]);
  });

  it("several: right after one's own save of one of them", async () => {
    const saving = pins.savePinFrom(named("port", "One"), false);
    await pins.deletePins(["port", "cape"]);
    expect(await saving).toBeNull();
    expect([nameAt(PATH), nameAt(at("cape"))]).toEqual([undefined, undefined]);
  });
});

it("moving pins keeps what someone else changed in them meanwhile", async () => {
  mock.externalWrite("main", PATH, text(pin("port", "Their Port")));
  await pins.movePinsToRegion(["port"], "simon-land");
  const f = JSON.parse(mock.read("main", PATH)!) as PinFeature;
  expect([f.properties.name, f.properties.region]).toEqual(["Their Port", "simon-land"]);
});
