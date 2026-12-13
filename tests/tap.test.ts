import { afterEach, describe, expect, it, vi } from "vitest";
import { onTap } from "../src/viewer/compact.ts";

const el = () => new EventTarget() as HTMLElement;
const fire = (t: EventTarget, type: string, props: { pointerId?: number; button?: number; clientX?: number; clientY?: number } = {}) =>
  t.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, clientX: 0, clientY: 0, ...props }));

/** Which presses count as a click on the map (the ruler, the region card and routes). */
describe("onTap", () => {
  afterEach(() => void vi.restoreAllMocks());
  const setup = (opts?: Parameters<typeof onTap>[2]) => {
    const t = el();
    const tap = vi.fn();
    onTap(t, tap, opts);
    return { t, tap };
  };

  it("counts a press and release in nearly the same place", () => {
    const { t, tap } = setup();
    fire(t, "pointerdown");
    fire(t, "pointerup", { clientX: 4 });
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it("ignores a drag, a slow press and other buttons", () => {
    const { t, tap } = setup();
    fire(t, "pointerdown");
    fire(t, "pointerup", { clientX: 7 });
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    fire(t, "pointerdown");
    now.mockReturnValue(701);
    fire(t, "pointerup");
    fire(t, "pointerdown", { button: 2 });
    fire(t, "pointerup", { button: 2 });
    expect(tap).not.toHaveBeenCalled();
  });

  it("ignores a pinch, and counts the next click", () => {
    const { t, tap } = setup();
    fire(t, "pointerdown", { pointerId: 1 });
    fire(t, "pointerdown", { pointerId: 2 });
    fire(t, "pointerup", { pointerId: 1 });
    fire(t, "pointerup", { pointerId: 2 });
    expect(tap).not.toHaveBeenCalled();
    fire(t, "pointerdown");
    fire(t, "pointerup");
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it("drops a press whose pointer was cancelled or lost", () => {
    const { t, tap } = setup();
    for (const type of ["pointercancel", "lostpointercapture"]) {
      fire(t, "pointerdown", { pointerId: 1 });
      fire(t, type, { pointerId: 1 });
      fire(t, "pointerup", { pointerId: 1 });
      fire(t, "pointerdown", { pointerId: 2 });
      fire(t, "pointerup", { pointerId: 2 });
    }
    expect(tap).toHaveBeenCalledTimes(2);
  });

  it("with `only`, ignores presses on other targets", () => {
    const { t, tap } = setup({ only: el() });
    fire(t, "pointerdown");
    fire(t, "pointerup");
    expect(tap).not.toHaveBeenCalled();
  });
});
