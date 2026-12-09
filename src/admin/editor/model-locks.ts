/** Locked parts in the editor (model.ts): locking a part, and which parts a move may take along. */
import { cloneState, type EditorState } from "./model-state.ts";

/* ── Locked parts ── */

/** Sets part p's lock. Parts are locked unless an entry says otherwise. */
export function setLocked(s: EditorState, p: number, on: boolean): EditorState {
  const next = cloneState(s);
  while (next.locked.length < next.parts.length) next.locked.push(true);
  if (p >= 0 && p < next.parts.length) next.locked[p] = on;
  return next;
}

/** Part labels as the editor names them in messages: "Part 3" or "Part 3 (Label)". */
const partName = (p: number, labels: readonly string[]) => `Part ${p + 1}${labels[p]?.trim() ? ` (${labels[p].trim()})` : ""}`;

/**
 * The parts a drag or nudge may move, given the locks. `grabbed` is the part that was grabbed (null for
 * the whole region) and `set` what would move with it (its contested zones). A locked part refuses the
 * move, and so does the whole region when any part is locked; locked zones just stay where they are.
 */
export function planMove(
  locked: readonly boolean[],
  labels: readonly string[],
  n: number,
  grabbed: number | null,
  set: readonly number[] = grabbed === null ? [] : [grabbed],
): { parts: number[] | null } | { refused: string } {
  if (grabbed === null) {
    const first = Array.from({ length: n }, (_, p) => p).find((p) => locked[p] !== false);
    return first === undefined ? { parts: null } : { refused: `${partName(first, labels)} is locked, so the whole map can't move. Unlock it in the Parts list first.` };
  }
  if (locked[grabbed] !== false) return { refused: `${partName(grabbed, labels)} is locked: drag its vertices or midpoints to reshape it, or unlock it to move it.` };
  return { parts: set.filter((p) => p === grabbed || locked[p] === false) };
}
