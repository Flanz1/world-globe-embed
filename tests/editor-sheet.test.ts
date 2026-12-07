import { describe, expect, it } from "vitest";
import { nearestSnap, snapHeights, startTab } from "../src/admin/editor/sheet-math.ts";

describe("editor bottom sheet heights", () => {
  it("peek < half < full on a phone", () => {
    const s = snapHeights(640);
    expect(s).toEqual({ peek: 180, half: 320, full: 576 });
  });
  it("peek shrinks on a short landscape screen and the order holds", () => {
    const s = snapHeights(200);
    expect(s.peek).toBe(90);
    expect(s.peek).toBeLessThanOrEqual(s.half);
    expect(s.half).toBeLessThanOrEqual(s.full);
  });
  it("snaps to the nearest height", () => {
    expect(nearestSnap(150, 640)).toBe("peek");
    expect(nearestSnap(300, 640)).toBe("half");
    expect(nearestSnap(560, 640)).toBe("full");
  });
});

describe("editor inspector start tab", () => {
  const ids = ["region", "parts", "legend"];
  it("opens on the remembered tab, else on start", () => {
    expect(startTab("legend", "parts", ids)).toBe("legend");
    expect(startTab(null, "parts", ids)).toBe("parts");
    expect(startTab(null, undefined, ids)).toBe("region");
  });
  it("a stale remembered tab (Layers was 'underlays') falls back to the first tab", () => {
    expect(startTab("underlays", "parts", ids)).toBe("region");
  });
});
