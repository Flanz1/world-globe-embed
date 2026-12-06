/**
 * Admin page: list maps and slots, upload a map, switch a slot's map, draw regions, manage users.
 * People sign in with GitHub through the admin API (worker/), which checks what they may do and makes
 * every change as one commit with the site's GitHub App. The page keeps only the API's signed session
 * token, in sessionStorage (this tab only) or, when "Keep me signed in" is checked, in localStorage as
 * a rolling 30-day session. It is never logged.
 */
import type { MapMeta, Slot, SlotsFile, ViewMode } from "../shared/types.ts";
import { escapeHtml } from "../shared/page.ts";
import { GitHub, GitHubError, NotListed, type FileChange, type WorkflowRun } from "./github.ts";
import { hasPendingSaves, initOptimistic, optimistic } from "./optimistic.ts";
import { openPreview } from "./preview.ts";
import { sameTimeline } from "./dates.ts";
import { modal, nameDialog } from "./region-dialogs.ts";
import { $, SITE, h, svg } from "./dom.ts";
import { initRegions, item, loadRegions, openRegionById, regionDisplayName, regionFeatures, renderRegions, watchEditing } from "./regions.ts";
import { moreMenu } from "./more-menu.ts";
import { canWarp, openWarp } from "./warp.ts";
import { initPins, loadPins } from "./pins.ts";
import { initRoutes, loadRoutes } from "./routes.ts";
import { initHealth, renderHealth } from "./health.ts";
import { initActivity, loadActivity } from "./activity.ts";
import { PART_BYTES, prepareImage } from "./upload-image.ts";
import { can, refusal, setMe } from "./session.ts";
import { adopt, colourMenu, connectAccount, forgetTheme, initTheme, modeButton, parsePrefs } from "./theme.ts";
import { needsRenewal, sessionRemembers } from "./session-token.ts";
import { initUsers, loadUsers } from "./users.ts";
import { initAccountMenu } from "./account-menu.ts";
import { initBackToTop } from "./back-to-top.ts";
import { initLive, liveWaiting, notLiveBadge, refreshLive } from "./live.ts";
import { initUsage, loadUsage, usageLine } from "./usage.ts";
import { initStrip, setBranch, setChecks, setDeploysBadge, setStrip, type Check } from "./status.ts";
import { ago } from "../shared/activity.ts";
import { initErrorBanner, initSnackbar, showError, showSnackbar } from "./snackbar.ts";
import { currentRoute, navigate, onRoute, type Route } from "./router.ts";

declare const __REPO__: string;
/** The admin API (worker/). Set with VITE_ADMIN_API at build time; empty means it isn't set up yet. */
const ADMIN_API: string = (import.meta.env.VITE_ADMIN_API ?? "").trim().replace(/\/+$/, "");

const SESSION_KEY = "wge-admin-session";
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/*
 * The session is a signed token. Without "Keep me signed in" it lives in sessionStorage (this tab only, 12 hours).
 * With it, it lives in localStorage for 30 days and is renewed whenever the page opens or has been open for a while
 * (see keepFresh), so people who keep coming back are never signed out. The site has its own origin
 * (editor.garmeley.com) and a content security policy, so nothing else reads that storage.
 */
const tryStorage = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const store = {
  get: () => tryStorage(() => localStorage.getItem(SESSION_KEY), null) ?? tryStorage(() => sessionStorage.getItem(SESSION_KEY), null),
  /** Saves the session where it belongs: for good (30 days) when it was asked to be remembered, else for this tab. */
  set: (t: string, remember: boolean) => {
    tryStorage(() => (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, t), undefined);
    tryStorage(() => (remember ? sessionStorage : localStorage).removeItem(SESSION_KEY), undefined);
  },
  clear: () => {
    tryStorage(() => sessionStorage.removeItem(SESSION_KEY), undefined);
    tryStorage(() => localStorage.removeItem(SESSION_KEY), undefined);
    // Tokens from before the admin API (personal access tokens) are dropped too.
    tryStorage(() => localStorage.removeItem("wge-admin-token"), undefined);
    tryStorage(() => sessionStorage.removeItem("wge-admin-token"), undefined);
  },
  remembered: () => tryStorage(() => localStorage.getItem(SESSION_KEY), null) !== null,
};

/** The page acts for the signed-in person, so it must never run inside someone else's frame (clickjacking). */
const framed = tryStorage(() => window.top !== window.self, true);

let gh: GitHub | null = null;
let maps: MapMeta[] = [];
let slots: SlotsFile = { slots: {} };

/** An error about a field or form on the page: shown right next to it (not in the top banner). */
function fieldError(sel: string, text: string | null): void {
  const el = $(sel);
  el.textContent = text ?? "";
  el.classList.toggle("error", !!text);
  el.classList.toggle("muted", !text && el.id === "upload-info");
  el.hidden = !text && el.id !== "upload-info";
}

/**
 * The popup's Checks pane keeps the latest line (saving…, results, errors). Successes also pop up as a snackbar so they are seen
 * wherever you are on the page; errors also show in the banner at the top. A new action clears the old error.
 */
function setStatus(text: string, kind: "muted" | "error" | "ok" = "muted"): void {
  const el = $("#status");
  el.textContent = text;
  el.className = kind;
  if (kind === "error") showError(text);
  else if (kind === "ok") {
    showError(null);
    showSnackbar(text);
  }
}

// No ?view= here: the page reads the slot's default view, so changing it later updates embeds already pasted.
const embedCode = (slug: string, title: string, view: ViewMode) =>
  `<iframe src="${new URL(`v/${slug}/`, SITE).href}" width="100%" height="480" ` +
  `style="border:0;border-radius:8px;background:transparent" loading="lazy" allow="fullscreen" ` +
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
  select.replaceChildren(...maps.map((m) => h("option", { value: m.id, textContent: `${m.name} (${m.id})`, selected: m.id === selected })));
}

/* ── Rendering ── */

/** "Used by inara, aerthos" / "Not in a slot": which slots show this base map. */
function usedBy(id: string): string {
  const on = Object.entries(slots.slots)
    .filter(([, sl]) => sl.map === id)
    .map(([slug]) => slug);
  return on.length ? `Used by ${on.join(", ")}` : "Not in a slot";
}

function renderMaps(): void {
  $("#maps-count").textContent = maps.length ? String(maps.length) : "";
  $("#maps").replaceChildren(
    ...(maps.length
      ? maps.map((m) =>
          h(
            "div",
            { className: "map" },
            thumb(m, ""),
            h("div", { className: "map-name" }, h("strong", { textContent: m.name }), " ", h("code", { textContent: m.id })),
            h("div", { className: "muted", textContent: `${m.width}×${m.height} · ${m.uploadedBy} · ${new Date(m.date).toLocaleDateString()}` }),
            h(
              "div",
              { className: "map-foot" },
              h("button", { type: "button", className: "ghost", textContent: "Preview", onclick: () => openPreview({ maps, mapId: m.id }) }),
              can("maps") ? h("button", { type: "button", className: "ghost", textContent: "Rename…", title: "Change the name shown for this base map. Its id and the slots that use it stay the same", dataset: { action: "rename-map", map: m.id }, onclick: () => renameMap(m) }) : null,
              h("span", { className: "muted small", textContent: usedBy(m.id) }),
            ),
          ),
        )
      : [h("p", { className: "muted", textContent: "No base maps yet." })]),
  );
  document.querySelectorAll<HTMLSelectElement>("select.map-select").forEach((s) => mapOptions(s, s.value));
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
      void act(`Renaming base map ${m.id}…`, () =>
        gh!.commit(`Rename base map ${m.id} to "${name}"`, async () => {
          const fresh = JSON.parse(await gh!.readText(path)) as MapMeta;
          return [{ path, content: `${JSON.stringify({ ...fresh, name }, null, 2)}\n` }];
        }),
      );
    },
  });
}

function renderSlots(): void {
  const entries = Object.entries(slots.slots);
  $("#slots").replaceChildren(
    ...entries.map(([slug, slot]) => {
      const current = maps.find((m) => m.id === slot.map);
      const title = slot.title ?? current?.name ?? slug;
      const select = h("select", { className: "map-select", ariaLabel: `Base map for ${slug}` });
      mapOptions(select, slot.map);
      let img = thumb(current);
      const save = h("button", { type: "button", textContent: "Switch base map", disabled: true, title: "Pick a different base map first" });
      const copy = h("button", { type: "button", className: "ghost", textContent: "Copy embed code" });
      const preview = h("button", { type: "button", className: "ghost", textContent: "Preview" });
      preview.addEventListener("click", () =>
        openPreview({
          maps,
          slug,
          slot,
          mapId: select.value,
          onSave: (patch) => {
            const unchanged =
              patch.map === slot.map &&
              patch.view === (slot.view ?? "globe") &&
              patch.north === (slot.north ?? 0) &&
              patch.south === (slot.south ?? 0) &&
              patch.pole.toLowerCase() === (slot.pole ?? "#e8dcc8").toLowerCase() &&
              patch.shift === (slot.shift ?? 0) &&
              patch.radius === (slot.radius ?? 0) &&
              JSON.stringify(patch.travel) === JSON.stringify(slot.travel ?? []) &&
              sameTimeline(patch.timeline, slot.timeline);
            if (unchanged) return setStatus("Nothing changed.");
            void act(`Saving ${slug}…`, () =>
              gh!.commit(`Update slot "${slug}": base map "${patch.map}", ${patch.view} view, padding N ${patch.north}% / S ${patch.south}%, prime meridian ${patch.shift}°, world radius ${patch.radius ? `${patch.radius} km` : "none"}${patch.travel.length ? `, travel speeds ${patch.travel.map((t) => `${t.label} ${t.kmPerDay} km/day`).join(", ")}` : ""}${patch.timeline ? `, timeline ${patch.timeline.start} to ${patch.timeline.end}` : ""}`, async () => [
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
              ]),
            );
          },
        }),
      );
      select.addEventListener("change", () => {
        save.disabled = select.value === slot.map;
        save.title = save.disabled ? "Pick a different base map first" : "";
        const next = thumb(maps.find((m) => m.id === select.value));
        img.replaceWith(next);
        img = next;
      });
      save.addEventListener("click", () => {
        const target = select.value;
        const was = slot.map;
        void optimistic({
          label: `Show base map "${target}" in slot "${slug}"`,
          check: () => (maps.some((m) => m.id === target) ? refusal({ path: "content/slots.json", before: null, after: null }) : `The base map "${target}" no longer exists.`),
          apply: () => {
            slots.slots[slug].map = target;
            return was;
          },
          undo: (prev) => {
            if (slots.slots[slug]) slots.slots[slug].map = prev;
          },
          render: () => (renderSlots(), renderMaps()),
          commit: () =>
            gh!.commit(`Show base map "${target}" in slot "${slug}"`, async () => [
              await slotsChange((s) => {
                if (!s.slots[slug]) throw new Error(`Slot "${slug}" no longer exists.`);
                s.slots[slug].map = target;
              }),
            ]),
        });
      });
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(embedCode(slug, title, slot.view ?? "globe")).then(
          () => setStatus(`Embed code for "${slug}" copied.`, "ok"),
          () => setStatus("Couldn't access the clipboard.", "error"),
        );
      });
      return h(
        "div",
        { className: "slot" },
        img,
        h(
          "div",
          {},
          h("strong", { textContent: title }),
          " ",
          h("code", { textContent: slug }),
          " ",
          h("a", { href: new URL(`v/${slug}/`, SITE).href, target: "_blank", rel: "noopener", textContent: "open" }),
          notLiveBadge("slot", slug),
          usageLine("slot", slug),
          h("div", { className: "slot-map" }, select, save),
          h(
            "div",
            { className: "actions" },
            preview,
            copy,
            // Opt-in: only from here, never prompted when a base map changes.
            canWarp() ? moreMenu(`More actions for ${slug}`, [item("Warp maps…", () => openWarp({ gh: () => gh!, maps: () => maps, afterCommit }, slug, slots.slots[slug] ?? slot), "", "Move this slot's maps (borders, pins and routes) onto a redrawn base map by matching points")], { data: { region: slug } }) : null,
          ),
        ),
      );
    }),
  );
  const slotSelect = $<HTMLSelectElement>('#upload select[name="slot"]');
  slotSelect.replaceChildren(
    h("option", { value: "", textContent: "(no slot)" }),
    ...entries.map(([slug]) => h("option", { value: slug, textContent: slug })),
  );
}

/** Will a commit from here deploy? Derived from the target branch and the latest workflow runs. */
let saveCheck: Check | null = null;
let lastRuns: WorkflowRun[] = [];
function renderChecks(runs: WorkflowRun[]): void {
  lastRuns = runs;
  const deploys = !gh || gh.branch === gh.defaultBranch;
  const busy = runs.some((r) => r.status !== "completed");
  const failed = runs.find((r) => r.conclusion === "failure");
  setChecks([
    // On a test branch the header badge already says so; no second warning here.
    ...(deploys ? [{ id: "branch", label: "Commits go to the live branch", state: "ok" as const, detail: gh?.branch }] : []),
    failed
      ? { id: "workflow", label: "Last workflow failed", state: "error", detail: failed.name }
      : busy
        ? { id: "workflow", label: "A deploy is running", state: "pending" }
        : { id: "workflow", label: "No failing workflows", state: "ok" },
    ...(saveCheck ? [saveCheck] : []),
  ]);
}

function renderRuns(runs: WorkflowRun[]): void {
  renderChecks(runs);
  setDeploysBadge(latestPerWorkflow(runs).filter((r) => r.status !== "completed" || r.conclusion === "failure").length);
  updateStrip();
  $("#runs").replaceChildren(
    ...runs.map((r) => {
      const state = r.status === "completed" ? (r.conclusion ?? "done") : r.status.replace("_", " ");
      const cls = r.conclusion === "success" ? "ok" : r.conclusion && r.conclusion !== "skipped" ? "error" : "muted";
      return h(
        "li",
        {},
        h("span", { className: cls, textContent: `● ${state}` }),
        " ",
        h("a", { href: r.html_url, target: "_blank", rel: "noopener", textContent: r.name }),
        h("span", { className: "muted", textContent: ` · ${new Date(r.created_at).toLocaleString()} · ${(r.head_commit?.message ?? "").split("\n")[0]}` }),
      );
    }),
    ...(runs.length ? [] : [h("li", { className: "muted", textContent: "No workflow runs yet." })]),
  );
}

/** Each workflow's newest run: an older failure that a later run fixed doesn't count. */
const latestPerWorkflow = (runs: WorkflowRun[]): WorkflowRun[] => {
  const seen = new Set<string>();
  return runs.filter((r) => !seen.has(r.name) && !!seen.add(r.name));
};

/* ── The strip under the header: saved / saving / deploying / failed ── */

/** What `act` is doing right now (a commit the page waits for), or null. */
let acting: string | null = null;
let loaded = false;
function updateStrip(): void {
  if (!gh) return;
  const test = gh.branch !== gh.defaultBranch;
  const runs = latestPerWorkflow(lastRuns);
  if (!loaded) return setStrip({ state: "loading", long: "Loading…", short: "Loading…" });
  // `act` labels already say what is happening ("Adding slot x…"); background saves name the change ("Move region x to …").
  const saving = acting ? acting.replace(/…$/, "") : saveCheck?.state === "pending" ? `Saving · ${saveCheck.detail ?? "your change"}` : null;
  if (saving) return setStrip({ state: "saving", long: `${saving}…${test ? "" : " then deploying (about 2 min)"}`, short: "Saving…", pane: "checks" });
  if (saveCheck?.state === "error")
    return setStrip({ state: "failed", long: `Last change wasn't saved and was undone · ${saveCheck.detail ?? ""}`.replace(/ · $/, ""), short: "Save failed · Details", pane: "checks" });
  const waiting = liveWaiting();
  if (runs.some((r) => r.status !== "completed"))
    return setStrip({ state: "deploying", long: waiting?.long ?? (test ? "Saved · checks are running on this branch" : "Saved · deploying to the embeds (about 2 min)"), short: waiting?.short ?? (test ? "Saved · checks running" : "Deploying · ~2 min"), pane: "deploys" });
  const failed = runs.find((r) => r.conclusion === "failure");
  if (failed) {
    const when = new Date(failed.updated_at ?? failed.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    return setStrip({
      state: "failed",
      long: `${failed.name} failed (${when}) · your changes are saved${test ? "" : ", but the embeds may still show the previous version"}`,
      short: `${failed.name} failed · Details`,
      pane: "deploys",
    });
  }
  if (waiting) return setStrip({ state: "deploying", long: waiting.long, short: waiting.short, pane: "deploys" });
  if (test) return setStrip({ state: "saved", long: "All changes saved to the test branch · they don't go live from here", short: "All saved (test branch)" });
  const deploy = runs.find((r) => r.name === "Deploy" && r.conclusion === "success");
  const when = deploy ? ago(deploy.updated_at ?? deploy.created_at) : "";
  setStrip({ state: "saved", long: when ? `All changes saved · live on the embeds ${when}` : "All changes saved", short: when ? `All saved · live ${when}` : "All saved" });
}
// "live 2 min ago" keeps counting.
setInterval(updateStrip, 30_000);

/* ── Data ── */

async function loadAll(): Promise<void> {
  // Everything below is independent, so it all goes out at once: the page used to read maps, slots, regions,
  // categories and pins one after another, and each step waits for a round trip to the admin API.
  const regionsDone = loadRegions();
  const pinsDone = loadPins().catch((e) => setStatus(`Couldn't read the pins: ${(e as Error).message}`, "error"));
  const routesDone = loadRoutes().catch((e) => setStatus(`Couldn't read the routes: ${(e as Error).message}`, "error"));
  // Don't leave these unhandled if the maps read below throws first.
  regionsDone.catch(() => {});
  const files = (await gh!.listDir("content/maps")).filter((f) => f.type === "file" && f.name.endsWith(".json"));
  const [texts, slotsText] = await Promise.all([Promise.all(files.map((f) => gh!.readText(f.path))), gh!.readText("content/slots.json")]);
  maps = texts.map((t) => JSON.parse(t) as MapMeta).sort((a, b) => b.date.localeCompare(a.date));
  const freshSlots = JSON.parse(slotsText) as SlotsFile;
  // A change is still being saved: this read may predate it, and the save reloads when it's done.
  if (hasPendingSaves()) return;
  slots = freshSlots;
  renderMaps();
  renderSlots();
  void loadActivity();
  await regionsDone;
  await pinsDone;
  await routesDone;
  loaded = true;
  renderHealth();
}

async function slotsChange(mutate: (s: SlotsFile) => void): Promise<FileChange> {
  const fresh = JSON.parse(await gh!.readText("content/slots.json")) as SlotsFile;
  mutate(fresh);
  return { path: "content/slots.json", content: JSON.stringify(fresh, null, 2) + "\n" };
}

let pollTimer = 0;
async function refreshRuns(): Promise<WorkflowRun[]> {
  try {
    const runs = await gh!.latestRuns();
    renderRuns(runs);
    return runs;
  } catch {
    renderRuns([]);
    return [];
  }
}
/** After a commit, watch the workflows until they finish (max ~15 min). */
function pollRuns(): void {
  clearTimeout(pollTimer);
  const until = Date.now() + 15 * 60_000;
  const tick = async () => {
    const runs = await refreshRuns();
    const busy = runs.some((r) => r.status !== "completed");
    if (!busy && runs.length && Date.now() > until - 14 * 60_000) {
      const failed = runs.find((r) => r.conclusion === "failure");
      if (failed) setStatus(`A workflow failed: open "${failed.name}" below to see why.`, "error");
      else setStatus("Live. Embeds update within about 10 minutes (GitHub Pages caching).", "ok");
      await loadAll().catch(() => {});
      return;
    }
    if (Date.now() < until) pollTimer = window.setTimeout(tick, 10_000);
  };
  pollTimer = window.setTimeout(tick, 5_000);
}

/** After a commit: tell the user, watch the workflows, reload everything. */
async function afterCommit(sha: string, reload = true): Promise<void> {
  if (gh!.branch !== gh!.defaultBranch) setStatus(`Saved ${sha.slice(0, 7)} to the test branch ${gh!.branch}. It won't go live from here.`, "ok");
  else setStatus(`Saved ${sha.slice(0, 7)} to ${gh!.branch}. Publishing…`, "ok");
  pollRuns();
  if (can("users")) void loadUsers();
  if (reload) await loadAll().catch((e) => setStatus((e as Error).message, "error"));
  void refreshLive();
}

async function act(label: string, fn: () => Promise<string>): Promise<void> {
  document.querySelectorAll("button").forEach((b) => b.setAttribute("aria-busy", "true"));
  setStatus(label);
  acting = label;
  updateStrip();
  try {
    const sha = await fn();
    await afterCommit(sha);
  } catch (e) {
    setStatus((e as Error).message, "error");
  } finally {
    acting = null;
    updateStrip();
    document.querySelectorAll("button").forEach((b) => b.removeAttribute("aria-busy"));
  }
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

function wireUpload(): void {
  wireDialog("#upload-btn", "#upload", "input[name=file]");
  const form = $<HTMLFormElement>("#upload");
  const fileInput = form.elements.namedItem("file") as HTMLInputElement;
  const idInput = form.elements.namedItem("id") as HTMLInputElement;
  fileInput.addEventListener("change", () => {
    const f = fileInput.files?.[0];
    if (f && !idInput.value)
      idInput.value = f.name
        .replace(/\.[^.]+$/, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const file = fileInput.files?.[0];
    const id = idInput.value.trim();
    const slot = (form.elements.namedItem("slot") as HTMLSelectElement).value;
    if (!file) return;
    if (!SLUG.test(id)) return fieldError("#upload-info", "Base map id: lowercase letters, digits and dashes only.");
    fieldError("#upload-info", null);
    const replacing = maps.some((m) => m.id === id);
    if (replacing && !confirm(`A base map called "${id}" already exists. Replace its image?`)) return;
    void act("Preparing image…", async () => {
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
          const sha = await gh!.createBlob(await blobToBase64(part), (loaded, total) => say((loaded / total) * part.size));
          done += part.size;
          changes.push({ path: parts > 1 ? `${name}.part${String(i + 1).padStart(3, "0")}` : name, content: "", sha });
        }
        if (parts > 1) {
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await img.blob.arrayBuffer()));
          const sha256 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
          changes.push({ path: `${name}.parts.json`, content: JSON.stringify({ parts, bytes: size, sha256 }, null, 2) + "\n" });
        }
        step("Saving the commit…", 1);
        const msg = slot ? `Upload base map "${id}" and show it in slot "${slot}"` : `Upload base map "${id}"`;
        const sha = await gh!.commit(msg, async () => {
          const all = [...changes];
          if (slot)
            all.push(
              await slotsChange((s) => {
                if (s.slots[slot]) s.slots[slot].map = id;
              }),
            );
          return all;
        });
        bar.hidden = true;
        info.textContent = `Uploaded ${img.w}×${img.h} (${mb(size)}). It'll be on the site in a few minutes, once it's processed.${img.note}`;
        form.reset();
        return sha;
      } catch (e) {
        bar.hidden = true;
        info.textContent = "";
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
    if (slots.slots[slug]) return fieldError("#new-slot-error", `Slot "${slug}" already exists.`);
    fieldError("#new-slot-error", null);
    // The strip shows the save; a failure shows in the banner.
    openForms.get("#new-slot")?.();
    void act(`Adding slot ${slug}…`, async () => {
      const sha = await gh!.commit(`Add slot "${slug}" showing base map "${map}"`, async () => [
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

/* ── Tabs: the first part of the address (router.ts), so a reload, a link or Back lands on the same tab ── */

/** In rail order. Maps (`regions`) comes first and is what an address without a tab opens. */
const TABS = ["regions", "maps", "health", "users"] as const;
type Tab = (typeof TABS)[number];
/** The tabs this person may open: Base maps & slots and Users need their own permission. */
const allowedTabs = (): Tab[] => TABS.filter((t) => t === "regions" || t === "health" || (t === "maps" ? can("maps") : can("users")));
/** The tab an address names. #pins is where the Pins tab was: pins are on their maps now, in the Maps tab. */
const tabOf = (r: Route): Tab => (r.tab === "pins" ? "regions" : (TABS.find((t) => t === r.tab) ?? "regions"));
let shown: Tab = "regions";

function showTab(name: Tab): void {
  const allowed = allowedTabs();
  if (!allowed.includes(name)) name = allowed[0];
  shown = name;
  for (const t of TABS) {
    $(`#tab-${t}`).hidden = t !== name;
    const b = $(`#tab-btn-${t}`);
    b.hidden = !allowed.includes(t);
    b.setAttribute("aria-selected", String(t === name));
    b.tabIndex = t === name ? 0 : -1;
  }
  if (name === "regions") renderRegions();
  watchEditing(name === "regions");
  if (name === "health") renderHealth();
  if (name === "users") void loadUsers();
}

function wireTabs(): void {
  // A new history entry per tab, so Back returns to the tab before. The route listener below shows it.
  for (const t of TABS) $(`#tab-btn-${t}`).addEventListener("click", () => navigate(`#${t}`));
  $("#tabs").addEventListener("keydown", (e) => {
    // A rail on wide screens (up / down), a bottom bar on phones (left / right): both pairs work everywhere.
    const fwd = e.key === "ArrowRight" || e.key === "ArrowDown";
    if (!fwd && e.key !== "ArrowLeft" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const allowed = allowedTabs();
    const i = allowed.indexOf(shown);
    const next = allowed[(Math.max(0, i) + (fwd ? 1 : allowed.length - 1)) % allowed.length];
    $(`#tab-btn-${next}`).click();
    $(`#tab-btn-${next}`).focus();
  });
  // Sub-addresses (#regions/<id>, #maps/slot/<slug>) keep their tab; screens that give them meaning listen with onRoute.
  onRoute((r) => {
    if (gh && tabOf(r) !== shown) showTab(tabOf(r));
  });
}

/** The repository / signed-in line, in the account menu. */
let account: ReturnType<typeof initAccountMenu> = { setWho: () => {}, setLogin: () => {}, show: () => {} };
const setWho = (text: string): void => account.setWho(text);

/** The rail's icons (24 x 24, stroked): base maps, maps, health, users. */
const RAIL_ICONS: Record<Tab, string[]> = {
  maps: ["M9 4L3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5z", "M9 4v13.5", "M15 6.5V20"],
  regions: ["M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z"],
  health: ["M3 12h4l2.5-6 5 12 2.5-6H21"],
  users: ["M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7z", "M2.5 20a6.5 6.5 0 0113 0", "M16 4.3a3.5 3.5 0 010 6.4", "M18 14.2a6.5 6.5 0 013.5 5.8"],
};
function railIcons(): void {
  for (const t of TABS) $(`#tab-btn-${t}`).prepend(h("span", { className: "nav-pill" }, svg(RAIL_ICONS[t])));
}

/* ── Sign in ── */

function signInWithGitHub(): void {
  // The admin API sends people back here with #session=… (or #signin-error=…). Only this page's address is accepted.
  const back = location.origin + location.pathname;
  // A random value for this tab: the session is only accepted back with the same value, so a #session= link from elsewhere signs nobody in.
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const nonce = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  try {
    sessionStorage.setItem(NONCE_KEY, nonce);
  } catch {
    /* Without sessionStorage sign-in can't be bound to this tab; takeFragment then refuses it. */
  }
  const remember = $<HTMLInputElement>("#signin-remember").checked;
  location.href = `${ADMIN_API}/auth/login?return=${encodeURIComponent(back)}&nonce=${nonce}${remember ? "&remember=1" : ""}`;
}

const NONCE_KEY = "wge-admin-signin-nonce";

/** What the sign-in left in the address: a session, or why it failed. The fragment is removed right away. */
function takeFragment(): { session?: string; error?: string } {
  const m = /^#(session|signin-error)=([^&]*)(?:&nonce=([A-Za-z0-9_-]*))?$/.exec(location.hash);
  if (!m) return {};
  history.replaceState(null, "", location.pathname + location.search);
  let mine: string | null = null;
  try {
    mine = sessionStorage.getItem(NONCE_KEY);
    sessionStorage.removeItem(NONCE_KEY);
  } catch {
    /* no storage */
  }
  if (m[1] === "signin-error") return { error: decodeURIComponent(m[2]) };
  if (!mine || m[3] !== mine) return { error: "That sign-in didn't start on this page, so it was ignored. Sign in again." };
  return { session: m[2] };
}

function showSignIn(error = ""): void {
  $("#signin").hidden = false;
  $("#main").hidden = true;
  $("#tabs").hidden = true;
  $("#strip-bar").hidden = true;
  $("#signin-error").textContent = error;
  const ready = !!ADMIN_API;
  $<HTMLButtonElement>("#signin-github").disabled = !ready;
  $("#signin-setup").hidden = ready;
}

async function signIn(token: string): Promise<void> {
  const client = new GitHub(token, __REPO__, ADMIN_API);
  try {
    const me = await client.whoAmI();
    setMe(me);
    gh = client;
    keepFresh(client, token);
    // The account's saved theme (null: never chose, so the defaults), and where later changes are saved.
    adopt(parsePrefs(me.prefs));
    connectAccount((p) => client.savePrefs(p), () => setStatus("Couldn't save your colour theme to your account; it only applies in this browser for now.", "error"));
    $("#theme-ctl").hidden = false;
    setWho(`${__REPO__} · signed in as ${me.login}`);
    account.setLogin(me.login);
    setBranch(client.branch, client.defaultBranch);
    $("#strip-bar").hidden = false;
    account.show(true);
    $("#signin").hidden = true;
    $("#waiting").hidden = true;
    $("#main").hidden = false;
    $("#tabs").hidden = false;
    showTab(tabOf(currentRoute()));
    setStatus("Loading…");
    updateStrip();
    await loadAll();
    loaded = true;
    updateStrip();
    setStatus("Ready.");
    void loadUsage();
    void refreshLive();
    void refreshRuns();
  } catch (e) {
    if (e instanceof NotListed) {
      // Signed in, but nobody has added them yet: the owner sees them in the Users tab.
      $("#theme-ctl").hidden = false;
      account.setLogin(e.login);
      account.show(true);
      $("#signin").hidden = true;
      $("#waiting").hidden = false;
      $("#waiting-who").textContent = e.login;
      // Who to ask: the owner of the repository the site is built from.
      const owner = __REPO__.split("/")[0];
      $<HTMLAnchorElement>("#waiting-owner").textContent = owner;
      $<HTMLAnchorElement>("#waiting-owner").href = `https://github.com/${encodeURIComponent(owner)}`;
      return;
    }
    if (e instanceof GitHubError && e.status === 401) store.clear();
    showSignIn((e as Error).message);
  }
}

/** A remembered session is renewed when the page opens and then every few hours while it stays open, so it only ends after 30 days away. */
let renewTimer = 0;
function keepFresh(client: GitHub, token: string): void {
  clearTimeout(renewTimer);
  if (!sessionRemembers(token)) return;
  let current = token;
  const renew = async () => {
    if (needsRenewal(current)) {
      try {
        current = await client.refreshSession();
        store.set(current, true);
      } catch {
        /* Offline or the API is down: try again later; the old token still works until it expires. */
      }
    }
    renewTimer = window.setTimeout(renew, 6 * 3600_000);
  };
  void renew();
}

function signOut(): void {
  clearTimeout(renewTimer);
  store.clear();
  connectAccount(null);
  forgetTheme();
  gh = null;
  setMe(null);
  clearTimeout(pollTimer);
  location.reload();
}

if (framed) {
  $("#app").replaceChildren(
    h("p", { className: "error", textContent: "The admin page can't be used inside a frame. " }, h("a", { href: location.href, target: "_top", rel: "noopener", textContent: "Open it directly" })),
  );
} else {
  initTheme();
  initSnackbar();
  initErrorBanner();
  initBackToTop();
  $("#theme-ctl").append(modeButton(), colourMenu());
  initStrip(__REPO__);
  railIcons();
  account = initAccountMenu(signOut);
  $("#waiting-out").addEventListener("click", signOut);
  $("#signin-github").addEventListener("click", signInWithGitHub);
  wireUpload();
  wireNewSlot();
  initOptimistic({ setCheck: (c) => { saveCheck = c; renderChecks(lastRuns); updateStrip(); }, setStatus, committed: afterCommit, reload: loadAll });
  initActivity({ gh: () => gh!, openRegion: openRegionById, regionName: regionDisplayName });
  initRegions({ gh: () => gh!, maps: () => maps, slots: () => slots, act, afterCommit });
  initPins({ gh: () => gh!, regions: regionFeatures });
  initRoutes({ gh: () => gh! });
  initHealth({ slots: () => slots, loaded: () => loaded, openRegion: openRegionById });
  // Embed usage (usage.json) and "Not live yet" both add to the cards; when either learns something the open tab redraws.
  const redraw = () => {
    if (!loaded) return;
    renderSlots();
    if (shown === "regions") renderRegions();
    else if (shown === "health") renderHealth();
    updateStrip();
  };
  initUsage(redraw);
  initLive({ gh: () => gh!, slots: () => slots, runs: () => gh!.recentRuns, changed: redraw });
  initUsers({ gh: () => gh!, act });
  wireTabs();
  setWho(__REPO__);

  const back = takeFragment();
  if (back.session) store.set(back.session, sessionRemembers(back.session));
  const saved = store.get();
  if (back.error) showSignIn(back.error);
  else if (saved) void signIn(saved);
  else showSignIn();
}
