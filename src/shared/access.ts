/**
 * Who may do what on the admin page: the permission names, the presets the Users tab offers, and the
 * rules the admin API (worker/) applies to every change before it reaches the repository. The admin page
 * uses the same functions to hide what a user can't do, but that is only a convenience: the API is
 * where the rules are enforced.
 *
 * The list of users lives in content/access.json. The repository owner (the API's OWNER_ID) always has
 * every permission, whatever that file says, so nobody can lock them out.
 */

import { CATEGORIES_PATH, checkCategories, diffCategories, placements, type CategoriesFile } from "./categories.ts";
import { routeShapeProblem } from "./routes.ts";

export const PERMISSIONS = ["maps", "regions", "editOthers", "deleteOthers", "renameIds", "users"] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<Permission, { label: string; help: string }> = {
  maps: { label: "Base maps & slots", help: "Open the Base maps tab: upload or replace base map images, add slots and change slot settings." },
  regions: { label: "Create maps", help: "Draw new maps, and edit or delete the maps they created. Also manage map folders and sort maps into them." },
  editOthers: { label: "Edit others' maps", help: "Change maps other people created." },
  deleteOthers: { label: "Delete others' maps", help: "Delete maps other people created." },
  renameIds: { label: "Change map ids", help: "Change a map's id (More… → Change id…). Every embed link that uses the old id stops working, so this is for administrators." },
  users: { label: "Manage users", help: "Open the Users tab: add people and change what they can do (only up to their own permissions)." },
};

export const PRESETS: { name: string; permissions: Permission[] }[] = [
  { name: "Contributor", permissions: ["regions"] },
  { name: "Editor", permissions: ["regions", "editOthers"] },
  { name: "Admin", permissions: ["maps", "regions", "editOthers", "deleteOthers", "renameIds", "users"] },
];

/** Short names for the one-line summary under a person's role ("Create regions, edit others'"). */
const SHORT: Record<Permission, string> = {
  maps: "base maps & slots",
  regions: "create maps",
  editOthers: "edit others'",
  deleteOthers: "delete others'",
  renameIds: "change ids",
  users: "manage users",
};
export function summaryOf(perms: readonly Permission[]): string {
  if (!perms.length) return "No permissions";
  if (PERMISSIONS.every((p) => perms.includes(p))) return "Everything";
  const text = PERMISSIONS.filter((p) => perms.includes(p)).map((p) => SHORT[p]).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
/** A GitHub account, by its permanent numeric id (logins can be renamed) and the login it had when stored. */
export interface Account {
  id: number;
  login: string;
}

export interface AccessUser extends Account {
  permissions: Permission[];
  /** When they were added, and by whom (login). Informational. */
  added?: string;
  addedBy?: string;
}

/** content/access.json */
export interface AccessFile {
  $schema?: string;
  users: AccessUser[];
}

export const ACCESS_PATH = "content/access.json";
export const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

const isPermission = (p: unknown): p is Permission => typeof p === "string" && (PERMISSIONS as readonly string[]).includes(p);

/** The preset whose permissions are exactly these, or null ("Custom"). */
export function presetOf(perms: readonly Permission[]): string | null {
  const set = new Set(perms);
  const hit = PRESETS.find((p) => p.permissions.length === set.size && p.permissions.every((x) => set.has(x)));
  return hit?.name ?? null;
}

/** Problems with an access file's shape (beyond the JSON schema): duplicate ids, unknown permissions. */
export function checkAccess(a: unknown): string[] {
  const errs: string[] = [];
  if (!a || typeof a !== "object" || !Array.isArray((a as AccessFile).users)) return ["access.json must be an object with a users list."];
  const seen = new Set<number>();
  for (const [i, u] of (a as AccessFile).users.entries()) {
    const where = `users[${i}]`;
    if (!u || typeof u !== "object") {
      errs.push(`${where} isn't an object.`);
      continue;
    }
    if (!Number.isSafeInteger(u.id) || u.id <= 0) errs.push(`${where}.id must be a GitHub account id (a positive whole number).`);
    if (typeof u.login !== "string" || !LOGIN.test(u.login)) errs.push(`${where}.login isn't a valid GitHub username.`);
    if (!Array.isArray(u.permissions) || !u.permissions.every(isPermission)) errs.push(`${where}.permissions has an unknown permission.`);
    else if (new Set(u.permissions).size !== u.permissions.length) errs.push(`${where}.permissions lists a permission twice.`);
    if (seen.has(u.id)) errs.push(`${where}: the account ${u.id} is listed twice.`);
    seen.add(u.id);
  }
  return errs;
}

/** What `userId` may do. The owner has everything; someone not listed has nothing (null). */
export function permissionsOf(access: AccessFile | null, userId: number, ownerId: number): Set<Permission> | null {
  if (userId === ownerId) return new Set(PERMISSIONS);
  const u = access?.users.find((x) => x.id === userId);
  return u ? new Set(u.permissions.filter(isPermission)) : null;
}

/** The account a region belongs to. Regions saved before owners existed belong to the repository owner. */
export function regionOwner(f: { properties?: { createdBy?: Account } } | null | undefined, ownerId: number): number {
  const id = f?.properties?.createdBy?.id;
  return typeof id === "number" ? id : ownerId;
}

/** Who may hand a region to another creator: the repository owner, or anyone allowed to manage users (admins). */
export const canTransferRegions = (perms: ReadonlySet<Permission> | null, isOwner: boolean) => isOwner || !!perms?.has("users");

/**
 * A commit that removes a region file and adds another one is a change of id (embeds that use the old id break),
 * which needs "Change region ids". Deleting or creating regions alone is unaffected.
 */
export function checkIdChange(paths: { path: string; before: boolean; after: boolean }[], actor: Actor): string | null {
  if (actor.owner || actor.permissions.has("renameIds")) return null;
  const regions = paths.filter((c) => pathKind(c.path) === "region");
  return regions.some((c) => c.before && !c.after) && regions.some((c) => !c.before && c.after) ? "You don't have permission to change a map's id." : null;
}

/** True when two regions differ only in who created them and the save stamps (so an ownership transfer, nothing else). */
function onlyOwnershipDiffers(a: RegionLike, b: RegionLike): boolean {
  const strip = (r: RegionLike) => {
    const props: Record<string, unknown> = { ...r.properties };
    for (const k of ["createdBy", "created", "updatedBy", "updated"]) delete props[k];
    return { ...r, properties: props };
  };
  return same(strip(a), strip(b));
}

export const canEditRegion = (perms: ReadonlySet<Permission> | null, userId: number, owner: number) =>
  !!perms && (owner === userId ? perms.has("regions") : perms.has("editOthers"));

export const canDeleteRegion = (perms: ReadonlySet<Permission> | null, userId: number, owner: number) =>
  !!perms && (owner === userId ? perms.has("regions") : perms.has("deleteOthers"));

/** What a path in the repository is, for the rules below. */
export type PathKind = "region" | "pin" | "route" | "maps" | "access" | "categories" | "content" | "outside";
const REGION_FILE = /^content\/regions\/([a-z0-9][a-z0-9-]{0,63})\.json$/;
const PIN_FILE = /^content\/pins\/([a-z0-9][a-z0-9-]{0,63})\.json$/;
const ROUTE_FILE = /^content\/routes\/([a-z0-9][a-z0-9-]{0,63})\.json$/;

export function pathKind(path: string): PathKind {
  if (REGION_FILE.test(path)) return "region";
  if (PIN_FILE.test(path)) return "pin";
  if (ROUTE_FILE.test(path)) return "route";
  if (path === ACCESS_PATH) return "access";
  if (path === CATEGORIES_PATH) return "categories";
  if (path === "content/slots.json" || path.startsWith("content/maps/") || path.startsWith("content/incoming/")) return "maps";
  if (path.startsWith("content/")) return "content";
  return "outside";
}

/** One file a commit adds, changes or removes. `before`/`after` are the file's text (null = absent); only read for regions, access.json and categories.json. */
export interface FileDiff {
  path: string;
  before: string | null;
  after: string | null;
  /**
   * For categories.json: who created each region whose category changes, as of the commit being built on
   * (region id → creator's account id, or null when no such region exists). The API looks these up.
   */
  regionOwners?: Record<string, number | null>;
}

export interface Actor extends Account {
  permissions: ReadonlySet<Permission>;
  owner: boolean;
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/**
 * A region, pin or route file's text as an object: null when the file is absent, undefined when it is there but isn't
 * a JSON object (unparseable, or `null`, `false`, a number...). Callers fail closed on undefined: a broken file is
 * neither "new" nor "deleted".
 */
const parseItem = (text: string | null): RegionLike | null | undefined => {
  if (text === null) return null;
  const v = parse(text);
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as RegionLike) : undefined;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
type RegionLike = { id?: unknown; properties?: { createdBy?: Account; updatedBy?: Account; updated?: string; created?: string } };

/**
 * Whether `actor` may make this change. Returns the reason it's refused, or null when it's allowed.
 * Shape checks (JSON schema) are done separately; this is only about who may change what.
 */
export function checkChange(d: FileDiff, actor: Actor, ownerId: number): string | null {
  const kind = pathKind(d.path);
  const has = (p: Permission) => actor.owner || actor.permissions.has(p);
  switch (kind) {
    case "outside":
      return `Only files in content/ can be changed from the admin page (not ${d.path}).`;
    case "content":
      return actor.owner ? null : `Only the repository owner can change ${d.path}.`;
    case "maps":
      if (!has("maps")) return "You don't have permission to change maps or slots.";
      if (d.path === "content/slots.json" && d.after === null) return "slots.json can't be deleted.";
      return null;
    case "access":
      return checkAccessChange(d, actor, ownerId);
    case "region":
      return checkRegionChange(d, actor, ownerId);
    case "pin":
      return checkPinChange(d, actor, ownerId, PIN_FILE, PIN_WORDS);
    case "route":
      return checkPinChange(d, actor, ownerId, ROUTE_FILE, ROUTE_WORDS) ?? routeShape(d);
    case "categories":
      return checkCategoriesChange(d, actor);
  }
}

/**
 * Who may add a region or pin that names someone else as its creator: the owner, and people who may both edit and
 * delete other people's regions (they can already do both to them). That is what lets them restore someone else's
 * deleted region from the trash without taking it over.
 */
const mayRecordCreator = (actor: Actor) => actor.owner || (actor.permissions.has("regions") && actor.permissions.has("editOthers") && actor.permissions.has("deleteOthers"));

function checkRegionChange(d: FileDiff, actor: Actor, ownerId: number): string | null {
  const id = REGION_FILE.exec(d.path)![1];
  const before = parseItem(d.before);
  const after = parseItem(d.after);
  if (after === undefined) return `${d.path} isn't valid JSON (a map file must be a JSON object).`;
  // A broken file can still be deleted by whoever could delete it if it were whole (its owner is unknown: the repository owner).
  const owner = regionOwner(before ?? null, ownerId);
  const mine = owner === actor.id;
  if (after === null) {
    if (actor.owner || canDeleteRegion(actor.permissions, actor.id, owner)) return null;
    return mine ? "You don't have permission to delete maps." : `You can't delete "${id}": someone else created it.`;
  }
  if (after.id !== id) return `The map in ${d.path} must have the id "${id}".`;
  const updatedBy = after.properties?.updatedBy;
  if (!updatedBy || updatedBy.id !== actor.id || updatedBy.login !== actor.login) return `"${id}" must be saved with updatedBy set to you (${actor.login}).`;
  // Its creator is unknown, so overwriting it (and naming any creator) needs what editing and deleting others' maps needs.
  if (before === undefined) return mayRecordCreator(actor) ? null : `"${id}" is damaged on the branch, so only someone who may edit and delete others' maps can replace it.`;
  if (before === null) {
    if (!actor.owner && !actor.permissions.has("regions")) return "You don't have permission to create maps.";
    const c = after.properties?.createdBy;
    if (c && mayRecordCreator(actor)) return null; // The owner may record someone else as the creator (e.g. when moving regions over, or restoring a deleted one).
    if (!c || c.id !== actor.id || c.login !== actor.login) return `New map "${id}" must have createdBy set to you (${actor.login}).`;
    return null;
  }
  const transfer = !same(before.properties?.createdBy, after.properties?.createdBy);
  const mayTransfer = canTransferRegions(actor.permissions, actor.owner);
  // An admin taking someone else's region over would gain editing and deleting it, so that needs both "Edit others'" and "Delete others'"
  // too, whether or not they may edit it now. (Non-admins can't transfer at all: refused below.)
  if (transfer && mayTransfer && !actor.owner && owner !== actor.id && after.properties?.createdBy?.id === actor.id && !(actor.permissions.has("editOthers") && actor.permissions.has("deleteOthers")))
    return `You can't transfer "${id}" to yourself without permission to ${actor.permissions.has("editOthers") ? "delete" : "edit"} others' maps.`;
  // Handing a region to someone else is allowed to the owner and admins, even for regions they couldn't otherwise edit, as long as nothing else changes.
  if (transfer && mayTransfer && !actor.owner && !canEditRegion(actor.permissions, actor.id, owner) && onlyOwnershipDiffers(before, after)) return null;
  if (!actor.owner && !canEditRegion(actor.permissions, actor.id, owner))
    return mine ? "You don't have permission to edit maps." : `You can't edit "${id}": someone else created it.`;
  if (transfer && !mayTransfer) return `Only the repository owner or an admin can change who created "${id}".`;
  return null;
}

/** How the messages below name a pin or a route. */
interface ItemWords {
  /** "the pin", "the route" */
  the: string;
  /** "pins", "routes" */
  many: string;
  /** "placed", "drew" */
  made: string;
  /** "place pins", "draw routes" */
  create: string;
}
const PIN_WORDS: ItemWords = { the: "the pin", many: "pins", made: "placed", create: "place pins" };
const ROUTE_WORDS: ItemWords = { the: "the route", many: "routes", made: "drew", create: "draw routes" };

/**
 * Map pins and routes follow the region rules: "Create regions" lets someone place pins (draw routes) and change or
 * delete their own; "Edit others' regions" changes anyone's, "Delete others' regions" deletes anyone's. Who created
 * one can only be set when it is made (and by the repository owner, who may record someone else).
 */
function checkPinChange(d: FileDiff, actor: Actor, ownerId: number, file: RegExp, w: ItemWords): string | null {
  const id = file.exec(d.path)![1];
  const before = parseItem(d.before);
  const after = parseItem(d.after);
  if (after === undefined) return `${d.path} isn't valid JSON (it must be a JSON object).`;
  const owner = regionOwner(before ?? null, ownerId);
  const mine = owner === actor.id;
  if (after === null) {
    if (actor.owner || canDeleteRegion(actor.permissions, actor.id, owner)) return null;
    return mine ? `You don't have permission to delete ${w.many}.` : `You can't delete ${w.the} "${id}": someone else ${w.made} it.`;
  }
  if (after.id !== id) return `${w.the.charAt(0).toUpperCase()}${w.the.slice(1)} in ${d.path} must have the id "${id}".`;
  const updatedBy = after.properties?.updatedBy;
  if (!updatedBy || updatedBy.id !== actor.id || updatedBy.login !== actor.login) return `${w.the.charAt(0).toUpperCase()}${w.the.slice(1)} "${id}" must be saved with updatedBy set to you (${actor.login}).`;
  if (before === undefined) return mayRecordCreator(actor) ? null : `${w.the.charAt(0).toUpperCase()}${w.the.slice(1)} "${id}" is damaged on the branch, so only someone who may edit and delete others' ${w.many} can replace it.`;
  if (before === null) {
    if (!actor.owner && !actor.permissions.has("regions")) return `You don't have permission to ${w.create}.`;
    const c = after.properties?.createdBy;
    if (c && mayRecordCreator(actor)) return null;
    if (!c || c.id !== actor.id || c.login !== actor.login) return `The new ${w.the.slice(4)} "${id}" must have createdBy set to you (${actor.login}).`;
    return null;
  }
  if (!actor.owner && !canEditRegion(actor.permissions, actor.id, owner)) return mine ? `You don't have permission to edit ${w.many}.` : `You can't edit ${w.the} "${id}": someone else ${w.made} it.`;
  if (!actor.owner && !same(before.properties?.createdBy, after.properties?.createdBy)) return `Only the repository owner can change who ${w.made} "${id}".`;
  return null;
}

/** A route's size limits, which the JSON schema can't count (see routes.ts), so nothing saved can fail the build. */
function routeShape(d: FileDiff): string | null {
  if (d.after === null) return null;
  const why = routeShapeProblem((parse(d.after) as { geometry?: unknown } | undefined)?.geometry);
  return why ? `${d.path}: ${why}.` : null;
}

function checkAccessChange(d: FileDiff, actor: Actor, ownerId: number): string | null {
  if (!actor.owner && !actor.permissions.has("users")) return "You don't have permission to manage users.";
  if (d.after === null) return "access.json can't be deleted.";
  const after = parse(d.after) as AccessFile | undefined;
  const errs = checkAccess(after);
  if (errs.length) return `access.json: ${errs[0]}`;
  if (actor.owner) return null;
  const stored = d.before === null ? null : parse(d.before);
  // A damaged file on the branch can't be compared with (and would throw below), so only the owner may replace it.
  if (d.before !== null && checkAccess(stored).length) return "access.json is damaged on the branch, so only the repository owner can replace it.";
  const before = (stored as AccessFile | null) ?? { users: [] };
  const old = new Map(before.users.map((u) => [u.id, u]));
  const next = new Map(after!.users.map((u) => [u.id, u]));
  // Nobody but the owner changes their own entry, or the owner's.
  for (const id of [actor.id, ownerId]) if (!same(old.get(id), next.get(id))) return id === actor.id ? "You can't change your own permissions." : "You can't change the repository owner's entry.";
  // Permissions can only be handed out by someone who has them.
  for (const u of next.values()) {
    const had = new Set(old.get(u.id)?.permissions ?? []);
    const extra = u.permissions.filter((p) => !had.has(p) && !actor.permissions.has(p));
    if (extra.length) return `You can't give ${u.login} "${PERMISSION_LABELS[extra[0]].label}": you don't have it yourself.`;
  }
  // Taking a permission away is fine only if the actor holds it too (so an editor can't strip an admin).
  for (const u of old.values()) {
    const now = new Set(next.get(u.id)?.permissions ?? []);
    const lost = u.permissions.filter((p) => !now.has(p) && !actor.permissions.has(p));
    if (lost.length) return `You can't take "${PERMISSION_LABELS[lost[0]].label}" from ${u.login}: you don't have it yourself.`;
  }
  return null;
}

/**
 * categories.json: folders have no owner, so anyone who may create regions can add, rename, move, reorder and
 * delete any folder and put any region in any folder (the region files themselves don't change). Only what
 * isn't a plain tidy-up is checked: the file must be valid, and a region put in a folder must exist.
 */
function checkCategoriesChange(d: FileDiff, actor: Actor): string | null {
  if (!actor.owner && !actor.permissions.has("regions")) return "You don't have permission to change categories.";
  const parsed = d.after === null ? { categories: [] } : (parse(d.after) as CategoriesFile | undefined);
  if (d.after !== null) {
    if (parsed === undefined) return `${d.path} isn't valid JSON.`;
    const errs = checkCategories(parsed);
    if (errs.length) return `categories.json: ${errs[0]}`;
  }
  const after = parsed as CategoriesFile;
  const before = d.before === null ? null : (parse(d.before) as CategoriesFile | undefined);
  if (before === undefined) return "categories.json before this change isn't valid JSON.";
  const diff = diffCategories(before, after);
  const gone = new Set(diff.removed);
  const placedBefore = placements(before);
  const placedAfter = placements(after);
  for (const id of diff.moved) {
    if (actor.owner) break; // The repository owner's commits aren't looked up.
    if (gone.has(placedBefore.get(id) ?? "") && !placedAfter.has(id)) continue;
    const owner = d.regionOwners?.[id];
    if (owner === undefined) return `Can't tell whether "${id}" exists.`;
    // A leftover id of a region that was deleted: anyone may tidy it away, but nobody may reserve a new one.
    if (owner === null && placedAfter.has(id)) return `There's no map "${id}" to put in a category.`;
  }
  return null;
}

