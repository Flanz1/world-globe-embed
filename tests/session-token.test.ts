import { describe, expect, it } from "vitest";
import { needsRenewal, renewCheckMs, sessionRemembers, tokenInfo } from "../src/admin/session-token.ts";

const tok = (p: object) => `${btoa(JSON.stringify(p)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}.${"A".repeat(43)}`;
const now = 1_000_000;

describe("session token (admin page)", () => {
  it("reads the expiry and the keep-me-signed-in mark", () => {
    expect(tokenInfo(tok({ id: 1, login: "a", exp: now + 10, m: 1 }))).toEqual({ exp: now + 10, remember: true });
    expect(tokenInfo(tok({ id: 1, login: "a", exp: now + 10 }))).toEqual({ exp: now + 10, remember: false });
    expect(tokenInfo("garbage")).toBeNull();
    expect(sessionRemembers(tok({ exp: 5, m: 1 }))).toBe(true);
    expect(sessionRemembers("garbage")).toBe(false);
  });

  it("renews remembered sessions once they are a day old, never expired ones", () => {
    const day = 86400;
    expect(needsRenewal(tok({ exp: now + 30 * day, m: 1 }), now)).toBe(false);
    expect(needsRenewal(tok({ exp: now + 28 * day, m: 1 }), now)).toBe(true);
    expect(needsRenewal(tok({ exp: now + 1 * day, m: 1 }), now)).toBe(true);
    expect(needsRenewal(tok({ exp: now - 1, m: 1 }), now)).toBe(false);
    expect(needsRenewal("garbage", now)).toBe(false);
  });

  it("renews tab-only sessions once half of their 12 hours is used, never expired ones", () => {
    const hour = 3600;
    expect(needsRenewal(tok({ exp: now + 12 * hour }), now)).toBe(false);
    expect(needsRenewal(tok({ exp: now + 7 * hour }), now)).toBe(false);
    expect(needsRenewal(tok({ exp: now + 5 * hour }), now)).toBe(true);
    expect(needsRenewal(tok({ exp: now + 60 }), now)).toBe(true);
    expect(needsRenewal(tok({ exp: now - 1 }), now)).toBe(false);
  });

  it("looks again every few hours for a remembered session, every hour for a tab-only one", () => {
    expect(renewCheckMs(tok({ exp: now, m: 1 }))).toBe(6 * 3600_000);
    expect(renewCheckMs(tok({ exp: now }))).toBe(3600_000);
  });
});
