/**
 * The Warp dialog's Apply step (src/admin/warp.ts): checks every ticked region against the full warp, asks to
 * confirm, then writes the warped files in batches (the admin API takes a limited number of region files per save),
 * each file re-read fresh so a save made meanwhile isn't lost. A failed save keeps what is left for "Try the rest
 * again".
 *
 * A factory in the editor's pin-tool.ts style: constants and getters over the dialog's state go in, writes go back
 * through callbacks. `rewrite`, `dryRun`, `heldText` and `commitMessage` are pure, for tests.
 */
import { h } from "./dom.ts";
import { plural, stamp } from "./helpers.ts";
import { modal } from "./region-dialogs.ts";
import { account, currentUser } from "./session.ts";
import { GitHubError, mapLimit, READS_AT_ONCE, type FileChange, type GitHub } from "./github.ts";
import { linesOf, routeGeometry, routeShapeProblem, type RouteFeature } from "../shared/routes.ts";
import type { RegionFeature } from "../shared/region.ts";
import type { PinFeature } from "../shared/pins.ts";
import { regionsPerCommit } from "../shared/categories.ts";
import { serialize, stringifyCompact } from "../shared/json.ts";
import { polygonsOf, round, wrapLonHalfOpen, type Position } from "../shared/geo.ts";
import { warpPoint, warpShape, type WarpFit } from "../shared/warp.ts";
import type { Item, WarpDeps } from "./warp.ts";

/** "2 pins and a route": the pins and routes among `items` ("0 pins" when none). */
export const heldText = (items: Item[]): string => {
  const p = items.filter((i) => i.kind === "pin").length;
  const r = items.filter((i) => i.kind === "route").length;
  return r ? `${plural(p, "pin")} and ${plural(r, "route")}` : plural(p, "pin");
};

/** The files of one save as they are now, in the batch's order; null for one that was deleted meanwhile. */
export const readBatch = (gh: Pick<GitHub, "readFile">, batch: Item[]): Promise<(string | null)[]> =>
  mapLimit(batch, READS_AT_ONCE, async (it) => {
    try {
      return (await gh.readFile(it.path)).text;
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
  });

/** Rewrites one region or pin file for the new map, from its current text. null = nothing to do (moved already, or gone). */
export function rewrite(it: Item, text: string, f: WarpFit, from: string, toMap: string): { content: string } | { problem: string } | null {
  if (it.kind === "route") {
    const r = JSON.parse(text) as RouteFeature;
    if (r.properties.map !== from) return null;
    const lines = linesOf(r.geometry).map((l) => l.map((q) => warpPoint(f, q)).map(([lon, lat]) => [round(wrapLonHalfOpen(lon)), round(Math.max(-90, Math.min(90, lat)))] as Position));
    const geometry = routeGeometry(lines);
    const bad = routeShapeProblem(geometry);
    if (bad) return { problem: bad };
    const next: RouteFeature = { ...r, properties: { ...r.properties, map: toMap, updatedBy: account(), updated: stamp() }, geometry };
    return { content: serialize(next) };
  }
  if (it.kind === "pin") {
    const p = JSON.parse(text) as PinFeature;
    if (p.properties.map !== from) return null;
    const [lon, lat] = warpPoint(f, p.geometry.coordinates);
    const next: PinFeature = { ...p, properties: { ...p.properties, map: toMap, updatedBy: account(), updated: stamp() }, geometry: { type: "Point", coordinates: [round(lon), round(lat)] } };
    return { content: stringifyCompact(next) + "\n" };
  }
  const r = JSON.parse(text) as RegionFeature;
  if (r.properties.map !== from) return null;
  const w = warpShape(f, r.geometry, r.properties.provinceBorders);
  if (w.problems.length) return { problem: w.problems[0] };
  const props = { ...r.properties, map: toMap, updatedBy: account(), updated: stamp() };
  if (w.provinceBorders) props.provinceBorders = w.provinceBorders;
  // Same number of parts as before, so the per-part arrays (labels, locks, colours…) still line up.
  if (polygonsOf(w.geometry).length !== polygonsOf(r.geometry).length) return { problem: "a part was lost" };
  return { content: serialize({ ...r, properties: props, geometry: w.geometry }) };
}

/** Checks every ticked region against the full warp before anything is saved. */
export function dryRun(items: Item[], f: WarpFit): { item: Item; problem: string }[] {
  const bad: { item: Item; problem: string }[] = [];
  for (const it of items) {
    if (!it.on || it.kind !== "region") continue;
    const w = warpShape(f, it.geometry!, it.provinceBorders);
    if (w.problems.length) bad.push({ item: it, problem: w.problems[0] });
  }
  return bad;
}

/** The message of save `b` (0-based) of `n`, which moves `batch`. */
export const commitMessage = (batch: Item[], from: string, toMap: string, nPairs: number, b: number, n: number): string =>
  `Warp ${plural(batch.filter((i) => i.kind === "region").length, "map")} and ${heldText(batch)} from base map "${from}" onto "${toMap}" (${nPairs} point pairs${n > 1 ? `, part ${b + 1} of ${n}` : ""})`;

const perSave = () => Math.max(1, regionsPerCommit(!!currentUser()?.owner) - 2);

export interface WarpApplyOptions {
  deps: Pick<WarpDeps, "gh" | "afterCommit">;
  /** The slot's base map, which everything moves onto. */
  toMap: string;
  /** The footer's status line and alert box. */
  status: HTMLElement;
  alert: HTMLElement;
  fit: () => WarpFit | null;
  busy: () => boolean;
  /** The base map the shapes were drawn on (the From select). */
  fromMap: () => string;
  /** The local draft's key for the current From base map. */
  draftKey: () => string;
  items: () => Item[];
  /** How many complete point pairs there are. */
  pairCount: () => number;
  /** What's left on the old base map after a save. */
  setItems: (items: Item[]) => void;
  /** Locks (or unlocks) the controls that change the warp, and sets busy. */
  lock: (on: boolean) => void;
  /** Redraws the list, markers and footer; `refit` fits again, `persist` saves the draft. */
  changed: (refit?: boolean, persist?: boolean) => void;
  /** Forgets the preview's warped shapes. */
  resetWarped: () => void;
  /** Drops the draft under `key` (every ticked thing moved). */
  clearDraft: (key: string) => void;
}

export interface WarpApply {
  /** Moves `todo` (the ticked items) onto the new base map. */
  run: (todo: Item[]) => Promise<void>;
}

export function createWarpApply(o: WarpApplyOptions): WarpApply {
  const { deps, toMap, status, alert } = o;

  async function run(todo: Item[]): Promise<void> {
    // What this warp is about, fixed for the whole save (the controls are locked too, see lock()).
    const f = o.fit();
    if (!f || o.busy() || !todo.length) return;
    const from = o.fromMap();
    const draftKey = o.draftKey();
    const bad = dryRun(o.items(), f);
    const badSet = new Set(bad.map((b) => b.item.path));
    const go = todo.filter((i) => !badSet.has(i.path));
    const per = perSave();
    const saves = Math.ceil(go.length / per);
    const nr = go.filter((i) => i.kind === "region").length;
    const held = heldText(go);
    const ok = await confirmWarp(
      go.length
        ? `Moves ${plural(nr, "map")} and ${held} from ${from} onto ${toMap}, in ${plural(saves, "save")}. You can bring back any map's old outline from its History.`
        : "Nothing can move with these points.",
      bad.map((b) => `${b.item.name}: ${b.problem}`),
      go.length > 0,
    );
    if (!ok || o.busy() || o.fromMap() !== from) return;
    const moved: Item[] = [];
    const skipped: string[] = [];
    let last = "";
    let failed: Error | null = null;
    o.lock(true);
    try {
      alert.hidden = true;
      o.changed(false, false);
      const nPairs = o.pairCount();
      const gh = deps.gh();
      const batches: Item[][] = [];
      for (let i = 0; i < go.length; i += per) batches.push(go.slice(i, i + per));
      for (let b = 0; b < batches.length; b++) {
        status.textContent = `Saving ${b + 1} of ${batches.length}…`;
        const batch = batches[b];
        let batchSkipped: string[] = [];
        try {
          let wrote: Item[] = [];
          const sha = await gh.commit(commitMessage(batch, from, toMap, nPairs, b, batches.length), async () => {
            wrote = [];
            batchSkipped = [];
            const changes: FileChange[] = [];
            const texts = await readBatch(gh, batch);
            for (const [i, it] of batch.entries()) {
              const text = texts[i];
              if (text === null) {
                batchSkipped.push(`${it.name}: it was deleted meanwhile`);
                continue;
              }
              const r = rewrite(it, text, f, from, toMap);
              if (!r) continue;
              if ("problem" in r) {
                batchSkipped.push(`${it.name}: ${r.problem}`);
                continue;
              }
              changes.push({ path: it.path, content: r.content });
              wrote.push(it);
            }
            if (!changes.length) throw new Nothing();
            return changes;
          });
          last = sha;
          moved.push(...wrote);
          skipped.push(...batchSkipped);
        } catch (e) {
          if (e instanceof Nothing) {
            skipped.push(...batchSkipped);
            continue;
          }
          failed = e as Error;
          break;
        }
      }
    } finally {
      o.lock(false);
    }
    const movedSet = new Set(moved.map((i) => i.path));
    // What's left on the old map stays in the list (unticked ones too), so a retry only does the rest.
    o.setItems(o.items().filter((i) => !movedSet.has(i.path)));
    if (failed) {
      const rest = go.filter((i) => !movedSet.has(i.path));
      alert.hidden = false;
      alert.replaceChildren(
        h("p", { className: "error", textContent: `Saving stopped: ${failed.message}` }),
        h("p", { className: "small", textContent: moved.length ? `Moved: ${moved.map((i) => i.name).join(", ")}.` : "Nothing was moved." }),
        h("p", { className: "small", textContent: `Not moved: ${rest.map((i) => i.name).join(", ")}.` }),
        h("button", { type: "button", className: "ghost", textContent: "Try the rest again", dataset: { action: "retry" }, onclick: () => void run(rest) }),
      );
    } else if (skipped.length || bad.length) {
      alert.hidden = false;
      alert.replaceChildren(h("p", { className: "small", textContent: `Not moved: ${[...bad.map((b) => `${b.item.name}: ${b.problem}`), ...skipped].join("; ")}.` }));
    }
    status.textContent = moved.length ? `Moved ${plural(moved.filter((i) => i.kind === "region").length, "map")} and ${heldText(moved)} onto ${toMap}.` : failed ? "" : "Nothing needed moving.";
    // The points stay saved while anything ticked couldn't move (bad ones too), so they can be fixed and tried again.
    const cleared = moved.length > 0 && !failed && !bad.length && go.every((i) => movedSet.has(i.path));
    if (cleared) o.clearDraft(draftKey);
    o.resetWarped();
    o.changed(true, !cleared);
    status.textContent = moved.length ? `Moved ${plural(moved.filter((i) => i.kind === "region").length, "map")} and ${heldText(moved)} onto ${toMap}.` : status.textContent;
    if (last) await deps.afterCommit(last);
  }

  return { run };
}

class Nothing extends Error {}

/** The confirm step: what will happen, and what can't move (with why). */
function confirmWarp(text: string, cant: string[], canGo: boolean): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal("Apply warp");
    let answer = false;
    m.body.append(h("p", { textContent: text }));
    if (cant.length)
      m.body.append(
        h("p", { className: "small", textContent: `${cant.length === 1 ? "One map" : `${cant.length} maps`} can't move with these points and will stay as they are:` }),
        h("ul", { className: "small wp-cant" }, ...cant.map((c) => h("li", { textContent: c }))),
        h("p", { className: "small muted", textContent: "Add a pair near them, or raise Smoothness, and try again for those." }),
      );
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }));
    if (canGo) m.foot.append(h("button", { type: "button", textContent: "Apply warp", dataset: { action: "confirm-warp" }, onclick: () => ((answer = true), m.close()) }));
    m.dlg.addEventListener("close", () => resolve(answer));
  });
}
