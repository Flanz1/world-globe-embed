/**
 * Writes, moves in and removes a set of files as one step: all of it happens, or the files are back as they were.
 * A map upload and `npm run align` change content, metadata and textures that only make sense together, and process-maps.yml
 * commits whatever is on disk, also after an upload that failed.
 */
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** What becomes of `file`: it gets `text`, or the finished file at `from` (on the same drive), or it goes away. */
export type FileChange = { file: string } & ({ text: string } | { from: string } | { remove: true });

/** Files could be neither replaced nor put back. What is on disk is half old, half new: it must not be committed. */
export class RollbackFailed extends Error {
  override name = "RollbackFailed";
}

const fresh = (file: string) => `${file}.new`;
const aside = (file: string) => `${file}.old`;
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Removes a file or folder that nothing refers to; one that won't go is left behind, as it does no harm. */
export function discard(target: string): void {
  try {
    rmSync(target, { recursive: true, force: true });
  } catch {
    /* left behind */
  }
}

/**
 * Makes the changes, in order. If one fails, the ones made so far are undone and the error is thrown. RollbackFailed is
 * thrown instead when a file couldn't be put back; it says where that file is.
 */
export function replaceFiles(changes: readonly FileChange[]): void {
  const undo: (() => void)[] = [];
  const texts = changes.flatMap((c) => ("text" in c ? [c] : []));
  try {
    // The texts are written next to their files first, so a full disk shows before anything is replaced. From there on
    // files are only renamed, and so is putting them back.
    for (const c of texts) writeFileSync(fresh(c.file), c.text);
    for (const c of changes) {
      if (existsSync(c.file)) {
        renameSync(c.file, aside(c.file));
        // Straight over whatever has taken the name since: the new version of a re-uploaded image has the names of the old one.
        undo.push(() => renameSync(aside(c.file), c.file));
      } else undo.push(() => rmSync(c.file, { force: true }));
      if ("text" in c) renameSync(fresh(c.file), c.file);
      else if ("from" in c) renameSync(c.from, c.file);
    }
  } catch (err) {
    const stuck: string[] = [];
    for (const back of undo.reverse()) {
      try {
        back();
      } catch (e) {
        stuck.push(reason(e));
      }
    }
    for (const c of texts) discard(fresh(c.file));
    if (stuck.length) throw new RollbackFailed(`${reason(err)}; and these files could not be put back: ${stuck.join("; ")}`, { cause: err });
    throw err;
  }
  for (const c of changes) discard(aside(c.file));
}
