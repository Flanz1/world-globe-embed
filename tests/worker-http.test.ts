/**
 * The admin API's request handling (worker/src/http.ts, through the router): bad percent-encoding in a path and JSON
 * bodies that are null, not objects or too big answer 400, 413 or 422, never 500. Setup: tests/worker-harness.ts.
 */
import { describe, expect, it } from "vitest";
import { ANN, API, MANAGER, REPO, SIMON, bearer, call, client, region, useAdminApi } from "./worker-harness.ts";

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
