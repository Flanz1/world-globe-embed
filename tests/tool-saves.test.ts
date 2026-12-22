import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PinFeature } from "../src/shared/pins.ts";
import type { RouteFeature } from "../src/shared/routes.ts";

/**
 * The Route and Pin tools' saves (src/admin/routes.ts, src/admin/pins.ts on optimistic.ts) tell the tool whether the
 * commit landed: a failed commit (an id someone else took meanwhile) must not leave the tool thinking it was saved.
 */
const g = globalThis as Record<string, unknown>;
const saved = { window: g.window, location: g.location, document: g.document };
g.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
g.location = { href: "http://localhost/admin/", pathname: "/admin/", search: "", hash: "" };
g.document = { querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} };
afterAll(() => Object.assign(g, saved));

const { initOptimistic, optimistic } = await import("../src/admin/optimistic.ts");
const { setMe } = await import("../src/admin/session.ts");
const routes = await import("../src/admin/routes.ts");
const pins = await import("../src/admin/pins.ts");
import type { GitHub } from "../src/admin/github.ts";

const ME = { id: 5002, login: "ann" };
/** A repository where `taken` paths already exist (someone else saved them meanwhile). */
function fakeGh(taken: Set<string>): GitHub & { commits: string[] } {
  const commits: string[] = [];
  return {
    commits,
    fileSha: async (path: string) => (taken.has(path) ? "abc" : null),
    wrote: new Map(),
    commit: async (message: string, build: (head: string) => Promise<unknown>) => {
      await build("head"); // the save's checks run here, on the state the commit builds on
      commits.push(message);
      return `sha${commits.length}`;
    },
  } as unknown as GitHub & { commits: string[] };
}

const statuses: string[] = [];
beforeAll(() => {
  setMe({ id: ME.id, login: ME.login, owner: true, permissions: ["regions"] });
  initOptimistic({ setCheck: () => {}, setStatus: (t) => void statuses.push(t), committed: async () => {}, reload: async () => {} });
});

const route = (name: string): RouteFeature => ({
  type: "Feature",
  id: "",
  properties: { slot: "inara", map: "terra", name, kind: "road", region: "home" },
  geometry: { type: "LineString", coordinates: [[0, 0], [10, 0]] },
});
const pin = (name: string): PinFeature => ({
  type: "Feature",
  id: "",
  properties: { slot: "inara", map: "terra", name, kind: "port", region: "home" },
  geometry: { type: "Point", coordinates: [10, 20] },
});

describe("optimistic saves report how they went", () => {
  it("resolves null when saved, and with the reason when refused or the commit failed (and undoes it)", async () => {
    let state = 0;
    const change = (commit: () => Promise<string>, check?: () => string | null) => ({ label: "Bump", check, apply: () => state++, undo: (b: number) => void (state = b), render: () => {}, commit });
    expect(await optimistic(change(async () => "sha"))).toBeNull();
    expect(state).toBe(1);
    expect(await optimistic(change(async () => "sha", () => "Not allowed."))).toBe("Not allowed.");
    expect(state).toBe(1);
    expect(await optimistic(change(async () => Promise.reject(new Error("Conflict"))))).toBe("Conflict");
    expect(state).toBe(1);
  });
});

describe("the Route tool's save", () => {
  it("only calls `saved` (which marks the route saved under its id) once the commit landed", async () => {
    const gh = fakeGh(new Set());
    routes.initRoutes({ gh: () => gh });
    const got: RouteFeature[] = [];
    expect(await routes.saveRouteFrom(route("North Road"), true, (f) => void got.push(f))).toBeNull();
    expect(got.map((f) => f.id)).toEqual(["north-road"]);
    expect(gh.commits).toHaveLength(1);
  });

  it("returns why when the id was taken meanwhile, without calling `saved`", async () => {
    const gh = fakeGh(new Set(["content/routes/south-road.json"]));
    routes.initRoutes({ gh: () => gh });
    const got: RouteFeature[] = [];
    const why = await routes.saveRouteFrom(route("South Road"), true, (f) => void got.push(f));
    expect(why).toMatch(/already exists/);
    expect(got).toEqual([]);
    expect(gh.commits).toEqual([]);
    expect(routes.routeEntries().map((e) => e.id)).toEqual(["north-road"]); // the failed one was undone
  });

  it("a failed delete says why", async () => {
    const gh = fakeGh(new Set());
    gh.commit = async () => Promise.reject(new Error("Network down"));
    routes.initRoutes({ gh: () => gh });
    expect(await routes.deleteRouteById("north-road")).toBe("Network down");
  });
});

describe("the Pin tool's save", () => {
  it("returns null once saved, and why when the id was taken meanwhile", async () => {
    pins.initPins({ gh: () => fakeGh(new Set()) });
    expect(await pins.savePinFrom(pin("Port A"), true)).toBeNull();
    pins.initPins({ gh: () => fakeGh(new Set(["content/pins/port-b.json"])) });
    expect(await pins.savePinFrom(pin("Port B"), true)).toMatch(/already exists/);
  });
});
