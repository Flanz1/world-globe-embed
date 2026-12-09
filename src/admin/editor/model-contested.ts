/** Contested zones in the editor (model.ts): the zones of a part, keeping them in step when parts are removed, and setting one. */
import { cloneState, type EditorState } from "./model-state.ts";

/* ── Contested zones ── */

/**
 * partContested after parts were removed or kept (`kept[i]` = old index of new part i). A zone whose
 * parent went keeps its shape and becomes a normal part; `orphaned` counts them.
 */
export function remapContested(contested: readonly number[], kept: readonly number[]): { contested: number[]; orphaned: number } {
  const at = new Map(kept.map((old, i) => [old, i]));
  let orphaned = 0;
  const out = kept.map((old) => {
    const k = contested[old] ?? -1;
    if (k < 0) return k;
    const n = at.get(k);
    if (n === undefined) {
      orphaned++;
      return -1;
    }
    return n;
  });
  return { contested: out, orphaned };
}

/** Why part p can't become a zone of part k (or back to normal with k = -1), or null if it can. */
export function contestedProblem(contested: readonly number[], p: number, k: number): string | null {
  if (k === -1) return null;
  if (k === p) return "A part can't be a contested zone of itself.";
  if (k < 0 || k >= contested.length) return "That part doesn't exist.";
  if ((contested[k] ?? -1) !== -1) return `Part ${k + 1} is itself a contested zone; a zone has to extend a normal part.`;
  if (contested.some((v) => v === p)) return `Part ${p + 1} has contested zones of its own, so it can't become one. Change those zones first.`;
  return null;
}

/** Sets part p's parent (-1 for normal). Returns the new state, or the reason it can't. */
export function setContested(s: EditorState, p: number, k: number): EditorState | string {
  const why = contestedProblem(s.contested, p, k);
  if (why) return why;
  const next = cloneState(s);
  next.contested[p] = k;
  return next;
}

/** The zones of part p (parts whose parent is p). */
export const zonesOf = (contested: readonly number[], p: number): number[] => contested.flatMap((k, i) => (k === p ? [i] : []));
