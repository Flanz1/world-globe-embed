/** Part labels in the editor (model.ts): showing or hiding one part's label, or several at once. */
import { cloneState, type EditorState } from "./model-state.ts";

/** Switches part p's label off (`hidden`) or on in the embed. The text is kept either way. */
export function setLabelHidden(s: EditorState, p: number, hidden: boolean): EditorState {
  const next = cloneState(s);
  while (next.labelHidden.length < next.parts.length) next.labelHidden.push(false);
  if (p >= 0 && p < next.parts.length) next.labelHidden[p] = hidden;
  return next;
}

/** Switches the labels of all the parts in `members` off or on at once. */
export function setLabelsHidden(s: EditorState, members: readonly number[], hidden: boolean): EditorState {
  const next = cloneState(s);
  while (next.labelHidden.length < next.parts.length) next.labelHidden.push(false);
  for (const p of members) if (p >= 0 && p < next.parts.length) next.labelHidden[p] = hidden;
  return next;
}
