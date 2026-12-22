import { describe, expect, it } from "vitest";
import {
  History,
  addHole,
  addPart,
  cutParts,
  deleteParts,
  deleteVertices,
  insertVertex,
  moveLegendEntry,
  moveVertices,
  removeLegendEntry,
  reorderPart,
  setLabelHidden,
  setLocked,
  setOccupied,
  simplifyParts,
  smoothParts,
  splitParts,
  translate,
  type EditorState,
  type Parts,
} from "../src/admin/editor/model.ts";
import { combineParts, extendPart } from "../src/admin/editor/merge.ts";
import { carryLines, insertOnEdges, lineCarry } from "../src/admin/editor/snap.ts";
import type { Position } from "../src/shared/geo.ts";

/** The undo steps share their rings (model-history.ts): what that rests on, and that undo and redo still bring back exactly what was there. */

const square = (x: number, y: number, s = 10): Position[] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const state = (): EditorState => {
  const parts: Parts = Array.from({ length: 12 }, (_, i) => [square((i % 4) * 10, Math.floor(i / 4) * 10)]);
  parts[5].push(square(13, 13, 3).reverse());
  return {
    parts,
    styles: parts.map((_, i) => (i % 3) - 1),
    labels: parts.map((_, i) => (i % 2 ? `P${i}` : "")),
    labelHidden: parts.map(() => false),
    contested: parts.map(() => -1),
    locked: parts.map(() => false),
    lines: [[[1, 1], [8, 8]], [[21, 5], [29, 6]]],
    props: { name: "Test", color: "#c0392b", colorLabel: "", fillOpacity: 0.35, label: true, description: "", legendTitle: "", legend: [{ label: "A", color: "#111111" }, { label: "B", color: "#222222" }] },
  };
};
const frozen = <T>(o: T): T => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) Object.values(Object.freeze(o)).forEach(frozen);
  return o;
};
/** Repeatable numbers in [0, 1). */
const numbers = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe("edits never write to the geometry they are given", () => {
  const s = frozen(state());
  const P = s.parts;
  const edits: Record<string, () => unknown> = {
    moveVertices: () => moveVertices(P, [{ p: 1, r: 0, i: 2 }], 0.5, 0.5),
    insertVertex: () => insertVertex(P, 1, 0, 2, [15, 12]),
    insertOnEdges: () => insertOnEdges(P, [{ p: 1, r: 0, i: 2 }], [15, 12]),
    deleteVertices: () => deleteVertices(P, [{ p: 1, r: 0, i: 2 }]),
    deleteParts: () => deleteParts(P, [1]),
    translate: () => translate(P, [1], 1, 1),
    "translate everything": () => translate(P, null, 1, 1),
    addPart: () => addPart(P, square(70, 0)),
    addHole: () => addHole(P, square(2, 2, 2)),
    cutParts: () => cutParts(s, [frozen(square(5, 5))]),
    splitParts: () => splitParts(s, frozen([[-5, 4], [50, 6]]), 0.01, 1),
    combineParts: () => combineParts(s, [0, 1], 0.1, 1),
    extendPart: () => extendPart(s, 3, frozen(square(35, 5)), 0.1, 1),
    carryLines: () => carryLines(s.lines!, lineCarry(P, s.lines!, s.contested), P, translate(P, [0], 1, 0), [0]),
    simplifyParts: () => simplifyParts(P, 0.05, 1),
    smoothParts: () => smoothParts(P),
    setLocked: () => setLocked(s, 1, true),
    setOccupied: () => setOccupied(s, 1, true),
    setLabelHidden: () => setLabelHidden(s, 1, true),
    removeLegendEntry: () => removeLegendEntry(s, 0),
    moveLegendEntry: () => moveLegendEntry(s, 0, 1),
    reorderPart: () => reorderPart(s, 1, 3),
  };
  for (const [name, edit] of Object.entries(edits)) it(name, () => expect(edit).not.toThrow());
});

describe("the history shares what an edit didn't change", () => {
  it("a moved vertex makes one new ring; every other part is the same object in every step", () => {
    const h = new History(frozen(state()));
    const before = h.state.parts;
    h.begin();
    h.preview({ ...h.state, parts: h.state.parts.map((rings, p) => (p === 2 ? moveVertices([rings], [{ p: 0, r: 0, i: 0 }], 1, 1)[0] : rings)) });
    h.commit("Move vertex");
    expect(h.state.parts.map((rings, p) => rings === before[p])).toEqual(before.map((_, p) => p !== 2));
    h.undo();
    expect(h.state.parts).toBe(before);
  });

  it("a drag that ends where it began is no step, however it got there", () => {
    const h = new History(state());
    h.begin();
    h.preview({ ...h.state, parts: translate(h.state.parts, null, 3, 0), lines: h.state.lines!.map((l) => l.map(([x, y]) => [x + 3, y] as Position)) });
    h.preview({ ...h.state, parts: translate(h.state.parts, null, -3, 0), lines: h.state.lines!.map((l) => l.map(([x, y]) => [x - 3, y] as Position)) });
    h.commit("Move map");
    expect(h.depth).toBe(0);
    // One value in one ring, one line or one part's name is a step.
    for (const next of [
      { parts: moveVertices(h.state.parts, [{ p: 5, r: 1, i: 0 }], 0, 0.001) },
      { lines: [h.state.lines![0], [...h.state.lines![1], [30, 6] as Position]] },
      { labels: h.state.labels.map((l, p) => (p === 3 ? "Else" : l)) },
    ]) {
      const n = h.depth;
      h.begin();
      h.preview({ ...h.state, ...next });
      h.commit("Edit");
      expect(h.depth).toBe(n + 1);
    }
  });
});

describe("random edits, undo and redo", () => {
  const edit = (s: EditorState, r: () => number): EditorState => {
    const p = Math.floor(r() * s.parts.length);
    const i = Math.floor(r() * s.parts[p][0].length);
    const kind = Math.floor(r() * 9);
    if (kind < 3) return { ...s, parts: moveVertices(s.parts, [{ p, r: 0, i }], r() - 0.5, r() - 0.5) };
    if (kind === 3) return { ...s, parts: insertVertex(s.parts, p, 0, i, [s.parts[p][0][i][0] + 0.1, s.parts[p][0][i][1]]).parts };
    if (kind === 4) return { ...s, parts: translate(s.parts, [p], 1, 0), lines: s.lines!.map((l) => l.map(([x, y]) => [x + 1, y] as Position)) };
    if (kind === 5) return setLocked(s, p, !s.locked[p]);
    if (kind === 6) return reorderPart(s, p, Math.floor(r() * s.parts.length)) ?? s;
    if (kind === 7) return { ...s, props: { ...s.props, description: String(r()) } };
    const cut = cutParts(s, [square(s.parts[p][0][0][0] + 2, s.parts[p][0][0][1] + 2, 3)]);
    return typeof cut === "string" ? s : cut.state;
  };

  it("always bring back exactly the state that was there", () => {
    for (const seed of [7, 99, 2026]) {
      const r = numbers(seed);
      const h = new History(frozen(state()));
      // What every step looked like, as text: nothing the history does later can reach it.
      let seen = [JSON.stringify(h.state)];
      let at = 0;
      for (let n = 0; n < 250; n++) {
        const k = r();
        if (k < 0.55) {
          const next = frozen(edit(h.state, r));
          if (k < 0.3) h.apply("Edit", next);
          else {
            h.begin();
            h.preview(frozen(edit(h.state, r)));
            h.preview(next);
            h.commit("Drag");
          }
          if (JSON.stringify(h.state) !== seen[at] || k < 0.3) {
            seen = [...seen.slice(0, at + 1), JSON.stringify(h.state)];
            at++;
          }
        } else if (k < 0.8) {
          if (h.undo()) at--;
        } else if (h.redo()) at++;
        frozen(h.state.parts);
        expect(JSON.stringify(h.state) === seen[at]).toBe(true);
      }
      expect(h.depth).toBe(at);
      while (h.undo());
      expect(JSON.stringify(h.state)).toBe(seen[0]);
    }
  });
});
