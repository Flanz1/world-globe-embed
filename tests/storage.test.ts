import { describe, expect, it } from "vitest";
import { tryStorage } from "../src/shared/storage.ts";

describe("tryStorage", () => {
  it("returns what the function returns", () => {
    expect(tryStorage(() => "on", null)).toBe("on");
    expect(tryStorage(() => null, "fallback")).toBeNull();
  });

  it("returns the fallback when the storage access throws, as blocked storage does", () => {
    const blocked = (): Storage => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    expect(tryStorage(() => blocked().getItem("k"), null)).toBeNull();
    expect(tryStorage(() => blocked().setItem("k", "v"), undefined)).toBeUndefined();
  });

  it("covers everything inside the function, such as parsing what was stored", () => {
    expect(tryStorage(() => JSON.parse("{not json") as unknown, [])).toEqual([]);
  });
});
