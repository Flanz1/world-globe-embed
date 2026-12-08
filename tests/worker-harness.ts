/**
 * What the admin API tests (tests/worker-*.test.ts) share: the real Worker handler in front of an in-memory GitHub
 * (scripts/e2e/lib/mock-github.mjs), driven by the admin page's own GitHub client. The people on the admin list, the
 * fixture repository and its regions, and helpers that call the API and make commits as the admin page does.
 *
 * A test file calls `useAdminApi()` once at its top. Before each test that resets the Worker's caches and rate limits,
 * makes a fresh repository (`mock`), key-value store (`kv`) and `env`, and points `fetch()` at the handler, so the
 * admin page's client talks to the API, which talks to the mock. `mock`, `kv` and `env` are live bindings: read them
 * inside a test, never at a file's top level.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, expect } from "vitest";
import { GitHub, type FileChange } from "../src/admin/github.ts";
import type { AccessFile } from "../src/shared/access.ts";
import { handle, resetCaches, type Env, type KV } from "../worker/src/handler.ts";
import { sign } from "../worker/src/crypto.ts";
import { resetRateLimits } from "../worker/src/ratelimit.ts";
import { MockGitHub, mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { tempDir } from "./temp.ts";

export const REPO = "Flanz1/world-globe-embed";
export const API = "https://admin-api.test";
export const ADMIN = "https://flanz1.github.io/world-globe-embed/admin/";
export const OWNER = { id: 45669787, login: "Flanz1" };
export const SIMON = { id: 138310181, login: "LoopSimon" };
export const ANN = { id: 5002, login: "carto-ann" }; // Contributor
export const BO = { id: 5003, login: "drafter-bo" }; // Editor
export const MANAGER = { id: 5001, login: "e2e-user" }; // Create maps + Manage users, no maps
export const NAMER = { id: 5005, login: "namer-nia" }; // Create + change region ids
export const CURATOR = { id: 5004, login: "curator-cy" }; // Create + edit others' + delete others'
export const STRANGER = { id: 7777, login: "stranger" };

export const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

export class MemoryKV implements KV {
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

export const region = (id: string, createdBy?: { id: number; login: string }, updatedBy = createdBy, extra: Record<string, unknown> = {}) =>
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

export const ACCESS: AccessFile = {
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

export function fixture(): string {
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

export let mock: MockGitHub;
export let kv: MemoryKV;
export let env: Env;
export const KEY = "k".repeat(40);

/** A fresh repository, key-value store and Env before each test of the calling file, with fetch() pointed at the handler. */
export function useAdminApi(): void {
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
}

export const session = (a: { id: number; login: string }, hours = 1) => sign({ ...a, exp: Math.floor(Date.now() / 1000) + hours * 3600 }, KEY);
export async function client(a: { id: number; login: string }): Promise<GitHub> {
  const gh = new GitHub(await session(a), REPO, API);
  await gh.whoAmI();
  return gh;
}
export const call = async (url: string, init: RequestInit = {}) => handle(new Request(url, init), env, mockFetch(mock));
export const head = () => mock.refs.get("main");

/** One commit through the client, as the admin page makes it; resolves to the refusal message, or null when it landed. */
export async function tryCommit(gh: GitHub, changes: FileChange[]): Promise<string | null> {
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
export const put = (p: string, content: string): FileChange => ({ path: p, content });
export const del = (p: string): FileChange => ({ path: p, content: "", delete: true });

export const bearer = async (a: { id: number; login: string }) => ({ Authorization: `Bearer ${await session(a)}` });
