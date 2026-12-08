/**
 * Admin API signing (worker/src/crypto.ts): session and state tokens (sign / verify: the round trip, tampering, expiry,
 * a wrong key, malformed tokens), base64url, the PKCS#1 to PKCS#8 wrapping and the GitHub App's JWT.
 */
import { createHmac, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appJwt, b64url, fromB64url, nonce, pkcs1ToPkcs8, sign, verify } from "../worker/src/crypto.ts";
import { PEM, privateKey } from "./worker-harness.ts";

describe("admin API sign-in", () => {
  it("signs App requests with a JWT GitHub accepts (PKCS#1 key)", async () => {
    const jwt = await appJwt("123", PEM, 1_700_000_000);
    const [h, b, s] = jwt.split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(b)))).toEqual({ iat: 1_700_000_000 - 60, exp: 1_700_000_000 + 540, iss: "123" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${b}`);
    expect(v.verify(privateKey, Buffer.from(fromB64url(s)))).toBe(true);
  });
});

describe("session and state tokens (sign / verify)", () => {
  const KEY = "s".repeat(40);
  const NOW = 1_700_000_000;
  const payload = { id: 5002, login: "carto-ann", m: 1, exp: NOW + 3600 };
  /** A token whose MAC is right for `body` (the base64url text before the dot), made without sign(). */
  const macOf = (body: string, key = KEY) => `${body}.${b64url(new Uint8Array(createHmac("sha256", key).update(body).digest()))}`;

  it("round-trips the payload: base64url JSON, a dot, a base64url HMAC-SHA256 of the first part", async () => {
    const t = await sign(payload, KEY);
    expect(t).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    expect(t).toBe(macOf(b64url(JSON.stringify(payload))));
    expect(await verify(t, KEY, NOW)).toEqual(payload);
  });

  it("refuses a token whose payload or MAC was changed", async () => {
    const t = await sign(payload, KEY);
    const [body, mac] = t.split(".");
    // Another payload under the old MAC (a different person, a later expiry).
    expect(await verify(`${b64url(JSON.stringify({ ...payload, id: 45669787 }))}.${mac}`, KEY, NOW)).toBeNull();
    expect(await verify(`${b64url(JSON.stringify({ ...payload, exp: 9e9 }))}.${mac}`, KEY, NOW)).toBeNull();
    // One character of the MAC changed, well inside it (the last one carries spare bits).
    const at = 10;
    expect(await verify(`${body}.${mac.slice(0, at)}${mac[at] === "A" ? "B" : "A"}${mac.slice(at + 1)}`, KEY, NOW)).toBeNull();
    // Malformed: no MAC, a short or long MAC, a third part, characters outside base64url.
    for (const bad of [body, `${body}.`, `${body}.${mac.slice(1)}`, `${body}.${mac}A`, `${t}.x`, `${body}+.${mac}`, "", "."]) expect(await verify(bad, KEY, NOW), bad).toBeNull();
  });

  it("refuses a token at or after its exp, and one with no numeric exp", async () => {
    const t = await sign(payload, KEY);
    expect(await verify(t, KEY, payload.exp - 1)).toEqual(payload);
    expect(await verify(t, KEY, payload.exp)).toBeNull();
    expect(await verify(t, KEY, payload.exp + 1)).toBeNull();
    expect(await verify(macOf(b64url(JSON.stringify({ id: 1 }))), KEY, NOW)).toBeNull();
    expect(await verify(macOf(b64url(JSON.stringify({ id: 1, exp: String(NOW + 60) }))), KEY, NOW)).toBeNull();
  });

  it("refuses a token signed with another key, and a correctly signed body that isn't JSON", async () => {
    expect(await verify(await sign(payload, "x".repeat(40)), KEY, NOW)).toBeNull();
    expect(await verify(await sign(payload, KEY), "x".repeat(40), NOW)).toBeNull();
    expect(await verify(macOf(b64url("not json")), KEY, NOW)).toBeNull();
  });

  it("uses the current time when none is given", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await verify(await sign({ exp: now + 60 }, KEY), KEY)).toEqual({ exp: now + 60 });
    expect(await verify(await sign({ exp: now - 1 }, KEY), KEY)).toBeNull();
  });
});

describe("base64url, key wrapping and nonces", () => {
  it("round-trips bytes through base64url without padding or + and /", () => {
    for (let n = 0; n < 8; n++) {
      const bytes = Uint8Array.from({ length: n * 7 + 1 }, (_, i) => (i * 97 + 251) & 0xff);
      const s = b64url(bytes);
      expect(s).toMatch(/^[A-Za-z0-9_-]*$/);
      expect(s).toBe(Buffer.from(bytes).toString("base64url"));
      expect([...fromB64url(s)]).toEqual([...bytes]);
    }
    expect(b64url("é?>")).toBe(Buffer.from("é?>").toString("base64url"));
  });

  it("wraps a PKCS#1 key as the PKCS#8 that Node exports for it", () => {
    const pkcs1 = new Uint8Array(privateKey.export({ type: "pkcs1", format: "der" }));
    const pkcs8 = new Uint8Array(privateKey.export({ type: "pkcs8", format: "der" }));
    expect(Buffer.from(pkcs1ToPkcs8(pkcs1)).equals(Buffer.from(pkcs8))).toBe(true);
  });

  it("signs the App JWT with a PKCS#8 key too", async () => {
    const pem8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const [h, b, s] = (await appJwt("456", pem8, 1_700_000_000)).split(".");
    expect(JSON.parse(new TextDecoder().decode(fromB64url(h)))).toEqual({ alg: "RS256", typ: "JWT" });
    const v = createVerify("RSA-SHA256");
    v.update(`${h}.${b}`);
    expect(v.verify(privateKey, Buffer.from(fromB64url(s)))).toBe(true);
  });

  it("makes URL-safe random nonces of the asked size", () => {
    expect(nonce()).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(nonce(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(nonce()).not.toBe(nonce());
  });
});
