/** The checks on a commit before the branch moves to it: changed files, permissions, schemas and per-file content rules. Diagram: docs/architecture/07-save.md. */
import { diffCategories, MAX_MOVED_PER_COMMIT, regionsPerCommit, type CategoriesFile } from "../../src/shared/categories.ts";
import { checkChange, checkIdChange, pathKind, regionOwner, type Actor, type FileDiff, type PathKind } from "../../src/shared/access.ts";
import { fileProblems } from "../../src/shared/content-rules.ts";
import { ID_PATTERN } from "../../src/shared/ids.ts";
import { checkTimeline, type SlotTimeline } from "../../src/shared/timeline.ts";
import { validateAccess, validateAlign, validateCategories, validateMap, validatePin, validateRegion, validateRoute, validateSlots, type ValidateFn } from "./generated/validators.js";
import { blobText, early, gh, ghJson, regionInfo } from "./github.ts";
import { MAX_SCHEMA_ERRORS, ownerId, readJson, repoPath, schemaError, type SchemaFailure } from "./http.ts";
import { HttpError, type Env, type Upstream } from "./types.ts";

export const MAX_CHANGED_FILES = 400;
/** Region and access files whose text a single commit may make the API read (each is a subrequest). */
const MAX_READ_FILES = MAX_MOVED_PER_COMMIT;
/** Files whose text is asked for ahead of the one being checked. The runtime sends six requests at a time anyway, and a bigger window would hold more big maps in memory at once. */
const READ_AHEAD = 6;

interface TreeEntry {
  path: string;
  mode: string;
  type: string;
  sha: string;
}
interface Changed {
  path: string;
  before: string | null;
  after: string | null;
  mode?: string;
  type?: string;
}

async function treeEntries(env: Env, up: Upstream, sha: string | null): Promise<Map<string, TreeEntry>> {
  if (!sha) return new Map();
  const t = await ghJson<{ tree: TreeEntry[]; truncated?: boolean }>(env, up, `${repoPath(env)}/git/trees/${sha}`);
  if (t.truncated) throw new HttpError(422, "That folder is too big for the admin API to check.");
  return new Map(t.tree.map((e) => [e.path, e]));
}

/**
 * Every file that differs between two trees, descending only into folders that changed. Anything that
 * changes outside content/ is reported as the folder itself (it's refused anyway).
 */
async function diffTrees(env: Env, up: Upstream, a: string | null, b: string | null, prefix = "", out: Changed[] = []): Promise<Changed[]> {
  const [ea, eb] = await Promise.all([treeEntries(env, up, a), treeEntries(env, up, b)]);
  for (const name of new Set([...ea.keys(), ...eb.keys()])) {
    const x = ea.get(name);
    const y = eb.get(name);
    if (x && y && x.sha === y.sha && x.type === y.type && x.mode === y.mode) continue;
    const full = prefix + name;
    if (out.length > MAX_CHANGED_FILES) throw new HttpError(422, `That commit changes more than ${MAX_CHANGED_FILES} files.`);
    const xt = x?.type === "tree";
    const yt = y?.type === "tree";
    if (xt || yt) {
      if (full !== "content" && !full.startsWith("content/")) {
        out.push({ path: `${full}/`, before: x?.sha ?? null, after: y?.sha ?? null, type: "tree" });
        continue;
      }
      if (x && !xt) out.push({ path: full, before: x.sha, after: null, mode: x.mode, type: x.type });
      if (y && !yt) out.push({ path: full, before: null, after: y.sha, mode: y.mode, type: y.type });
      await diffTrees(env, up, xt ? x!.sha : null, yt ? y!.sha : null, `${full}/`, out);
    } else out.push({ path: full, before: x?.sha ?? null, after: y?.sha ?? null, mode: y?.mode, type: y?.type });
  }
  return out;
}

/** Every file the commit with tree `tree` changes compared to `parentSha`, the commit it builds on. */
export async function changedFiles(env: Env, up: Upstream, parentSha: string, tree: string): Promise<Changed[]> {
  const parent = await ghJson<{ tree: { sha: string } }>(env, up, `${repoPath(env)}/git/commits/${parentSha}`);
  return diffTrees(env, up, parent.tree.sha, tree);
}

/** Ids of the regions a categories.json change moves between folders (empty if the file doesn't parse; the checks report that). */
function movedRegions(d: FileDiff): string[] {
  try {
    const before = d.before === null ? null : (JSON.parse(d.before) as CategoriesFile);
    const after = d.after === null ? null : (JSON.parse(d.after) as CategoriesFile);
    return diffCategories(before, after).moved;
  } catch {
    return [];
  }
}

/** Who created each of these regions as of commit `ref` (null = no such region there). Regions saved before owners existed belong to the repository owner. */
async function regionOwners(env: Env, up: Upstream, ref: string, ids: string[]): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  await Promise.all(
    ids.map(async (id) => {
      if (!ID_PATTERN.test(id)) return void (out[id] = null);
      out[id] = (await regionInfo(env, up, id, ref))?.owner ?? null;
    }),
  );
  return out;
}

const MAP_FILE = /^content\/maps\/([^/]+)\.json$/;
/** The upload dialog's alignment sidecar, content/incoming/<image file name>.align.json (schema/align.schema.json). */
const ALIGN_FILE = /^content\/incoming\/[^/]+\.align\.json$/;
/** A map, slots or alignment sidecar file that doesn't match its schema fails `npm run validate`, which holds up every deploy after it: refuse it here. */
async function checkMapsFile(env: Env, up: Upstream, path: string, blob: string, commitSha: string): Promise<string | SchemaFailure | null> {
  if (ALIGN_FILE.test(path)) {
    let data: unknown;
    try {
      data = JSON.parse(await blobText(env, up, blob));
    } catch {
      return `${path} isn't valid JSON.`;
    }
    return schemaError(validateAlign, data, path);
  }
  const m = MAP_FILE.exec(path);
  if (path !== "content/slots.json" && !m) return null;
  let data: unknown;
  try {
    data = JSON.parse(await blobText(env, up, blob));
  } catch {
    return `${path} isn't valid JSON.`;
  }
  const bad = schemaError(m ? validateMap : validateSlots, data, path);
  if (bad) return bad;
  if (m) return (data as { id?: string }).id === m[1] ? null : `The map in ${path} must have the id "${m[1]}".`;
  for (const [slug, slot] of Object.entries((data as { slots: Record<string, { timeline?: SlotTimeline }> }).slots)) {
    const bad = slot.timeline ? checkTimeline(slot.timeline, `${path}: slot "${slug}"`) : [];
    if (bad.length) return bad[0];
  }
  // Every slot has to show a map that exists in the commit.
  const maps = new Set<string>();
  const r = await gh(env, up, `${repoPath(env)}/contents/content/maps?ref=${encodeURIComponent(commitSha)}`);
  if (!r.ok) return null; // Can't list the maps (a folder over 1,000 files, or GitHub is unwell): the deploy's own validation is the backstop.
  for (const f of await readJson<{ name: string }[]>(r)) if (f.name.endsWith(".json")) maps.add(f.name.slice(0, -5));
  for (const [slug, slot] of Object.entries((data as { slots: Record<string, { map: string }> }).slots)) if (!maps.has(slot.map)) return `Slot "${slug}" points at the map "${slot.map}", which doesn't exist.`;
  return null;
}

/** The files whose text the API reads and checks, with the schema each must match (any other kind: only whether it exists matters). */
const SCHEMA_OF: Partial<Record<PathKind, ValidateFn>> = { region: validateRegion, pin: validatePin, route: validateRoute, access: validateAccess, categories: validateCategories };

const REGION_PATH = /^content\/regions\/([^/]+)\.json$/;

/** Why a commit is refused (empty = fine), and every schema error of its files, as `npm run validate` lists them. */
export interface Review {
  problems: string[];
  schemaErrors: string[];
}

/**
 * Checks a commit the admin page wants to put on the branch; returns the reasons it's refused (no problems = fine).
 * `changes` is what it changes compared to its parent (changedFiles).
 * `owners`, when given, gets the creator of every region the commit writes (by id), for the comments' owner snapshots.
 */
export async function reviewCommit(env: Env, up: Upstream, actor: Actor, parentSha: string, commitSha: string, changes: Changed[], owners?: Record<string, number>): Promise<Review> {
  const problems: string[] = [];
  const schemaErrors: string[] = [];
  const schemaFailed = (f: SchemaFailure) => {
    problems.push(f.message);
    schemaErrors.push(...f.errors.slice(0, MAX_SCHEMA_ERRORS - schemaErrors.length));
  };
  const reads = changes.filter((c) => SCHEMA_OF[pathKind(c.path)]);
  const maxReads = regionsPerCommit(actor.owner);
  if (reads.length > maxReads) return { problems: [`That commit changes ${reads.length} maps; the admin page saves at most ${maxReads} at a time.`], schemaErrors };
  const idProblem = checkIdChange(changes.map((c) => ({ path: c.path, before: !!c.before, after: !!c.after })), actor);
  if (idProblem) return { problems: [idProblem], schemaErrors };
  const notPlain = (c: Changed) => !!c.after && (c.type !== "blob" || c.mode !== "100644");
  /** A file's text before and after. */
  const readTexts = (c: Changed) => {
    const kind = pathKind(c.path);
    // The owner may change any region, so what one was before doesn't matter: not reading it halves the subrequests of a big save.
    const skipBefore = actor.owner && (kind === "region" || kind === "pin" || kind === "route") && c.after !== null;
    return Promise.all([c.before ? (skipBefore ? "{}" : blobText(env, up, c.before)) : null, c.after ? blobText(env, up, c.after) : null]);
  };
  const texts = new Map<Changed, ReturnType<typeof readTexts>>();
  const toRead = reads.filter((c) => !notPlain(c));
  const readAhead = (from: number) => {
    for (const c of toRead.slice(from, from + READ_AHEAD)) if (!texts.has(c)) texts.set(c, early(readTexts(c)));
  };
  readAhead(0);
  for (const c of changes) {
    if (c.type === "tree") {
      problems.push(checkChange({ path: c.path, before: null, after: null }, actor, ownerId(env)) ?? `${c.path} can't be changed here.`);
      continue;
    }
    if (notPlain(c)) {
      problems.push(`${c.path} must be a plain file.`);
      continue;
    }
    const kind = pathKind(c.path);
    const schema = SCHEMA_OF[kind];
    const d: FileDiff = { path: c.path, before: null, after: null };
    if (schema) {
      const at = toRead.indexOf(c);
      readAhead(at);
      [d.before, d.after] = await texts.get(c)!;
      texts.delete(c); // Checked files' texts needn't stay in memory.
      if (kind === "categories" && !actor.owner) {
        const moved = movedRegions(d);
        if (moved.length > MAX_READ_FILES) {
          problems.push(`That commit moves ${moved.length} maps between categories; the admin page does at most ${MAX_READ_FILES} at a time.`);
          continue;
        }
        d.regionOwners = await regionOwners(env, up, parentSha, moved);
        // A region created in this same commit isn't in the parent yet: its creator is who the commit says (its own checks hold it to the actor).
        const added = moved.filter((id) => d.regionOwners![id] === null && changes.some((x) => x.path === `content/regions/${id}.json` && !x.before && x.after));
        if (added.length) Object.assign(d.regionOwners, await regionOwners(env, up, commitSha, added));
      }
    } else {
      // Only whether the file exists matters for these.
      d.before = c.before ? "" : null;
      d.after = c.after ? "" : null;
    }
    const why = checkChange(d, actor, ownerId(env));
    if (why) {
      problems.push(why);
      continue;
    }
    if (kind === "maps" && c.after !== null) {
      const err = await checkMapsFile(env, up, c.path, c.after, commitSha);
      if (typeof err === "string") problems.push(err);
      else if (err) schemaFailed(err);
    }
    if (d.after !== null && schema) {
      let data: unknown;
      try {
        data = JSON.parse(d.after);
      } catch {
        problems.push(`${c.path} isn't valid JSON.`);
        continue;
      }
      const err = schemaError(schema, data, c.path);
      if (err) {
        schemaFailed(err);
        continue;
      }
      // The per-file rules `npm run validate` adds to the schema (src/shared/content-rules.ts). The owner's saves skip them (as they skip reading what a file was): they can push to the repository anyway, and a big save would cost too much CPU.
      if (!actor.owner) problems.push(...fileProblems(kind, c.path, data));
      const rm = kind === "region" ? REGION_PATH.exec(c.path) : null;
      if (rm && owners) owners[rm[1]] = regionOwner(data as { properties?: { createdBy?: { id: number; login: string } } }, ownerId(env));
    }
  }
  return { problems, schemaErrors };
}
