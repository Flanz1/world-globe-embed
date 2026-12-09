/** The editor's undo/redo (model.ts): a command stack of whole states, merging quick edits of the same kind. */
import { cloneState, cloneStateOf, type EditorState } from "./model-state.ts";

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

  apply(label: string, next: EditorState, merge?: string, now = Date.now()): void {
    const last = this.undos[this.undos.length - 1];
    // Same geometry objects as now (a property edit): share them instead of copying every vertex.
    const same = next.parts === this.state.parts && next.lines === this.state.lines;
    const cloneState = same ? (s: EditorState) => cloneStateOf(s, { parts: next.parts, lines: next.lines }) : cloneStateOf;
    if (merge && last && last.merge === merge && now - last.t < MERGE_MS && !this.redos.length) {
      last.after = cloneState(next);
      last.t = now;
    } else {
      this.undos.push({ label, before: cloneState(this.state), after: cloneState(next), merge, t: now });
      if (this.undos.length > this.limit) this.undos.shift();
    }
    this.redos = [];
    this.state = cloneState(next);
    this.version++;
  }

  /** Start of a drag: later preview() calls change the state without history entries. */
  begin(): void {
    this.dragStart = cloneState(this.state);
  }
  preview(next: EditorState): void {
    this.state = next;
    this.version++;
  }
  /** End of a drag: one undo step from where it began (nothing if it didn't change anything). */
  commit(label: string): void {
    const start = this.dragStart;
    this.dragStart = null;
    if (!start || JSON.stringify(start) === JSON.stringify(this.state)) return;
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
    this.state = cloneState(c.before);
    this.version++;
    return true;
  }
  redo(): boolean {
    if (this.dragStart) return false;
    const c = this.redos.pop();
    if (!c) return false;
    this.undos.push(c);
    this.state = cloneState(c.after);
    this.version++;
    return true;
  }
}
