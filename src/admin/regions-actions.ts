/** The Maps tab's actions on one map: change id, duplicate, combine, edit together, transfer, delete and its undo. */
import { serialize } from "../shared/json.ts";
import { LINKED_MAX, baseKey, combineRegions, combinedName, regionBases, type RegionBase } from "../shared/combine.ts";
import { polygonsOf, vertexCount } from "../shared/geo.ts";
import { NAME_MAX, REGION_ID, copyId, randomId, slugify, uniqueId, type RegionFeature } from "../shared/region.ts";
import { ownPins } from "./pins.ts";
import { ownRoutes } from "./routes.ts";
import { SITE, copyText, h } from "./dom.ts";
import { plural, stamp } from "./helpers.ts";
import { optimistic } from "./optimistic.ts";
import type { EditorOptions } from "./editor/editor.ts";
import { mapLimit, READS_AT_ONCE, type FileChange } from "./github.ts";
import { restoredFile } from "./trash.ts";
import { showSnackbar } from "./snackbar.ts";
import { alertBox, modal, openDelete } from "./region-dialogs.ts";
import { usageWarning } from "./usage.ts";
import { pendingFor } from "./suggestions.ts";
import { unreadText } from "./unread.ts";
import { OWNER_ID, account, can, canDelete, canEdit, currentUser, ownerOf, refusal } from "./session.ts";
import type { AccessFile, Account } from "../shared/access.ts";
import { newIdProblem, renameInCategories, renameInPin, renameInRegion } from "../shared/rename.ts";
import { CATEGORIES_PATH, MAX_LIVE, regionsPerCommit, serializeCategories, type CategoriesFile } from "../shared/categories.ts";
import { pickedChanged } from "./maps-address.ts";
import { deps, entries, picked, setEntries, setPicked } from "./regions-state.ts";
import { type RegionEntry, regionPath } from "./regions-store.ts";
import { type Held, heldOf, thumbOf } from "./regions-rows.ts";
import { renderRegions } from "./regions-render.ts";
import { openIn, others, regionTitle } from "./regions-open.ts";
import { perCommit, stampedBy } from "./regions-bulk.ts";

/* ── Change a region's id ── */

/** Cards of regions just given a new id carry a note about the old embeds until the page is reloaded. */
export const renamedNotes = new Map<string, string>();
/** Ids just changed, whose region may not be in the list yet: the inspector keeps them picked until it is (or they are deleted). */
export const keepPicked = new Set<string>();

/** Why the id can't be changed right now (null when it can). */
export function linkedNoRename(e: RegionEntry, f: RegionFeature): string {
  if (!can("renameIds")) return "Only administrators can change a map's id.";
  if (!canEdit(f) || !canDelete(f)) return canEdit(f) ? "You can't delete other people's maps, and changing an id removes the old one." : "You can't change other people's maps.";
  if (pendingFor(e.id)) return "Decide the suggestions waiting for this map first: they would point at the old id.";
  const unread = unreadText();
  if (unread) return `${unread} didn't load, and may refer to this map by its id. Try again first (the message at the top of the page).`;
  return "";
}

export function changeId(e: RegionEntry): void {
  const f = e.feature;
  if (!f) return;
  const gh = deps.gh();
  const owner = !!currentUser()?.owner;
  const taken = new Set(entries.map((x) => x.id));
  const refs = entries.filter((x) => x !== e && x.feature && renameInRegion(x.feature, e.id, e.id));
  // The pins and routes on it belong to it by id: they move to the new id in the same save.
  const pinRefs: { path: string; feature: Held }[] = heldOf(e.id);
  const nPins = ownPins(e.id).length;
  const nRoutes = pinRefs.length - nPins;
  const heldText = [nPins ? plural(nPins, "pin") : "", nRoutes ? plural(nRoutes, "route") : ""].filter(Boolean).join(" and ");
  const m = modal(`Change id of "${e.id}"`, "rename-dlg");
  const input = h("input", { type: "text", maxLength: 64, autocomplete: "off", spellcheck: false, value: e.id, ariaLabel: "New id", id: "rename-id", dataset: { role: "new-id" } });
  const err = h("p", { className: "error small", id: "rename-err", role: "status", dataset: { role: "rename-error" } });
  input.setAttribute("aria-describedby", "rename-err");
  const url = h("code", { className: "rename-url", dataset: { role: "new-url" } });
  const copied = h("span", { className: "muted small", role: "status", ariaLive: "polite" });
  const copy = h("button", {
    type: "button",
    className: "ghost",
    textContent: "Copy",
    onclick: () => copyText(url.textContent ?? "", copied),
  });
  const pathEl = h("div", { className: "rename-path" }, h("span", { className: "muted small", textContent: "New embed address" }), url, h("span", { className: "rename-copy" }, copy, copied));
  const ack = h("input", { type: "checkbox", name: "understand", id: "rename-ack" });
  const go = h("button", { type: "button", textContent: "Rename", disabled: true, dataset: { action: "rename-go" } });
  const callout = h(
    "div",
    { className: "rename-note", role: "note" },
    h("span", { className: "rename-note-icon", ariaHidden: "true", textContent: "⚠" }),
    h(
      "div",
      {},
      h("strong", { textContent: "Embeds that use the old id will stop working." }),
      " Anything that points at ",
      h("code", { textContent: e.id }),
      " (an iframe in an Obsidian note, a pasted link) shows the plain globe with a “Map not found” note until you change it to the new id.",
    ),
  );
  const usageNote = usageWarning("region", [e.id], "Change their embeds to the new id after renaming. You can still go ahead.");
  const limit = regionsPerCommit(owner) - 2;
  const tooMany =
    refs.length + pinRefs.length > limit
      ? `${[refs.length ? plural(refs.length, "other map") : "", heldText].filter(Boolean).join(" and ")} refer to it; one save can change at most ${limit}.${pinRefs.length ? " Move some of its pins or routes to another map first." : ""}`
      : "";
  const refsNote = refs.length
    ? h("p", { className: "muted small", dataset: { role: "rename-refs" } }, `${refs.length} other map${refs.length > 1 ? "s" : ""} refer${refs.length > 1 ? "" : "s"} to it and will be updated automatically: `, h("strong", { textContent: refs.map((x) => x.id).join(", ") }), ".")
    : null;
  const pinsNote = pinRefs.length ? h("p", { className: "muted small", dataset: { role: "rename-pins" }, textContent: `The ${heldText} on it ${pinRefs.length === 1 ? "moves" : "move"} to the new id in the same save.` }) : null;
  type Doc = RegionFeature | Held;
  /** The files the id change writes, given the region, the regions that refer to it and its pins as they are (before, null: a new file; after, null: deleted). */
  const rewrite = (id: string, cur: RegionFeature, referring: { path: string; feature: RegionFeature }[], pins: { path: string; feature: Held }[]) => {
    const out: { path: string; before: Doc | null; after: Doc | null }[] = [
      { path: regionPath(id), before: null, after: stampedBy({ ...cur, id }, cur.properties, owner) },
      { path: e.path, before: cur, after: null },
    ];
    for (const x of referring) {
      const r = renameInRegion(x.feature, e.id, id);
      if (r) out.push({ path: x.path, before: x.feature, after: stampedBy(r, r.properties, false) });
    }
    for (const x of pins) {
      const r = renameInPin(x.feature, e.id, id);
      if (r) out.push({ path: x.path, before: x.feature, after: { ...r, properties: { ...r.properties, updatedBy: account(), updated: stamp() } } as Held });
    }
    return out;
  };
  /** What the id change would write, for the permission check. */
  const plan = (id: string) =>
    rewrite(id, f, refs.map((x) => ({ path: x.path, feature: x.feature! })), pinRefs).map((d) => ({ path: d.path, before: d.before && serialize(d.before), after: d.after && serialize(d.after) }));
  const update = (): void => {
    const id = input.value.trim();
    let why = newIdProblem(id, e.id, taken, REGION_ID) ?? (tooMany || null);
    if (!why)
      for (const d of plan(id)) {
        const r = refusal(d);
        if (r) {
          why = d.path.startsWith("content/pins/")
            ? `${r} The pins on this map move with its id, so you can't change it: move that pin to another map first, or ask whoever placed it.`
            : d.path.startsWith("content/routes/")
              ? `${r} The routes on this map move with its id, so you can't change it: move that route to another map first, or ask whoever drew it.`
              : r;
          break;
        }
      }
    url.textContent = new URL(`v/${encodeURIComponent(f.properties.slot)}/?region=${encodeURIComponent(id || e.id)}`, SITE).href;
    copied.textContent = "";
    pathEl.hidden = !!(id === e.id || why);
    err.textContent = id === e.id ? "" : why ?? "";
    input.setAttribute("aria-invalid", id !== e.id && why ? "true" : "false");
    const reason = why ?? (ack.checked ? "" : "Tick the box to confirm you understand the old embed links will break.");
    go.disabled = !!reason;
    go.title = reason || "Change the id";
    if (id === e.id) go.title = "Type a new id first.";
  };
  input.addEventListener("input", update);
  ack.addEventListener("change", update);
  go.addEventListener("click", () => {
    const id = input.value.trim();
    m.close();
    const oldId = e.id;
    void deps.act(`Changing the id of ${oldId} to ${id}…`, async () => {
      const sha = await gh.commit(`Change map id ${oldId} to ${id}`, async () => {
        const [cur, ...rest] = await mapLimit([e, ...refs, ...pinRefs], READS_AT_ONCE, async (x) => ({ path: x.path, feature: JSON.parse((await gh.readFile(x.path)).text) as unknown }));
        const referring = rest.slice(0, refs.length) as { path: string; feature: RegionFeature }[];
        const pins = rest.slice(refs.length) as { path: string; feature: Held }[];
        return rewrite(id, cur.feature as RegionFeature, referring, pins).map((d): FileChange => (d.after ? { path: d.path, content: serialize(d.after) } : { path: d.path, content: "", delete: true }));
      });
      // The folder it sits in follows in a second save: the API only accepts a region in a folder once it exists.
      let last = sha;
      try {
        const fresh = JSON.parse(await gh.readText(CATEGORIES_PATH)) as CategoriesFile;
        if (renameInCategories(fresh, oldId, id)) {
          last = await gh.commit(`Move ${id} into its folder after the id change`, async () => {
            const c = renameInCategories(JSON.parse(await gh.readText(CATEGORIES_PATH)) as CategoriesFile, oldId, id);
            return c ? [{ path: CATEGORIES_PATH, content: serializeCategories(c) }] : [];
          });
        }
      } catch {
        /* no folders file, or it couldn't be updated: the region just shows as uncategorized */
      }
      keepPicked.add(id);
      renamedNotes.set(id, `Renamed from ${oldId}: update embeds that use the old id (v/${f.properties.slot}/?region=${oldId}).`);
      // The inspector follows the region to its new id.
      if (picked?.kind === "region" && picked.id === oldId) {
        setPicked({ kind: "region", id });
        // And so does the address (#regions/<id>), or a reload or Back would look for the old id.
        pickedChanged(id);
      }
      return last;
    });
  });
  m.body.append(
    h("p", { className: "muted small", textContent: "The id is what embed links use. Part labels don't change." }),
    h("label", { htmlFor: "rename-id" }, "New id", input),
    err,
    pathEl,
    callout,
    ...(usageNote ? [usageNote] : []),
    ...(refsNote ? [refsNote] : []),
    ...(pinsNote ? [pinsNote] : []),
    h("label", { className: "check", htmlFor: "rename-ack" }, ack, h("span", { textContent: "I understand the old embed links will break" })),
  );
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  update();
  input.focus();
  input.select();
}

export function duplicate(e: RegionEntry): void {
  if (!e.feature || !can("regions")) return;
  const taken = new Set(entries.map((x) => x.id));
  const id = copyId(e.id, taken);
  const name = e.feature.properties.name?.trim();
  const feature: RegionFeature = { ...e.feature, id, ...(name ? { properties: { ...e.feature.properties, name: `${name} (copy)`.slice(0, NAME_MAX) } } : {}) };
  openIn({ feature, sha: null, isNew: true, neighbours: others(), takenIds: taken });
}

/**
 * Combine… (the selection bar): the ticked maps' areas, labels, colours and legends are copied into one new map,
 * opened in the editor unsaved. The originals stay as they are. The dialog lists the ticked maps by name, already
 * ticked (untick one to leave it out); the first one ticked sets the main colour.
 */
export function openCombine(ids: readonly string[]): void {
  // A map with no parts (it only holds pins) has nothing to combine.
  const ticked = ids.map((id) => entries.find((e) => e.id === id)).filter((e): e is RegionEntry => !!e);
  const usable = ticked.filter((e) => e.feature && !e.problem && polygonsOf(e.feature.geometry).length);
  const left = ticked.filter((e) => !usable.includes(e));
  const m = modal("Combine maps", "combine-dlg");
  if (usable.length < 2) {
    m.body.append(h("p", { textContent: "Tick at least two maps that have parts to combine them." }));
    m.foot.append(h("button", { type: "button", textContent: "OK", onclick: m.close }));
    return;
  }
  /** Ticked regions in the order they were ticked: the first one's colour and settings lead. */
  const picked: RegionEntry[] = [...usable];
  const taken = new Set(entries.map((x) => x.id));
  let nameTouched = false;
  let base: RegionBase | null = null;
  const nameIn = h("input", { type: "text", maxLength: NAME_MAX, autocomplete: "off", ariaLabel: "Name of the new map", name: "combine-name" });
  nameIn.addEventListener("input", () => ((nameTouched = true), update()));
  const idNote = h("p", { className: "muted small", dataset: { role: "combine-id" } });
  const autoId = randomId("region", taken);
  const baseBox = h("fieldset", { className: "combine-base", hidden: true });
  const out = h("div", { className: "combine-out", role: "status", ariaLive: "polite" });
  const go = h("button", { type: "button", textContent: "Combine", disabled: true, dataset: { action: "combine" } });
  const together = h("button", { type: "button", className: "ghost", textContent: "Edit together", disabled: true, dataset: { action: "edit-together" } });
  const togetherWhy = h("p", { className: "muted small combine-together" });
  const keepLinked = h("input", { type: "checkbox", checked: true, name: "keep-linked" });
  keepLinked.addEventListener("change", () => update());

  const row = (e: RegionEntry): HTMLElement => {
    const p = e.feature!.properties;
    const box = h("input", { type: "checkbox", value: e.id, checked: picked.includes(e) });
    box.addEventListener("change", () => {
      const i = picked.indexOf(e);
      if (box.checked && i < 0) picked.push(e);
      if (!box.checked && i >= 0) picked.splice(i, 1);
      update();
    });
    return h("label", { className: "check" }, box, thumbOf(e), h("span", { textContent: regionTitle(e) }), h("span", { className: "muted small", textContent: ` ${e.id} · slot ${p.slot} · base map ${p.map}` }));
  };
  const list = h("div", { className: "combine-list" }, ...usable.map(row));

  function update(): void {
    const sources = picked.map((e) => e.feature!);
    const bases = regionBases(sources);
    if (!base || !bases.some((b) => baseKey(b) === baseKey(base!))) base = bases[0] ?? null;
    // Several bases: say so and let the user pick which one the new region goes on.
    baseBox.hidden = bases.length < 2;
    const maps = new Set(bases.map((b) => b.map));
    baseBox.replaceChildren(
      h("legend", { textContent: "Base map" }),
      h("p", {
        className: maps.size > 1 ? "warn small" : "muted small",
        textContent:
          maps.size > 1
            ? "These maps were drawn on different base maps. Pick the base map the new map goes on: areas from the other base maps are copied as they are and only line up if the base maps share the same layout."
            : "These maps are on different slots. Pick the slot the new map goes on.",
      }),
      ...bases.map((b) =>
        h(
          "label",
          { className: "check" },
          h("input", { type: "radio", name: "combine-base", checked: !!base && baseKey(b) === baseKey(base), onchange: () => ((base = b), update()) }),
          `Slot ${b.slot}, base map ${b.map}`,
          h("span", { className: "muted small", textContent: ` (${b.ids.join(", ")})` }),
        ),
      ),
    );
    if (!nameTouched) nameIn.value = sources.length ? combinedName(sources) : "";
    const id = slugify(nameIn.value) ? uniqueId(nameIn.value, taken) : autoId;
    idNote.textContent = sources.length ? `Id: ${id} · set when you save, then permanent` : "";
    const problems: string[] = [];
    if (sources.length < 2) problems.push("Tick at least two maps.");
    if (base && sources.length >= 2 && !deps.slots().slots[base.slot]) problems.push(`The slot "${base.slot}" doesn't exist any more.`);
    const r = sources.length >= 2 && base ? combineRegions(sources, { id: REGION_ID.test(id) ? id : "combined", base }) : null;
    if (r) problems.push(...r.errors);
    if (keepLinked.checked && sources.length >= 2) {
      const why = togetherProblem(picked, LINKED_MAX);
      if (why) problems.push(why);
    }
    go.disabled = problems.length > 0 || !r?.feature;
    go.textContent = keepLinked.checked ? "Combine linked" : "Combine";
    const why = togetherProblem(picked);
    together.disabled = !!why;
    together.title = why;
    togetherWhy.textContent = sources.length >= 2 ? (why || "Edit together: open these maps in one editor; saving writes the changes back to each of them.") : "";
    out.replaceChildren(
      ...problems.map((t) => h("p", { className: sources.length < 2 ? "muted small" : "error small", textContent: t })),
      ...(r?.notes ?? []).map((t) => h("p", { className: "warn small", textContent: t })),
      ...(r?.feature ? [h("p", { className: "muted small", textContent: `${polygonsOf(r.feature.geometry).length} parts · ${vertexCount(r.feature.geometry)} vertices · ${(r.feature.properties.legend?.length ?? 0) + 1} colour${r.feature.properties.legend?.length ? "s" : ""}. The originals are not changed.` })] : []),
    );
  }

  go.addEventListener("click", () => {
    const sources = picked.map((e) => e.feature!);
    const id = slugify(nameIn.value) ? uniqueId(nameIn.value, taken) : autoId;
    if (!base || go.disabled) return;
    const r = combineRegions(sources, { id, base });
    if (!r.feature) return;
    if (nameIn.value.trim()) r.feature.properties = { name: nameIn.value.trim().slice(0, NAME_MAX), ...r.feature.properties };
    r.feature.properties.map = deps.slots().slots[base.slot]?.map ?? base.map;
    m.close();
    if (keepLinked.checked) {
      r.feature.properties.linked = picked.map((e) => e.id);
      return editTogether(picked, { id, sha: null, feature: r.feature });
    }
    openIn({ feature: r.feature, sha: null, isNew: true, neighbours: others(), takenIds: taken });
  });

  together.addEventListener("click", () => {
    if (together.disabled) return;
    m.close();
    editTogether(picked);
  });

  m.body.append(
    h("p", {
      className: "small",
      textContent:
        "Combine makes one new map from these, which opens in the editor for you to check and save. Kept linked, it stays made of the originals: editing it edits them and editing them changes it. Unlinked, it's a separate copy. Edit together just opens the maps in one editor without making anything new. The first map sets the main colour.",
    }),
    list,
    ...(left.length ? [h("p", { className: "muted small", textContent: `Left out: ${left.map(regionTitle).join(", ")} (no parts to combine).` })] : []),
    h("label", {}, "New map name ", nameIn),
    idNote,
    h(
      "label",
      { className: "check", title: "The new map is made of the ticked maps as they are now: editing it edits them, and editing them changes it. Untick for a separate copy." },
      keepLinked,
      "Keep linked to the originals (edits go both ways)",
    ),
    baseBox,
    out,
    togetherWhy,
  );
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), together, go);
  update();
}

/** Why the picked regions can't be edited together, or "". */
export function togetherProblem(picked: readonly RegionEntry[], max = MAX_LIVE): string {
  if (picked.length < 2) return "Tick at least two maps.";
  if (picked.length > max) return `At most ${max} maps can be ${max === LINKED_MAX ? "linked" : "edited together"}.`;
  const linkedOnes = picked.filter((e) => e.feature?.properties.linked).map((e) => e.id);
  if (linkedOnes.length) return `${linkedOnes.join(", ")} ${linkedOnes.length > 1 ? "are linked maps" : "is a linked map"}: tick the maps ${linkedOnes.length > 1 ? "they link" : "it links"} instead.`;
  const no = picked.filter((e) => !e.feature || !canEdit(e.feature)).map((e) => e.id);
  if (no.length) return `You can't edit ${no.join(", ")}, so ${no.length > 1 ? "they" : "it"} can't be edited together with the others.`;
  if (new Set(picked.map((e) => e.feature!.properties.slot)).size > 1) return "Only maps on the same slot can be edited together.";
  const slot = picked[0].feature!.properties.slot;
  if (!deps.slots().slots[slot]) return `The slot "${slot}" doesn't exist any more.`;
  return "";
}

/**
 * "Edit together": the picked regions open in one editor; each part remembers its region, and saving
 * writes every changed region back to its own file (one commit). Nothing new is created.
 */
export function editTogether(picked: readonly RegionEntry[], link?: NonNullable<EditorOptions["live"]>["link"]): void {
  if (picked.length >= 2 && togetherProblem(picked, link ? LINKED_MAX : MAX_LIVE)) return;
  if (!picked.length || picked.some((e) => !e.feature || !canEdit(e.feature))) return;
  const slot = picked[0].feature!.properties.slot;
  const pool = () =>
    entries.filter((e) => e.feature && !e.problem && !e.feature.properties.linked && e.feature.properties.slot === slot && canEdit(e.feature)).map((e) => ({ id: e.id, feature: e.feature!, sha: e.sha }));
  // Linked regions made of what's being edited would just repeat it as outlines.
  const neighboursFor = (ids: Set<string>) =>
    entries.filter((x) => x.feature && !ids.has(x.id) && x.id !== link?.id && !x.feature.properties.linked?.some((l) => ids.has(l))).map((x) => x.feature!);
  const sources = picked.map((e) => ({ id: e.id, feature: e.feature!, sha: e.sha }));
  openIn({
    feature: sources[0].feature,
    sha: sources[0].sha,
    isNew: false,
    neighbours: neighboursFor(new Set(sources.map((x) => x.id))),
    live: { sources, pool, neighboursFor, ...(link ? { link } : {}) },
  });
}

/** Why a linked region can't be edited (its linked regions are missing or not yours to edit), or "". */
export function linkProblem(e: RegionEntry): string {
  const f = e.feature;
  if (!f || !canEdit(f)) return "";
  const ids = (f.properties.linked ?? []).filter((id) => !e.linkMissing?.includes(id));
  if (!ids.length) return "None of the maps this links exist any more.";
  const lost = ids.filter((id) => entries.find((y) => y.id === id)?.unread);
  if (lost.length) return `Editing this edits ${lost.join(", ")}, which didn't load. Try again first.`;
  const no = ids.filter((id) => {
    const x = entries.find((y) => y.id === id)?.feature;
    return !x || !canEdit(x);
  });
  return no.length ? `Editing this edits ${no.join(", ")}, which you can't edit.` : "";
}

/** Edit on a linked region: its linked regions open together, and saving also updates the linked region's file. */
export function editLinked(e: RegionEntry): void {
  if (!e.feature || linkProblem(e)) return;
  const ids = (e.feature.properties.linked ?? []).filter((id) => !e.linkMissing?.includes(id));
  const picked = ids.map((id) => entries.find((x) => x.id === id)!).filter(Boolean);
  editTogether(picked, { id: e.id, sha: e.sha, feature: e.feature });
}

/**
 * "Transfer": changes who is recorded as a region's creator (and so who may edit and delete it as their own).
 * Shown to the owner and admins only; the admin API refuses anyone else. Only createdBy changes.
 */
export async function transfer(e: RegionEntry, f: RegionFeature): Promise<void> {
  // Until the owner's login turns up below, "the owner" is only a label: it isn't a valid login to write.
  const unnamed: Account = { id: OWNER_ID, login: "the owner" };
  const people = new Map<number, Account>([[OWNER_ID, currentUser()?.id === OWNER_ID ? { id: OWNER_ID, login: currentUser()!.login } : unnamed]]);
  try {
    const a = JSON.parse((await deps.gh().readFile("content/access.json")).text) as AccessFile;
    for (const u of a.users) people.set(u.id, { id: u.id, login: u.login });
  } catch {
    /* no access.json yet: only the owner and the region's creators can be chosen */
  }
  for (const x of entries) {
    const c = x.feature?.properties.createdBy;
    if (c) people.set(c.id, { id: c.id, login: c.login });
  }
  const now = ownerOf(f);
  const m = modal(`Transfer "${e.id}"`);
  const select = h("select", { ariaLabel: "New creator" });
  for (const u of [...people.values()].sort((a, b) => a.login.localeCompare(b.login)))
    select.append(h("option", { value: String(u.id), textContent: u.id === now ? `${u.login} (current)` : u.login }));
  select.value = String(now);
  const go = h("button", { type: "button", textContent: "Transfer", disabled: true });
  select.addEventListener("change", () => (go.disabled = Number(select.value) === now));
  m.body.append(
    h("p", {}, "Choose who created ", h("code", { textContent: e.id }), ". They become its owner: they can edit and delete it as their own. Nothing else about the map changes."),
    h("label", {}, "Creator", select),
  );
  go.addEventListener("click", () => {
    const to = people.get(Number(select.value));
    if (!to) return;
    m.close();
    void deps.act(`Transferring ${e.id} to ${to.login}…`, () =>
      deps.gh().commit(`Transfer map ${e.id} to ${to.login}`, async () => {
        const cur = await deps.gh().readFile(e.path);
        const r = JSON.parse(cur.text) as RegionFeature;
        // A map with no createdBy belongs to the owner (regionOwner), so that's how it's handed to an owner whose login isn't known.
        if (to === unnamed) delete r.properties.createdBy;
        else r.properties.createdBy = to;
        r.properties.updatedBy = account();
        r.properties.updated = stamp();
        return [{ path: e.path, content: serialize(r) }];
      }),
    );
  });
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
}

/** "2 pins and a route" style counts of what a map holds ("" for nothing). */
export const heldCount = (held: { path: string }[]): string => {
  const p = held.filter((x) => x.path.startsWith("content/pins/")).length;
  const r = held.length - p;
  return [p ? plural(p, "pin") : "", r ? plural(r, "route") : ""].filter(Boolean).join(" and ");
};

/** Puts a region deleted a moment ago back, exactly as it was, with the pins and routes deleted along with it (the snackbar's Undo). */
function undoDelete(e: RegionEntry, pins: { path: string; feature: Held }[] = []): void {
  const feature = e.feature;
  if (!feature || entries.some((x) => x.id === e.id)) return;
  const text = restoredFile(serialize(feature));
  if (!text) return;
  const pinFiles = pins.flatMap((x) => {
    const t = restoredFile(serialize(x.feature));
    return t ? [{ path: x.path, content: t }] : [];
  });
  void optimistic({
    label: `Restore map ${e.id}`,
    check: () => refusal({ path: e.path, before: null, after: text }) ?? pinFiles.map((x) => refusal({ path: x.path, before: null, after: x.content })).find(Boolean) ?? null,
    apply: () => {
      const before = entries;
      if (!entries.some((x) => x.id === e.id)) setEntries([...entries, e]);
      return before;
    },
    undo: (before) => void setEntries(before),
    render: renderRegions,
    commit: () => deps.gh().commit(`Restore map ${e.id}${pinFiles.length ? ` and ${heldCount(pinFiles)}` : ""}`, async () => [{ path: e.path, content: text }, ...pinFiles]),
  });
}

/**
 * Why the region can't be deleted together with its own pins and routes ("" when it can): a pin or route someone else
 * made that this person may not delete, or more files than one save may change.
 */
export function pinsDeleteProblem(id: string, pins: { path: string; feature: Held }[], room: number): string {
  if (pins.length > room) return `"${id}" holds ${heldCount(pins)}, and they are deleted with it in one save, which can change at most ${room + 1} files. Move some of its pins or routes to another map first.`;
  for (const x of pins) {
    const why = refusal({ path: x.path, before: serialize(x.feature), after: null });
    const route = x.path.startsWith("content/routes/");
    if (why) return `"${id}" can't be deleted: its ${route ? "routes" : "pins"} go with it, and ${why.replace(/^You /, "you ")} Move that ${route ? "route" : "pin"} to another map first, or ask whoever ${route ? "drew" : "placed"} it to delete it.`;
  }
  return "";
}

export function del(e: RegionEntry): void {
  // The region's own pins and routes go with it, in the same save (Restore puts them back together).
  const pins = heldOf(e.id);
  const blocked = pinsDeleteProblem(e.id, pins, perCommit() - 1);
  if (blocked) return alertBox("Can't delete map", blocked);
  openDelete(
    e.id,
    () => {
      void optimistic({
        label: `Delete map ${e.id}`,
        check: () => refusal({ path: e.path, before: e.feature ? serialize(e.feature) : "", after: null }) ?? (pinsDeleteProblem(e.id, pins, perCommit() - 1) || null),
        apply: () => {
          const before = entries;
          setEntries(entries.filter((x) => x.id !== e.id));
          keepPicked.delete(e.id);
          if (e.feature) showSnackbar(`Deleted map ${e.id}${pins.length ? ` and ${heldCount(pins)}` : ""}`, { label: "Undo", run: () => undoDelete(e, pins) });
          return before;
        },
        undo: (before) => void setEntries(before),
        render: renderRegions,
        commit: () =>
          deps.gh().commit(`Delete map ${e.id}${pins.length ? ` and its ${heldCount(pins)}` : ""}`, async () => [
            { path: e.path, content: "", delete: true },
            ...pins.map((x) => ({ path: x.path, content: "", delete: true })),
          ]),
      });
    },
    usageWarning("region", [e.id], "Their embeds fall back to the plain globe. You can still go ahead."),
    ownPins(e.id).length,
    ownRoutes(e.id).length,
  );
}

/** The saved regions' features (for drawing their outlines elsewhere, e.g. behind the pins). */
export const regionFeatures = (): RegionFeature[] => entries.flatMap((e) => (e.feature ? [e.feature] : []));
