/**
 * When one open editor's crash-recovery draft (draft.ts) is written, removed and offered back. The rule: unsaved work
 * found when the editor opened is only ever removed once the person has answered for it (Restore or Discard). Until
 * then closing, saving or reopening leaves it, and a new edit moves it aside before keeping its own draft.
 */
import type { DocState } from "./doc-state.ts";
import { clearDraft, loadDrafts, olderKey, saveDraft, type Draft } from "./draft.ts";

/** How long after the last change the local draft is written (a closed tab flushes it at once). */
const DRAFT_DELAY_MS = 800;

export interface DraftKeeper {
  /** Writes the draft soon after a change (now: at once), or removes it when nothing is unsaved. */
  sync: (now?: boolean) => void;
  /** Writes a change that is still waiting for its turn. */
  flush: () => void;
  /** Removes this editor's own draft, under the key as it is now. */
  forget: () => Promise<void>;
  /** The editor is closing on purpose: forgets its draft and keeps no more. */
  stop: () => Promise<void>;
  /** Looks for work left behind and shows the newest; from then on new edits are kept too. */
  offer: () => Promise<void>;
  /** The person's answer to the draft on show (Restore: call it once the draft's state is the editor's). */
  answer: (restore: boolean) => Promise<void>;
}

export interface DraftKeeperOptions {
  doc: Pick<DocState, "draftHold" | "draftTimer">;
  /** The draft's key, from what is open now. */
  key: () => string;
  /** The unsaved work as a draft, or null when there is none. */
  draft: () => Draft | null;
  /** Shows a draft left behind, or null for none (any more). */
  show: (d: Draft | null) => void;
  /** The editor closed (while the stored drafts were read). */
  closed: () => boolean;
}

export function createDraftKeeper(o: DraftKeeperOptions): DraftKeeper {
  const { doc } = o;
  /** What was found and not answered yet, newest first, with where each is stored. */
  let offers: { key: string; draft: Draft }[] = [];
  let looked = false;
  // One at a time and in order: a removal must not overtake the write that moves the older draft aside.
  let last: Promise<unknown> = Promise.resolve();
  const queue = <T>(f: () => Promise<T>): Promise<T> => {
    const p = last.then(f);
    last = p.catch(() => {});
    return p;
  };

  async function forget(): Promise<void> {
    if (!looked) return;
    const key = o.key();
    const offered = offers.find((x) => x.key === key);
    return queue(async () => {
      if (offered?.key !== key) await clearDraft(key);
    });
  }
  /** Stores the work as it is now. False when it couldn't. */
  async function write(): Promise<boolean> {
    doc.draftTimer = 0;
    if (doc.draftHold) return false;
    const d = o.draft();
    if (!d) return forget().then(() => true);
    const key = o.key();
    const offered = offers.find((x) => x.key === key);
    return queue(async () => {
      if (offered?.key !== key) return saveDraft(key, d);
      // Both in one go, so a crash in between can't lose either. Not stored (no room): the older one stays where it is.
      const aside = olderKey(key, offered.draft.at);
      const kept = await saveDraft(key, d, { key: aside, draft: offered.draft });
      if (kept) offered.key = aside;
      return kept;
    });
  }
  function sync(now = false): void {
    if (doc.draftHold) return;
    window.clearTimeout(doc.draftTimer);
    if (now) void write();
    else doc.draftTimer = window.setTimeout(() => void write(), DRAFT_DELAY_MS);
  }
  return {
    sync,
    flush: () => {
      if (doc.draftTimer) sync(true);
    },
    forget,
    stop: () => {
      doc.draftHold = true;
      window.clearTimeout(doc.draftTimer);
      return forget();
    },
    offer: async () => {
      const found = await loadDrafts(o.key());
      if (o.closed()) return;
      offers = found;
      looked = true;
      doc.draftHold = false;
      if (offers.length) o.show(offers[0].draft);
      sync();
    },
    answer: async (restore) => {
      const a = offers.shift();
      if (!a) return;
      o.show(offers[0]?.draft ?? null);
      if (!restore) {
        await queue(() => clearDraft(a.key));
        return sync();
      }
      window.clearTimeout(doc.draftTimer);
      // Its work is the editor's own now: kept under the usual key first, then taken from where it was put aside.
      const kept = await write();
      if (kept && a.key !== o.key()) await queue(() => clearDraft(a.key));
    },
  };
}
