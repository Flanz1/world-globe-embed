/**
 * Optimistic saves for the admin page. A change that is cheap to check on the client (a region moved to
 * another category, a category renamed, a region deleted) is shown at once and committed in the background,
 * instead of freezing the page until the commit lands. If the save fails, the change is undone and the
 * reason is shown. Saves run one after another, so quick successive changes don't race each other.
 */

/** One line for the strip popup's Checks list (null removes it). Shape matches status.ts's Check. */
export interface SaveCheck {
  id: string;
  label: string;
  state: "ok" | "warn" | "error" | "pending";
  detail?: string;
}

export interface OptimisticHooks {
  /** Shows how the latest change fared in the strip popup's Checks list. */
  setCheck: (c: SaveCheck | null) => void;
  setStatus: (text: string, kind?: "muted" | "error" | "ok") => void;
  /** After a save: status, run polling and (when `reload`) a reload from the server. */
  committed: (sha: string, reload: boolean) => Promise<void>;
  /** Re-reads everything from the server, quietly. */
  reload: () => Promise<void>;
}

let hooks: OptimisticHooks;
let queue: Promise<void> = Promise.resolve();
let pending = 0;
let stale = false;

let failedError: string | null = null;
/** A save marked `more` was committed and nothing has read the content again since. */
let reloadOwed = false;

export const initOptimistic = (h: OptimisticHooks) => void (hooks = h);
export const hasPendingSaves = () => pending > 0;

export interface OptimisticChange<S> {
  /** What the person is doing, for messages: "Move region x to category y". */
  label: string;
  /** Returns why the change can't be made, or null. Checked before anything changes on screen. */
  check?: () => string | null;
  /** Changes the local state and returns what's needed to undo it. */
  apply: () => S;
  undo: (before: S) => void;
  /** Redraws whatever shows the state. */
  render: () => void;
  /** Writes it (one commit); resolves with the commit's SHA. */
  commit: () => Promise<string>;
  /** The caller makes the next change of the same action as soon as this one is saved: the reload waits for the last one. */
  more?: boolean;
}

/** Everything saved is about to be read back: earlier failures and owed reloads are dealt with. */
function settled(): void {
  stale = false;
  failedError = null;
  reloadOwed = false;
}

/** Puts what the page shows right from the server. */
function readBack(): Promise<void> {
  settled();
  return hooks.reload().catch(() => {});
}

/**
 * Shows the change now and saves it in the background. Resolves once saved (or undone): with null when it was saved, or
 * with why it wasn't (refused before saving, or the commit failed and the change was undone). The reason is also shown
 * in the status line, so callers only need it to tell success from failure (and to keep a form open).
 */
export function optimistic<S>(c: OptimisticChange<S>): Promise<string | null> {
  const problem = c.check?.();
  if (problem) {
    hooks.setStatus(problem, "error");
    hooks.setCheck({ id: "save", label: "Change refused before saving", state: "error", detail: problem });
    // It would have been the next of several: the ones saved before it still have to be read back.
    if (reloadOwed && pending === 0) void readBack().then(() => hooks.setStatus(problem, "error"));
    return Promise.resolve(problem);
  }
  const before = c.apply();
  c.render();
  pending++;
  hooks.setStatus(`${c.label}… saving`);
  hooks.setCheck({ id: "save", label: pending > 1 ? `Saving ${pending} changes in the background` : "Passed the save rules, saving in the background", state: "pending", detail: c.label });
  const run = async (): Promise<string | null> => {
    let sha: string;
    try {
      sha = await c.commit();
    } catch (e) {
      pending--;
      const msg = `Couldn't save "${c.label}": ${(e as Error).message}`;
      if (pending === 0 && !stale) {
        c.undo(before);
        c.render();
      } else {
        stale = true; // later changes are built on this one: put it all right from the server below
        failedError = `${msg} The change was undone.`;
      }
      hooks.setStatus(`${msg} The change was undone.`, "error");
      hooks.setCheck({ id: "save", label: "Last save failed, change undone", state: "error", detail: (e as Error).message });
      if (pending === 0) {
        await readBack();
        hooks.setStatus(`${msg} The change was undone.`, "error");
      }
      return (e as Error)?.message || msg;
    }
    pending--;
    // Reload only when nothing else is waiting, or it would wipe the changes still being saved.
    const last = pending === 0 && !c.more;
    const prevErr = last ? failedError : null;
    if (last) settled();
    else reloadOwed = true;
    await hooks.committed(sha, last).catch(() => {});
    if (last) {
      if (prevErr) {
        hooks.setStatus(prevErr, "error");
        hooks.setCheck({ id: "save", label: "An earlier save failed, change undone", state: "error", detail: prevErr });
      } else if (pending === 0) {
        // Another change may have been queued while the reload ran: then its "saving" line stays.
        hooks.setCheck({ id: "save", label: "Last change saved", state: "ok", detail: c.label });
      }
    }
    return null;
  };
  const done = queue.then(run);
  queue = done.then(() => {});
  return done;
}

window.addEventListener("beforeunload", (e) => {
  if (pending > 0) e.preventDefault();
});
