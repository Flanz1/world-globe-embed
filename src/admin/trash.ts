/**
 * "Recently deleted": regions, map pins and routes deleted in the last few days, with a Restore button. Nothing extra
 * is stored: the list is read from the repository's save log (src/shared/trash.ts) and a restore is a normal
 * save that puts the file back as it was before the delete, created by the same person as before. After
 * TRASH_DAYS days an item just drops off the list. A region deleted with its own pins and routes comes back with them, in
 * one save. Files from before pin maps became maps are converted as they come back (see shared/trash.ts).
 */
import { serialize } from "../shared/json.ts";
import { TRASH_DAYS, convertOldPin, convertOldRegion, timeLeft, trashItems, trashSince, type TrashItem } from "../shared/trash.ts";
import type { HistoryEntry } from "../shared/history.ts";
import { ID_PATTERN } from "../shared/ids.ts";
import { h } from "./dom.ts";
import { stamp } from "./helpers.ts";
import type { GitHub } from "./github.ts";
import { confirmBox, modal } from "./region-dialogs.ts";
import { account, currentUser, refusal } from "./session.ts";

export interface TrashOptions {
  gh: GitHub;
  /** Runs a save with the page's usual status line, reload and error handling. */
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
}

const PAGE = 20;
/** At most this many pages of saves (the last few days are far fewer saves than this). */
const MAX_PAGES = 15;
/** "its pin", "its 2 pins and route": what came along with a region, by file path. */
const heldText = (paths: string[]): string => {
  const p = paths.filter((x) => x.startsWith("content/pins/")).length;
  const r = paths.length - p;
  const one = (n: number, w: string) => (n === 1 ? w : `${n} ${w}s`);
  return `its ${[p ? one(p, "pin") : "", r ? one(r, "route") : ""].filter(Boolean).join(" and ")}`;
};
const when = (s: string) => new Date(s).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Json = { properties?: Record<string, unknown> } & Record<string, unknown>;

/** The file to save when restoring: as it was, still created by the same person, saved now by the person restoring. */
export function restoredFile(text: string): string | null {
  let f: Json;
  try {
    f = JSON.parse(text) as Json;
  } catch {
    return null;
  }
  if (!f || typeof f !== "object" || !f.properties) return null;
  // A region from before regions had owners belongs to the repository owner; only they can put it back.
  if (!f.properties.createdBy && currentUser()?.owner) f.properties.createdBy = account();
  f.properties.updatedBy = account();
  f.properties.updated = stamp();
  return serialize(f);
}

async function loadEntries(gh: GitHub, since: string): Promise<HistoryEntry[]> {
  const all: HistoryEntry[] = [];
  let page: number | null = 1;
  for (let i = 0; page !== null && i < MAX_PAGES; i++) {
    const r = await gh.history({ path: "content", limit: PAGE, page, files: true, since });
    all.push(...r.entries);
    page = r.next;
  }
  return all;
}

export function openTrash(o: TrashOptions): void {
  const m = modal("Recently deleted", "history");
  const status = h("p", { className: "muted small", textContent: "Loading…" });
  const list = h("ul", { className: "hist-list", ariaLabel: "Recently deleted" });
  m.body.append(h("p", { className: "muted small", textContent: `Deleted maps, pins and routes can be restored for ${TRASH_DAYS} days. After that they are gone for good from this page.` }), status, list);

  /**
   * The pins and routes deleted in the same save as region `it` that belong to it, as files to put back (each as it was,
   * still made by the same person). One that is back already (restored on its own) is left alone. Throws when one can't be restored.
   */
  const pinsAlong = async (it: TrashItem): Promise<{ path: string; content: string }[]> => {
    const out: { path: string; content: string }[] = [];
    for (const p of it.pins ?? []) {
      if ((await o.gh.fileSha(p.path)) !== null) continue;
      const old = await o.gh.readFileAt(p.path, p.parent);
      let region: unknown;
      try {
        region = old === null ? undefined : (JSON.parse(old) as { properties?: { region?: unknown } }).properties?.region;
      } catch {
        region = undefined;
      }
      // Several regions deleted in one save: each one takes back only its own pins and routes.
      if (region !== it.id) continue;
      const text = restoredFile(old!);
      if (text === null) continue;
      const why = refusal({ path: p.path, before: null, after: text });
      if (why) throw new Error(`The ${p.kind} "${p.id}" on ${it.id} can't come back with it: ${/createdBy/.test(why) ? `only whoever ${p.kind === "route" ? "drew" : "placed"} it, or someone who may edit and delete other people's maps, can restore it.` : why}`);
      out.push({ path: p.path, content: text });
    }
    return out;
  };

  /** A pin or route file as it can be saved today: an older one's pin map becomes the map of the same id (throws when there is none). */
  const currentPin = async (text: string, what: "pin" | "route"): Promise<string> => {
    let f: Json;
    try {
      f = JSON.parse(text) as Json;
    } catch {
      return text;
    }
    const old = f?.properties?.pinMap;
    const exists = typeof old === "string" && ID_PATTERN.test(old) && (await o.gh.fileSha(`content/regions/${old}.json`)) !== null;
    const r = convertOldPin(f, () => exists, what);
    if ("why" in r) throw new Error(r.why);
    return r.file === f ? text : JSON.stringify(r.file);
  };

  /** The name of the map `id` (its id when it has none), or undefined when there is no such map. */
  const mapName = async (id: string): Promise<string | undefined> => {
    const text = await o.gh.readText(`content/regions/${id}.json`).catch(() => null);
    if (text === null) return undefined;
    try {
      const n = (JSON.parse(text) as Json).properties?.name;
      return typeof n === "string" && n.trim() ? n.trim() : id;
    } catch {
      return id;
    }
  };

  /**
   * A region file as it can be saved today: an older one's pin maps become layer groups of the maps of the same id, and
   * what can't come back is listed (`dropped`). The person is asked first when something is dropped; null: they said no.
   */
  const currentRegion = async (text: string): Promise<string | null> => {
    let f: Json;
    try {
      f = JSON.parse(text) as Json;
    } catch {
      return text;
    }
    const p = f?.properties;
    if (!p || (p.pinGroups === undefined && p.pinMaps === undefined && p.pinLegends === undefined)) return text;
    const named = [...(Array.isArray(p.pinGroups) ? p.pinGroups.flatMap((g) => ((g as { pinMaps?: unknown })?.pinMaps as unknown[]) ?? []) : []), ...(Array.isArray(p.pinMaps) ? p.pinMaps : [])].filter(
      (x): x is string => typeof x === "string" && ID_PATTERN.test(x),
    );
    // Old layer groups (and underlays) need their members' names too.
    const names = new Map<string, string | undefined>();
    for (const id of new Set(named)) names.set(id, await mapName(id));
    const r = convertOldRegion(f, (id) => (names.has(id) ? names.get(id) : id));
    if (r.dropped.length) {
      const ok = await confirmBox(
        "Restore without some of its pins",
        `This map is from before pins and routes belonged to maps. Its old pin maps come back as layer groups of the maps with the same ids, but not ${r.dropped.join("; ")}. Restore it anyway?`,
        "Restore",
        "Cancel",
      );
      if (!ok) return null;
    }
    return JSON.stringify(r.file);
  };

  const restore = async (it: TrashItem, btn: HTMLButtonElement, note: HTMLElement) => {
    btn.disabled = true;
    note.textContent = "";
    try {
      if ((await o.gh.fileSha(it.path)) !== null) throw new Error(`There is already a ${it.kind} called "${it.id}": restoring would overwrite it.`);
      let old = await o.gh.readFileAt(it.path, it.parent);
      if (old !== null && it.kind !== "region") old = await currentPin(old, it.kind);
      if (old !== null && it.kind === "region") {
        old = await currentRegion(old);
        if (old === null) {
          btn.disabled = false;
          return;
        }
      }
      const text = old === null ? null : restoredFile(old);
      if (text === null) throw new Error("The deleted version can't be read any more.");
      const why = refusal({ path: it.path, before: null, after: text });
      if (why) throw new Error(/createdBy/.test(why) ? `Only ${it.kind === "pin" ? "whoever placed" : it.kind === "route" ? "whoever drew" : "whoever created"} it, or someone who may edit and delete other people's maps, can restore "${it.id}".` : why);
      const pins = await pinsAlong(it);
      m.close();
      const label = `${it.kind} ${it.id}${pins.length ? ` and ${heldText(pins.map((x) => x.path))}` : ""}`;
      await o.act(`Restoring ${label}…`, () =>
        o.gh.commit(`Restore ${label}`, async () => {
          // Checked again on every attempt: the check above ran before the questions, and someone may have made one since.
          if ((await o.gh.fileSha(it.path)) !== null) throw new Error(`There is already a ${it.kind} called "${it.id}": restoring would overwrite it.`);
          return [{ path: it.path, content: text }, ...pins];
        }),
      );
    } catch (e) {
      note.className = "error small";
      note.textContent = (e as Error).message;
      btn.disabled = false;
    }
  };

  void (async () => {
    try {
      const now = Date.now();
      const items = trashItems(await loadEntries(o.gh, trashSince(now)), now);
      status.textContent = items.length ? `${items.length} deleted in the last ${TRASH_DAYS} days, newest first.` : `Nothing was deleted in the last ${TRASH_DAYS} days.`;
      for (const it of items) {
        const btn = h("button", { type: "button", textContent: "Restore" });
        const note = h("span", { className: "muted small" });
        btn.addEventListener("click", () => void restore(it, btn, note));
        list.append(
          h(
            "li",
            {},
            h("div", { className: "hist-item" }, h("strong", { textContent: `${it.kind === "pin" ? "Pin" : it.kind === "route" ? "Route" : "Map"} ${it.id}` }), it.pins?.length ? h("span", { className: "small", dataset: { role: "trash-pins" }, textContent: items.filter((x) => x.sha === it.sha).length > 1 ? (it.pins.some((x) => x.kind === "route") ? "with its pins and routes" : "with its pins") : `with ${heldText(it.pins.map((x) => x.path))}` }) : null, h("span", { className: "muted small", textContent: `deleted by ${it.deletedBy} · ${when(it.deletedAt)} · ${timeLeft(it.expires, now)} left` }), h("div", { className: "actions" }, btn, note)),
          ),
        );
      }
    } catch (e) {
      status.className = "error small";
      status.textContent = `Couldn't load the deleted items: ${(e as Error).message}`;
    }
  })();
}
