/**
 * Region folders (categories.ts): reading and optimistically saving their JSON file, the dialogs to name a folder or
 * move it, and the delete confirmation text. The caller passes in its path and type, the data-* attributes the e2e
 * suites drive, and its messages.
 */
import { cleanName, moveTargets, pathName, type Category, type CategoriesFile } from "../shared/categories.ts";
import { h } from "./dom.ts";
import { GitHubError, type GitHub } from "./github.ts";
import { optimistic } from "./optimistic.ts";
import { confirmBox, modal } from "./region-dialogs.ts";
import { refusal } from "./session.ts";

export interface FolderFile<F> {
  path: string;
  empty: () => F;
  valid: (f: F) => boolean; // whether a parsed file has the right shape
  serialize: (f: F) => string;
  get: () => F; // the state kept on screen
  set: (f: F) => void;
  gh: () => GitHub;
  render: () => void;
  tidy?: (f: F) => F; // tidies an edited file before it is checked and written (drops ids of deleted regions)
  owners?: (before: F, after: F) => Record<string, number | null>; // who created the regions in it, for the permission check
}

/**
 * Reads the file; a missing one is empty (nothing in it). One that can't be read (a network or GitHub error) or that
 * isn't a folder file throws: a save built on an empty stand-in would wipe every folder in it.
 */
export async function readFolderFile<F>(o: FolderFile<F>, gh: GitHub): Promise<F> {
  let text: string;
  try {
    text = await gh.readText(o.path);
  } catch (e) {
    if (e instanceof GitHubError && e.status === 404) return o.empty();
    throw e;
  }
  let f: F;
  try {
    f = JSON.parse(text) as F;
  } catch {
    throw new Error(`${o.path} isn't valid JSON, so it was left as it is. Fix the file in the repository first.`);
  }
  if (!o.valid(f)) throw new Error(`${o.path} doesn't look like a folder file, so it was left as it is. Fix the file in the repository first.`);
  return f;
}

/**
 * Applies the change on screen at once and commits it in the background (see optimistic.ts). The commit
 * edits a fresh copy of the file, so changes someone else made meanwhile are kept.
 */
export function saveFolderFile<F>(o: FolderFile<F>, message: string, edit: (f: F) => F): Promise<void> {
  const tidy = o.tidy ?? ((f: F) => f);
  let next = o.get();
  return optimistic<F>({
    label: message,
    check: () => {
      const current = o.get();
      next = tidy(edit(current));
      // The same rules the admin API applies when it receives the commit.
      const why = refusal({ path: o.path, before: o.serialize(current), after: o.serialize(next), ...(o.owners && { regionOwners: o.owners(current, next) }) });
      return why && `Can't ${message[0].toLowerCase()}${message.slice(1)}: ${why}`;
    },
    apply: () => {
      const before = o.get();
      o.set(next);
      return before;
    },
    undo: (before) => o.set(before),
    render: o.render,
    commit: () =>
      o.gh().commit(message, async () => {
        const fresh = await readFolderFile(o, o.gh());
        return [{ path: o.path, content: o.serialize(tidy(edit(fresh))) }];
      }),
  }).then(() => {});
}

/** The aria label and data-* values the e2e suites find a name dialog by. */
export type NameDialogIds = { aria: string; field: string; action: string };

/** Asks for a name; `problem` says what's wrong with it (or null). `then` gets the cleaned name. */
export function askFolderName(ids: NameDialogIds, title: string, ok: string, initial: string, max: number, problem: (name: string) => string | null, then: (name: string) => void): void {
  const m = modal(title);
  const input = h("input", { type: "text", value: initial, maxLength: max, autocomplete: "off", ariaLabel: ids.aria, dataset: { field: ids.field } });
  const err = h("p", { className: "error small", ariaLive: "polite" });
  const go = h("button", { type: "submit", textContent: ok, dataset: { action: ids.action } });
  const form = h("form", { className: "dlg-body" }, h("label", {}, "Name ", input), err);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const p = problem(input.value);
    if (p) {
      err.textContent = p;
      return;
    }
    m.close();
    then(cleanName(input.value));
  });
  m.body.append(form);
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  go.addEventListener("click", (e) => {
    e.preventDefault();
    form.requestSubmit();
  });
  input.focus();
  input.select();
}

/**
 * Asks where to move folder `k`: the top level or another folder (not itself or what's in it). `here` is its
 * parent now ("" = top level); `clash` says why it can't go under `to`; `move` makes the change.
 */
export function moveFolderDialog(k: Category, tree: CategoriesFile, here: string, clash: (to: string | null) => string | null, move: (to: string | null) => void): void {
  const m = modal(`Move folder "${k.name}"`);
  const sel = h(
    "select",
    { ariaLabel: "Move into", dataset: { field: "folder-parent" } },
    h("option", { value: "", textContent: "Top level", selected: !here }),
    ...moveTargets(tree, k.id).map((t) => h("option", { value: t.id, textContent: pathName(tree, t.id), selected: t.id === here })),
  );
  const err = h("p", { className: "error small", ariaLive: "polite" });
  const go = h("button", { type: "button", textContent: "Move", dataset: { action: "confirm-move-folder" } });
  go.addEventListener("click", () => {
    const to = sel.value || null;
    if ((to ?? "") === here) return m.close();
    const why = clash(to);
    if (why) {
      err.textContent = why;
      return;
    }
    m.close();
    move(to);
  });
  m.body.append(h("div", { className: "dlg-body" }, h("label", {}, "Move into ", sel), err));
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
}

/**
 * Asks whether to delete folder `name`. `n` = how many of what it holds (`noun`, e.g. "region") go to `backTo`,
 * `sub` = how many folders are inside it (they move up a level).
 */
export function confirmDeleteFolder(name: string, n: number, sub: number, noun: string, backTo: string): Promise<boolean> {
  const parts = [`"${name}" will be deleted.`];
  if (n) parts.push(`Its ${n === 1 ? `${noun} isn't` : `${n} ${noun}s aren't`} deleted: ${n === 1 ? "it goes" : "they go"} back to ${backTo}.`);
  if (sub) parts.push(`The ${sub === 1 ? "folder" : `${sub} folders`} inside ${sub === 1 ? "it moves" : "move"} up a level.`);
  return confirmBox("Delete folder?", parts.join(" "), "Delete folder", "Cancel", true);
}
