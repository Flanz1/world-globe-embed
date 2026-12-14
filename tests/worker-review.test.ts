/**
 * The admin API's commit review (worker/src/review.ts), run when the branch moves: who may create, change and delete
 * regions, pins, routes, maps, slots, categories and the access list, the schemas and per-file content rules, and the
 * size limits of one commit, and how a refusal lists schema errors. Setup: tests/worker-harness.ts.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { beforeEach, describe, expect, it } from "vitest";
import { GitHubError, mapLimit, retrying } from "../src/admin/github.ts";
import type { AccessFile } from "../src/shared/access.ts";
import { MAX_MOVED_PER_COMMIT, type CategoriesFile } from "../src/shared/categories.ts";
import { fileProblems } from "../src/shared/content-rules.ts";
import { describeSchemaErrors } from "../src/shared/schema-errors.ts";
import { handle, resetCaches } from "../worker/src/handler.ts";
import { MAX_SCHEMA_ERRORS, MAX_SCHEMA_LINE } from "../worker/src/http.ts";
import { mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { VALIDATORS_FILE, VALIDATOR_TYPES_FILE, generateValidatorTypes, generateValidators } from "../scripts/build-worker-validators.ts";
import { SCHEMAS, validatorName, type SchemaName } from "../scripts/lib/schemas.ts";
import { ACCESS, ADMIN, ANN, API, BO, CURATOR, MANAGER, NAMER, OWNER, REPO, SIMON, bearer, call, client, del, env, head, kv, mock, put, region, session, tryCommit, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API permissions", () => {
  it("contributors create regions as themselves and edit or delete only their own", async () => {
    const gh = await client(ANN);
    expect(await tryCommit(gh, [put("content/regions/new-ann.json", region("new-ann", ANN))])).toBeNull();
    expect(mock.log.at(-1)).toMatchObject({ branch: "main" });
    expect(mock.commits.get(head()!)!.author).toBe("carto-ann");
    expect(await tryCommit(gh, [put("content/regions/ann-land.json", region("ann-land", ANN, ANN, { color: "#112233" }))])).toBeNull();
    expect(await tryCommit(gh, [del("content/regions/new-ann.json")])).toBeNull();

    expect(await tryCommit(gh, [put("content/regions/simon-land.json", region("simon-land", SIMON, ANN))])).toMatch(/can't edit "simon-land": someone else created it/);
    expect(await tryCommit(gh, [del("content/regions/simon-land.json")])).toMatch(/can't delete "simon-land"/);
    // Regions from before owners existed belong to the repository owner.
    expect(await tryCommit(gh, [put("content/regions/old-land.json", region("old-land", undefined, ANN))])).toMatch(/someone else created it/);
    expect(mock.read("main", "content/regions/simon-land.json")).toBe(region("simon-land", SIMON));
  });

  it("changing a region's id (remove one file, add another) needs its own permission", async () => {
    const ann = await client(ANN);
    expect(await tryCommit(ann, [put("content/regions/ann-new.json", region("ann-new", ANN)), del("content/regions/ann-land.json")])).toMatch(/permission to change a map's id/);
    expect(await tryCommit(ann, [put("content/regions/ann-extra.json", region("ann-extra", ANN))])).toBeNull();
    const nia = await client(NAMER);
    expect(await tryCommit(nia, [put("content/regions/nia-a.json", region("nia-a", NAMER, NAMER))])).toBeNull();
    expect(await tryCommit(nia, [put("content/regions/nia-b.json", region("nia-b", NAMER, NAMER)), del("content/regions/nia-a.json")])).toBeNull();
    expect(await tryCommit(await client(OWNER), [put("content/regions/ann-new.json", region("ann-new", ANN, OWNER)), del("content/regions/ann-land.json")])).toBeNull();
  });

  it("restores a deleted region: its creator or someone who may edit and delete others' regions can put it back", async () => {
    const ann = await client(ANN);
    const path = "content/regions/ann-land.json";
    const before = mock.read("main", path)!;
    expect(await tryCommit(ann, [del(path)])).toBeNull();
    // The save log names the delete and the commit before it, which still has the file.
    const log = await ann.history({ path, files: true, limit: 1 });
    expect(log.entries[0].files).toEqual([{ path, status: "removed" }]);
    expect(log.entries[0].parent).toMatch(/^[0-9a-f]{40}$/);
    expect(await ann.readFileAt(path, log.entries[0].parent!)).toBe(before);
    expect(await ann.history({ path, since: "2999-01-01T00:00:00Z" })).toMatchObject({ entries: [] });
    expect(await tryCommit(await client(BO), [put(path, region("ann-land", ANN, BO))])).toMatch(/createdBy set to you/);
    expect(await tryCommit(await client(CURATOR), [put(path, region("ann-land", ANN, CURATOR))])).toBeNull();
    expect(JSON.parse(mock.read("main", path)!).properties).toMatchObject({ createdBy: ANN, updatedBy: CURATOR });
    // Restoring as the creator is the ordinary rule: your own region, saved by you.
    expect(await tryCommit(ann, [del(path)])).toBeNull();
    expect(await tryCommit(ann, [put(path, region("ann-land", ANN, ANN))])).toBeNull();
  });

  it("refuses made-up creators and savers", async () => {
    const gh = await client(ANN);
    expect(await tryCommit(gh, [put("content/regions/fake.json", region("fake", OWNER, ANN))])).toMatch(/createdBy set to you/);
    expect(await tryCommit(gh, [put("content/regions/fake.json", region("fake", ANN, OWNER))])).toMatch(/updatedBy set to you/);
    expect(await tryCommit(gh, [put("content/regions/fake.json", region("fake", undefined, ANN))])).toMatch(/createdBy set to you/);
    // Taking over your own region for someone else, or claiming someone else's.
    expect(await tryCommit(gh, [put("content/regions/ann-land.json", region("ann-land", SIMON, ANN))])).toMatch(/someone else|who created/);
    expect(await tryCommit(gh, [put("content/regions/simon-land.json", region("simon-land", ANN, ANN))])).toMatch(/someone else created it/);
  });

  it("editors change anyone's regions but can't delete them or change who made them", async () => {
    const gh = await client(BO);
    expect(await tryCommit(gh, [put("content/regions/simon-land.json", region("simon-land", SIMON, BO, { color: "#abcdef" }))])).toBeNull();
    expect(await tryCommit(gh, [put("content/regions/old-land.json", region("old-land", undefined, BO))])).toBeNull();
    expect(await tryCommit(gh, [del("content/regions/simon-land.json")])).toMatch(/can't delete/);
    expect(await tryCommit(gh, [put("content/regions/simon-land.json", region("simon-land", BO, BO))])).toMatch(/Only the repository owner or an admin can change who created/);
  });

  it("lets only the owner or an admin transfer who created a region", async () => {
    // Contributors and editors can't, even for their own region.
    expect(await tryCommit(await client(ANN), [put("content/regions/ann-land.json", region("ann-land", BO, ANN))])).toMatch(/owner or an admin/);
    // An admin (Manage users) can hand over a region they couldn't edit otherwise, if nothing else changes.
    const mgr = await client(MANAGER);
    expect(await tryCommit(mgr, [put("content/regions/simon-land.json", region("simon-land", ANN, MANAGER, { updated: "2026-11-13T10:00:00Z" }))])).toBeNull();
    expect(JSON.parse(mock.read("main", "content/regions/simon-land.json")!).properties.createdBy).toEqual(ANN);
    // ...but not slip another edit in with it.
    expect(await tryCommit(mgr, [put("content/regions/ann-land.json", region("ann-land", BO, MANAGER, { color: "#abcdef" }))])).toMatch(/can't edit/);
    // Regions with no creator recorded can be handed to their real author.
    expect(await tryCommit(mgr, [put("content/regions/old-land.json", region("old-land", SIMON, MANAGER))])).toBeNull();
    // ...but an admin without Edit others' regions cannot transfer someone else's region to themselves.
    expect(await tryCommit(mgr, [put("content/regions/ann-land.json", region("ann-land", MANAGER, MANAGER))])).toMatch(/transfer "ann-land" to yourself/);
    expect(await tryCommit(mgr, [put("content/regions/old-land.json", region("old-land", MANAGER, MANAGER))])).toMatch(/transfer "old-land" to yourself/);
    // The owner can too.
    expect(await tryCommit(await client(OWNER), [put("content/regions/old-land.json", region("old-land", ANN, OWNER))])).toBeNull();
  });

  it("keeps maps, uploads and slots to people with Base maps & slots", async () => {
    const ann = await client(ANN);
    for (const c of [put("content/slots.json", "{}\n"), put("content/incoming/x.webp", "RIFF"), put("content/maps/globe-map.json", "{\"x\":1}\n"), del("content/maps/globe-map.json")])
      expect(await tryCommit(ann, [c])).toMatch(/permission to change maps or slots/);
    // A region and an upload in one commit: the whole commit is refused.
    expect(await tryCommit(ann, [put("content/regions/mixed.json", region("mixed", ANN)), put("content/incoming/y.webp", "RIFF")])).toMatch(/maps or slots/);
    expect(mock.read("main", "content/regions/mixed.json")).toBeNull();
    const simon = await client(SIMON);
    expect(await tryCommit(simon, [put("content/incoming/x.webp", "RIFF"), put("content/slots.json", '{"slots":{}}\n')])).toBeNull();
    // Deleting content/slots.json is refused even for people with Base maps & slots or the owner.
    expect(await tryCommit(simon, [del("content/slots.json")])).toMatch(/slots\.json can't be deleted/);
    expect(await tryCommit(await client(OWNER), [del("content/slots.json")])).toMatch(/slots\.json can't be deleted/);
  });

  it("never writes outside content/, not even for the owner", async () => {
    for (const who of [ANN, OWNER]) {
      const gh = await client(who);
      for (const p of ["README.md", "src/admin/main.ts", ".github/workflows/deploy.yml", "package.json"])
        expect(await tryCommit(gh, [put(p, "x")])).toMatch(/Only files in content\//);
    }
    // Other content/ files are the owner's alone.
    expect(await tryCommit(await client(SIMON), [put("content/notes.txt", "x")])).toMatch(/Only the repository owner/);
    expect(await tryCommit(await client(OWNER), [put("content/notes.txt", "x")])).toBeNull();
  });

  it("the owner can do everything in content/, whatever access.json says", async () => {
    const gh = await client(OWNER);
    expect(await tryCommit(gh, [put("content/access.json", JSON.stringify({ users: [] }) + "\n")])).toBeNull();
    resetCaches();
    const me = await (await client(OWNER)).whoAmI();
    expect(me.owner).toBe(true);
    expect(me.permissions).toHaveLength(6);
    expect(await tryCommit(gh, [del("content/regions/simon-land.json"), put("content/regions/gift.json", region("gift", SIMON, OWNER))])).toBeNull();
  });

  it("checks regions against the schema", async () => {
    const gh = await client(ANN);
    expect(await tryCommit(gh, [put("content/regions/bad.json", region("bad", ANN, ANN, { color: "red" }))])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(gh, [put("content/regions/bad.json", region("other-id", ANN))])).toMatch(/must have the id "bad"/);
    expect(await tryCommit(gh, [put("content/regions/bad.json", "{not json")])).toMatch(/isn't valid JSON/);
  });
});

describe("admin API maps that hold pins", () => {
  const withGeometry = (text: string, geometry: unknown) => JSON.stringify({ ...JSON.parse(text), geometry }, null, 2) + "\n";
  const emptyRegion = (id: string) => withGeometry(region(id, ANN, ANN, { pinLegend: { title: "Places", kinds: { city: "Hold" } } }), { type: "MultiPolygon", coordinates: [] });
  const pin = (id: string, props: Record<string, unknown> = {}) =>
    JSON.stringify({ type: "Feature", id, properties: { slot: "aerthos", map: "globe-map", name: id, kind: "city", createdBy: ANN, created: "2026-11-12T10:00:00Z", updatedBy: ANN, ...props }, geometry: { type: "Point", coordinates: [10, 20] } }, null, 2) + "\n";

  it("accepts a map with no parts and a pin that belongs to it", async () => {
    const ann = await client(ANN);
    const text = emptyRegion("only-pins");
    expect(JSON.parse(text).geometry).toEqual({ type: "MultiPolygon", coordinates: [] });
    expect(await tryCommit(ann, [put("content/regions/only-pins.json", text), put("content/pins/home.json", pin("home", { region: "only-pins" }))])).toBeNull();
    expect(JSON.parse(mock.read("main", "content/pins/home.json")!).properties.region).toBe("only-pins");
    // Saving it again, and the pin on its own, keep working.
    expect(await tryCommit(ann, [put("content/pins/home.json", pin("home", { region: "only-pins", name: "Home" }))])).toBeNull();
  });

  it("deletes a map together with its pins and routes in one commit, for someone who may delete all of them", async () => {
    const route = (id: string, by: { id: number; login: string }) =>
      JSON.stringify({ $schema: "../../schema/route.schema.json", type: "Feature", id, properties: { slot: "aerthos", map: "globe-map", name: id, kind: "road", region: "camp", createdBy: by, created: "2026-12-01T10:00:00Z", updatedBy: OWNER, updated: "2026-12-01T10:00:00Z" }, geometry: { type: "LineString", coordinates: [[0, 0], [10, 5]] } }, null, 2) + "\n";
    const placed = (by: { id: number; login: string }) => ({ region: "camp", createdBy: by, updatedBy: OWNER });
    // Ann's map "camp" holds her own pin and route, and a pin and a route that Bo (an editor) put on it. The owner sets the scene.
    const seed = async (): Promise<void> => {
      const files = [
        put("content/regions/camp.json", withGeometry(region("camp", ANN, OWNER), { type: "MultiPolygon", coordinates: [] })),
        put("content/pins/ann-pin.json", pin("ann-pin", placed(ANN))),
        put("content/pins/bo-pin.json", pin("bo-pin", placed(BO))),
        put("content/routes/ann-road.json", route("ann-road", ANN)),
        put("content/routes/bo-road.json", route("bo-road", BO)),
      ];
      expect(await tryCommit(await client(OWNER), files)).toBeNull();
    };
    const everything = ["content/regions/camp.json", "content/pins/ann-pin.json", "content/pins/bo-pin.json", "content/routes/ann-road.json", "content/routes/bo-road.json"];
    const exists = (paths: string[]) => paths.map((f) => mock.read("main", f) !== null);

    // Someone who may delete other people's maps, pins and routes takes the lot in one commit.
    await seed();
    expect(exists(everything)).toEqual([true, true, true, true, true]);
    expect(await tryCommit(await client(CURATOR), everything.map(del))).toBeNull();
    expect(exists(everything)).toEqual([false, false, false, false, false]);

    // The creator of the map, who didn't place or draw all of it: the whole commit is refused, naming the one that is someone else's.
    await seed();
    const ann = await client(ANN);
    expect(await tryCommit(ann, everything.map(del))).toMatch(/You can't delete the pin "bo-pin": someone else placed it\./);
    expect(await tryCommit(ann, everything.filter((f) => f !== "content/pins/bo-pin.json").map(del))).toMatch(/You can't delete the route "bo-road": someone else drew it\./);
    expect(exists(everything)).toEqual([true, true, true, true, true]);
    // Without those two, her own map, pin and route go in one commit.
    expect(await tryCommit(ann, ["content/regions/camp.json", "content/pins/ann-pin.json", "content/routes/ann-road.json"].map(del))).toBeNull();
    expect(exists(everything)).toEqual([false, false, true, false, true]);
  });

  it("still refuses a pin that belongs to no map, a bad map id, and a region with an empty Polygon", async () => {
    const ann = await client(ANN);
    const none = JSON.parse(pin("none", { region: "ann-land" }));
    delete none.properties.region;
    expect(await tryCommit(ann, [put("content/pins/none.json", JSON.stringify(none, null, 2) + "\n")])).toMatch(/content.pins.none.json/);
    expect(await tryCommit(ann, [put("content/pins/bad.json", pin("bad", { region: "Not An Id" }))])).toMatch(/content.pins.bad.json/);
    const hollow = withGeometry(region("hollow", ANN), { type: "Polygon", coordinates: [] });
    expect(await tryCommit(ann, [put("content/regions/hollow.json", hollow)])).toMatch(/content.regions.hollow.json/);
  });
});

describe("admin API user management", () => {
  const access = () => JSON.parse(mock.read("main", "content/access.json")!) as AccessFile;
  const withUsers = (f: (a: AccessFile) => void) => {
    const a = access();
    f(a);
    return put("content/access.json", JSON.stringify(a, null, 2) + "\n");
  };

  it("lets user managers add people with permissions they hold themselves", async () => {
    const gh = await client(MANAGER);
    expect(await gh.lookupUser("drafter-bo")).toEqual({ id: 5003, login: "drafter-bo" });
    await expect(gh.lookupUser("some-org")).rejects.toThrow(/not a person/);
    await expect(gh.lookupUser("nobody-here")).rejects.toThrow(/no GitHub account/);
    expect(await tryCommit(gh, [withUsers((a) => a.users.push({ id: 6001, login: "newbie", permissions: ["regions"] }))])).toBeNull();
    expect(await tryCommit(gh, [withUsers((a) => a.users.push({ id: 6002, login: "uploader", permissions: ["maps"] }))])).toMatch(/can't give uploader "Base maps & slots"/);
    expect(await tryCommit(gh, [withUsers((a) => (a.users.find((u) => u.id === SIMON.id)!.permissions = ["regions"]))])).toMatch(/can't take "Base maps & slots" from LoopSimon/);
    expect(await tryCommit(gh, [withUsers((a) => (a.users.find((u) => u.id === MANAGER.id)!.permissions = ["regions", "users", "maps"]))])).toMatch(/your own permissions/);
    expect(await tryCommit(gh, [withUsers((a) => (a.users = a.users.filter((u) => u.id !== OWNER.id)))])).toMatch(/owner's entry/);
    expect(await tryCommit(gh, [withUsers((a) => a.users.push({ ...ANN, permissions: ["regions"] }))])).toMatch(/listed twice/);
    // Removing a contributor (who holds nothing the manager lacks) is fine.
    expect(await tryCommit(gh, [withUsers((a) => (a.users = a.users.filter((u) => u.id !== ANN.id)))])).toBeNull();
  });

  it("people without Manage users can't touch the list", async () => {
    const gh = await client(SIMON);
    expect(await tryCommit(gh, [withUsers((a) => a.users.push({ id: 6001, login: "newbie", permissions: ["regions"] }))])).toMatch(/permission to manage users/);
    await expect(gh.lookupUser("drafter-bo")).rejects.toThrow(/manage users/);
  });

  it("someone removed from the list can't save any more, even with a session", async () => {
    const ann = await client(ANN);
    expect(await tryCommit(await client(OWNER), [withUsers((a) => (a.users = a.users.filter((u) => u.id !== ANN.id)))])).toBeNull();
    const msg = await tryCommit(ann, [put("content/regions/ann-land.json", region("ann-land", ANN, ANN, { color: "#000000" }))]);
    expect(msg).toMatch(/isn't on the admin list/);
  });
});

describe("admin API categories", () => {
  const CATS = "content/categories.json";
  const cat = (id: string, by: { id: number; login: string } | undefined, regions: string[] = [], name = id) => ({ id, name, regions, ...(by ? { createdBy: by, created: "2026-11-12T10:00:00Z" } : {}) });
  const seed = (cats: CategoriesFile["categories"]) => mock.externalWrite("main", CATS, JSON.stringify({ categories: cats }, null, 2) + "\n");
  const write = (cats: CategoriesFile["categories"]) => put(CATS, JSON.stringify({ categories: cats }, null, 2) + "\n");

  it("folders have no owner: anyone who can create regions adds, renames and deletes any of them", async () => {
    seed([cat("simon-cat", SIMON, ["simon-land"]), cat("old-cat", undefined)]);
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write([cat("simon-cat", SIMON, ["simon-land"], "Renamed"), cat("old-cat", undefined), cat("new-cat", undefined)])])).toBeNull();
    expect(await tryCommit(ann, [write([cat("old-cat", undefined)])])).toBeNull();
    expect(await tryCommit(ann, [write([])])).toBeNull();
    // A new folder needs no creator.
    expect(await tryCommit(ann, [write([cat("ann-stuff", undefined)])])).toBeNull();
  });

  it("people without Create regions can't change categories", async () => {
    const mute = { id: 8001, login: "reader" };
    await client(OWNER).then((gh) => tryCommit(gh, [put("content/access.json", JSON.stringify({ users: [...ACCESS.users, { ...mute, permissions: ["maps"] }] }) + "\n")]));
    expect(await tryCommit(await client(mute), [write([cat("x", undefined)])])).toMatch(/permission to change categories/);
  });

  it("anyone who can create regions puts any region in any folder; the region must exist", async () => {
    seed([cat("a", undefined), cat("b", undefined)]);
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write([cat("a", undefined, ["simon-land", "old-land", "ann-land"]), cat("b", undefined)])])).toBeNull();
    expect(await tryCommit(ann, [write([cat("a", undefined, ["old-land"]), cat("b", undefined, ["simon-land"])])])).toBeNull();
    // Ids of regions that don't exist can't be reserved, but leftovers can be tidied away.
    expect(await tryCommit(ann, [write([cat("a", undefined, ["old-land", "ghost"]), cat("b", undefined, ["simon-land"])])])).toMatch(/no map "ghost"/);
    seed([cat("a", undefined, ["ghost", "ann-land"])]);
    expect(await tryCommit(ann, [write([cat("a", undefined, ["ann-land"])])])).toBeNull();
  });

  it("anyone who can create regions pins and reorders regions in a folder; bad pins are refused", async () => {
    const pins = (pinned: string[]) => ({ ...cat("a", undefined, ["ann-land", "simon-land", "old-land"]), pinned });
    seed([cat("a", undefined, ["ann-land", "simon-land", "old-land"])]);
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write([pins(["simon-land"])])])).toBeNull(); // someone else's region
    expect(await tryCommit(ann, [write([pins(["simon-land", "ann-land"])])])).toBeNull();
    expect(await tryCommit(ann, [write([pins(["ann-land", "simon-land"])])])).toBeNull();
    expect((JSON.parse(mock.read("main", CATS)!) as CategoriesFile).categories[0].pinned).toEqual(["ann-land", "simon-land"]);
    expect(await tryCommit(ann, [write([pins(["nope"])])])).toMatch(/isn't a map in this folder/);
  });

  it("deleting a category sends its regions to Uncategorized", async () => {
    seed([cat("mine", undefined, ["simon-land", "ann-land"])]);
    expect(await tryCommit(await client(ANN), [write([])])).toBeNull();
  });

  it("anyone may nest any folder in another; nesting must be valid", async () => {
    const inside = (c: ReturnType<typeof cat>, parent: string) => ({ ...c, parent });
    seed([cat("mine", undefined), cat("theirs", undefined)]);
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write([cat("mine", undefined), cat("theirs", undefined), inside(cat("sub", undefined), "theirs")])])).toBeNull();
    expect(await tryCommit(ann, [write([cat("mine", undefined), inside(cat("theirs", undefined), "mine"), inside(cat("sub", undefined), "theirs")])])).toBeNull();
    // Deleting a folder moves what's in it up.
    expect(await tryCommit(ann, [write([cat("theirs", undefined)])])).toBeNull();
    // Bad trees.
    expect(await tryCommit(ann, [write([inside(cat("a", undefined), "nope")])])).toMatch(/parent must be/);
  });

  it("lets anyone who can create regions reorder, and checks the file's shape", async () => {
    seed([cat("a", ANN), cat("b", SIMON), cat("c", BO)]);
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write([cat("b", SIMON), cat("c", BO), cat("a", ANN)])])).toBeNull();
    expect(await tryCommit(ann, [write([cat("a", ANN, ["ann-land"]), cat("a", ANN)])])).toMatch(/used twice/);
    expect(await tryCommit(ann, [write([cat("a", ANN, [], "x"), cat("b", ANN, [], "X")])])).toMatch(/two folders called/);
    expect(await tryCommit(ann, [write([cat("a", ANN, ["ann-land"]), cat("b", ANN, ["ann-land"])])])).toMatch(/in two categories/);
    expect(await tryCommit(ann, [write([{ ...cat("a", ANN), name: "" }])])).toMatch(/schema|name/);
    expect(await tryCommit(ann, [put(CATS, "{not json")])).toMatch(/isn't valid JSON/);
  });

  it("reads a >1 MB region through its blob when moving it between categories", async () => {
    seed([cat("a", undefined), cat("b", undefined)]);
    const baseUp = mockFetch(mock);
    const fetchedBlobs: string[] = [];
    let regionSha = "";
    const up = async (url: string, init?: RequestInit) => {
      const res = await baseUp(url, init);
      if (url.includes("/contents/content/regions/ann-land.json")) {
        const body = (await res.json()) as Record<string, unknown>;
        regionSha = String(body.sha);
        return new Response(JSON.stringify({ ...body, content: undefined, encoding: "none", size: 1_500_000 }), { status: res.status });
      }
      const m = /\/git\/blobs\/([0-9a-f]{40})$/.exec(url);
      if (m) fetchedBlobs.push(m[1]);
      return res;
    };
    const prev = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init), env, up)) as typeof fetch;
    try {
      const ann = await client(ANN);
      expect(await tryCommit(ann, [write([cat("a", undefined, ["ann-land"]), cat("b", undefined)])])).toBeNull();
      expect(regionSha).toMatch(/^[0-9a-f]{40}$/);
      expect(fetchedBlobs).toContain(regionSha);
    } finally {
      globalThis.fetch = prev;
    }
  });
});

describe("generated validators", () => {
  it("are up to date with schema/", () => {
    expect(readFileSync(VALIDATORS_FILE, "utf8")).toBe(generateValidators());
  });

  it("have generated types too, one per schema in the table", () => {
    expect(readFileSync(VALIDATOR_TYPES_FILE, "utf8")).toBe(generateValidatorTypes());
    for (const name of Object.keys(SCHEMAS) as SchemaName[]) expect(generateValidatorTypes()).toContain(`export const ${validatorName(name)}: ValidateFn;`);
  });
});

describe("admin API routes", () => {
  const route = (id: string, by: { id: number; login: string }, updatedBy = by, extra: Record<string, unknown> = {}, coordinates: unknown = [[0, 0], [10, 5], [20, 0]]) =>
    JSON.stringify({
      $schema: "../../schema/route.schema.json",
      type: "Feature",
      id,
      properties: { slot: "aerthos", map: "globe-map", name: "Kings road", kind: "road", region: "aerthos-home", createdBy: by, created: "2026-12-01T10:00:00Z", updatedBy, updated: "2026-12-01T10:00:00Z", ...extra },
      geometry: { type: Array.isArray((coordinates as unknown[][])[0]?.[0]) ? "MultiLineString" : "LineString", coordinates },
    }) + "\n";
  const file = (id: string) => `content/routes/${id}.json`;

  it("contributors draw routes as themselves, in one commit that changes only the route's file", async () => {
    const gh = await client(ANN);
    expect(await tryCommit(gh, [put(file("kings-road"), route("kings-road", ANN))])).toBeNull();
    expect(mock.read("main", file("kings-road"))).toBe(route("kings-road", ANN));
    expect(await tryCommit(gh, [put(file("kings-road"), route("kings-road", ANN, ANN, { kind: "march", description: "North." }))])).toBeNull();
    expect(await tryCommit(gh, [del(file("kings-road"))])).toBeNull();
    expect(mock.read("main", file("kings-road"))).toBeNull();
    // Not as someone else.
    expect(await tryCommit(gh, [put(file("bo-road"), route("bo-road", BO, ANN))])).toMatch(/createdBy/);
  });

  it("only the drawer (or editors) change a route; only the drawer (or deleters) delete it", async () => {
    const bo = await client(BO);
    expect(await tryCommit(bo, [put(file("bo-road"), route("bo-road", BO))])).toBeNull();
    const ann = await client(ANN);
    expect(await tryCommit(ann, [put(file("bo-road"), route("bo-road", BO, ANN, { name: "Mine now" }))])).toMatch(/someone else/);
    expect(await tryCommit(ann, [del(file("bo-road"))])).toMatch(/someone else/);
    expect(await tryCommit(ann, [put(file("ann-road"), route("ann-road", ANN))])).toBeNull();
    expect(await tryCommit(bo, [put(file("ann-road"), route("ann-road", ANN, BO, { name: "Edited" }))])).toBeNull();
    expect(await tryCommit(bo, [del(file("ann-road"))])).toMatch(/someone else/);
    expect(await tryCommit(await client(CURATOR), [del(file("ann-road"))])).toBeNull();
  });

  it("refuses routes the schema or the shape rules don't allow", async () => {
    const gh = await client(ANN);
    expect(await tryCommit(gh, [put(file("a"), route("a", ANN, ANN, { kind: "canal" }))])).not.toBeNull();
    expect(await tryCommit(gh, [put(file("a"), route("a", ANN, ANN, { link: "http://x.org" }))])).not.toBeNull();
    expect(await tryCommit(gh, [put(file("a"), route("a", ANN, ANN, {}, [[0, 0]]))])).not.toBeNull();
    expect(await tryCommit(gh, [put(file("a"), route("a", ANN, ANN, {}, [[-90, 0], [90, 0]]))])).toMatch(/half the world/);
    // 3000 points over two sections: each fits the schema, together they are too many.
    const sec = (y: number) => Array.from({ length: 1500 }, (_, i) => [i / 10, y]);
    expect(await tryCommit(gh, [put(file("a"), route("a", ANN, ANN, {}, [sec(0), sec(1)]))])).toMatch(/at most 2000/);
    expect(await tryCommit(gh, [put(file("a"), route("b", ANN))])).toMatch(/must have the id/);
    expect(mock.read("main", file("a"))).toBeNull();
  });
});

describe("admin API big saves", () => {
  /** Upstream (GitHub) calls the Worker made for its busiest request: a Worker gets about 50 per request. */
  function countSubrequests() {
    resetCaches();
    const up0 = mockFetch(mock);
    const stats = { busiest: 0 };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      // One counter per Worker request, so requests the client sends at the same time don't reset each other's.
      let calls = 0;
      const up = (async (u: string, i?: RequestInit) => (calls++, up0(u, i))) as typeof up0;
      const r = await handle(new Request(input, init), env, up);
      stats.busiest = Math.max(stats.busiest, calls);
      return r;
    }) as typeof fetch;
    return stats;
  }
  const mk = (id: string, who: { id: number; login: string }, v: number) => region(id, SIMON, who, { color: `#${String(v).padStart(6, "0")}` });
  const batch = (n: number, who: { id: number; login: string }, v: number) => Array.from({ length: n }, (_, k) => put(`content/regions/big-${k}.json`, mk(`big-${k}`, who, v)));

  it("lets the owner save 32 changed regions in one commit, within the subrequest limit", async () => {
    const stats = countSubrequests();
    const gh = await client(OWNER);
    expect(await tryCommit(gh, batch(32, OWNER, 1))).toBeNull();
    expect(await tryCommit(gh, batch(32, OWNER, 2))).toBeNull();
    expect(stats.busiest).toBeLessThanOrEqual(50);
    expect(await tryCommit(gh, batch(33, OWNER, 3))).toMatch(/changes 33 maps; the admin page saves at most 32/);
  });

  it("lets an editor save 16 changed regions in one commit, within the subrequest limit", async () => {
    const stats = countSubrequests();
    expect(await tryCommit(await client(OWNER), batch(16, OWNER, 1))).toBeNull();
    const bo = await client(BO);
    expect(await tryCommit(bo, batch(16, BO, 2))).toBeNull();
    expect(stats.busiest).toBeLessThanOrEqual(50);
    expect(await tryCommit(bo, batch(17, BO, 3))).toMatch(/changes 17 maps; the admin page saves at most 16/);
  });

  it("still needs the old version for anyone but the owner (editors can't take over someone's region)", async () => {
    const bo = await client(BO);
    expect(await tryCommit(await client(OWNER), batch(2, OWNER, 1))).toBeNull();
    expect(await tryCommit(bo, [put("content/regions/big-0.json", mk("big-0", BO, 4))])).toBeNull();
    expect(await tryCommit(bo, [put("content/regions/big-1.json", region("big-1", BO, BO))])).toMatch(/who created/);
  });

  it("uploads in a few at a time and retries a busy GitHub", async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8, 9], 3, async (x) => {
      peak = Math.max(peak, ++live);
      await new Promise((r) => setTimeout(r, 2));
      live--;
      return x * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(peak).toBe(3);
    let tries = 0;
    expect(await retrying(async () => (++tries < 3 ? Promise.reject(new GitHubError(403, "You have exceeded a secondary rate limit.")) : "ok"), 3, 1)).toBe("ok");
    tries = 0;
    await expect(retrying(async () => (tries++, Promise.reject(new GitHubError(403, "No permission"))), 3, 1)).rejects.toThrow("No permission");
    expect(tries).toBe(1);
  });
});

describe("admin API hardening", () => {
  it("refuses slots and map files that fail their schemas or point nowhere", async () => {
    const owner = await client(OWNER);
    const map = (id: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ id, name: "A map", uploadedBy: "x", date: "2026-11-01T10:00:00Z", aspect: 2, width: 2048, height: 1024, hash: "0123456789ab", sizes: { "1024": "maps/x/0123456789ab-1024.webp" }, lqip: "data:image/webp;base64,AAAA", ...extra });
    expect(await tryCommit(owner, [put("content/slots.json", "{ nope")])).toMatch(/isn't valid JSON/);
    expect(await tryCommit(owner, [put("content/slots.json", JSON.stringify({ slots: { aerthos: { map: "globe-map", bogus: 1 } } }))])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(owner, [put("content/slots.json", JSON.stringify({ slots: { aerthos: { map: "no-such-map" } } }))])).toMatch(/doesn't exist/);
    expect(await tryCommit(owner, [put("content/maps/globe-map.json", "{\"id\":\"globe-map\"}\n")])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(owner, [put("content/maps/new-map.json", map("other-id"))])).toMatch(/must have the id "new-map"/);
    expect(await tryCommit(owner, [put("content/maps/new-map.json", map("new-map")), put("content/slots.json", JSON.stringify({ slots: { aerthos: { map: "new-map" } } }))])).toBeNull();
  });

  it("checks the upload dialog's alignment sidecar against its schema", async () => {
    const owner = await client(OWNER);
    const img = put("content/incoming/globe-map.png", "\x89PNG");
    const side = (text: string) => put("content/incoming/globe-map.png.align.json", text);
    expect(await tryCommit(owner, [img, side("{ nope")])).toMatch(/isn't valid JSON/);
    expect(await tryCommit(owner, [img, side(JSON.stringify({ keep: false }))])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(owner, [img, side(JSON.stringify({ keep: true, placement: { u0: 0, su: 1, v0: 0, sv: 1 } }))])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(owner, [img, side(JSON.stringify({ placement: { u0: 0, su: 0, v0: 0, sv: 1 } }))])).toMatch(/doesn't match its schema/);
    expect(await tryCommit(owner, [img, side(JSON.stringify({ placement: { u0: 0, su: 0.866, v0: 0, sv: 1 } }, null, 2) + "\n")])).toBeNull();
    expect(await tryCommit(owner, [img, side(JSON.stringify({ keep: true }))])).toBeNull();
  });
});

describe("admin API listed user with no permissions", () => {
  const ZED = { id: 8002, login: "zero-zed" };
  beforeEach(() => {
    mock.externalWrite("main", "content/access.json", JSON.stringify({ ...ACCESS, users: [...ACCESS.users, { ...ZED, permissions: [] }] }, null, 2) + "\n");
    resetCaches();
  });

  it("can sign in and look around, but isn't put on the waiting list", async () => {
    const me = await (await client(ZED)).whoAmI();
    expect(me).toMatchObject({ ...ZED, owner: false, permissions: [] });
    expect((await call(`${API}/gh/repos/${REPO}/contents/content/slots.json`, { headers: await bearer(ZED) })).status).toBe(200);
    expect(kv.puts).toBe(0);
  });

  it("can't write anything: no blobs, no commits, no regions, no access changes", async () => {
    const h = { ...(await bearer(ZED)), "Content-Type": "application/json" };
    const api = `${API}/gh/repos/${REPO}/git`;
    for (const p of ["blobs", "trees", "commits"]) {
      const r = await call(`${api}/${p}`, { method: "POST", headers: h, body: JSON.stringify({ content: "x", encoding: "utf-8" }) });
      expect(r.status).toBe(403);
    }
    const gh = await client(ZED);
    expect(await tryCommit(gh, [put("content/regions/zed-land.json", region("zed-land", ZED))])).toMatch(/don't have permission to change anything/);
    expect(await tryCommit(gh, [put("content/access.json", JSON.stringify({ ...ACCESS, users: [...ACCESS.users, { ...ZED, permissions: ["regions"] }] }, null, 2) + "\n")])).toMatch(/don't have permission to change anything/);
    expect(mock.read("main", "content/regions/zed-land.json")).toBeNull();
  });

  it("joins the live editing room as a watcher only", async () => {
    const seen: Request[] = [];
    env.EDITING_ROOM = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response("room", { status: 200 })) }) };
    const r = await call(`${API}/editing/live`, { headers: { Upgrade: "websocket", Origin: new URL(ADMIN).origin, "Sec-WebSocket-Protocol": `presence, ${await session(ZED)}` } });
    expect(r.status).toBe(200);
    expect(JSON.parse(seen[0].headers.get("X-Editing-Actor")!)).toMatchObject({ id: ZED.id, write: false });
  });
});

describe("admin API access.json can't be deleted", () => {
  it("not by the owner, a user manager or anyone else", async () => {
    for (const who of [OWNER, MANAGER]) expect(await tryCommit(await client(who), [del("content/access.json")])).toMatch(/access\.json can't be deleted/);
    expect(await tryCommit(await client(ANN), [del("content/access.json")])).toMatch(/permission to manage users/);
    expect(mock.read("main", "content/access.json")).not.toBeNull();
  });
});

describe("admin API category moves per commit", () => {
  const CATS = "content/categories.json";
  const ids = Array.from({ length: MAX_MOVED_PER_COMMIT + 1 }, (_, i) => `bulk-${String(i).padStart(2, "0")}`);
  const write = (regions: string[]) => put(CATS, JSON.stringify({ categories: [{ id: "a", name: "a", regions }] }, null, 2) + "\n");
  beforeEach(() => {
    for (const id of ids) mock.externalWrite("main", `content/regions/${id}.json`, region(id, ANN));
    mock.externalWrite("main", CATS, JSON.stringify({ categories: [{ id: "a", name: "a", regions: [] }] }, null, 2) + "\n");
  });

  it(`lets anyone but the owner move at most ${MAX_MOVED_PER_COMMIT} maps in one commit`, async () => {
    const ann = await client(ANN);
    expect(await tryCommit(ann, [write(ids)])).toMatch(new RegExp(`moves ${MAX_MOVED_PER_COMMIT + 1} maps between categories`));
    expect(await tryCommit(ann, [write(ids.slice(0, MAX_MOVED_PER_COMMIT))])).toBeNull();
  });

  it("the owner isn't limited", async () => {
    expect(await tryCommit(await client(OWNER), [write(ids)])).toBeNull();
  });
});

describe("review fixes: commit checks, owner snapshots, live sockets, limits", () => {
  const bowtie = { type: "Polygon", coordinates: [[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]] };
  const withGeometry = (text: string, geometry: unknown) => JSON.stringify({ ...JSON.parse(text), geometry }) + "\n";

  it("refuses a contributor's region that breaks the build's geometry or date rules", async () => {
    const ann = await client(ANN);
    expect(await tryCommit(ann, [put("content/regions/ann-land.json", withGeometry(region("ann-land", ANN), bowtie))])).toMatch(/crosses itself/);
    expect(await tryCommit(ann, [put("content/regions/ann-land.json", region("ann-land", ANN, ANN, { from: 1500, to: 1400 }))])).toMatch(/must be before "to"/);
    expect(await tryCommit(ann, [put("content/regions/ann-land.json", region("ann-land", ANN, ANN, { color: "#112233" }))])).toBeNull();
  });

  it("refuses a slots file whose timeline the build would reject", async () => {
    const slots = (timeline: unknown) => put("content/slots.json", JSON.stringify({ slots: { aerthos: { map: "globe-map", timeline } } }, null, 2) + "\n");
    const simon = await client(SIMON);
    expect(await tryCommit(simon, [slots({ year: 950, dates: [{ at: 900 }, { at: 900, name: "Again" }] })])).toMatch(/timeline has the date 900 twice/);
    expect(await tryCommit(simon, [slots({ year: 950.00001 })])).toMatch(/timeline's year \(the date embeds open at\) must be a date/);
    // A timeline from when it was a year slider with bounds still saves; so does a calendar with named dates.
    expect(await tryCommit(simon, [slots({ start: 900, end: 1000, year: 950 })])).toBeNull();
    expect(await tryCommit(simon, [slots({ year: 950.0314, label: "AR", months: [{ name: "Thaw", days: 30 }], formats: { day: "{d} {month} {y}" }, dates: [{ at: 900, name: "The Founding" }, { at: 950.0314 }] })])).toBeNull();
  });

  it("lets a contributor create a region and put it in a folder in one commit", async () => {
    const CATS = "content/categories.json";
    mock.externalWrite("main", CATS, JSON.stringify({ categories: [{ id: "a", name: "a", regions: [] }] }, null, 2) + "\n");
    const ann = await client(ANN);
    const cats = put(CATS, JSON.stringify({ categories: [{ id: "a", name: "a", regions: ["fresh-ann"] }] }, null, 2) + "\n");
    expect(await tryCommit(ann, [put("content/regions/fresh-ann.json", region("fresh-ann", ANN)), cats])).toBeNull();
    // Someone else's new region still can't be slipped in (its own checks refuse it).
    const cats2 = put(CATS, JSON.stringify({ categories: [{ id: "a", name: "a", regions: ["fresh-ann", "fresh-sim"] }] }, null, 2) + "\n");
    expect(await tryCommit(ann, [put("content/regions/fresh-sim.json", region("fresh-sim", SIMON)), cats2])).not.toBeNull();
  });
});

describe("schema errors in a refusal", () => {
  const regionSchema = JSON.parse(readFileSync(path.join(import.meta.dirname, "../schema/region.schema.json"), "utf8")) as object;
  /** What `npm run validate` says about a file (scripts/lib/content.ts compiles the schemas with allErrors). */
  const buildSays = (file: string, data: unknown) => {
    const v = new Ajv2020({ allErrors: true, strict: true, validateFormats: false }).compile(regionSchema);
    return v(data) ? [] : describeSchemaErrors(file, v.errors);
  };
  /** Moves the branch to a commit writing `files` as Ann, through the raw API: the response's status and body. */
  const moveTo = async (files: Record<string, string>) => {
    const hdr = { ...(await bearer(ANN)), "Content-Type": "application/json" };
    const api = `${API}/gh/repos/${REPO}/git`;
    const post = async (p: string, body: unknown) => (await (await call(`${api}/${p}`, { method: "POST", headers: hdr, body: JSON.stringify(body) })).json()) as { sha: string };
    const base = head()!;
    const tree: unknown[] = [];
    for (const [p, text] of Object.entries(files)) tree.push({ path: p, mode: "100644", type: "blob", sha: (await post("blobs", { content: text, encoding: "utf-8" })).sha });
    const baseTree = ((await (await call(`${api}/commits/${base}`, { headers: hdr })).json()) as { tree: { sha: string } }).tree.sha;
    const t = await post("trees", { base_tree: baseTree, tree });
    const c = await post("commits", { message: "x", tree: t.sha, parents: [base] });
    const r = await call(`${api}/refs/heads/main`, { method: "PATCH", headers: hdr, body: JSON.stringify({ sha: c.sha }) });
    return { status: r.status, body: (await r.json()) as { message: string; errors?: string[]; schemaErrors?: string[] } };
  };

  it("names the first error in the message and lists every one, worded as npm run validate words them", async () => {
    const file = "content/regions/ann-land.json";
    const text = region("ann-land", ANN, ANN, { color: "red", bogus: 1 });
    const build = buildSays(file, JSON.parse(text));
    expect(build.length).toBe(2);
    const { status, body } = await moveTo({ [file]: text });
    expect(status).toBe(403);
    expect(body.schemaErrors).toEqual(build);
    expect(body.message).toBe(`${file} doesn't match its schema: ${build[0].slice(file.length + 2)}, and 1 more problem.`);
    expect(body.errors).toEqual([body.message]);
  });

  it(`lists at most ${MAX_SCHEMA_ERRORS} and counts them all in the message`, async () => {
    const file = "content/regions/ann-land.json";
    // 150 part labels that aren't text (150 unknown fields would be over sizeProblem's 100 fields an object).
    const { body } = await moveTo({ [file]: region("ann-land", ANN, ANN, { partLabels: Array.from({ length: 150 }, (_, i) => i) }) });
    expect(body.schemaErrors).toHaveLength(MAX_SCHEMA_ERRORS);
    expect(body.schemaErrors![0]).toBe(`${file}: properties.partLabels.0 must be string`);
    expect(body.message).toBe(`${file} doesn't match its schema: properties.partLabels.0 must be string, and 149 more problems.`);
  });

  it("refuses a file too big to check as a schema failure of one line, before the schema looks at it", async () => {
    const file = "content/regions/ann-land.json";
    const extra = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x${i}`, 1]));
    const { status, body } = await moveTo({ [file]: region("ann-land", ANN, ANN, extra) });
    expect(status).toBe(403);
    expect(body.schemaErrors).toEqual([`${file}: properties has more than 100 fields`]);
    expect(body.errors).toEqual([`${file} doesn't match its schema: properties has more than 100 fields.`]);
  });

  it(`cuts a line that quotes a long field name to ${MAX_SCHEMA_LINE} characters`, async () => {
    const file = "content/regions/ann-land.json";
    const key = "k".repeat(5000);
    const { body } = await moveTo({ [file]: region("ann-land", ANN, ANN, { [key]: 1 }) });
    expect(body.schemaErrors).toHaveLength(1);
    expect(body.schemaErrors![0]).toHaveLength(MAX_SCHEMA_LINE);
    expect(body.schemaErrors![0].startsWith(`${file}: properties has an unknown field "kkk`)).toBe(true);
    expect(body.schemaErrors![0].endsWith("…")).toBe(true);
    expect(body.message.length).toBeLessThan(MAX_SCHEMA_LINE + file.length + 40);
  });

  it("lists the schema errors of every file, next to the other refusals", async () => {
    const a = "content/regions/ann-land.json";
    const b = "content/regions/ann-new.json";
    const { status, body } = await moveTo({ [a]: region("ann-land", ANN, ANN, { color: "red" }), [b]: region("ann-new", ANN, ANN, { bogus: 1 }) });
    expect(status).toBe(403);
    expect(body.errors).toEqual([`${a} doesn't match its schema: properties.color must be a colour like #c0392b or #c33.`, `${b} doesn't match its schema: properties has an unknown field "bogus".`]);
    expect(body.message).toBe(`${body.errors![0]} (and 1 more)`);
    expect(body.schemaErrors).toEqual([`${a}: properties.color must be a colour like #c0392b or #c33`, `${b}: properties has an unknown field "bogus"`]);
  });

  it("leaves schemaErrors out when no file failed its schema", async () => {
    const { status, body } = await moveTo({ "content/regions/simon-land.json": region("simon-land", SIMON, ANN, { color: "#123456" }) });
    expect(status).toBe(403);
    expect(body.message).toMatch(/someone else created it/);
    expect(body).not.toHaveProperty("schemaErrors");
  });

  it("lists every schema error of a refused suggestion too", async () => {
    const feature = JSON.parse(region("simon-land", SIMON, ANN, { color: "red", bogus: 1 }));
    const r = await call(`${API}/proposals`, { method: "POST", headers: { ...(await bearer(ANN)), "Content-Type": "application/json" }, body: JSON.stringify({ region: "simon-land", feature, note: "" }) });
    expect(r.status).toBe(422);
    const body = (await r.json()) as { message: string; schemaErrors: string[] };
    expect(body.schemaErrors).toEqual(buildSays("the map", feature));
    expect(body.message).toBe(`The suggestion doesn't match the map schema: the map doesn't match its schema: ${body.schemaErrors[0].slice("the map: ".length)}, and 1 more problem.`);
  });
});

describe("per-file content rules", () => {
  it("refuses a file with the very message npm run validate gives it (src/shared/content-rules.ts)", async () => {
    const file = "content/regions/ann-land.json";
    const text = JSON.stringify({ ...JSON.parse(region("ann-land", ANN)), geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 10], [10, 0], [0, 10], [0, 0]]] } }) + "\n";
    const build = fileProblems("region", file, JSON.parse(text));
    expect(build).toHaveLength(1);
    expect(await tryCommit(await client(ANN), [put(file, text)])).toBe(build[0]);
    expect(fileProblems("access", file, {})).toEqual([]);
  });
});
