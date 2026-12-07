/** Who may change region, pin and route files (src/shared/access.ts checkChange): the cases where a file is broken or taken over. */
import { describe, expect, it } from "vitest";
import { checkChange, type Actor, type Permission } from "../src/shared/access.ts";

const OWNER_ID = 45669787;
const actor = (id: number, login: string, perms: Permission[]): Actor => ({ id, login, owner: id === OWNER_ID, permissions: new Set(perms) });
const ANN = { id: 5002, login: "carto-ann" };
const ME = { id: 5010, login: "admin-al" };

const ann = actor(ANN.id, ANN.login, ["regions"]);
/** Create + edit others' + manage users, but not delete others'. */
const admin = actor(ME.id, ME.login, ["regions", "editOthers", "users"]);
/** Create + edit others' + delete others' + manage users. */
const full = actor(ME.id, ME.login, ["regions", "editOthers", "deleteOthers", "users"]);
const owner = actor(OWNER_ID, "Flanz1", ["regions"]);

const feature = (id: string, createdBy: { id: number; login: string } | undefined, updatedBy: { id: number; login: string }, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "Feature", id, properties: { ...(createdBy ? { createdBy } : {}), updatedBy, ...extra }, geometry: { type: "Point", coordinates: [0, 0] } });

describe("access: taking a region over (review hardening)", () => {
  const path = "content/regions/ann-land.json";
  const before = feature("ann-land", ANN, ANN);

  it("refuses an admin who may edit others' maps but not delete them a transfer to themselves", () => {
    expect(checkChange({ path, before, after: feature("ann-land", ME, ME) }, admin, OWNER_ID)).toMatch(/transfer "ann-land" to yourself without permission to delete/);
    // ...also when they change something else at the same time.
    expect(checkChange({ path, before, after: feature("ann-land", ME, ME, { color: "#abcdef" }) }, admin, OWNER_ID)).toMatch(/to yourself/);
    // A region with no creator recorded (the repository owner's) is someone else's too.
    expect(checkChange({ path: "content/regions/old-land.json", before: feature("old-land", undefined, ANN), after: feature("old-land", ME, ME) }, admin, OWNER_ID)).toMatch(/to yourself/);
  });

  it("still lets that admin edit the region, and hand it to someone else", () => {
    expect(checkChange({ path, before, after: feature("ann-land", ANN, ME, { color: "#abcdef" }) }, admin, OWNER_ID)).toBeNull();
    expect(checkChange({ path, before, after: feature("ann-land", { id: 5003, login: "drafter-bo" }, ME) }, admin, OWNER_ID)).toBeNull();
  });

  it("lets someone who may edit and delete others' maps, and the owner, take one over", () => {
    expect(checkChange({ path, before, after: feature("ann-land", ME, ME) }, full, OWNER_ID)).toBeNull();
    expect(checkChange({ path, before, after: feature("ann-land", { id: OWNER_ID, login: "Flanz1" }, { id: OWNER_ID, login: "Flanz1" }) }, owner, OWNER_ID)).toBeNull();
  });
});

describe("access: broken files fail closed (review hardening)", () => {
  for (const [kind, dir] of [
    ["region", "regions"],
    ["pin", "pins"],
    ["route", "routes"],
  ] as const) {
    const path = `content/${dir}/x-land.json`;
    const mine = feature("x-land", ANN, ANN);

    it(`a ${kind} whose old version isn't a JSON object can't be claimed as new by a contributor`, () => {
      for (const broken of ["{not json", "null", "false", "0", '""', "[]"]) {
        expect(checkChange({ path, before: broken, after: mine }, ann, OWNER_ID)).toMatch(/damaged/);
        // Someone who may edit and delete others' items can replace it (and record any creator).
        const r = checkChange({ path, before: broken, after: feature("x-land", ANN, ME) }, full, OWNER_ID);
        if (kind === "route") expect(r ?? "").not.toMatch(/damaged/);
        else expect(r).toBeNull();
      }
    });

    it(`a ${kind} saved as JSON null or false is refused, not taken as a deletion`, () => {
      for (const falsy of ["null", "false", "0", '""', "[]"]) {
        // Ann may delete her own; writing a falsy value must still not count as a delete.
        expect(checkChange({ path, before: mine, after: falsy }, ann, OWNER_ID)).toMatch(/valid JSON/);
        expect(checkChange({ path, before: mine, after: falsy }, owner, OWNER_ID)).toMatch(/valid JSON/);
      }
      // A real deletion (the file is gone) is still a deletion.
      expect(checkChange({ path, before: mine, after: null }, ann, OWNER_ID)).toBeNull();
    });
  }
});
