/**
 * The admin API's GitHub proxy (worker/src/gh-proxy.ts): reads (big files through their blobs), the tree, blob and
 * commit routes, branch moves (fast forward only, credited to the person asking) and the upload part size.
 * Setup: tests/worker-harness.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { handle, resetCaches } from "../worker/src/handler.ts";
import { MockGitHub, mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { ANN, API, OWNER, REPO, bearer, call, client, env, fixture, head, mock as freshMock, put, region, session, useAdminApi } from "./worker-harness.ts";

useAdminApi();
// One test here swaps in a mock GitHub of its own, so this file keeps its own binding, set to each test's fresh mock.
let mock: MockGitHub;
beforeEach(() => {
  mock = freshMock;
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

describe("admin API hardening", () => {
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
