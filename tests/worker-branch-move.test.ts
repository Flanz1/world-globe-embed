/**
 * Moving the branch (worker/src/gh-proxy.ts PATCH, worker/src/review.ts) reads the commit from GitHub, several reads at a
 * time. What must hold however they are scheduled: a request stays under the subrequest limit, a read that fails lets
 * nothing through and leaves no unhandled rejection, and the refusals are the same ones in the same order.
 * Setup: tests/worker-harness.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handle, resetCaches } from "../worker/src/handler.ts";
import type { Upstream } from "../worker/src/types.ts";
import { mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { ACCESS, ANN, API, BO, OWNER, REPO, SIMON, bearer, call, client, env, head, mock, put, region, tryCommit, useAdminApi } from "./worker-harness.ts";

useAdminApi();

/** What Cloudflare's free plan allows one request to fetch. */
const SUBREQUESTS = 50;
type Who = typeof OWNER;
const ids = (n: number) => Array.from({ length: n }, (_, i) => `map-${i}`);
const file = (id: string) => `content/regions/${id}.json`;

/** A commit on the head made through the API as the admin page makes it, but not on the branch yet: its SHA. */
async function commitOf(who: Who, files: Record<string, string | null>): Promise<string> {
  const go = async (method: string, p: string, body?: unknown) => {
    const r = await call(`${API}/gh/repos/${REPO}${p}`, { method, headers: await bearer(who), ...(body ? { body: JSON.stringify(body) } : {}) });
    const v = (await r.json()) as { sha: string; tree: { sha: string } };
    expect(r.ok, JSON.stringify(v)).toBe(true);
    return v;
  };
  const tree = [];
  for (const [path, text] of Object.entries(files))
    tree.push({ path, mode: "100644", type: "blob", sha: text === null ? null : (await go("POST", "/git/blobs", { content: Buffer.from(text).toString("base64"), encoding: "base64" })).sha });
  const base = head()!;
  const t = await go("POST", "/git/trees", { base_tree: (await go("GET", `/git/commits/${base}`)).tree.sha, tree });
  return (await go("POST", "/git/commits", { message: "x", tree: t.sha, parents: [base] })).sha;
}

/** Asks to put `sha` on the branch from a Worker instance with nothing cached: the slowest case, and the one with most requests. */
async function move(who: Who, sha: string, up: Upstream) {
  resetCaches();
  const r = await handle(new Request(`${API}/gh/repos/${REPO}/git/refs/heads/main`, { method: "PATCH", headers: await bearer(who), body: JSON.stringify({ sha }) }), env, up);
  return { status: r.status, body: (await r.json()) as { message?: string; errors?: string[] } };
}

/** GitHub, with every request noted. */
function counted(inner = mockFetch(mock) as Upstream) {
  const asked: string[] = [];
  const up: Upstream = (url, init) => {
    asked.push(`${init?.method ?? "GET"} ${url.replace("https://api.github.com", "").replace(`/repos/${REPO}`, "")}`);
    return inner(url, init);
  };
  return { up, asked };
}

/** The maps `ids` on the branch, made by `by`. */
const seed = async (by: Who, list: string[]) => {
  for (let i = 0; i < list.length; i += 32) expect(await tryCommit(await client(OWNER), list.slice(i, i + 32).map((id) => put(file(id), region(id, by, OWNER))))).toBeNull();
};
const edited = (who: Who, by: Who, list: string[]) => Object.fromEntries(list.map((id) => [file(id), region(id, by, who, { color: "#123456" })]));

const unhandled: unknown[] = [];
const note = (e: unknown) => void unhandled.push(e);
beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", note);
});
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 5));
  process.off("unhandledRejection", note);
  expect(unhandled).toEqual([]);
});

describe("a branch move's GitHub requests", () => {
  it.each([
    ["an editor's biggest save", BO, 16],
    ["the owner's biggest save", OWNER, 32],
  ])("%s stays under the subrequest limit, and asks for nothing twice", async (_, who, n) => {
    await seed(SIMON, ids(n));
    const sha = await commitOf(who, edited(who, SIMON, ids(n)));
    const { up, asked } = counted();
    expect(await move(who, sha, up)).toMatchObject({ status: 200 });
    expect(head()).toBe(sha);
    expect(asked.length).toBeLessThanOrEqual(SUBREQUESTS);
    expect(asked.filter((a, i) => asked.indexOf(a) !== i)).toEqual([]);
  });

  it("waits for GitHub a few times, not once per map", async () => {
    await seed(SIMON, ids(16));
    const sha = await commitOf(BO, edited(BO, SIMON, ids(16)));
    // GitHub answers what is waiting only once nothing more is asked: each round is one wait of a real save.
    const inner = mockFetch(mock) as Upstream;
    let waiting: (() => void)[] = [];
    let rounds = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const up: Upstream = async (url, init) => {
      await new Promise<void>((go) => {
        waiting.push(go);
        clearTimeout(timer);
        timer = setTimeout(() => {
          rounds++;
          const all = waiting;
          waiting = [];
          for (const f of all) f();
        }, 8);
      });
      return inner(url, init);
    };
    expect(await move(BO, sha, up)).toMatchObject({ status: 200 });
    expect(rounds).toBeLessThanOrEqual(16);
  });
});

describe("a branch move whose reads fail", () => {
  it.each([
    ["GitHub answers 500", async () => new Response(JSON.stringify({ message: "boom" }), { status: 500 })],
    ["the connection drops", async () => Promise.reject(new TypeError("network lost"))],
    ["the answer isn't what was asked for", async () => new Response("{}", { status: 200 })],
  ])("is refused whichever read it is (%s)", async (_, broken) => {
    await seed(SIMON, ids(9));
    const sha = await commitOf(BO, edited(BO, SIMON, ids(9)));
    const before = head();
    const clean = counted(async (url, init) => (init?.method === "PATCH" ? new Response("{}", { status: 422 }) : mockFetch(mock)(url, init)));
    await move(BO, sha, clean.up);
    const reads = clean.asked.filter((a) => a.startsWith("GET"));
    expect(reads.length).toBeGreaterThan(25);
    for (const read of reads) {
      const inner = mockFetch(mock) as Upstream;
      const { up, asked } = counted((url, init) => (`GET ${url}`.endsWith(read.slice(4)) && init?.method !== "PATCH" ? broken() : inner(url, init)));
      const r = await move(BO, sha, up).catch((e: Error) => ({ status: 0, body: { message: e.message } }));
      expect(r.status, read).not.toBe(200);
      expect(asked.filter((a) => a.startsWith("PATCH")), read).toEqual([]);
      expect(head(), read).toBe(before);
    }
    // The same commit goes through once GitHub answers again.
    expect(await move(BO, sha, counted().up)).toMatchObject({ status: 200 });
  });

  it("is refused when every read of a map fails at once", async () => {
    await seed(SIMON, ids(9));
    const sha = await commitOf(BO, edited(BO, SIMON, ids(9)));
    const inner = mockFetch(mock) as Upstream;
    const { up, asked } = counted((url, init) => (url.includes("/git/blobs/") ? Promise.reject(new TypeError("network lost")) : inner(url, init)));
    const r = await move(BO, sha, up).catch(() => ({ status: 0 }));
    expect(r.status).not.toBe(200);
    expect(asked.filter((a) => a.startsWith("PATCH"))).toEqual([]);
  });

  it("says what went wrong with the head first when the commit can't be read either", async () => {
    const sha = await commitOf(BO, { [file("simon-land")]: region("simon-land", SIMON, BO) });
    const inner = mockFetch(mock) as Upstream;
    const up: Upstream = async (url, init) => {
      if (url.endsWith(`/git/commits/${sha}`)) return Response.json({ message: "no commit" }, { status: 503 });
      if (!url.endsWith("/git/ref/heads/main")) return inner(url, init);
      await new Promise((r) => setTimeout(r, 10));
      return Response.json({ message: "no head" }, { status: 500 });
    };
    expect(await move(BO, sha, up)).toMatchObject({ status: 500, body: { message: "no head" } });
  });
});

describe("a branch move's refusals", () => {
  /** GitHub answering in turn after the given times (ms), so what is asked for together comes back in any order. */
  const jittery = (delays: number[]): Upstream => {
    const inner = mockFetch(mock) as Upstream;
    let i = 0;
    return async (url, init) => {
      await new Promise((r) => setTimeout(r, delays[i++ % delays.length]));
      return inner(url, init);
    };
  };
  const ORDERS = [[0], [12, 9, 6, 3, 0], [0, 3, 6, 9, 12], [0, 15, 1, 7]];

  it("lists what is wrong with each file in the commit's order, whichever read comes back first", async () => {
    await seed(SIMON, ids(8));
    // Contributor Ann may change none of these; two are broken in other ways.
    const files = { ...edited(ANN, SIMON, ids(8)), [file("map-2")]: "{", [file("map-5")]: region("other", SIMON, ANN), [file("ann-land")]: region("ann-land", ANN, ANN, { color: 5 }) };
    const sha = await commitOf(ANN, files);
    const answers = [];
    for (const d of ORDERS) answers.push(await move(ANN, sha, jittery(d)));
    expect(answers[0].status).toBe(403);
    expect(answers[0].body.errors!.length).toBeGreaterThanOrEqual(9);
    // ann-land sorts before the maps, so its schema error is the first.
    expect(answers[0].body.errors![0]).toMatch(/ann-land\.json.*schema/);
    expect(answers[0].body.errors!.map((e) => /map-\d/.exec(e)?.[0]).filter(Boolean)).toEqual(ids(8));
    for (const a of answers) expect(a).toEqual(answers[0]);
  });

  it("gives the first reason when several apply: not on the head, then someone else's commit, then its files", async () => {
    const sha = await commitOf(BO, { [file("simon-land")]: "{" });
    const refused = async (who: Who) => {
      const said = new Set<string>();
      for (const d of ORDERS) said.add((await move(who, sha, jittery(d))).body.message!);
      return [...said];
    };
    expect(await refused(BO)).toEqual(["content/regions/simon-land.json isn't valid JSON (a map file must be a JSON object)."]);
    expect(await refused(SIMON)).toEqual(["That commit isn't credited to you, so it can't be put on the branch."]);
    mock.externalWrite("main", "content/slots.json", "{}\n");
    expect(await refused(SIMON)).toEqual(["Update is not a fast forward"]);
  });

  it("reads who may do what at the head being built on, also when that read is the last to come back", async () => {
    await seed(SIMON, ids(3));
    // Bo's commit, made while he was an editor, put on top of a head whose list no longer has him as one.
    const less = JSON.stringify({ ...ACCESS, users: ACCESS.users.map((u) => (u.id === BO.id ? { ...u, permissions: ["regions"] } : u)) }) + "\n";
    mock.externalWrite("main", "content/access.json", less);
    const sha = await commitOf(BO, edited(BO, SIMON, ids(3)));
    const inner = mockFetch(mock) as Upstream;
    const late: Upstream = async (url, init) => {
      if (url.includes("/contents/content/access.json")) await new Promise((r) => setTimeout(r, 40));
      return inner(url, init);
    };
    const r = await move(BO, sha, late);
    expect(r.status).toBe(403);
    expect(r.body.errors).toHaveLength(3);
    expect(head()).not.toBe(sha);
  });

  it("is refused as off the list, not with GitHub's error, when the commit's files can't be read either", async () => {
    const sha = await commitOf(BO, { [file("simon-land")]: region("simon-land", SIMON, BO) });
    const inner = mockFetch(mock) as Upstream;
    let lists = 0;
    // Listed when the request comes in, taken off by the time the branch is about to move.
    const up: Upstream = async (url, init) => {
      if (url.includes("/git/trees/")) throw new TypeError("network lost");
      const r = await inner(url, init);
      if (!url.includes("/contents/content/access.json") || !lists++) return r;
      const b = (await r.json()) as Record<string, unknown>;
      return Response.json({ ...b, content: Buffer.from(JSON.stringify({ users: [] })).toString("base64") });
    };
    expect(await move(BO, sha, up)).toMatchObject({ status: 403, body: { message: "drafter-bo isn't on the admin list any more." } });
  });
});
