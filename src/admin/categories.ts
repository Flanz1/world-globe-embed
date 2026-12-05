/**
 * Region folders (categories) on the admin page: the state (content/categories.json), who may change what, and the
 * dialogs to add, rename, reorder, move and delete folders and to move regions between them. Every change is
 * one commit made on a fresh copy of the file, so two people saving at once don't overwrite each other.
 * The admin API enforces the same rules (src/shared/access.ts): "Create regions" is enough to add categories
 * and manage your own, "Edit others' regions" covers everyone's.
 */
import {
  CATEGORIES_PATH,
  CATEGORY_NAME_MAX,
  addCategory,
  childrenOf,
  moveCategory,
  movePin,
  pinRegion,
  pathName,
  parentOf,
  assignRegions,
  emptyCategories,
  nameProblem,
  pruneRegions,
  removeCategory,
  renameCategory,
  serializeCategories,
  shiftCategory,
  type CategoriesFile,
  type Category,
  MAX_MOVED_PER_COMMIT,
} from "../shared/categories.ts";
import { hasPendingSaves } from "./optimistic.ts";
import { askFolderName, confirmDeleteFolder, moveFolderDialog, readFolderFile, saveFolderFile, type FolderFile } from "./folder-dialogs.ts";
import type { GitHub } from "./github.ts";
import { can } from "./session.ts";

export interface CategoriesDeps {
  gh: () => GitHub;
  /** Redraws the Regions tab after the local state changed. */
  render: () => void;
  /** Who created a region (account id), or null when there's no such region. */
  regionOwner: (id: string) => number | null;
  /** Ids of the regions that exist now (to tidy away ids of deleted ones). */
  regionIds: () => Set<string>;
}

let deps: CategoriesDeps;
let current: CategoriesFile = emptyCategories();

export const categories = (): CategoriesFile => current;
export const initCategories = (d: CategoriesDeps) => void (deps = d);

const file: FolderFile<CategoriesFile> = {
  path: CATEGORIES_PATH,
  empty: emptyCategories,
  valid: (f) => Array.isArray(f?.categories),
  serialize: serializeCategories,
  get: () => current,
  set: (f) => void (current = f),
  gh: () => deps.gh(),
  render: () => deps.render(),
  tidy: (f) => pruneRegions(f, deps.regionIds()),
  owners: (before, after) => {
    const owners: Record<string, number | null> = {};
    for (const k of [...before.categories, ...after.categories]) for (const id of k.regions) owners[id] = deps.regionOwner(id);
    return owners;
  },
};

/** Reads the file; a missing or unreadable one means no categories (everything shows as uncategorized). */
const read = (gh: GitHub): Promise<CategoriesFile> => readFolderFile(file, gh);

export async function loadCategories(): Promise<void> {
  const fresh = await read(deps.gh());
  if (!hasPendingSaves()) current = fresh;
}

/* ── Who may do what ── */

export const canAddCategory = () => can("regions");
/* ── Saving ── */

const save = (message: string, edit: (c: CategoriesFile) => CategoriesFile): Promise<void> => saveFolderFile(file, message, edit);

/** Puts regions in a category (null = uncategorized). A big batch goes in several commits, as many as the admin API accepts at once. */
export async function moveRegions(ids: string[], categoryId: string | null): Promise<void> {
  const name = current.categories.find((k) => k.id === categoryId)?.name;
  for (let i = 0; i < ids.length; i += MAX_MOVED_PER_COMMIT) {
    const part = ids.slice(i, i + MAX_MOVED_PER_COMMIT);
    await save(`Move ${part.length === 1 ? `region ${part[0]}` : `${part.length} regions`} ${name ? `to category ${name}` : "out of its category"}`, (c) => assignRegions(c, part, categoryId));
  }
}

export function moveFolderTo(k: Category, parent: string | null): Promise<void> {
  const to = parent ? pathName(current, parent) : "the top level";
  return save(`Move category ${k.name} to ${to}`, (c) => moveCategory(c, k.id, parent));
}

export const pin = (k: Category, regionId: string, on: boolean): Promise<void> =>
  save(`${on ? "Pin" : "Unpin"} region ${regionId} ${on ? "to the top of" : "in"} category ${k.name}`, (c) => pinRegion(c, k.id, regionId, on));

/** Puts pinned region `id` before (or after) pinned region `other`. */
export const reorderPin = (k: Category, id: string, other: string, after = false): Promise<void> =>
  save(`Reorder pinned regions in category ${k.name}`, (c) => movePin(c, k.id, id, other, after));

export function shift(k: Category, by: -1 | 1): Promise<void> {
  return save(`Move category ${k.name} ${by < 0 ? "up" : "down"}`, (c) => shiftCategory(c, k.id, by));
}

/* ── Dialogs ── */

const NAME_DIALOG = { aria: "Folder name", field: "category-name", action: "confirm-category" };

/** Asks for a name; `except` is the category being renamed. */
const askName = (title: string, ok: string, initial: string, except: string | undefined, parent: string | null, then: (name: string) => void): void =>
  askFolderName(NAME_DIALOG, title, ok, initial, CATEGORY_NAME_MAX, (name) => nameProblem(current, name, except, parent), then);

/** A new folder, at the top level or inside `parent`. */
export function newCategory(parent: string | null = null): void {
  if (!canAddCategory()) return;
  const where = parent ? ` in ${pathName(current, parent)}` : "";
  askName(parent ? "New subfolder" : "New folder", "Add folder", "", undefined, parent, (name) => void save(`Add category ${name}${where}`, (c) => addCategory(c, name, parent).file));
}

export function rename(k: Category): void {
  if (!canAddCategory()) return;
  askName("Rename folder", "Rename", k.name, k.id, parentOf(current, k.id), (name) => void save(`Rename category ${k.name} to ${name}`, (c) => renameCategory(c, k.id, name)));
}

/** Asks where to move a folder: the top level or another folder (not itself or what's in it). */
export function moveFolder(k: Category): void {
  if (!canAddCategory()) return;
  moveFolderDialog(k, current, parentOf(current, k.id) ?? "", (to) => nameProblem(current, k.name, k.id, to), (to) => void moveFolderTo(k, to));
}

export async function remove(k: Category): Promise<void> {
  if (!canAddCategory()) return;
  const n = k.regions.filter((r) => deps.regionIds().has(r)).length;
  const sub = childrenOf(current, k.id).length;
  if (await confirmDeleteFolder(k.name, n, sub, "region", "Uncategorized")) void save(`Delete category ${k.name}`, (c) => removeCategory(c, k.id));
}
