import { describe, expect, it } from "vitest";
import { moveDraft, validDraft } from "../src/admin/editor/draft.ts";
import { stateOf } from "../src/admin/editor/model.ts";
import { mapPosition } from "../src/shared/align.ts";
import type { MapAlignment, Placement } from "../src/shared/types.ts";

const square = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 0],
];
const state = () => ({ ...stateOf(undefined), parts: [[square]], styles: [-1], labels: [""], contested: [-1], locked: [true], labelHidden: [false] });
const draft = (over: Record<string, unknown> = {}, st: Record<string, unknown> = {}) => ({ v: 1, at: Date.now(), shas: {}, state: { ...state(), ...st }, ...over });

describe("editor drafts", () => {
  it("accepts a draft the editor wrote", () => {
    expect(validDraft(draft())).toBe(true);
    expect(validDraft(draft({ id: "my-map" }, { lines: [[[1, 1], [2, 2]]], owners: ["a"] }))).toBe(true);
    // A blank new map: no parts yet.
    expect(validDraft(draft({}, { parts: [], styles: [], labels: [], contested: [], locked: [], labelHidden: [] }))).toBe(true);
  });

  it("ignores a stored value that isn't a draft of this shape", () => {
    expect(validDraft(null)).toBe(false);
    expect(validDraft(draft({ v: 2 }))).toBe(false);
    expect(validDraft(draft({ at: "yesterday" }))).toBe(false);
    expect(validDraft(draft({ shas: null }))).toBe(false);
    expect(validDraft(draft({ id: 5 }))).toBe(false);
    expect(validDraft(draft({ state: null }))).toBe(false);
    // Damaged geometry and per-part lists.
    expect(validDraft(draft({}, { parts: [[[[0, "x"]]]] }))).toBe(false);
    expect(validDraft(draft({}, { parts: [square] }))).toBe(false);
    expect(validDraft(draft({}, { styles: undefined }))).toBe(false);
    expect(validDraft(draft({}, { labels: [1] }))).toBe(false);
    expect(validDraft(draft({}, { locked: "yes" }))).toBe(false);
    expect(validDraft(draft({}, { lines: [[0, 0]] }))).toBe(false);
    expect(validDraft(draft({}, { props: {} }))).toBe(false);
  });
});

const EAST: Placement = { u0: 0, su: 0.866, v0: 0, sv: 1 };
const HALF: Placement = { u0: 0, su: 0.5, v0: 0, sv: 1 };
const al = (date: string, placement: Placement): MapAlignment => ({ from: "a", to: "b", date, by: "x", placement, source: "auto", score: 1, moved: { regions: 0, pins: 0, routes: 0, slots: 0 }, flagged: [] });
const ring = [[10, 10], [30, 10], [30, 30], [10, 30]];
const near = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));
const at = (iso: string) => Date.parse(iso);
const work = (iso: string, st: Record<string, unknown> = {}) => ({ at: at(iso), state: { ...state(), parts: [[ring]], ...st } as never });

describe("moveDraft", () => {
  const map = { alignments: [al("2026-03-01T00:00:00Z", EAST)] };
  it("moves the parts and province borders of a draft made before the re-upload", () => {
    const r = moveDraft(work("2026-02-01T00:00:00Z", { lines: [[[12, 12], [28, 28]]] }), map);
    expect(r).toMatchObject({ moved: true, seam: false, truncated: false });
    near(r.state.parts[0][0][0], mapPosition(EAST, [10, 10]));
    near(r.state.parts[0][0][2], mapPosition(EAST, [30, 30]));
    near(r.state.lines![0][1], mapPosition(EAST, [28, 28]));
    // The per-part lists are carried along untouched.
    expect(r.state.styles).toEqual([-1]);
    expect(r.state.locked).toEqual([true]);
  });
  it("moves a border drawn two turns away without calling it a map-edge crossing", () => {
    const r = moveDraft(work("2026-02-01T00:00:00Z", { lines: [[[732, 12], [748, 28]]] }), map);
    expect(r.seam).toBe(false);
    near(r.state.lines![0][0], mapPosition(EAST, [12, 12]));
  });
  it("leaves one made at or after the re-upload alone", () => {
    for (const iso of ["2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z"]) {
      const d = work(iso);
      const r = moveDraft(d, map);
      expect(r.state).toBe(d.state);
      expect(r.moved).toBe(false);
    }
    expect(moveDraft(work("2026-02-01T00:00:00Z"), undefined).moved).toBe(false);
  });
  it("composes two re-uploads in the order they happened, skipping one before the draft", () => {
    const m = { alignments: [al("2026-04-01T00:00:00Z", HALF), al("2026-03-01T00:00:00Z", EAST), al("2026-01-01T00:00:00Z", { u0: 0.3, su: 0.7, v0: 0, sv: 1 })] };
    const r = moveDraft(work("2026-02-01T00:00:00Z"), m);
    near(r.state.parts[0][0][1], mapPosition(HALF, mapPosition(EAST, [30, 10])));
    // Only the second one is newer than a draft from between them.
    near(moveDraft(work("2026-03-15T00:00:00Z"), m).state.parts[0][0][1], mapPosition(HALF, [30, 10]));
  });
  it("does not change the draft it was given", () => {
    const d = work("2026-02-01T00:00:00Z", { lines: [[[12, 12], [28, 28]]] });
    const before = JSON.stringify(d.state);
    moveDraft(d, map);
    expect(JSON.stringify(d.state)).toBe(before);
  });
  it("keeps a part that collapses, and says so", () => {
    const tiny = { alignments: [al("2026-03-01T00:00:00Z", { u0: 0, su: 1e-6, v0: 0, sv: 1e-6 })] };
    const r = moveDraft(work("2026-02-01T00:00:00Z"), tiny);
    expect(r.seam).toBe(true);
    expect(r.state.parts[0]).toEqual([ring]);
  });
});
