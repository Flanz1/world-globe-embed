import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHub, GitHubError, isSignedOut, retrying } from "../src/admin/github.ts";
import { loadParsed, type Parsed } from "../src/admin/helpers.ts";

/**
 * A read that fails for a passing reason (src/admin/github.ts) is sent again before anyone hears of it. One file that
 * still can't be downloaded is marked as unread (src/admin/helpers.ts loadParsed): not a broken file.
 */
const REPO = "o/r";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
/** Answers each request with the next of `answers` (the last one again and again), and counts them. */
function fakeFetch(...answers: (() => Response)[]) {
  const f = vi.fn(async () => (answers.length > 1 ? answers.shift()! : answers[0])());
  vi.stubGlobal("fetch", f);
  return f;
}
const gh = () => new GitHub("token", REPO, "https://api.test");
/** Waits for `p` while running the pauses between tries at once. */
async function settle<T>(p: Promise<T>): Promise<T | Error> {
  const done = p.catch((e: unknown) => e as Error);
  await vi.runAllTimersAsync();
  return done;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("reads that fail for a passing reason", () => {
  it("go again: a 502, then a dropped connection, then the answer", async () => {
    const f = fakeFetch(
      () => answer(502, { message: "Bad gateway" }),
      () => {
        throw new TypeError("Failed to fetch");
      },
      () => answer(200, { encoding: "base64", content: b64("hello") }),
    );
    expect(await settle(gh().readBlob("a".repeat(40)))).toBe("hello");
    expect(f).toHaveBeenCalledTimes(3);
  });

  it("give up with the reason after three tries", async () => {
    const f = fakeFetch(() => answer(502, { message: "Bad gateway" }));
    const e = await settle(gh().readBlob("a".repeat(40)));
    expect([(e as GitHubError).status, (e as Error).message]).toEqual([502, "Bad gateway"]);
    expect(f).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403, 404, 422, 429])("are asked only once when the answer is a %i", async (status) => {
    const f = fakeFetch(() => answer(status, { message: "No" }));
    expect(await settle(gh().readText("content/slots.json"))).toBeInstanceOf(GitHubError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a write is never repeated by itself", async () => {
    const f = fakeFetch(() => answer(502, { message: "Bad gateway" }));
    expect(await settle(gh().dismissWaiting(1))).toBeInstanceOf(GitHubError);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("an upload that asks for it still waits out a rate limit", async () => {
    let n = 0;
    expect(await settle(retrying(async () => (++n < 3 ? Promise.reject(new GitHubError(429, "Slow down")) : n)))).toBe(3);
  });

  it("a 401 still ends the session", async () => {
    fakeFetch(() => answer(401, {}));
    const client = gh();
    const out = vi.fn();
    client.onSignedOut = out;
    expect(isSignedOut(await settle(client.readText("content/slots.json")))).toBe(true);
    expect(out).toHaveBeenCalledTimes(1);
  });
});

describe("a content file that can't be downloaded", () => {
  const file = (id: string, sha: string) => ({ name: `${id}.json`, path: `content/pins/${id}.json`, sha, type: "file" });
  const parse = (text: string): Parsed<{ n: number }> => {
    const feature = JSON.parse(text) as { n: number };
    return { feature };
  };
  /** Serves blobs by SHA; "down" fails, as a download that didn't make it does. */
  const blobs = (byName: Record<string, string>) =>
    ({ readBlob: async (sha: string) => (sha === "down" ? Promise.reject(new GitHubError(502, "Bad gateway")) : byName[sha]) }) as unknown as GitHub;

  it("is marked unread, unlike a broken one, and is asked for again by the next load", async () => {
    const cache = new Map<string, Parsed<{ n: number }>>();
    const files = [file("fine", "ok"), file("gone", "down"), file("odd", "bad")];
    const got = await loadParsed(blobs({ ok: '{"n":1}', bad: "{" }), "content/pins", files, cache, parse, "Not a pin.");
    expect(got.map((e) => [e.id, e.feature, !!e.unread])).toEqual([
      ["fine", { n: 1 }, false],
      ["gone", null, true],
      ["odd", null, false],
    ]);
    expect(got[1].problem).toMatch(/couldn't be downloaded \(Bad gateway\)/);
    expect(got[2].problem).toBe("Not a pin.");
    const again = await loadParsed({ readBlob: async (sha: string) => (expect(sha).toBe("down"), '{"n":2}') } as unknown as GitHub, "content/pins", files, cache, parse, "Not a pin.");
    expect(again[1]).toMatchObject({ id: "gone", feature: { n: 2 } });
    expect(again[1].unread).toBeUndefined();
  });
});
