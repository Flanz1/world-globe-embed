import { describe, expect, it } from "vitest";
import { validDraft } from "../src/admin/editor/draft.ts";
import { stateOf } from "../src/admin/editor/model.ts";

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
