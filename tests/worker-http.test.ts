/**
 * The admin API's request handling (worker/src/http.ts, through the router): bad percent-encoding in a path and JSON
 * bodies that aren't JSON, are null, not objects or too big answer 400 or 413, never 500; and what an unexpected error logs.
 * Setup: tests/worker-harness.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handle } from "../worker/src/handler.ts";
import { ANN, API, MANAGER, REPO, SIMON, bearer, call, client, env, region, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API hardening", () => {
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
    // Bodies that aren't JSON, or are null or not an object, return 400, never 500 (and never read as {}).
    await (await client(ANN)).suggest("simon-land", JSON.parse(region("simon-land", SIMON, ANN)), "note");
    for (const bad of ["null", "[]", "123", '"str"', "", "not json", "{"]) {
      expect((await call(`${API}/proposals`, { method: "POST", headers: annHdr, body: bad })).status, bad).toBe(400);
      for (const [method, url, hdr] of [
        ["POST", `${API}/comments`, annHdr],
        ["POST", `${API}/proposals/simon-land~${ANN.id}/declined`, simonHdr],
        ["POST", `${API}/gh/repos/${REPO}/git/trees`, annHdr],
        ["POST", `${API}/gh/repos/${REPO}/git/commits`, annHdr],
        ["PATCH", `${API}/gh/repos/${REPO}/git/refs/heads/main`, annHdr],
      ] as const) {
        const r = await call(url, { method, headers: hdr, body: bad });
        expect(r.status, `${method} ${url} ${JSON.stringify(bad)}`).toBe(400);
        expect(((await r.json()) as { message: string }).message).toMatch(/^That request isn't (JSON|a JSON object)\.$/);
      }
    }
    // The refused decline left the suggestion as it was; with an object it goes through.
    expect((await (await client(SIMON)).suggestion(`simon-land~${ANN.id}`)).status).toBe("pending");
    const dec = await call(`${API}/proposals/simon-land~${ANN.id}/declined`, { method: "POST", headers: simonHdr, body: JSON.stringify({ reason: "" }) });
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

describe("unexpected errors", () => {
  const SECRET = "ghs_0123456789abcdefSECRET";
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  /** GET /session with an upstream that throws `thrown`: the response, and every console.error call. */
  const fail = async (thrown: unknown) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await handle(new Request(`${API}/session`, { headers: await bearer(ANN) }), env, async () => {
      throw thrown;
    });
    return { r, calls: logged.mock.calls };
  };

  it("answers 500 and always logs the error's name with a fixed prefix, never its message", async () => {
    vi.stubEnv("ADMIN_API_DEBUG", "");
    const { r, calls } = await fail(new TypeError(`fetch failed for https://api.github.com/?token=${SECRET}`));
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ message: "The admin API hit an unexpected error." });
    expect(calls).toEqual([["admin API: unexpected error:", "TypeError"]]);
    expect(JSON.stringify(calls)).not.toContain(SECRET);
  });

  it("logs the type of something thrown that isn't an Error", async () => {
    vi.stubEnv("ADMIN_API_DEBUG", "");
    const { r, calls } = await fail(SECRET);
    expect(r.status).toBe(500);
    expect(calls).toEqual([["admin API: unexpected error:", "string"]]);
  });

  it("still prints the whole error when ADMIN_API_DEBUG is set (local runs)", async () => {
    vi.stubEnv("ADMIN_API_DEBUG", "1");
    const e = new RangeError("details");
    const { calls } = await fail(e);
    expect(calls).toEqual([["admin API: unexpected error:", "RangeError"], [e]]);
  });
});
