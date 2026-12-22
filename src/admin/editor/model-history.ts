/** The editor's undo/redo (model.ts): a command stack of whole states, merging quick edits of the same kind. */
import type { Position } from "../../shared/geo.ts";
import { cloneStateOf, type EditorState } from "./model-state.ts";

/* ── Undo / redo ── */

interface Command {
  label: string;
  before: EditorState;
  after: EditorState;
  /** Consecutive commands with the same key (e.g. typing in the name field) merge into one step. */
  merge?: string;
  t: number;
}

export const HISTORY_LIMIT = 200;

const MERGE_MS = 1200;

/**
 * A state's own copy of everything but the geometry, which it shares: no edit writes to a ring or a list of rings, it
 * makes new ones for what it changes (tests/editor-history.test.ts holds them to that). So a step costs only what it
 * changed, not the whole map twice.
 */
const copyOf = (s: EditorState): EditorState => cloneStateOf(s, s);

const sameRings = (a: readonly Position[][], b: readonly Position[][]): boolean =>
  a === b || (a.length === b.length && a.every((ring, i) => ring === b[i] || (ring.length === b[i].length && ring.every((q, k) => q === b[i][k] || (q[0] === b[i][k][0] && q[1] === b[i][k][1])))));
/** `next`, with every part (and the province borders) that says the same as in `now` taken from it: an edit helper may have copied them all, and what is worked out from a ring is kept by its object. */
function sharing(next: EditorState, now: EditorState): EditorState {
  const lines = next.lines && now.lines && sameRings(next.lines, now.lines) ? now.lines : next.lines;
  if (next.parts === now.parts) return { ...next, lines };
  const parts = next.parts.map((rings, p) => (now.parts[p] && sameRings(rings, now.parts[p]) ? now.parts[p] : rings));
  return { ...next, lines, parts: parts.length === now.parts.length && parts.every((rings, p) => rings === now.parts[p]) ? now.parts : parts };
}
/** Whether two states say the same: rings both share are the same without reading them. */
const sameState = (a: EditorState, b: EditorState): boolean =>
  sameRings(a.lines ?? [], b.lines ?? []) &&
  a.parts.length === b.parts.length &&
  a.parts.every((rings, p) => sameRings(rings, b.parts[p])) &&
  JSON.stringify({ ...a, parts: null, lines: null }) === JSON.stringify({ ...b, parts: null, lines: null });

/**
 * A command stack over editor states. Every edit (geometry, name, colour, …) goes through apply() or
 * a begin()/preview()/commit() drag, so a whole drag is a single step.
 */
export class History {
  private undos: Command[] = [];
  private redos: Command[] = [];
  private dragStart: EditorState | null = null;
  /** Bumped on every change, so the editor can tell whether there are unsaved edits. */
  version = 0;

  constructor(
    public state: EditorState,
    private limit = HISTORY_LIMIT,
  ) {}

  get canUndo(): boolean {
    return this.undos.length > 0;
  }
  get canRedo(): boolean {
    return this.redos.length > 0;
  }
  get depth(): number {
    return this.undos.length;
  }
  get dragging(): boolean {
    return this.dragStart !== null;
  }
  get lastLabel(): string {
    return this.undos[this.undos.length - 1]?.label ?? "";
  }

  apply(label: string, edited: EditorState, merge?: string, now = Date.now()): void {
    const next = sharing(edited, this.state);
    const last = this.undos[this.undos.length - 1];
    if (merge && last && last.merge === merge && now - last.t < MERGE_MS && !this.redos.length) {
      last.after = copyOf(next);
      last.t = now;
    } else {
      this.undos.push({ label, before: copyOf(this.state), after: copyOf(next), merge, t: now });
      if (this.undos.length > this.limit) this.undos.shift();
    }
    this.redos = [];
    this.state = copyOf(next);
    this.version++;
  }

  /** Start of a drag: later preview() calls change the state without history entries. */
  begin(): void {
    this.dragStart = copyOf(this.state);
  }
  preview(next: EditorState): void {
    this.state = next;
    this.version++;
  }
  /** End of a drag: one undo step from where it began (nothing if it didn't change anything). */
  commit(label: string): void {
    const start = this.dragStart;
    this.dragStart = null;
    if (!start || sameState(start, this.state)) return;
    const next = this.state;
    this.state = start;
    this.apply(label, next);
  }
  /** Abandon a drag and snap back. */
  cancel(): void {
    if (this.dragStart) this.state = this.dragStart;
    this.dragStart = null;
    this.version++;
  }

  /** Refused mid-drag (false): the drag's commit would otherwise land on top from its stale start. */
  undo(): boolean {
    if (this.dragStart) return false;
    const c = this.undos.pop();
    if (!c) return false;
    this.redos.push(c);
    this.state = copyOf(c.before);
    this.version++;
    return true;
  }
  redo(): boolean {
    if (this.dragStart) return false;
    const c = this.redos.pop();
    if (!c) return false;
    this.undos.push(c);
    this.state = copyOf(c.after);
    this.version++;
    return true;
  }
}
