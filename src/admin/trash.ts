/**
 * "Recently deleted": regions, map pins and routes deleted in the last few days, with a Restore button. Nothing extra
 * is stored: the list is read from the repository's save log (src/shared/trash.ts) and a restore is a normal
 * save that puts the file back as it was before the delete, created by the same person as before. After
 * TRASH_DAYS days an item just drops off the list. A region deleted with its own pins comes back with them, in one save.
 */
import { serialize } from "../shared/json.ts";
import { TRASH_DAYS, convertOldPin, timeLeft, trashItems, trashSince, type TrashItem } from "../shared/trash.ts";
import type { HistoryEntry } from "../shared/history.ts";
import { h } from "./dom.ts";
import { stamp } from "./helpers.ts";
import type { GitHub } from "./github.ts";
import { modal } from "./region-dialogs.ts";
import { account, currentUser, refusal } from "./session.ts";

export interface TrashOptions {
  gh: GitHub;
  /** Runs a save with the page's usual status line, reload and error handling. */
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
}

const PAGE = 20;
/** At most this many pages of saves (the last few days are far fewer saves than this). */
const MAX_PAGES = 15;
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
  m.body.append(h("p", { className: "muted small", textContent: `Deleted regions, map pins and routes can be restored for ${TRASH_DAYS} days. After that they are gone for good from this page.` }), status, list);

  /**
   * The pins deleted in the same save as region `it` that belong to it, as files to put back (each as it was, still placed
   * by the same person). A pin that is back already (restored on its own) is left alone. Throws when one can't be restored.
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
      // Several regions deleted in one save: each one takes back only its own pins.
      if (region !== it.id) continue;
      const text = restoredFile(old!);
      if (text === null) continue;
      const why = refusal({ path: p.path, before: null, after: text });
      if (why) throw new Error(`The pin "${p.id}" on ${it.id} can't come back with it: ${/createdBy/.test(why) ? "only whoever placed it, or someone who may edit and delete other people's regions, can restore it." : why}`);
      out.push({ path: p.path, content: text });
    }
    return out;
  };

  /** A pin file as it can be saved today: an older one's pin map becomes the map of the same id (throws when there is none). */
  const currentPin = async (text: string): Promise<string> => {
    let f: Json;
    try {
      f = JSON.parse(text) as Json;
    } catch {
      return text;
    }
    const old = f?.properties?.pinMap;
    const exists = typeof old === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(old) && (await o.gh.fileSha(`content/regions/${old}.json`)) !== null;
    const r = convertOldPin(f, () => exists);
    if ("why" in r) throw new Error(r.why);
    return r.file === f ? text : JSON.stringify(r.file);
  };

  const restore = async (it: TrashItem, btn: HTMLButtonElement, note: HTMLElement) => {
    btn.disabled = true;
    note.textContent = "";
    try {
      if ((await o.gh.fileSha(it.path)) !== null) throw new Error(`There is already a ${it.kind} called "${it.id}": restoring would overwrite it.`);
      let old = await o.gh.readFileAt(it.path, it.parent);
      if (old !== null && it.kind === "pin") old = await currentPin(old);
      const text = old === null ? null : restoredFile(old);
      if (text === null) throw new Error("The deleted version can't be read any more.");
      const why = refusal({ path: it.path, before: null, after: text });
      if (why) throw new Error(/createdBy/.test(why) ? `Only ${it.kind === "pin" ? "whoever placed" : it.kind === "route" ? "whoever drew" : "whoever created"} it, or someone who may edit and delete other people's regions, can restore "${it.id}".` : why);
      const pins = await pinsAlong(it);
      m.close();
      const label = `${it.kind} ${it.id}${pins.length ? ` and ${pins.length === 1 ? "its pin" : `its ${pins.length} pins`}` : ""}`;
      await o.act(`Restoring ${label}…`, () => o.gh.commit(`Restore ${label}`, async () => [{ path: it.path, content: text }, ...pins]));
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
            h("div", { className: "hist-item" }, h("strong", { textContent: `${it.kind === "pin" ? "Pin" : it.kind === "route" ? "Route" : "Region"} ${it.id}` }), it.pins?.length ? h("span", { className: "small", dataset: { role: "trash-pins" }, textContent: items.filter((x) => x.sha === it.sha).length > 1 ? "with its pins" : `with its ${it.pins.length === 1 ? "pin" : `${it.pins.length} pins`}` }) : null, h("span", { className: "muted small", textContent: `deleted by ${it.deletedBy} · ${when(it.deletedAt)} · ${timeLeft(it.expires, now)} left` }), h("div", { className: "actions" }, btn, note)),
          ),
        );
      }
    } catch (e) {
      status.className = "error small";
      status.textContent = `Couldn't load the deleted items: ${(e as Error).message}`;
    }
  })();
}
