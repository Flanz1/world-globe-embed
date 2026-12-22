/**
 * The App's own token and how the Worker reads files with it (worker/src/github.ts). A token GitHub takes back before its
 * time is replaced and the call made once more; the admin page signs people out on a 401, so GitHub's 401 never reaches
 * it. Files are asked for raw, and read as the same text as before. Setup: tests/worker-harness.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { GitHub, GitHubError } from "../src/admin/github.ts";
import { blobText, contentsText } from "../worker/src/github.ts";
import { handle } from "../worker/src/handler.ts";
import type { Upstream } from "../worker/src/types.ts";
import { mockFetch } from "../scripts/e2e/lib/mock-github.mjs";
import { ANN, API, REPO, SIMON, bearer, client, env, mock, put, region, session, tryCommit, useAdminApi } from "./worker-harness.ts";

useAdminApi();

/** GitHub as `mock`, giving out numbered tokens and refusing those in `refused`. */
let given = 0;
let refused: (token: string) => boolean;
let up: Upstream;
beforeEach(() => {
  given = 0;
  refused = () => false;
  const inner = mockFetch(mock) as Upstream;
  up = async (url, init) => {
    if (url.endsWith("/access_tokens")) return Response.json({ token: `ghs_${++given}`, expires_at: new Date(Date.now() + 3600_000).toISOString() }, { status: 201 });
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (auth.startsWith("Bearer ghs_") && refused(auth.slice(7))) return Response.json({ message: "Bad credentials" }, { status: 401 });
    return inner(url, init);
  };
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => handle(new Request(input, init), env, up)) as typeof fetch;
});
/** Puts a file in the repository's store: its blob SHA. */
const blob = async (b: Buffer): Promise<string> => {
  const r = await up(`https://api.github.com/repos/${REPO}/git/blobs`, { method: "POST", headers: { Authorization: "Bearer x" }, body: JSON.stringify({ content: b.toString("base64"), encoding: "base64" }) });
  return ((await r.json()) as { sha: string }).sha;
};
const refuse = (...tokens: string[]) => (refused = (t) => tokens.includes(t));

describe("an App token GitHub no longer takes", () => {
  it("is replaced, and reads and saves go through without anyone noticing", async () => {
    const gh = await client(SIMON);
    expect(given).toBe(1);
    refuse("ghs_1");
    expect(await gh.readText("content/regions/ann-land.json")).toBe(region("ann-land", ANN));
    expect(given).toBe(2);
    // The new one is kept.
    await gh.readText("content/regions/simon-land.json");
    expect(given).toBe(2);
    refuse("ghs_1", "ghs_2");
    expect(await tryCommit(gh, [put("content/regions/simon-land.json", region("simon-land", SIMON, SIMON, { color: "#112233" }))])).toBeNull();
    expect(given).toBe(3);
  });

  it("is replaced once for all the reads that were refused together", async () => {
    await client(SIMON);
    const sha = await blob(Buffer.from("one file"));
    refuse("ghs_1");
    let calls = 0;
    const counting: Upstream = (url, init) => (calls++, up(url, init));
    const texts = await Promise.all(Array.from({ length: 6 }, () => blobText(env, counting, sha)));
    expect(new Set(texts)).toEqual(new Set(["one file"]));
    expect(given).toBe(2);
    // Six refused, six again, and the installation and the token once.
    expect(calls).toBe(14);
  });

  it("answers 502 when a new token is refused too, so the page doesn't sign the person out", async () => {
    const gh = await client(SIMON);
    refused = () => true;
    const e = await gh.readText("content/regions/ann-land.json").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GitHubError);
    expect(e).toMatchObject({ status: 502, message: expect.stringMatching(/GitHub refused the admin API's access/) });
    for (const [method, path, body] of [["GET", `/gh/repos/${REPO}/git/ref/heads/main`, null], ["PATCH", `/gh/repos/${REPO}/git/refs/heads/main`, { sha: "a".repeat(40) }]] as const) {
      // Asked directly: the page itself sends a read that got a 502 again.
      given = 0;
      const r = await fetch(`${API}${path}`, { method, headers: await bearer(SIMON), ...(body ? { body: JSON.stringify(body) } : {}) });
      expect(r.status, path).toBe(502);
      // The refused token was dropped before, so: one new token, and once more, not for ever.
      expect(given, path).toBe(2);
    }
  });

  it("still answers 401 for a session that is wrong or has run out", async () => {
    for (const token of ["nonsense", await session(SIMON, -1)]) {
      const r = await fetch(`${API}/gh/repos/${REPO}/git/ref/heads/main`, { headers: { Authorization: `Bearer ${token}` } });
      expect(r.status).toBe(401);
    }
    await expect(new GitHub("nonsense", REPO, API).whoAmI()).rejects.toMatchObject({ status: 401 });
    expect(given).toBe(0);
  });
});

describe("reading files from GitHub", () => {
  const bytes: [string, Buffer][] = [
    ["plain", Buffer.from('{"a":1}\n')],
    ["other scripts and emoji", Buffer.from("Ærthos, Привет, 地図 🗺️\n")],
    ["a byte order mark", Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d])],
    ["bytes that aren't UTF-8", Buffer.from([0x22, 0xff, 0xc3, 0x28, 0xe2, 0x82, 0x22])],
    ["nothing", Buffer.alloc(0)],
    ["a big map", Buffer.from(JSON.stringify(Array.from({ length: 30_000 }, (_, i) => [i / 7, "é"])))],
  ];
  /** How the Worker read a file before: GitHub's base64, decoded. */
  const before = (b: Buffer) => new TextDecoder().decode(Uint8Array.from(atob(b.toString("base64")), (c) => c.charCodeAt(0)));

  it.each(bytes)("reads a blob and a file's contents as the same text as ever: %s", async (_, b) => {
    const sha = await blob(b);
    expect(await blobText(env, up, sha)).toBe(before(b));
    // GitHub breaks its base64 into lines.
    const content = b.toString("base64").replace(/.{60}/g, "$&\n");
    expect(await contentsText(env, up, { sha, content, encoding: "base64" })).toBe(before(b));
  });

  it("asks for the file itself, and passes on GitHub's reason when there is none", async () => {
    const accepts: (string | null)[] = [];
    const noting: Upstream = (url, init) => {
      if (url.includes("/git/blobs/")) accepts.push(new Headers(init?.headers).get("accept"));
      return up(url, init);
    };
    await expect(blobText(env, noting, "0".repeat(40))).rejects.toMatchObject({ status: 404, message: "Not Found" });
    expect(accepts).toEqual(["application/vnd.github.raw+json"]);
  });
});
