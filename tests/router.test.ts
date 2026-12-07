import { describe, expect, it } from "vitest";
import { navigate, onRoute, parseHash, routeHash } from "../src/admin/router.ts";

describe("admin addresses", () => {
  it("reads the tab and the parts after it", () => {
    expect(parseHash("#regions")).toEqual({ tab: "regions", parts: [] });
    expect(parseHash("#regions/some-id")).toEqual({ tab: "regions", parts: ["some-id"] });
    expect(parseHash("#regions/some-id/edit")).toEqual({ tab: "regions", parts: ["some-id", "edit"] });
    expect(parseHash("#maps/slot/inara")).toEqual({ tab: "maps", parts: ["slot", "inara"] });
    expect(parseHash("regions/x/")).toEqual({ tab: "regions", parts: ["x"] });
  });
  it("keeps old and unknown tabs as written (the page decides what they show)", () => {
    expect(parseHash("#pins")).toEqual({ tab: "pins", parts: [] });
    expect(parseHash("#nowhere/1")).toEqual({ tab: "nowhere", parts: ["1"] });
  });
  it("names no place for an empty hash or a sign-in fragment", () => {
    for (const h of ["", "#", "#session=abc&nonce=1", "#signin-error=Nope"]) expect(parseHash(h)).toEqual({ tab: "", parts: [] });
  });
  it("encodes and decodes each part", () => {
    expect(routeHash("regions", "a b/c", "edit")).toBe("#regions/a%20b%2Fc/edit");
    expect(parseHash(routeHash("regions", "a b/c", "edit"))).toEqual({ tab: "regions", parts: ["a b/c", "edit"] });
    expect(parseHash("#regions/%E0%A4%A")).toEqual({ tab: "regions", parts: ["%E0%A4%A"] });
  });
});

describe("announcing a route", () => {
  it("gives every listener the same route and previous, even when one navigates again", () => {
    // A minimal address bar: enough of location, history and window for the router.
    const g = globalThis as Record<string, unknown>;
    const loc = { hash: "", pathname: "/admin/", search: "" };
    const set = (url: string) => (loc.hash = url.includes("#") ? url.slice(url.indexOf("#")) : "");
    g.location = loc;
    g.history = { state: null, pushState: (_s: unknown, _t: string, url: string) => set(url), replaceState: (_s: unknown, _t: string, url: string) => set(url) };
    g.window = { addEventListener: () => {} };

    const second: unknown[][] = [];
    let once = true;
    onRoute(() => {
      if (once) {
        once = false;
        navigate("#maps"); // like the editor's Back: navigates from inside a listener
      }
    });
    onRoute((r, p) => second.push([r, p]));

    navigate("#regions");
    // The later listener hears the newer route once, with the route it replaced, and never the outdated one after it.
    expect(second).toEqual([[{ tab: "maps", parts: [] }, { tab: "regions", parts: [] }]]);
  });
});
