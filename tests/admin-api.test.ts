/**
 * The admin API (worker/) end to end, in Node: the real handler in front of an in-memory GitHub, driven by
 * the admin page's own GitHub client. These are the permission checks that matter, because the API is
 * the only thing that can write to the repository.
 */
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHub, GitHubError, NotListed, mapLimit, retrying, type FileChange } from "../src/admin/github.ts";
import { MAX_KEYS, rateLimited, rateLimitSize, resetRateLimits } from "../worker/src/ratelimit.ts";
import { handle, resetCaches, returnAllowed, type Env, type KV } from "../worker/src/handler.ts";
import { appJwt, fromB64url, sign, verify } from "../worker/src/crypto.ts";
import { MockGitHub, mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { VALIDATORS_FILE, generateValidators } from "../scripts/build-worker-validators.ts";
import type { AccessFile } from "../src/shared/access.ts";
import { MAX_MOVED_PER_COMMIT, type CategoriesFile } from "../src/shared/categories.ts";
import { tempDir } from "./temp.ts";
import { EditingRoom } from "../worker/src/index.ts";
import { cleanText } from "../worker/src/comments.ts";
import { headCodePoints } from "../worker/src/proposals.ts";
import { validateCategories } from "../worker/src/generated/validators.js";

const REPO = "Flanz1/world-globe-embed";
const API = "https://admin-api.test";
const ADMIN = "https://flanz1.github.io/world-globe-embed/admin/";
const OWNER = { id: 45669787, login: "Flanz1" };
const SIMON = { id: 138310181, login: "LoopSimon" };
const ANN = { id: 5002, login: "carto-ann" }; // Contributor
const BO = { id: 5003, login: "drafter-bo" }; // Editor
const MANAGER = { id: 5001, login: "e2e-user" }; // Create maps + Manage users, no maps
const NAMER = { id: 5005, login: "namer-nia" }; // Create + change region ids
const CURATOR = { id: 5004, login: "curator-cy" }; // Create + edit others' + delete others'
const STRANGER = { id: 7777, login: "stranger" };

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

class MemoryKV implements KV {
  data = new Map<string, unknown>();
  puts = 0;
  values = new Map<string, string>();
  async put(key: string, value: string, opts?: { metadata?: unknown }) {
    this.puts++;
    this.data.set(key, opts?.metadata);
    this.values.set(key, value);
  }
  async get(key: string) {
    return this.values.get(key) ?? null;
  }
  async delete(key: string) {
    this.data.delete(key);
    this.values.delete(key);
  }
  lists = 0;
  async list(opts?: { prefix?: string }) {
    this.lists++;
    return { keys: [...this.data].filter(([k]) => k.startsWith(opts?.prefix ?? "")).map(([name, metadata]) => ({ name, metadata })) };
  }
}

const region = (id: string, createdBy?: { id: number; login: string }, updatedBy = createdBy, extra: Record<string, unknown> = {}) =>
  JSON.stringify(
    {
      $schema: "../../schema/region.schema.json",
      type: "Feature",
      id,
      properties: {
        slot: "aerthos",
        map: "globe-map",
        color: "#5881ad",
        updated: "2026-11-12T10:00:00Z",
        ...(createdBy ? { created: "2026-11-12T10:00:00Z", createdBy } : {}),
        ...(updatedBy ? { updatedBy } : {}),
        ...extra,
      },
      geometry: { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
    },
    null,
    2,
  ) + "\n";

const ACCESS: AccessFile = {
  $schema: "../schema/access.schema.json",
  users: [
    { ...OWNER, permissions: ["maps", "regions", "editOthers", "deleteOthers", "users"] },
    { ...SIMON, permissions: ["maps", "regions"] },
    { ...ANN, permissions: ["regions"] },
    { ...BO, permissions: ["regions", "editOthers"] },
    { ...MANAGER, permissions: ["regions", "users"] },
    { ...CURATOR, permissions: ["regions", "editOthers", "deleteOthers"] },
    { ...NAMER, permissions: ["regions", "renameIds"] },
  ],
};

function fixture(): string {
  const root = tempDir("wge-api-");
  mkdirSync(path.join(root, "content/regions"), { recursive: true });
  mkdirSync(path.join(root, "content/maps"), { recursive: true });
  writeFileSync(path.join(root, "content/slots.json"), JSON.stringify({ slots: { aerthos: { map: "globe-map" } } }, null, 2));
  writeFileSync(path.join(root, "content/maps/globe-map.json"), "{}\n");
  writeFileSync(path.join(root, "content/access.json"), JSON.stringify(ACCESS, null, 2) + "\n");
  writeFileSync(path.join(root, "content/regions/simon-land.json"), region("simon-land", SIMON));
  writeFileSync(path.join(root, "content/regions/ann-land.json"), region("ann-land", ANN));
  writeFileSync(path.join(root, "content/regions/old-land.json"), region("old-land"));
  return root;
}

let mock: MockGitHub;
let kv: MemoryKV;
let env: Env;
const KEY = "k".repeat(40);

beforeEach(() => {
  resetCaches();
  resetRateLimits();
  mock = new MockGitHub({ root: fixture(), branches: ["main"] });
  kv = new MemoryKV();
  env = {
    REPO,
    BRANCH: "main",
    OWNER_ID: String(OWNER.id),
    ADMIN_URLS: ADMIN,
    APP_ID: "123",
    APP_PRIVATE_KEY: PEM,
    APP_CLIENT_ID: "Iv1.client",
    APP_CLIENT_SECRET: "secret",
    SESSION_KEY: KEY,
    WAITING: kv,
  };
  const up = mockFetch(mock);
  // The admin page's fetch() goes to the admin API, which talks to the mock.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init), env, up)) as typeof fetch;
});

const session = (a: { id: number; login: string }, hours = 1) => sign({ ...a, exp: Math.floor(Date.now() / 1000) + hours * 3600 }, KEY);
async function client(a: { id: number; login: string }): Promise<GitHub> {
  const gh = new GitHub(await session(a), REPO, API);
  await gh.whoAmI();
  return gh;
}
const call = async (url: string, init: RequestInit = {}) => handle(new Request(url, init), env, mockFetch(mock));
const head = () => mock.refs.get("main");

/** One commit through the client, as the admin page makes it; resolves to the refusal message, or null when it landed. */
async function tryCommit(gh: GitHub, changes: FileChange[]): Promise<string | null> {
  const before = head();
  try {
    await gh.commit("test", async () => changes);
    expect(head()).not.toBe(before);
    return null;
  } catch (e) {
    expect(head()).toBe(before);
    return (e as Error).message;
  }
}
const put = (p: string, content: string): FileChange => ({ path: p, content });
const del = (p: string): FileChange => ({ path: p, content: "", delete: true });

const bearer = async (a: { id: number; login: string }) => ({ Authorization: `Bearer ${await session(a)}` });

describe("admin API sign-in", () => {
  it("only sends sessions back to the admin page", () => {
    expect(returnAllowed(ADMIN, env)).toBe(true);
    expect(returnAllowed(`${ADMIN}?x=1`, env)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin", env)).toBe(false);
    expect(returnAllowed("https://flanz1.github.io/other-site/admin/", env)).toBe(false);
    expect(returnAllowed("https://flanz1.github.io.evil.example/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("https://evil.example/?https://flanz1.github.io/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("https://user:pw@flanz1.github.io/world-globe-embed/admin/", env)).toBe(false);
    expect(returnAllowed("javascript:alert(1)", env)).toBe(false);
    // An ADMIN_URLS entry without trailing slash must not match sibling prefixes like /admin-evil.
    const noSlash = { ...env, ADMIN_URLS: "https://flanz1.github.io/world-globe-embed/admin" };
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin", noSlash)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin/index.html", noSlash)).toBe(true);
    expect(returnAllowed("https://flanz1.github.io/world-globe-embed/admin-evil", noSlash)).toBe(false);
    // Raw control characters (CRLF/tab) in return URLs are rejected.
    expect(returnAllowed(`${ADMIN}?x=1\r\nSet-Cookie: a=1`, env)).toBe(false);
    expect(returnAllowed(`${ADMIN}?x=1\t`, env)).toBe(false);
  });

  it("refuses CRLF in return URLs during login and callback without throwing 500", async () => {
    const NONCE = "n".repeat(24);
    const badLogin = await call(`${API}/auth/login?return=${encodeURIComponent(`${ADMIN}?x=1\r\nSet-Cookie: a=1`)}&nonce=${NONCE}`);
    expect(badLogin.status).toBe(400);
    const badState = await sign({ r: `${ADMIN}?x=1\r\nSet-Cookie: a=1`, c: NONCE, exp: Math.floor(Date.now() / 1000) + 600 }, KEY);
    const badCb = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(badState)}`);
    expect(badCb.status).toBe(400);
  });

  it("signs in through GitHub and hands the admin page a session for that account", async () => {
    const bad = await call(`${API}/auth/login?return=${encodeURIComponent("https://evil.example/")}`);
    expect(bad.status).toBe(400);
    const NONCE = "n".repeat(24);
    expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}`)).status).toBe(400);
    const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`);
    expect(start.status).toBe(302);
    const to = new URL(start.headers.get("Location")!);
    expect(to.origin + to.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(to.searchParams.get("client_id")).toBe("Iv1.client");
    expect(to.searchParams.get("redirect_uri")).toBe(`${API}/auth/callback`);
    const state = to.searchParams.get("state")!;

    // Change one character well inside the signature: every bit there counts (the last character carries spare bits,
    // and a signature may already end in what a fixed suffix would write), so this is always a different, bad token.
    const at = state.indexOf(".") + 10;
    const forgedState = state.slice(0, at) + (state[at] === "A" ? "B" : "A") + state.slice(at + 1);
    expect(forgedState).not.toBe(state);
    const forged = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(forgedState)}`);
    expect(forged.status).toBe(400);

    const back = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(state)}`);
    expect(back.status).toBe(302);
    const loc = back.headers.get("Location")!;
    expect(loc.startsWith(`${ADMIN}#session=`)).toBe(true);
    expect(loc.endsWith(`&nonce=${NONCE}`)).toBe(true);
    const token = loc.split("#session=")[1].split("&")[0];
    const s = await verify<{ id: number; login: string; exp: number }>(token, KEY);
    expect(s).toMatchObject(ANN);
    expect(s!.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);

    const me = await new GitHub(token, REPO, API).whoAmI();
    expect(me).toEqual({ ...ANN, owner: false, permissions: ["regions"], prefs: null });
  });

  it("keeps a remembered sign-in for 30 days and renews it without storing anything", async () => {
    const NONCE = "r".repeat(24);
    const login = async (remember: boolean) => {
      const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}${remember ? "&remember=1" : ""}`);
      const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
      const back = await call(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}&state=${encodeURIComponent(state)}`);
      return back.headers.get("Location")!.split("#session=")[1].split("&")[0];
    };
    const plain = await verify<{ m?: number; exp: number }>(await login(false), KEY);
    expect(plain!.m).toBeUndefined();
    expect(plain!.exp - Date.now() / 1000).toBeLessThanOrEqual(12 * 3600 + 5);

    const kept = await login(true);
    const k = await verify<{ m?: number; exp: number }>(kept, KEY);
    expect(k!.m).toBe(1);
    expect(k!.exp - Date.now() / 1000).toBeGreaterThan(29 * 86400);

    // Renewing a session that has 2 days left gives a fresh 30 days, for the same person.
    const old = await sign({ ...ANN, m: 1, exp: Math.floor(Date.now() / 1000) + 2 * 86400 }, KEY);
    const r = await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${old}` } });
    expect(r.status).toBe(200);
    const fresh = ((await r.json()) as { session: string }).session;
    const f = await verify<{ id: number; login: string; m?: number; exp: number }>(fresh, KEY);
    expect(f).toMatchObject({ ...ANN, m: 1 });
    expect(f!.exp - Date.now() / 1000).toBeGreaterThan(29 * 86400);

    // A 12-hour session never grows, and expired or forged ones can't be renewed.
    const short = await session(ANN);
    const same = await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${short}` } });
    expect(((await same.json()) as { session: string }).session).toBe(short);
    for (const t of [await sign({ ...ANN, m: 1, exp: Math.floor(Date.now() / 1000) - 5 }, KEY), await sign({ ...ANN, m: 1, exp: 9e9 }, "x".repeat(40))]) {
      expect((await call(`${API}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${t}` } })).status).toBe(401);
    }
    // Someone removed from the list is still refused with a renewed session.
    expect((await call(`${API}/session`, { headers: { Authorization: `Bearer ${await sign({ ...STRANGER, m: 1, exp: 9e9 }, KEY)}` } })).status).toBe(403);
  });

  it("rejects forged, tampered and expired sessions", async () => {
    const good = await session(ANN);
    const [body] = good.split(".");
    const tampered = `${btoa(JSON.stringify({ ...ANN, id: OWNER.id, exp: 9e9 })).replace(/=+$/, "")}.${good.split(".")[1]}`;
    for (const t of [tampered, `${body}.AAAA`, await sign({ ...OWNER, exp: 9e9 }, "x".repeat(40)), await session(ANN, -1)]) {
      const r = await call(`${API}/session`, { headers: { Authorization: `Bearer ${t}` } });
      expect(r.status).toBe(401);
    }
  });

  it("puts people who aren't on the list on the waiting list, which only user managers see", async () => {
    await expect(client(STRANGER)).rejects.toBeInstanceOf(NotListed);
    // The page asks /session and the repo in parallel and gives up on the first refusal; let /session finish.
    await call(`${API}/session`, { headers: await bearer(STRANGER) });
    expect([...kv.data.values()]).toEqual([expect.objectContaining({ id: STRANGER.id, login: STRANGER.login })]);
    // Not listed means no reads or writes either.
    const r = await call(`${API}/gh/repos/${REPO}/contents/content/slots.json`, { headers: { Authorization: `Bearer ${await session(STRANGER)}` } });
    expect(r.status).toBe(403);
    expect(await (await client(MANAGER)).waiting()).toEqual([expect.objectContaining({ login: "stranger" })]);
    await expect((await client(ANN)).waiting()).rejects.toThrow(/manage users/);
    await (await client(MANAGER)).dismissWaiting(STRANGER.id);
    expect(kv.data.size).toBe(0);
  });

  it("lets signed-in people from the admin page into the live editing room, and nobody else", async () => {
    const seen: Request[] = [];
    env.EDITING_ROOM = {
      idFromName: (n: string) => n,
      get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response("room", { status: 200 })) }),
    };
    const ws = async (a: { id: number; login: string } | null, headers: Record<string, string> = {}) =>
      call(`${API}/editing/live`, {
        headers: { Upgrade: "websocket", Origin: new URL(ADMIN).origin, ...(a ? { "Sec-WebSocket-Protocol": `presence, ${await session(a)}` } : {}), ...headers },
      });
    expect((await ws(ANN)).status).toBe(200);
    expect(JSON.parse(seen[0].headers.get("X-Editing-Actor")!)).toEqual({ id: ANN.id, login: ANN.login, write: true, exp: expect.any(Number) });
    expect(seen[0].headers.get("Upgrade")).toBe("websocket");
    // No token, a forged one, someone not on the list, another site, or no upgrade: never reaches the room.
    expect((await ws(null)).status).toBe(401);
    expect((await ws(null, { "Sec-WebSocket-Protocol": "presence, x.y" })).status).toBe(401);
    expect((await ws(STRANGER)).status).toBe(403);
    expect((await ws(ANN, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call(`${API}/editing/live`, { headers: { Origin: new URL(ADMIN).origin } })).status).toBe(426);
    expect(seen).toHaveLength(1);
    // The old KV-backed endpoints are gone, and nothing here touches KV.
    expect((await call(`${API}/editing`, { headers: await bearer(ANN) })).status).toBe(404);
    expect(kv.puts).toBe(0);
    expect(kv.lists).toBe(0);
  });

  it("signs App requests with a JWT GitHub accepts (PKCS#1 key)", async () => {
    const jwt = await appJwt("123", PEM, 1_700_000_000);
    const [h, b, s] = jwt.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(b)))).toEqual({ iat: 1_700_000_000 - 60, exp: 1_700_000_000 + 540, iss: "123" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${b}`);
    expect(v.verify(privateKey, Buffer.from(fromB64url(s)))).toBe(true);
  });
});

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

describe("admin API reads", () => {
  it("reads a file over 1 MB through its blob, because the contents API leaves its content out", async () => {
    const gh = await client(ANN);
    const text = await gh.readText("content/regions/ann-land.json");
    const inner = globalThis.fetch;
    // What GitHub does for a big file: sha and size, no content.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await inner(input, init);
      if (!String(input instanceof Request ? input.url : input).includes("/contents/content/regions/")) return res;
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, content: "", encoding: "none", size: 1_500_000 }), { status: res.status });
    }) as typeof fetch;
    try {
      const f = await gh.readFile("content/regions/ann-land.json");
      expect(f.text).toBe(text);
      expect(f.sha).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      globalThis.fetch = inner;
    }
  });

  it("the mock GitHub leaves big files' content out of /contents/ like GitHub, and both readers fall back to the blob", async () => {
    resetCaches();
    mock = new MockGitHub({ root: fixture(), branches: ["main"], contentsLimit: 200 });
    const up = mockFetch(mock);
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init), env, up)) as typeof fetch;
    const raw = await up(`https://api.github.com/repos/${REPO}/contents/content/regions/ann-land.json?ref=main`, { headers: { authorization: "Bearer x" } });
    const body = (await raw.json()) as { content: string; encoding: string; size: number; sha: string };
    const text = mock.read("main", "content/regions/ann-land.json")!;
    expect(text.length).toBeGreaterThan(200);
    expect(mock.read("main", "content/access.json")!.length).toBeGreaterThan(200); // so the worker's access read takes the blob path too
    expect(body).toMatchObject({ content: "", encoding: "none", size: Buffer.byteLength(text) });
    // The admin page's client (src/admin/github.ts) and the worker's access.json read (handler.ts) both read the blob instead.
    const gh = await client(ANN);
    expect((await gh.readFile("content/regions/ann-land.json")).text).toBe(text);
    expect(mock.requests.some((r) => r.path.endsWith(`/git/blobs/${body.sha}`))).toBe(true);
  });

  it("reads access.json through its blob when /contents/ omits content", async () => {
    resetCaches();
    const baseUp = mockFetch(mock);
    const fetchedBlobs: string[] = [];
    let accessSha = "";
    const up = async (url: string, init?: RequestInit) => {
      const res = await baseUp(url, init);
      if (url.includes("/contents/content/access.json")) {
        const body = (await res.json()) as Record<string, unknown>;
        accessSha = String(body.sha);
        return new Response(JSON.stringify({ ...body, content: "", encoding: "none", size: 1_500_000 }), { status: res.status });
      }
      const m = /\/git\/blobs\/([0-9a-f]{40})$/.exec(url);
      if (m) fetchedBlobs.push(m[1]);
      return res;
    };
    const res = await handle(new Request(`${API}/session`, { headers: await bearer(ANN) }), env, up);
    expect(res.status).toBe(200);
    expect(accessSha).toMatch(/^[0-9a-f]{40}$/);
    expect(fetchedBlobs).toContain(accessSha);
  });
});

describe("admin API save log", () => {
  const regionPath = "content/regions/ann-land.json";
  it("lists the saves that touched a file, newest first, with who made them, and pages back", async () => {
    const ann = await client(ANN);
    const bo = await client(BO);
    for (const [who, label, by] of [[ann, "one", ANN], [bo, "two", BO], [ann, "three", ANN]] as const) {
      await who.commit(`Edit ${label}`, async () => [put(regionPath, region("ann-land", ANN, by, { color: label === "one" ? "#111111" : label === "two" ? "#222222" : "#333333" }))]);
    }
    await bo.commit("Edit elsewhere", async () => [put("content/regions/old-land.json", region("old-land", undefined, BO, { color: "#abcdef" }))]);
    const first = await ann.history({ path: regionPath, limit: 2 });
    expect(first.entries.map((e) => e.message)).toEqual(["Edit three", "Edit two"]);
    expect(first.entries[1].author).toEqual({ login: BO.login, id: BO.id });
    expect(first.entries[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(first.next).toBe(2);
    const second = await ann.history({ path: regionPath, limit: 2, page: first.next! });
    expect(second.entries.map((e) => e.message)).toEqual(["Edit one", "initial"]);
    // The whole of content/ includes the other region's save; files=1 names what each save changed.
    const all = await ann.history({ files: true, limit: 2 });
    expect(all.entries[0].message).toBe("Edit elsewhere");
    expect(all.entries[0].files).toEqual([{ path: "content/regions/old-land.json", status: "modified" }]);
  });
  it("is for people on the admin list, and only for content/", async () => {
    const r = await call(`${API}/history`, { headers: { Authorization: `Bearer ${await session(STRANGER)}` } });
    expect(r.status).toBe(403);
    expect((await call(`${API}/history`)).status).toBe(401);
    const ann = await client(ANN);
    await expect(ann.history({ path: "worker/src/handler.ts" })).rejects.toThrow(/only kept for files in content/);
    await expect(ann.history({ path: "content/../.github" })).rejects.toThrow(GitHubError);
  });
  it("reads a file as it was in an earlier save", async () => {
    const ann = await client(ANN);
    const was = await ann.readText(regionPath);
    await ann.commit("Edit", async () => [put(regionPath, region("ann-land", ANN, ANN, { color: "#999999" }))]);
    const log = await ann.history({ path: regionPath });
    expect(await ann.readFileAt(regionPath, log.entries[1].sha)).toBe(was);
    expect(await ann.readFileAt("content/regions/nope.json", log.entries[1].sha)).toBeNull();
  });
});

describe("admin API branch updates", () => {
  const raw = async (who: { id: number; login: string }, method: string, p: string, body?: unknown) => {
    const r = await call(`${API}/gh/repos/${REPO}${p}`, { method, headers: { Authorization: `Bearer ${await session(who)}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };

  it("lists folders by tree hash and lets the browser keep blobs and trees, but nothing else", async () => {
    const base = head()!;
    const root = ((await raw(ANN, "GET", `/git/commits/${base}`)).body.tree as { sha: string }).sha;
    const top = await raw(ANN, "GET", `/git/trees/${root}`);
    expect(top.status, JSON.stringify(top.body)).toBe(200);
    const content = (top.body.tree as { path: string; sha: string }[]).find((e) => e.path === "content")!;
    expect(content).toBeTruthy();
    // By hash only: a branch name or a recursive listing is refused.
    expect((await raw(ANN, "GET", "/git/trees/main")).status).toBe(404);
    const r = await call(`${API}/gh/repos/${REPO}/git/trees/${content.sha}`, { headers: { Authorization: `Bearer ${await session(ANN)}` } });
    expect(r.headers.get("Cache-Control")).toMatch(/immutable/);
    const live = await call(`${API}/gh/repos/${REPO}/git/ref/heads/main`, { headers: { Authorization: `Bearer ${await session(ANN)}` } });
    expect(live.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses force pushes, other branches and commits that don't build on the head", async () => {
    const base = head()!;
    const tree = (await raw(ANN, "GET", `/git/commits/${base}`)).body.tree as { sha: string };
    const blob = (await raw(ANN, "POST", "/git/blobs", { content: btoa(region("ff", ANN)), encoding: "base64" })).body.sha as string;
    const t = (await raw(ANN, "POST", "/git/trees", { base_tree: tree.sha, tree: [{ path: "content/regions/ff.json", mode: "100644", type: "blob", sha: blob }] })).body.sha as string;
    const c = (await raw(ANN, "POST", "/git/commits", { message: "x", tree: t, parents: [base] })).body.sha as string;
    // Every commit through the API carries the marker the Deploys list filters on.
    expect(((await raw(ANN, "GET", `/git/commits/${c}`)).body as { message: string }).message).toBe("x\n\nMade-with: admin-page");
    expect((await raw(ANN, "PATCH", "/git/refs/heads/main", { sha: c, force: true })).status).toBe(422);
    expect((await raw(ANN, "PATCH", "/git/refs/heads/other", { sha: c })).status).toBe(403);
    mock.externalWrite("main", "content/slots.json", "{}\n");
    const ff = await raw(ANN, "PATCH", "/git/refs/heads/main", { sha: c });
    expect(ff.status).toBe(422);
    expect(ff.body.message).toMatch(/not a fast forward/);
    // Trees with symlinks or paths outside content/ are refused when they're made.
    expect((await raw(ANN, "POST", "/git/trees", { base_tree: tree.sha, tree: [{ path: "content/regions/x.json", mode: "120000", type: "blob", sha: blob }] })).status).toBe(422);
    expect((await raw(ANN, "POST", "/git/trees", { base_tree: tree.sha, tree: [{ path: "src/x.ts", mode: "100644", type: "blob", sha: blob }] })).status).toBe(403);
    // Only this repository.
    expect((await call(`${API}/gh/repos/someone/else/contents/x`, { headers: { Authorization: `Bearer ${await session(ANN)}` } })).status).toBe(404);
  });

  it("the client retries on a moved head, and the retry is checked again", async () => {
    const gh = await client(ANN);
    let first = true;
    await gh.commit("retry", async () => {
      if (first) mock.externalWrite("main", "content/slots.json", '{"slots":{}}\n');
      first = false;
      return [put("content/regions/again.json", region("again", ANN))];
    });
    expect(mock.read("main", "content/regions/again.json")).toBe(region("again", ANN));
    expect(mock.read("main", "content/slots.json")).toBe('{"slots":{}}\n');
  });
});

describe("generated validators", () => {
  it("are up to date with schema/", () => {
    expect(readFileSync(VALIDATORS_FILE, "utf8")).toBe(generateValidators());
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

describe("account colour theme (/prefs)", () => {
  const PREFS = { seed: "#036879", mode: "dark" };
  const putPrefs = async (a: { id: number; login: string }, body: unknown) => call(`${API}/prefs`, { method: "PUT", headers: { ...(await bearer(a)), "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const prefsOf = async (a: { id: number; login: string }) => ((await (await call(`${API}/session`, { headers: await bearer(a) })).json()) as { prefs: unknown }).prefs;

  it("keeps each account's theme apart and hands it back with /session", async () => {
    expect(await prefsOf(ANN)).toBeNull();
    expect((await putPrefs(ANN, PREFS)).status).toBe(200);
    expect(await prefsOf(ANN)).toEqual(PREFS);
    expect(await prefsOf(BO)).toBeNull();
    expect((await putPrefs(BO, { seed: "#6750a4", mode: "light" })).status).toBe(200);
    expect(await prefsOf(ANN)).toEqual(PREFS);
    expect(await prefsOf(BO)).toEqual({ seed: "#6750a4", mode: "light" });
  });

  it("refuses anything that isn't a #rrggbb colour and light, dark or system", async () => {
    for (const bad of [{}, { seed: "red", mode: "dark" }, { seed: "#8A6A1F", mode: "dark" }, { seed: "#8a6a1f", mode: "auto" }, { seed: "#8a6a1f", mode: "dark", extra: 1 }, null, "x"])
      expect((await putPrefs(ANN, bad)).status, JSON.stringify(bad)).toBe(400);
    expect(await prefsOf(ANN)).toBeNull();
  });

  it("only lets people on the admin list save, writes only on a change, and reads once per sign-in", async () => {
    expect((await putPrefs(STRANGER, PREFS)).status).toBe(403);
    expect((await call(`${API}/prefs`, { method: "PUT", body: JSON.stringify(PREFS) })).status).toBe(401);
    const before = kv.puts;
    await putPrefs(ANN, PREFS);
    await putPrefs(ANN, PREFS);
    await putPrefs(ANN, PREFS);
    expect(kv.puts - before).toBe(1);
    await putPrefs(ANN, { ...PREFS, mode: "system" });
    expect(kv.puts - before).toBe(2);
  });
});

describe("admin API hardening", () => {
  it("writes the waiting list once per person, and only from /session", async () => {
    await call(`${API}/gh/repos/${REPO}/contents/content/slots.json`, { headers: await bearer(STRANGER) });
    expect(kv.puts).toBe(0);
    for (let i = 0; i < 5; i++) expect((await call(`${API}/session`, { headers: await bearer(STRANGER) })).status).toBe(403);
    expect(kv.puts).toBe(1);
  });

  it("answers 429 when one address asks too much, and counts sign-in apart", async () => {
    const ip = { "CF-Connecting-IP": "203.0.113.9" };
    for (let i = 0; i < 20; i++) expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(302);
    const r = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip });
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("60");
    // Other addresses and the rest of the API are unaffected.
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: { "CF-Connecting-IP": "203.0.113.10" } })).status).toBe(302);
  });

  it("uses the Cloudflare limiter when there is one", async () => {
    env.RATE_LIMITER = { limit: async () => ({ success: false }) };
    expect((await call(`${API}/`, { headers: { "CF-Connecting-IP": "203.0.113.11" } })).status).toBe(429);
  });

  it("bounds the rate-limit map size to MAX_KEYS during a burst of unique IPs", async () => {
    for (let i = 0; i < MAX_KEYS + 250; i++) {
      expect(await rateLimited(`198.51.${Math.floor(i / 256)}.${i % 256}`, "/session")).toBe(false);
    }
    expect(rateLimitSize()).toBe(MAX_KEYS);
    // The newest IP stays tracked even after eviction.
    const newest = "198.51.255.254";
    for (let i = 0; i < 20; i++) expect(await rateLimited(newest, "/auth/login")).toBe(false);
    expect(await rateLimited(newest, "/auth/login")).toBe(true);
    expect(rateLimitSize()).toBe(MAX_KEYS);
  });

  it("only moves the branch to a commit credited to the person asking", async () => {
    const ann = await bearer(ANN);
    const api = `${API}/gh/repos/${REPO}/git`;
    const mk = async (hdr: Record<string, string>) => {
      const blob = await (await call(`${api}/blobs`, { method: "POST", headers: hdr, body: JSON.stringify({ content: region("author-test", ANN), encoding: "utf-8" }) })).json();
      const base = (await (await call(`${api}/commits/${head()}`, { headers: hdr })).json()).tree.sha;
      const tree = await (await call(`${api}/trees`, { method: "POST", headers: hdr, body: JSON.stringify({ base_tree: base, tree: [{ path: "content/regions/author-test.json", mode: "100644", type: "blob", sha: blob.sha }] }) })).json();
      return (await (await call(`${api}/commits`, { method: "POST", headers: hdr, body: JSON.stringify({ message: "x", tree: tree.sha, parents: [head()] }) })).json()).sha as string;
    };
    const sha = await mk(ann);
    // Someone else (the owner, who may change anything) can't move the branch to Ann's commit.
    const stolen = await call(`${api}/refs/heads/main`, { method: "PATCH", headers: await bearer(OWNER), body: JSON.stringify({ sha }) });
    expect(stolen.status).toBe(403);
    expect((await stolen.json()).message).toMatch(/isn't credited to you/);
    const ok = await call(`${api}/refs/heads/main`, { method: "PATCH", headers: ann, body: JSON.stringify({ sha }) });
    expect(ok.status).toBe(200);
  });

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

  it("handles null/non-object JSON bodies and malformed percent-encoding without returning 500", async () => {
    const annHdr = { ...(await bearer(ANN)), "Content-Type": "application/json" };
    const mgrHdr = { ...(await bearer(MANAGER)), "Content-Type": "application/json" };
    const simonHdr = { ...(await bearer(SIMON)), "Content-Type": "application/json" };
    // Malformed percent-encoding in URL parameters returns 400.
    for (const [method, url, hdr] of [
      ["GET", `${API}/users/%ZZ`, mgrHdr],
      ["DELETE", `${API}/waiting/%ZZ`, mgrHdr],
      ["GET", `${API}/proposals/%ZZ`, annHdr],
      ["POST", `${API}/proposals/%ZZ/declined`, annHdr],
      ["DELETE", `${API}/proposals/%ZZ`, annHdr],
      ["POST", `${API}/comments/%ZZ/resolved`, annHdr],
      ["DELETE", `${API}/comments/%ZZ`, annHdr],
    ] as const) {
      const r = await call(url, { method, headers: hdr });
      expect(r.status, `${method} ${url}`).toBe(400);
    }
    // Null or non-object JSON bodies return 400/422, never 500.
    for (const bad of ["null", "[]", "123", '"str"']) {
      expect((await call(`${API}/proposals`, { method: "POST", headers: annHdr, body: bad })).status).toBe(400);
      expect((await call(`${API}/comments`, { method: "POST", headers: annHdr, body: bad })).status).toBe(400);
      expect((await call(`${API}/gh/repos/${REPO}/git/trees`, { method: "POST", headers: annHdr, body: bad })).status).toBe(422);
      expect((await call(`${API}/gh/repos/${REPO}/git/commits`, { method: "POST", headers: annHdr, body: bad })).status).toBe(422);
      expect((await call(`${API}/gh/repos/${REPO}/git/refs/heads/main`, { method: "PATCH", headers: annHdr, body: bad })).status).toBe(422);
    }
    // POST /proposals/:id/declined with null JSON body does not throw 500.
    await (await client(ANN)).suggest("simon-land", JSON.parse(region("simon-land", SIMON, ANN)), "note");
    const dec = await call(`${API}/proposals/simon-land~${ANN.id}/declined`, { method: "POST", headers: simonHdr, body: "null" });
    expect(dec.status).toBe(200);
    // POST /proposals Content-Length pre-check and UTF-8 byte length limit.
    const tooBigHdr = await call(`${API}/proposals`, { method: "POST", headers: { ...annHdr, "Content-Length": String(4 * 1024 * 1024 + 1) }, body: "{}" });
    expect(tooBigHdr.status).toBe(413);
    // 1.5M 3-byte UTF-8 chars: string length < 4 MiB, UTF-8 byte length > 4 MiB.
    const utf8Over = JSON.stringify({ region: "simon-land", note: "あ".repeat(1_500_000), feature: JSON.parse(region("simon-land", SIMON, ANN)) });
    expect(utf8Over.length).toBeLessThan(4 * 1024 * 1024);
    const tooBigUtf8 = await call(`${API}/proposals`, { method: "POST", headers: annHdr, body: utf8Over });
    expect(tooBigUtf8.status).toBe(413);
  });
});

describe("suggested changes", () => {
  const suggestion = (id: string, by: { id: number; login: string }, extra: Record<string, unknown> = {}) => JSON.parse(region(id, id === "ann-land" ? ANN : SIMON, by, extra));
  const send = (gh: GitHub, id: string, by: { id: number; login: string }, note = "moved the border", extra: Record<string, unknown> = {}) => gh.suggest(id, suggestion(id, by, extra), note);

  it("lets someone who can't edit a region suggest a change, and nothing reaches the repository", async () => {
    const before = head();
    const s = await send(await client(ANN), "simon-land", ANN, "moved the border", { color: "#112233" });
    expect(s).toMatchObject({ id: `simon-land~${ANN.id}`, region: "simon-land", status: "pending", owner: SIMON.id, note: "moved the border" });
    expect(head()).toBe(before);
    expect(mock.read("main", "content/regions/simon-land.json")).toBe(region("simon-land", SIMON));
  });

  it("is seen by the sender and the people who may edit that region, not by others", async () => {
    await send(await client(ANN), "simon-land", ANN);
    expect((await (await client(ANN)).suggestions()).map((x) => x.id)).toEqual([`simon-land~${ANN.id}`]);
    expect((await (await client(SIMON)).suggestions()).length).toBe(1); // the region's creator
    expect((await (await client(BO)).suggestions()).length).toBe(1); // may edit others' regions
    expect((await (await client(OWNER)).suggestions()).length).toBe(1);
    expect((await (await client(MANAGER)).suggestions()).length).toBe(0);
    expect((await (await client(MANAGER)).suggestion(`simon-land~${ANN.id}`).catch((e: Error) => e.message))).toMatch(/can't see/);
    expect((await (await client(BO)).suggestion(`simon-land~${ANN.id}`)).feature.id).toBe("simon-land");
  });

  it("refuses suggestions for missing regions, other ids, bad shapes and people without Create regions", async () => {
    const ann = await client(ANN);
    await expect(send(ann, "nowhere", ANN)).rejects.toThrow(/no map "nowhere"/);
    await expect(ann.suggest("simon-land", suggestion("ann-land", ANN), "")).rejects.toThrow(/must have the id/);
    await expect(ann.suggest("simon-land", { ...suggestion("simon-land", ANN), geometry: 5 }, "")).rejects.toThrow(/schema/);
    await expect(ann.suggest("../x", suggestion("simon-land", ANN), "")).rejects.toThrow(/Bad map id/);
    await expect(client(STRANGER)).rejects.toBeInstanceOf(NotListed);
    const viewer = { id: 5009, login: "viewer" };
    expect(await tryCommit(await client(OWNER), [put("content/access.json", JSON.stringify({ users: [...ACCESS.users, { ...viewer, permissions: ["maps"] }] }) + "\n")])).toBeNull();
    await expect(send(await client(viewer), "simon-land", viewer)).rejects.toThrow(/permission to suggest/);
  });

  it("keeps one pending suggestion per person per region (sending again replaces it) and at most 15 waiting", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN, "first");
    await send(ann, "simon-land", ANN, "second");
    const list = await ann.suggestions();
    expect(list.length).toBe(1);
    expect(list[0].note).toBe("second");
    const owner = await client(OWNER);
    expect(await tryCommit(owner, [...Array.from({ length: 15 }, (_, i) => put(`content/regions/r${i}.json`, region(`r${i}`, SIMON, OWNER))), put("content/regions/one-more.json", region("one-more", SIMON, OWNER))])).toBeNull();
    for (let i = 0; i < 14; i++) await send(ann, `r${i}`, ANN);
    await expect(send(ann, "r14", ANN)).rejects.toThrow(/already have 15/);
  });

  it("lets only people who may edit the region accept or decline, once", async () => {
    await send(await client(ANN), "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await expect((await client(ANN)).decideSuggestion(id, "accepted")).rejects.toThrow(/your own suggestion/);
    await expect((await client(MANAGER)).decideSuggestion(id, "declined")).rejects.toThrow(/can't decide|can't see/);
    await (await client(SIMON)).decideSuggestion(id, "declined", "keep the old border");
    const after = (await (await client(ANN)).suggestions())[0];
    expect(after).toMatchObject({ status: "declined", decidedBy: "LoopSimon", reason: "keep the old border" });
    await expect((await client(OWNER)).decideSuggestion(id, "accepted")).rejects.toThrow(/already declined/);
  });

  it("is accepted by saving the region as the reviewer, which the normal permission checks allow", async () => {
    await send(await client(ANN), "simon-land", ANN, "", { color: "#112233" });
    const id = `simon-land~${ANN.id}`;
    const simon = await client(SIMON);
    const sug = await simon.suggestion(id);
    // Same creator as the region, saved by the reviewer.
    const feature = { ...sug.feature, properties: { ...sug.feature.properties, created: "2026-11-12T10:00:00Z", createdBy: SIMON, updatedBy: SIMON } };
    expect(await tryCommit(simon, [put("content/regions/simon-land.json", JSON.stringify(feature) + "\n")])).toBeNull();
    await simon.decideSuggestion(id, "accepted");
    expect((await (await client(ANN)).suggestions())[0].status).toBe("accepted");
    expect(JSON.parse(mock.read("main", "content/regions/simon-land.json")!).properties.color).toBe("#112233");
  });

  it("lets the sender withdraw, and the reviewer clear a decided one, but not a pending one", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await expect((await client(SIMON)).removeSuggestion(id)).rejects.toThrow(/Only the person who sent/);
    await ann.removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
    await send(ann, "simon-land", ANN);
    await (await client(SIMON)).decideSuggestion(id, "declined");
    await (await client(SIMON)).removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
  });

  it("lets a region's new owner clear old decided proposals after an ownership transfer", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await (await client(SIMON)).decideSuggestion(id, "declined");
    // Transfer simon-land from SIMON to MANAGER (neither has editOthers).
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    await expect((await client(SIMON)).removeSuggestion(id)).rejects.toThrow(/Only the person who sent/);
    await (await client(MANAGER)).removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
  });

  it("checks the live region owner on getProposal and keeps KV metadata under 1024 bytes", async () => {
    const longId = "r".repeat(64);
    expect(await tryCommit(await client(OWNER), [put(`content/regions/${longId}.json`, region(longId, SIMON, OWNER))])).toBeNull();
    const ann = await client(ANN);
    // 160 4-byte emojis + escaped control chars would easily blow past KV's 1024-byte metadata limit without byte clipping.
    const heavyNote = "🎉\u0000\"".repeat(80);
    const heavyReason = "🗺️\u0007\\".repeat(60);
    await ann.suggest(longId, JSON.parse(region(longId, SIMON, ANN)), heavyNote);
    const id = `${longId}~${ANN.id}`;
    await (await client(SIMON)).decideSuggestion(id, "declined", heavyReason);
    const meta = kv.data.get(`p:${id}`);
    expect(new TextEncoder().encode(JSON.stringify(meta)).length).toBeLessThanOrEqual(1024);

    // After ownership transfer from SIMON to MANAGER, getProposal enforces the live owner.
    expect(await tryCommit(await client(OWNER), [put(`content/regions/${longId}.json`, region(longId, MANAGER, OWNER))])).toBeNull();
    await expect((await client(SIMON)).suggestion(id)).rejects.toThrow(/can't see/);
    const seenByMgr = await (await client(MANAGER)).suggestion(id);
    expect(seenByMgr.owner).toBe(MANAGER.id);
  });

  it("lets people who can edit a region propose too, but never decide their own", async () => {
    const bo = await client(BO);
    await send(bo, "simon-land", BO, "for Simon to check");
    const id = `simon-land~${BO.id}`;
    await expect(bo.decideSuggestion(id, "accepted")).rejects.toThrow(/your own suggestion/);
    await expect(bo.decideSuggestion(id, "declined")).rejects.toThrow(/your own suggestion/);
    // Others who may edit it can: the region's creator, and the owner.
    expect((await (await client(SIMON)).suggestions()).map((x) => x.id)).toContain(id);
    await (await client(SIMON)).decideSuggestion(id, "accepted");
    // The owner proposes on their own region; an editor decides.
    await send(await client(OWNER), "old-land", OWNER);
    const oid = `old-land~${OWNER.id}`;
    await expect((await client(OWNER)).decideSuggestion(oid, "accepted")).rejects.toThrow(/your own suggestion/);
    await (await client(BO)).decideSuggestion(oid, "declined");
    expect((await (await client(OWNER)).suggestions()).find((x) => x.id === oid)?.status).toBe("declined");
  });

  it("answers 501 where there's no key-value store", async () => {
    env.WAITING = undefined;
    await expect((await client(ANN)).suggestions()).rejects.toThrow(/aren't set up/);
  });
});

describe("reviewer comments", () => {
  it("lets anyone listed comment; the author and people who may edit the region see it, nothing reaches the repository", async () => {
    const before = head();
    const kv = env.WAITING as unknown as MemoryKV;
    const c = await (await client(ANN)).addComment("simon-land", "  border looks   off here ", 5.123456, -3);
    expect(c).toMatchObject({ region: "simon-land", text: "border looks off here", lon: 5.1235, lat: -3, owner: SIMON.id, status: "open", by: { login: ANN.login } });
    expect(head()).toBe(before);
    expect((await (await client(ANN)).comments("simon-land")).length).toBe(1);
    expect((await (await client(SIMON)).comments()).length).toBe(1);
    expect((await (await client(BO)).comments("simon-land")).length).toBe(1);
    expect((await (await client(MANAGER)).comments()).length).toBe(0);
    expect((await (await client(SIMON)).comments("ann-land")).length).toBe(0);
    // Reads never list: one get each.
    expect(kv.lists).toBe(0);
  });

  it("lets only editors of the region resolve, reopen; the author or an editor delete", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "hi", 1, 1);
    await expect((await client(ANN)).setCommentStatus(c.id, "resolved")).rejects.toThrow(/can't resolve/);
    const done = await (await client(SIMON)).setCommentStatus(c.id, "resolved");
    expect(done).toMatchObject({ status: "resolved", resolvedBy: SIMON.login });
    expect((await (await client(SIMON)).setCommentStatus(c.id, "open")).resolvedBy).toBeUndefined();
    await expect((await client(MANAGER)).removeComment(c.id)).rejects.toThrow(/Only the person/);
    await (await client(ANN)).removeComment(c.id);
    expect((await (await client(SIMON)).comments()).find((x) => x.id === c.id)).toBeUndefined();
    const d = await (await client(ANN)).addComment("simon-land", "again", 1, 1);
    await (await client(BO)).removeComment(d.id);
  });

  it("refuses empty text, missing regions, bad spots, strangers and more than 20 open", async () => {
    const ann = await client(ANN);
    await expect(ann.addComment("simon-land", "   ", 1, 1)).rejects.toThrow(/Write something/);
    await expect(ann.addComment("nope", "x", 1, 1)).rejects.toThrow(/no map/);
    await expect(ann.addComment("simon-land", "x", 999, 1)).rejects.toThrow(/spot/);
    await expect(ann.addComment("../x", "x", 1, 1)).rejects.toThrow(/Bad map/);
    expect((await ann.addComment("simon-land", "x".repeat(500), 1, 1)).text.length).toBe(240);
    for (let i = 0; i < 19; i++) await ann.addComment("simon-land", `c${i}`, 1, 1);
    await expect(ann.addComment("simon-land", "one too many", 1, 1)).rejects.toThrow(/20 open/);
    await expect(new GitHub(await session(STRANGER), REPO, API).comments()).rejects.toThrow();
  });

  it("prunes expired comments on read and blocks mutating them", async () => {
    const oldOpen = new Date(Date.now() - 181 * 86400_000).toISOString();
    const oldResolved = new Date(Date.now() - 15 * 86400_000).toISOString();
    const freshAt = new Date().toISOString();
    await kv.put(
      "comments",
      JSON.stringify([
        { id: "simon-land~00000001", region: "simon-land", by: ANN, at: oldOpen, text: "expired open", lon: 1, lat: 1, owner: SIMON.id, status: "open" },
        { id: "simon-land~00000002", region: "simon-land", by: ANN, at: freshAt, text: "expired resolved", lon: 1, lat: 1, owner: SIMON.id, status: "resolved", resolvedBy: SIMON.login, resolvedAt: oldResolved },
        { id: "simon-land~00000003", region: "simon-land", by: ANN, at: freshAt, text: "live", lon: 1, lat: 1, owner: SIMON.id, status: "open" },
      ]),
    );
    const list = await (await client(SIMON)).comments("simon-land");
    expect(list.map((c) => c.id)).toEqual(["simon-land~00000003"]);
    await expect((await client(SIMON)).setCommentStatus("simon-land~00000001", "resolved")).rejects.toThrow(/gone|expired/);
    await expect((await client(SIMON)).setCommentStatus("simon-land~00000002", "open")).rejects.toThrow(/gone|expired/);
    await expect((await client(ANN)).removeComment("simon-land~00000001")).rejects.toThrow(/gone|expired/);
  });

  it("prunes expired comments before checking total and per-person caps", async () => {
    const oldOpen = new Date(Date.now() - 181 * 86400_000).toISOString();
    const oldResolved = new Date(Date.now() - 15 * 86400_000).toISOString();
    const expired = Array.from({ length: 800 }, (_, i) => ({
      id: `simon-land~${i.toString(16).padStart(8, "0")}`,
      region: "simon-land",
      by: i < 20 ? ANN : BO,
      at: oldOpen,
      text: `old ${i}`,
      lon: 1,
      lat: 1,
      owner: SIMON.id,
      status: i < 20 ? "open" : "resolved",
      ...(i >= 20 ? { resolvedBy: SIMON.login, resolvedAt: oldResolved } : {}),
    }));
    await kv.put("comments", JSON.stringify(expired));
    const posted = await (await client(ANN)).addComment("simon-land", "fresh comment", 2, 3);
    expect(posted.text).toBe("fresh comment");
    const stored = JSON.parse((await kv.get("comments"))!) as { id: string }[];
    expect(stored.map((x) => x.id)).toEqual([posted.id]);
  });

  it("answers 501 where there's no key-value store", async () => {
    env.WAITING = undefined;
    await expect((await client(ANN)).comments()).rejects.toThrow(/aren't set up/);
  });
});

/* ── Security gaps: sign-in failures, empty permissions, access.json, big moves, big blobs, rate limits ── */

describe("admin API sign-in failures", () => {
  const NONCE = "f".repeat(24);
  const startState = async () => {
    const start = await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${NONCE}`);
    return new URL(start.headers.get("Location")!).searchParams.get("state")!;
  };
  /** The fragment the callback sends the admin page back with, or null when it didn't redirect there. */
  const fragment = (r: Response): URLSearchParams | null => {
    const loc = r.headers.get("Location");
    if (r.status !== 302 || !loc?.startsWith(`${ADMIN}#`)) return null;
    return new URLSearchParams(loc.slice(ADMIN.length + 1));
  };
  const callback = (state: string, code?: string, extra = "", upstream = mockFetch(mock)) =>
    handle(new Request(`${API}/auth/callback?state=${encodeURIComponent(state)}${code === undefined ? "" : `&code=${encodeURIComponent(code)}`}${extra}`), env, upstream);

  it("a cancelled sign-in (GitHub sends error=access_denied, no code) goes back with an error and no session", async () => {
    const r = await callback(await startState(), undefined, "&error=access_denied&error_description=denied");
    const f = fragment(r)!;
    expect(f.get("signin-error")).toMatch(/cancelled/);
    expect(f.get("nonce")).toBe(NONCE);
    expect(f.has("session")).toBe(false);
  });

  it("a code GitHub doesn't accept, or one used twice, signs nobody in", async () => {
    const state = await startState();
    const bad = fragment(await callback(state, "made-up-code"))!;
    expect(bad.get("signin-error")).toMatch(/didn't confirm/);
    expect(bad.has("session")).toBe(false);
    const code = mock.oauthCode("carto-ann");
    expect(fragment(await callback(state, code))!.has("session")).toBe(true);
    const again = fragment(await callback(state, code))!;
    expect(again.has("session")).toBe(false);
    expect(again.get("signin-error")).toMatch(/didn't confirm/);
  });

  it("GitHub failing to exchange the code, or to say who signed in, signs nobody in", async () => {
    const base = mockFetch(mock);
    const failing = (match: string, res: () => Response) => async (url: string, init?: RequestInit) => (url.includes(match) ? res() : base(url, init));
    for (const up of [
      failing("/login/oauth/access_token", () => new Response("down", { status: 502 })),
      failing("/login/oauth/access_token", () => new Response("not json", { status: 200 })),
    ]) {
      const f = fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", up))!;
      expect(f.get("signin-error")).toMatch(/didn't confirm/);
      expect(f.has("session")).toBe(false);
    }
    for (const up of [
      failing("api.github.com/user", () => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })),
      failing("api.github.com/user", () => new Response(JSON.stringify({ id: "5002", login: "carto-ann" }), { status: 200 })),
      failing("api.github.com/user", () => new Response(JSON.stringify({ id: 5002 }), { status: 200 })),
    ]) {
      const f = fragment(await callback(await startState(), mock.oauthCode("carto-ann"), "", up))!;
      expect(f.get("signin-error")).toMatch(/Couldn't read your GitHub account/);
      expect(f.has("session")).toBe(false);
    }
  });

  it("a missing or expired state is refused before anything reaches GitHub", async () => {
    let calls = 0;
    const base = mockFetch(mock);
    const counting = async (url: string, init?: RequestInit) => (calls++, base(url, init));
    const expired = await sign({ r: ADMIN, c: NONCE, exp: Math.floor(Date.now() / 1000) - 5 }, KEY);
    expect((await handle(new Request(`${API}/auth/callback?code=${mock.oauthCode("carto-ann")}`), env, counting)).status).toBe(400);
    expect((await callback(expired, mock.oauthCode("carto-ann"), "", counting)).status).toBe(400);
    expect(calls).toBe(0);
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

describe("admin API upload part size", () => {
  const BLOBS = `${API}/gh/repos/${REPO}/git/blobs`;
  const LIMIT = 16 * 1024 * 1024;
  const watched = () => {
    const base = mockFetch(mock);
    const blobs: string[] = [];
    const up = async (url: string, init?: RequestInit) => {
      if (url.endsWith("/git/blobs")) blobs.push(url);
      return base(url, init);
    };
    return { up, blobs };
  };

  it("refuses a blob that says it's too big before reading it", async () => {
    const { up, blobs } = watched();
    const r = await handle(new Request(BLOBS, { method: "POST", headers: { ...(await bearer(ANN)), "Content-Length": String(LIMIT + 1) }, body: "{}" }), env, up);
    expect(r.status).toBe(413);
    expect(blobs).toEqual([]);
  });

  it("refuses a blob over the limit that doesn't say its size, and passes one at the limit", async () => {
    const { up, blobs } = watched();
    const pad = (n: number) => JSON.stringify({ encoding: "utf-8", content: "x".repeat(n) });
    const overhead = pad(0).length;
    const stream = (s: string) => new Blob([s]).stream();
    const big = await handle(new Request(BLOBS, { method: "POST", headers: await bearer(ANN), body: stream(pad(LIMIT - overhead + 1)), duplex: "half" } as RequestInit), env, up);
    expect(big.status).toBe(413);
    expect(blobs).toEqual([]);
    const ok = await handle(new Request(BLOBS, { method: "POST", headers: await bearer(ANN), body: pad(LIMIT - overhead) }), env, up);
    expect(ok.status).toBeLessThan(300);
    expect(blobs).toHaveLength(1);
  });
});

describe("admin API rate-limit windows and the Cloudflare limiter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens again once the window has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const ip = "203.0.113.50";
    for (let i = 0; i < 20; i++) expect(await rateLimited(ip, "/auth/login")).toBe(false);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    // The other bucket for the same address is counted apart.
    expect(await rateLimited(ip, "/session")).toBe(false);
    vi.setSystemTime(new Date("2026-12-01T00:00:59.999Z"));
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
    vi.setSystemTime(new Date("2026-12-01T00:01:00Z"));
    // A fresh window: the full allowance again, then refused.
    for (let i = 0; i < 20; i++) expect(await rateLimited(ip, "/auth/login")).toBe(false);
    expect(await rateLimited(ip, "/auth/login")).toBe(true);
  });

  it("never counts a request without an address, and doesn't ask the limiter about it", async () => {
    let asked = 0;
    const limiter = { limit: async () => (asked++, { success: false }) };
    for (let i = 0; i < 30; i++) expect(await rateLimited(null, "/auth/login", limiter)).toBe(false);
    expect(asked).toBe(0);
    expect(rateLimitSize()).toBe(0);
  });

  it("asks the limiter per bucket and address, and the local limit still applies when it says yes", async () => {
    const keys: string[] = [];
    env.RATE_LIMITER = { limit: async ({ key }) => (keys.push(key), { success: true }) };
    const ip = { "CF-Connecting-IP": "203.0.113.51" };
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(302);
    expect((await call(`${API}/auth/login?return=${encodeURIComponent(ADMIN)}&nonce=${"n".repeat(24)}`, { headers: ip })).status).toBe(429);
    expect(keys[0]).toBe("api:203.0.113.51");
    expect(keys[1]).toBe("auth:203.0.113.51");
  });

  it("fails open when the Cloudflare limiter errors", async () => {
    env.RATE_LIMITER = {
      limit: async () => {
        throw new Error("limiter down");
      },
    };
    const ip = { "CF-Connecting-IP": "203.0.113.52" };
    expect((await call(`${API}/`, { headers: ip })).status).toBe(200);
    expect(await rateLimited("203.0.113.53", "/session", { limit: () => Promise.reject(new Error("down")) })).toBe(false);
  });
});

describe("review hardening: comments in the Durable Object, request sizes", () => {
  /** Durable Object storage that yields on every call, so ops that weren't applied one at a time would interleave. */
  class SlowStorage {
    data = new Map<string, unknown>();
    async get(key: string) {
      await new Promise((r) => setTimeout(r, 1));
      return this.data.get(key);
    }
    async put(key: string, value: string) {
      await new Promise((r) => setTimeout(r, 1));
      this.data.set(key, value);
    }
    async getAlarm() {
      return null;
    }
    async setAlarm() {}
  }
  let rooms: Map<string, { room: EditingRoom; storage: SlowStorage }>;
  const roomOf = (name: string) => {
    let r = rooms.get(name);
    if (!r) {
      const storage = new SlowStorage();
      const state = { storage, setWebSocketAutoResponse() {}, acceptWebSocket() {}, getWebSockets: () => [], getWebSocketAutoResponseTimestamp: () => null };
      r = { room: new EditingRoom(state, env), storage };
      rooms.set(name, r);
    }
    return r;
  };
  beforeEach(() => {
    (globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair ??= class {};
    rooms = new Map();
    env.EDITING_ROOM = { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: (req: Request) => roomOf(id as string).room.fetch(req) }) };
  });

  it("keeps every comment when people post at once, and the per-person cap holds", async () => {
    const ann = await client(ANN);
    const simon = await client(SIMON);
    const results = await Promise.allSettled([
      ...Array.from({ length: 25 }, (_, i) => ann.addComment("simon-land", `a${i}`, 1, 1)),
      ...Array.from({ length: 5 }, (_, i) => simon.addComment("simon-land", `s${i}`, 2, 2)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBe(25);
    expect(results.filter((r) => r.status === "rejected").every((r) => /20 open/.test(String((r as PromiseRejectedResult).reason)))).toBe(true);
    const all = await simon.comments("simon-land");
    expect(all.length).toBe(25);
    expect(all.filter((c) => c.by.login === ANN.login).length).toBe(20);
    // Nothing went to KV.
    expect(await kv.get("comments")).toBeNull();
  });

  it("never brings back a comment deleted while someone resolves it", async () => {
    const ann = await client(ANN);
    const simon = await client(SIMON);
    for (let i = 0; i < 5; i++) {
      const c = await ann.addComment("simon-land", `c${i}`, 1, 1);
      await Promise.allSettled([simon.setCommentStatus(c.id, "resolved"), ann.removeComment(c.id)]);
      expect((await simon.comments()).find((x) => x.id === c.id)).toBeUndefined();
    }
  });

  it("moves the old KV list over on first use and leaves the KV key alone", async () => {
    const legacy = [{ id: "simon-land~0000000a", region: "simon-land", by: ANN, at: new Date().toISOString(), text: "from KV", lon: 1, lat: 1, owner: SIMON.id, status: "open" }];
    await kv.put("comments", JSON.stringify(legacy));
    const simon = await client(SIMON);
    expect((await simon.comments()).map((c) => c.text)).toEqual(["from KV"]);
    const posted = await (await client(ANN)).addComment("simon-land", "new", 1, 1);
    expect((await simon.comments()).map((c) => c.id).sort()).toEqual([posted.id, "simon-land~0000000a"].sort());
    await simon.setCommentStatus("simon-land~0000000a", "resolved");
    expect(JSON.parse((await kv.get("comments"))!)).toEqual(legacy);
    // A later change to KV is never read again.
    await kv.put("comments", "[]");
    expect((await simon.comments()).length).toBe(2);
    expect(rooms.has("comments")).toBe(true);
    expect(rooms.get("editing")).toBeUndefined();
  });

  it("passes refusals from the Durable Object on with their status", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "hi", 1, 1);
    await expect((await client(ANN)).setCommentStatus(c.id, "resolved")).rejects.toThrow(/can't resolve/);
    await expect((await client(SIMON)).setCommentStatus("simon-land~ffffffff", "resolved")).rejects.toThrow(/gone/);
    await expect((await client(MANAGER)).removeComment(c.id)).rejects.toThrow(/Only the person/);
  });

  it("refuses JSON bodies over the cap, by Content-Length and while streaming, before parsing them", async () => {
    const hdr = { ...(await bearer(ANN)), "Content-Type": "application/json" };
    const huge = JSON.stringify({ region: "simon-land", text: "x".repeat(70 * 1024), lon: 1, lat: 1 });
    expect((await call(`${API}/comments`, { method: "POST", headers: hdr, body: huge })).status).toBe(413);
    expect((await call(`${API}/comments`, { method: "POST", headers: { ...hdr, "Content-Length": String(10 * 1024 * 1024) }, body: "{}" })).status).toBe(413);
    // No Content-Length: a stream that keeps going is cut off once it passes the cap.
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctl) {
        sent += 16 * 1024;
        if (sent > 4 * 1024 * 1024) ctl.close();
        else ctl.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const r = await call(`${API}/comments`, { method: "POST", headers: hdr, body: stream, duplex: "half" } as RequestInit);
    expect(r.status).toBe(413);
    expect(sent).toBeLessThan(256 * 1024);
    expect((await call(`${API}/prefs`, { method: "PUT", headers: hdr, body: JSON.stringify({ seed: "#123456", mode: "dark", pad: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/proposals/simon-land~${ANN.id}/declined`, { method: "POST", headers: hdr, body: JSON.stringify({ reason: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/gh/repos/${REPO}/git/refs/heads/main`, { method: "PATCH", headers: hdr, body: JSON.stringify({ sha: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/gh/repos/${REPO}/git/trees`, { method: "POST", headers: hdr, body: JSON.stringify({ base_tree: "x", tree: [], pad: "x".repeat(1100 * 1024) }) })).status).toBe(413);
    // Ordinary bodies still go through.
    expect((await call(`${API}/comments`, { method: "POST", headers: hdr, body: JSON.stringify({ region: "simon-land", text: "fine", lon: 1, lat: 1 }) })).status).toBe(201);
  });

  it("clips comment text the same way as before, without copying the whole string", () => {
    const old = (s: unknown) => {
      let t = typeof s === "string" ? [...s.trim().replace(/\s+/g, " ")].slice(0, 240).join("") : "";
      while (new TextEncoder().encode(t).length > 480) t = [...t].slice(0, -1).join("");
      return t;
    };
    const parts = ["a", "b", " ", "  ", "\n\t", "é", "あ", "😀", "\u00a0", "x".repeat(50)];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 500; i++) {
      const s = Array.from({ length: Math.floor(rnd() * 120) }, () => parts[Math.floor(rnd() * parts.length)]).join("");
      expect(cleanText(s)).toBe(old(s));
    }
    expect(cleanText(42)).toBe("");
    expect(cleanText(" ".repeat(2_000_000) + "end")).toBe("end");
    expect(cleanText("y".repeat(5_000_000)).length).toBe(240);
    expect(headCodePoints("😀😀😀", 2)).toBe("😀😀");
    expect(headCodePoints("ab", 5)).toBe("ab");
  });

  it("counts string lengths in code points in the generated validators", () => {
    const cats = (name: string) => ({ categories: [{ id: "f", name, regions: [] }] });
    expect(validateCategories(cats("😀".repeat(60)))).toBe(true);
    expect(validateCategories(cats("😀".repeat(61)))).toBe(false);
    expect(validateCategories(cats("x".repeat(2_000_000)))).toBe(false);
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

  it("moves comments to a region's new owner when it is transferred", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "check this", 1, 1);
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    expect((await (await client(MANAGER)).comments()).map((x) => x.id)).toEqual([c.id]);
    expect(await (await client(SIMON)).comments()).toEqual([]);
  });

  it("lists suggestions by who owns their region now", async () => {
    await (await client(ANN)).suggest("simon-land", JSON.parse(region("simon-land", SIMON, ANN)), "");
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    expect((await (await client(MANAGER)).suggestions()).map((x) => x.id)).toEqual([`simon-land~${ANN.id}`]);
    expect(await (await client(SIMON)).suggestions()).toEqual([]);
  });

  it("reads every page of the suggestions list", async () => {
    class PagedKV extends MemoryKV {
      async list(opts?: { prefix?: string; cursor?: string }) {
        this.lists++;
        const all = [...this.data].filter(([k]) => k.startsWith(opts?.prefix ?? "")).map(([name, metadata]) => ({ name, metadata }));
        const at = Number(opts?.cursor ?? 0);
        const done = at + 1 >= all.length;
        return { keys: all.slice(at, at + 1), list_complete: done, ...(done ? {} : { cursor: String(at + 1) }) };
      }
    }
    env.PROPOSALS = new PagedKV();
    const owner = await client(OWNER);
    expect(await tryCommit(owner, [put("content/regions/r1.json", region("r1", SIMON, OWNER)), put("content/regions/r2.json", region("r2", SIMON, OWNER))])).toBeNull();
    const ann = await client(ANN);
    for (const id of ["r1", "r2", "simon-land"]) await ann.suggest(id, JSON.parse(region(id, SIMON, ANN)), "");
    expect((await ann.suggestions()).length).toBe(3);
  });

  it("ends a live socket's authorization long before a 30-day session does", async () => {
    const seen: Request[] = [];
    env.EDITING_ROOM = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response("room")) }) };
    const token = await session(ANN, 30 * 24);
    await call(`${API}/editing/live`, { headers: { Upgrade: "websocket", Origin: new URL(ADMIN).origin, "Sec-WebSocket-Protocol": `presence, ${token}` } });
    const { exp } = JSON.parse(seen[0].headers.get("X-Editing-Actor")!) as { exp: number };
    expect(exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 15 * 60);
    expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("counts sign-ins against the stricter limiter binding when there is one", async () => {
    const used: string[] = [];
    const general = { limit: async () => (used.push("general"), { success: true }) };
    const auth = { limit: async () => (used.push("auth"), { success: false }) };
    expect(await rateLimited("203.0.113.90", "/auth/login", general, auth)).toBe(true);
    expect(await rateLimited("203.0.113.90", "/session", general, auth)).toBe(false);
    expect(await rateLimited("203.0.113.91", "/auth/login", general)).toBe(false);
    expect(used).toEqual(["auth", "general", "general"]);
  });
});
