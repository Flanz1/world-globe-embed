/**
 * The Base maps tab: the slot cards, the base map cards, the slot settings page (`#maps/slot/<slug>`), the + Slot… and
 * Upload base map… dialogs and renaming a base map. main.ts owns the loaded slots and base maps and the commit plumbing
 * and hands them in with initBaseMaps; this file draws and acts on them. The settings form itself is slot-settings.ts.
 */
import type { MapMeta, Slot, SlotsFile, ViewMode } from "../shared/types.ts";
import { escapeHtml } from "../shared/page.ts";
import { EMBED_FRAME_STYLE } from "../shared/embed.ts";
import { retrying, type FileChange, type GitHub } from "./github.ts";
import { openPreview } from "./preview.ts";
import { initSlotSettings, type SlotPatch, type SlotSettings } from "./slot-settings.ts";
import { confirmBox, modal, nameDialog } from "./region-dialogs.ts";
import { $, SITE, h, svg } from "./dom.ts";
import { item, regionEntries } from "./regions.ts";
import { pinEntries } from "./pins.ts";
import { routeEntries } from "./routes.ts";
import { moreMenu } from "./more-menu.ts";
import { canWarp, openWarp } from "./warp.ts";
import { PART_BYTES, prepareImage } from "./upload-image.ts";
import { createUploadAlign } from "./align-upload.ts";
import { alignSidecar, contentOn } from "./align-math.ts";
import { alignmentSection } from "./align-card.ts";
import { can } from "./session.ts";
import { notLiveBadge } from "./live.ts";
import { usageLine } from "./usage.ts";
import { currentRoute, navigate, onRoute, routeHash, type Route } from "./router.ts";
import { dateText } from "../shared/timeline.ts";
import { ID_PATTERN } from "../shared/ids.ts";

export interface BaseMapsDeps {
  gh: () => GitHub;
  maps: () => MapMeta[];
  slots: () => SlotsFile;
  /** Whether the maps, pins and routes have all been read (a slot's content can't be judged before). */
  loaded: () => boolean;
  /** Runs one commit with the strip showing it (main.ts). */
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
  setStatus: (text: string, kind?: "muted" | "error" | "ok") => void;
  /** After a commit made outside act(): status, run polling and a reload. */
  afterCommit: (sha: string) => Promise<void>;
}

const SLUG = ID_PATTERN;

/** The address of a slot's settings page. */
const slotHash = (slug: string): string => routeHash("maps", "slot", slug);

let deps: BaseMapsDeps;
const gh = (): GitHub => deps.gh();
const maps = (): MapMeta[] => deps.maps();
const slots = (): SlotsFile => deps.slots();

/** An error about a field or form on the page: shown right next to it (not in the top banner). */
function fieldError(sel: string, text: string | null): void {
  const el = $(sel);
  el.textContent = text ?? "";
  el.classList.toggle("error", !!text);
  el.classList.toggle("muted", !text && el.id === "upload-info");
  el.hidden = !text && el.id !== "upload-info";
}

// No ?view= here: the page reads the slot's default view, so changing it later updates embeds already pasted.
const embedCode = (slug: string, title: string, view: ViewMode) =>
  `<iframe src="${new URL(`v/${slug}/`, SITE).href}" width="100%" height="480" ` +
  `style="${EMBED_FRAME_STYLE}" loading="lazy" allow="fullscreen" ` +
  `title="${escapeHtml(`${title} ${view === "flat" ? "map" : "globe"}`)}"></iframe>`;

function thumb(map: MapMeta | undefined, cls = "thumb"): HTMLImageElement {
  const img = h("img", { className: cls, alt: map ? map.name : "", loading: "lazy", decoding: "async" });
  if (!map) return img;
  img.src = map.lqip;
  // The deployed 1024 texture, if this map is live already; otherwise keep the LQIP.
  const full = new Image();
  full.onload = () => (img.src = full.src);
  full.src = new URL(map.sizes["1024"]!, SITE).href;
  return img;
}

function mapOptions(select: HTMLSelectElement, selected?: string): void {
  select.replaceChildren(...maps().map((m) => h("option", { value: m.id, textContent: `${m.name} (${m.id})`, selected: m.id === selected })));
}

/* ── The cards ── */

/** "used by inara, aerthos" / "not in a slot": which slots show this base map. */
function usedBy(id: string): string {
  const on = Object.entries(slots().slots)
    .filter(([, sl]) => sl.map === id)
    .map(([slug]) => slug);
  return on.length ? `used by ${on.join(", ")}` : "not in a slot";
}

/** The Base maps card: the image, name and id, its size, uploader and date, which slots show it, and Preview / Rename…. */
/** Re-checks the upload dialog's alignment step (set by wireUpload): renderMaps runs again once the content is read. */
let refreshAlign = (): void => {};

export function renderMaps(): void {
  refreshAlign();
  $("#maps-count").textContent = maps().length ? String(maps().length) : "";
  $("#maps").replaceChildren(
    ...(maps().length
      ? maps().map((m) =>
          h(
            "div",
            { className: "map", dataset: { map: m.id } },
            thumb(m, ""),
            h("div", { className: "map-name" }, h("strong", { textContent: m.name }), " ", h("code", { textContent: m.id })),
            h("div", { className: "muted small", textContent: `${m.width}×${m.height} · ${m.uploadedBy} · ${new Date(m.date).toLocaleDateString()}` }),
            h("div", {}, h("span", { className: `badge map-used${usedBy(m.id).startsWith("not") ? "" : " in-use"}`, textContent: usedBy(m.id) })),
            alignmentSection(m, alignDeps),
            h(
              "div",
              { className: "map-foot" },
              h("button", { type: "button", className: "ghost", textContent: "Preview", title: "Look at this base map by itself", onclick: () => openPreview(m) }),
              can("maps") ? h("button", { type: "button", className: "ghost", textContent: "Rename…", title: "Change the name shown for this base map. Its id and the slots that use it stay the same", dataset: { action: "rename-map", map: m.id }, onclick: () => renameMap(m) }) : null,
            ),
          ),
        )
      : [h("p", { className: "muted", textContent: "No base maps yet." })]),
  );
  document.querySelectorAll<HTMLSelectElement>("select.map-select").forEach((s) => mapOptions(s, s.value));
  page?.setMaps(maps());
  syncPage();
}

/** Renames a base map's display name only: its id, files and the slots that show it stay as they are. */
function renameMap(m: MapMeta): void {
  nameDialog({
    title: "Rename base map",
    label: "Name",
    initial: m.name,
    max: 120,
    note: `Only the name changes. The id (${m.id}) and the slots that show this base map stay the same.`,
    then: (name) => {
      const path = `content/maps/${m.id}.json`;
      void deps.act(`Renaming base map ${m.id}…`, () =>
        gh().commit(`Rename base map ${m.id} to "${name}"`, async () => {
          const fresh = JSON.parse(await gh().readText(path)) as MapMeta;
          return [{ path, content: `${JSON.stringify({ ...fresh, name }, null, 2)}\n` }];
        }),
      );
    },
  });
}

const slotTitle = (slug: string, slot: Slot): string => slot.title ?? maps().find((m) => m.id === slot.map)?.name ?? slug;

function copyEmbed(slug: string, slot: Slot): void {
  void navigator.clipboard.writeText(embedCode(slug, slotTitle(slug, slot), slot.view ?? "globe")).then(
    () => deps.setStatus(`Embed code for "${slug}" copied.`, "ok"),
    () => deps.setStatus("Couldn't access the clipboard.", "error"),
  );
}

/** Why a slot can't be deleted (it still has maps, pins or routes, or it is the last slot), or "". */
function deleteBlocker(slug: string): string {
  if (Object.keys(slots().slots).length <= 1) return "The page needs at least one slot.";
  // Until the maps, pins and routes are read, the lists below are empty and would say "nothing is drawn here".
  if (!deps.loaded()) return "Still loading what is drawn on this slot.";
  const n = regionEntries().filter((e) => e.feature?.properties.slot === slug).length;
  if (n) return `${n} ${n === 1 ? "map is" : "maps are"} drawn on this slot. Delete or move them first.`;
  const loose = [...pinEntries(), ...routeEntries()].filter((e) => e.feature?.properties.slot === slug).length;
  return loose ? "Its pins and routes belong to it. Delete or move them first." : "";
}

/** Renames a slot's title only: its address (/v/<slug>/) stays. An empty title goes back to the base map's name. */
function renameSlot(slug: string, slot: Slot): void {
  nameDialog({
    title: "Rename slot",
    label: "Title",
    initial: slot.title ?? "",
    placeholder: maps().find((m) => m.id === slot.map)?.name ?? slug,
    max: 120,
    allowEmpty: true,
    note: `Only the title changes (the embed's page title). The address /v/${slug}/ stays the same. Leave it empty to use the base map's name.`,
    then: (title) => {
      void deps.act(`Renaming slot ${slug}…`, () =>
        gh().commit(title ? `Rename slot "${slug}" to "${title}"` : `Clear the title of slot "${slug}"`, async () => [
          await slotsChange((s) => {
            if (!s.slots[slug]) throw new Error(`Slot "${slug}" no longer exists.`);
            if (title) s.slots[slug].title = title;
            else delete s.slots[slug].title;
          }),
        ]),
      );
    },
  });
}

async function deleteSlot(slug: string): Promise<void> {
  const why = deleteBlocker(slug);
  if (why) return deps.setStatus(`Slot "${slug}" can't be deleted: ${why}`, "error");
  const ok = await confirmBox(`Delete slot “${slug}”?`, `Its embed address /v/${slug}/ stops working once this deploys. Embeds that use it show nothing.`, "Delete slot", "Cancel", true);
  if (!ok) return;
  await deps.act(`Deleting slot ${slug}…`, async () => {
    const sha = await gh().commit(`Delete slot "${slug}"`, async () => [
      await slotsChange((s) => {
        delete s.slots[slug];
      }),
    ]);
    // Nothing is left to save on its page.
    if (openSlug === slug) leave("#maps");
    return sha;
  });
}

/** A slot's More… menu: Warp maps…, Rename, Delete (last, with the reason when it can't). */
function slotMenu(slug: string, slot: Slot): HTMLElement {
  const blocker = deleteBlocker(slug);
  return moreMenu(
    `More actions for ${slug}`,
    [
      // Opt-in: only from here, never prompted when a base map changes.
      canWarp() ? item("Warp maps…", () => openWarp({ gh, maps, afterCommit: deps.afterCommit }, slug, slots().slots[slug] ?? slot), "", "Move this slot's maps (borders, pins and routes) onto a redrawn base map by matching points") : null,
      item("Rename", () => renameSlot(slug, slots().slots[slug] ?? slot), "", "Change the slot's title; its address stays"),
      item("Delete", () => void deleteSlot(slug), blocker, "", true),
    ],
    { data: { region: slug } },
  );
}

/** The slot card: its base map's image, title, address (with a copy button), which base map it shows, and Settings… / Copy embed code / More…. */
export function renderSlots(): void {
  ready = true;
  const entries = Object.entries(slots().slots);
  $("#slots").replaceChildren(
    ...(entries.length ? [] : [h("p", { className: "muted", textContent: "No slots yet. + Slot… adds the first one." })]),
    ...entries.map(([slug, slot]) => {
      const current = maps().find((m) => m.id === slot.map);
      const title = slotTitle(slug, slot);
      const address = new URL(`v/${slug}/`, SITE).href;
      const copyAddr = h("button", { type: "button", className: "text icon slot-copy", ariaLabel: `Copy the address of ${slug}`, title: "Copy address", dataset: { action: "copy-address" } }, svg(["M9 9h10v10H9z", "M5 15V5h10"]));
      copyAddr.addEventListener("click", () => {
        void navigator.clipboard.writeText(address).then(
          () => deps.setStatus(`Address of "${slug}" copied.`, "ok"),
          () => deps.setStatus("Couldn't access the clipboard.", "error"),
        );
      });
      const copy = h("button", { type: "button", className: "ghost", textContent: "Copy embed code", dataset: { action: "copy-embed" } });
      copy.addEventListener("click", () => copyEmbed(slug, slot));
      const settings = h("button", { type: "button", className: "tonal", textContent: "Settings…", title: "View, base map, padding, prime meridian, world radius and travel speeds of this slot", dataset: { action: "slot-settings" } });
      settings.addEventListener("click", () => navigate(slotHash(slug)));
      return h(
        "div",
        { className: "slot", dataset: { slug } },
        thumb(current),
        h(
          "div",
          { className: "slot-main" },
          h("div", { className: "slot-title" }, h("strong", { textContent: title }), notLiveBadge("slot", slug)),
          h("div", { className: "slot-addr-row" }, h("a", { className: "slot-addr", href: address, target: "_blank", rel: "noopener", title: "Open the embed" }, "/v/", h("code", { textContent: slug }), "/"), copyAddr),
          h("div", { className: "muted small slot-shows" }, "shows ", h("strong", { textContent: current?.name ?? slot.map })),
          usageLine("slot", slug),
          h("div", { className: "actions" }, settings, copy, slotMenu(slug, slot)),
        ),
      );
    }),
  );
  const slotSelect = $<HTMLSelectElement>('#upload select[name="slot"]');
  slotSelect.replaceChildren(
    h("option", { value: "", textContent: "(no slot)" }),
    ...entries.map(([slug]) => h("option", { value: slug, textContent: slug })),
  );
  syncPage();
}

/* ── The slot settings page (#maps/slot/<slug>) ── */

let page: SlotSettings | undefined;
/** The slot whose settings are open, if any. */
let openSlug: string | null = null;
/** The slots have been read (an address can't be checked before). */
let ready = false;
/** Set while we go somewhere on purpose (after a delete), so the unsaved-changes question isn't asked. */
let skipAsk = false;
let asking = false;

const slotOf = (r: Route): string | null => (r.tab === "maps" && r.parts[0] === "slot" && r.parts[1] ? r.parts[1] : null);

function leave(hash: string): void {
  skipAsk = true;
  try {
    navigate(hash, { replace: true });
  } finally {
    skipAsk = false;
  }
}

/** The title, address and More… menu on the page, from the slot as saved. */
function fillHead(slug: string, slot: Slot): void {
  $("#pv-title").textContent = `Slot settings: ${slotTitle(slug, slot)}`;
  const addr = $<HTMLAnchorElement>("#slot-addr");
  addr.href = new URL(`v/${slug}/`, SITE).href;
  addr.replaceChildren("/v/", h("code", { textContent: slug }), "/");
  $("#slot-more").replaceChildren(slotMenu(slug, slot));
}

function showPage(on: boolean): void {
  $("#maps-home").hidden = on;
  $("#slot-page").hidden = !on;
}

/** Shows what the address says: the lists, or a slot's settings (an unknown slot goes back to the lists). */
function syncPage(): void {
  if (!page) return;
  // The "Leave without saving?" question is open: a redraw must not close the page under it (Keep editing returns to it).
  if (asking) return;
  const want = can("maps") ? slotOf(currentRoute()) : null;
  if (!want) {
    if (openSlug) page.close();
    openSlug = null;
    showPage(false);
    return;
  }
  showPage(true);
  $("#slot-loading").hidden = ready;
  $(".sp-body").hidden = !ready;
  if (!ready) return;
  const slot = slots().slots[want];
  if (!slot) {
    if (openSlug) page.close();
    openSlug = null;
    navigate("#maps", { replace: true });
    return;
  }
  fillHead(want, slot);
  if (openSlug === want) return;
  openSlug = want;
  page.open(want, slot);
  $("#pv-title").focus();
}

/** Writes the page's values into the slot: one commit, the strip shows it, and the bar goes once it is saved. */
function saveSlot(slug: string, patch: SlotPatch): void {
  void deps.act(`Saving ${slug}…`, async () => {
    const sha = await gh().commit(
      `Update slot "${slug}": base map "${patch.map}", ${patch.view} view, padding N ${patch.north}% / S ${patch.south}%, prime meridian ${patch.shift}°, world radius ${patch.radius ? `${patch.radius} km` : "none"}${patch.travel.length ? `, travel speeds ${patch.travel.map((t) => `${t.label} ${t.kmPerDay} km/day`).join(", ")}` : ""}${patch.timeline ? `, timeline of ${patch.timeline.dates?.length ?? 0} date${patch.timeline.dates?.length === 1 ? "" : "s"} opening at ${dateText(patch.timeline.year)}` : ""}`,
      async () => [
        await slotsChange((s) => {
          const cur = s.slots[slug];
          if (!cur) throw new Error(`Slot "${slug}" no longer exists.`);
          cur.map = patch.map;
          // Globe is the default, so only a flat default is written.
          if (patch.view === "flat") cur.view = "flat";
          else delete cur.view;
          // Keep slots.json tidy: write padding only when it's used.
          for (const k of ["north", "south", "shift", "radius"] as const) {
            if (patch[k]) cur[k] = patch[k];
            else delete cur[k];
          }
          if (patch.travel.length) cur.travel = patch.travel;
          else delete cur.travel;
          if (patch.timeline) cur.timeline = patch.timeline;
          else delete cur.timeline;
          if (patch.north || patch.south || cur.pole) cur.pole = patch.pole;
        }),
      ],
    );
    page?.markSaved(slug, patch);
    return sha;
  });
}

/** The address changed: leaving a slot's settings with unsaved changes asks first, and Keep editing goes back to it. */
async function onAddress(r: Route): Promise<void> {
  if (openSlug && slotOf(r) !== openSlug && page?.dirty() && !skipAsk) {
    if (asking) return;
    asking = true;
    const stay = openSlug;
    const discard = await confirmBox("Leave without saving?", `The settings of slot “${stay}” have changes that aren't saved. They are lost if you leave.`, "Discard changes", "Keep editing", true);
    asking = false;
    // Re-read: a save can have finished while the question was open.
    if (!discard && openSlug === stay) return void navigate(slotHash(stay));
  }
  syncPage();
}

async function slotsChange(mutate: (s: SlotsFile) => void): Promise<FileChange> {
  const fresh = JSON.parse(await gh().readText("content/slots.json")) as SlotsFile;
  mutate(fresh);
  return { path: "content/slots.json", content: JSON.stringify(fresh, null, 2) + "\n" };
}

/* ── Upload ── */

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** The Upload map… and + Slot… dialogs: the button opens its form in a dialog (the form lives parked in #dlg-forms the
 * rest of the time, so its handlers stay wired); Close, Cancel and Esc close it and focus goes back to the button. */
const openForms = new Map<string, () => void>();
function wireDialog(button: string, formSel: string, first: string): void {
  const btn = $<HTMLButtonElement>(button);
  const form = $<HTMLFormElement>(formSel);
  btn.addEventListener("click", () => {
    const m = modal(form.dataset.title ?? "", "form-dlg");
    m.body.append(form);
    openForms.set(formSel, m.close);
    m.dlg.addEventListener("close", () => {
      openForms.delete(formSel);
      $("#dlg-forms").append(form);
      btn.focus();
    });
    form.querySelector<HTMLElement>(first)?.focus();
  });
  for (const c of form.querySelectorAll<HTMLButtonElement>("[data-close]")) c.addEventListener("click", () => openForms.get(formSel)?.());
}

/** What is drawn on a base map and which slots show it (the re-upload moves all of it); null until it has been read. */
const mapContent = (id: string) =>
  deps.loaded()
    ? contentOn(id, { regions: regionEntries().map((e) => e.feature), pins: pinEntries().map((e) => e.feature), routes: routeEntries().map((e) => e.feature), slots: slots().slots })
    : null;

const alignDeps = {
  slots: () => slots(),
  content: (id: string) => mapContent(id),
  gh: () => gh(),
  maps: () => maps(),
  afterCommit: (sha: string) => deps.afterCommit(sha),
};

function wireUpload(): void {
  wireDialog("#upload-btn", "#upload", "input[name=file]");
  const form = $<HTMLFormElement>("#upload");
  const fileInput = form.elements.namedItem("file") as HTMLInputElement;
  const idInput = form.elements.namedItem("id") as HTMLInputElement;
  // The alignment step: when this image replaces a base map that has content on it, the old map is matched to it first.
  const align = createUploadAlign({ maps: () => maps(), content: mapContent });
  form.querySelector("#upload-progress")!.before(align.el);
  const alignUpdate = () => align.update(fileInput.files?.[0], idInput.value.trim());
  // Only while the dialog is open: a closed dialog keeps its file and id, and mustn't start decoding in the background.
  refreshAlign = () => {
    if (form.closest("dialog")) alignUpdate();
  };
  idInput.addEventListener("input", alignUpdate);
  form.addEventListener("reset", () => align.reset());
  new MutationObserver(() => {
    // The dialog closed (the form is parked again): drop the comparison.
    if (!form.closest("dialog")) align.reset();
  }).observe($("#dlg-forms"), { childList: true });
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f && !idInput.value)
      idInput.value = f.name
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
    alignUpdate();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const file = fileInput.files?.[0];
    const id = idInput.value.trim();
    const slot = (form.elements.namedItem("slot") as HTMLSelectElement).value;
    if (!file) return;
    if (!SLUG.test(id)) return fieldError("#upload-info", "Base map id: lowercase letters, digits and dashes only.");
    fieldError("#upload-info", null);
    const replacing = maps().some((m) => m.id === id);
    // Waiting for the content to be read, or for the comparison: the upload must know what to send.
    if (replacing && !deps.loaded()) return fieldError("#upload-info", "Still reading the maps. Try again in a moment.");
    // The file and id may have been chosen before the content was read, when there was nothing to compare: start the
    // comparison now if it should be running (a no-op when it already is), so a re-upload can't skip it.
    alignUpdate();
    const decision = align.decision();
    if (decision.active && decision.blocked) return fieldError("#upload-info", decision.blocked);
    const choice = decision.active && "choice" in decision ? decision.choice : null;
    if (replacing && !confirm(`A base map called "${id}" already exists. Replace its image?`)) return;
    // A new base map has no content/maps/<id>.json until it's processed (a few minutes after the upload), and the admin
    // API refuses a slot that points at a map that doesn't exist. So decide before uploading: an existing map goes into
    // the slot in the same commit; a new one is uploaded alone and the slot is set once it's processed.
    const slotNow = replacing ? slot : "";
    const slotLater = replacing ? "" : slot;
    void deps.act("Preparing image…", async () => {
      const bar = $<HTMLProgressElement>("#upload-progress");
      const info = $("#upload-info");
      /** Progress from 0 to 1, or undefined for "busy, no estimate". */
      const step = (text: string, frac?: number) => {
        bar.hidden = false;
        if (frac === undefined) bar.removeAttribute("value");
        else bar.value = frac;
        info.textContent = text;
      };
      try {
        step("Reading the image…");
        const img = await prepareImage(file);
        const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
        const size = img.blob.size;
        const name = `content/incoming/${id}.${img.ext}`;
        // Big files go up in parts: GitHub's API refuses single uploads of a few tens of MB.
        const parts = Math.max(1, Math.ceil(size / PART_BYTES));
        const changes: FileChange[] = [];
        let done = 0;
        for (let i = 0; i < parts; i++) {
          const part = img.blob.slice(i * PART_BYTES, Math.min(size, (i + 1) * PART_BYTES));
          const label = parts > 1 ? ` (part ${i + 1} of ${parts})` : "";
          const say = (sent: number) => step(`Uploading ${img.w}×${img.h} ${img.ext.toUpperCase()}, ${mb(done + sent)} of ${mb(size)}${label}…${img.note}`, (done + sent) / size);
          say(0);
          // A dropped part goes up again by itself: one hiccup mustn't cost the parts already sent.
          const data = await blobToBase64(part);
          const sha = await retrying(() => gh().createBlob(data, (loaded, total) => say((loaded / total) * part.size)));
          done += part.size;
          changes.push({ path: parts > 1 ? `${name}.part${String(i + 1).padStart(3, "0")}` : name, content: "", sha });
        }
        if (parts > 1) {
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await img.blob.arrayBuffer()));
          const sha256 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
          changes.push({ path: `${name}.parts.json`, content: JSON.stringify({ parts, bytes: size, sha256 }, null, 2) + "\n" });
        }
        // What process-maps does with the content of the map it replaces: moved by the confirmed placement, left as it is,
        // or (no file) found by the server, which refuses the upload when it isn't sure.
        if (choice && choice !== "auto") changes.push(alignSidecar(name, choice));
        step("Saving the commit…", 1);
        const how = !choice || choice === "auto" ? "" : choice === "keep" ? ", leaving its content where it is" : ", moving its content to match";
        const msg = (slotNow ? `Upload base map "${id}" and show it in slot "${slotNow}"` : `Upload base map "${id}"`) + how;
        const sha = await gh().commit(msg, async () => {
          const all = [...changes];
          if (slotNow)
            all.push(
              await slotsChange((s) => {
                if (s.slots[slotNow]) s.slots[slotNow].map = id;
              }),
            );
          return all;
        });
        bar.hidden = true;
        const later = slotLater ? ` Slot “${slotLater}” wasn't changed yet: a new base map can only be shown once it's processed, so pick “${id}” in that slot's Settings then.` : "";
        const moves = choice && choice !== "keep" && choice !== "auto" ? " Its content moves to match." : "";
        info.textContent = `Uploaded ${img.w}×${img.h} (${mb(size)}). It'll be on the site in a few minutes, once it's processed.${moves}${later}${img.note}`;
        form.reset();
        return sha;
      } catch (e) {
        bar.hidden = true;
        // In the dialog too: the status line it also goes to is under the modal dialog, out of sight.
        fieldError("#upload-info", (e as Error).message);
        throw e;
      }
    });
  });
}

function wireNewSlot(): void {
  wireDialog("#new-slot-btn", "#new-slot", "input[name=slug]");
  const form = $<HTMLFormElement>("#new-slot");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const slug = String(data.get("slug")).trim();
    const title = String(data.get("title") ?? "").trim();
    const map = String(data.get("map"));
    if (!SLUG.test(slug)) return fieldError("#new-slot-error", "Slot name: lowercase letters, digits and dashes only.");
    if (slots().slots[slug]) return fieldError("#new-slot-error", `Slot "${slug}" already exists.`);
    fieldError("#new-slot-error", null);
    // The strip shows the save; a failure shows in the banner.
    openForms.get("#new-slot")?.();
    void deps.act(`Adding slot ${slug}…`, async () => {
      const sha = await gh().commit(`Add slot "${slug}" showing base map "${map}"`, async () => [
        await slotsChange((s) => {
          if (s.slots[slug]) throw new Error(`Slot "${slug}" already exists.`);
          const slot: Slot = { map, ...(title ? { title } : {}) };
          s.slots[slug] = slot;
        }),
      ]);
      form.reset();
      return sha;
    });
  });
}

export function initBaseMaps(d: BaseMapsDeps): void {
  deps = d;
  wireUpload();
  wireNewSlot();
  page = initSlotSettings({ maps: () => maps(), save: saveSlot });
  $("#slot-back").addEventListener("click", () => navigate("#maps"));
  $("#slot-copy").addEventListener("click", () => {
    const slot = openSlug ? slots().slots[openSlug] : undefined;
    if (openSlug && slot) copyEmbed(openSlug, slot);
  });
  $("#pv-title").tabIndex = -1;
  onRoute((r) => void onAddress(r));
  // A reload with unsaved settings open asks, as leaving through the page does.
  window.addEventListener("beforeunload", (e) => {
    if (page?.dirty()) e.preventDefault();
  });
}
