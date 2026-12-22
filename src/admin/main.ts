/**
 * Admin page: list maps and slots, upload a map, switch a slot's map, draw regions, manage users.
 * People sign in with GitHub through the admin API (worker/), which checks what they may do and makes
 * every change as one commit with the site's GitHub App. The page keeps only the API's signed session
 * token, in sessionStorage (this tab only) or, when "Keep me signed in" is checked, in localStorage as
 * a rolling 30-day session. It is never logged.
 */
import type { MapMeta, SlotsFile } from "../shared/types.ts";
import { GitHub, isSignedOut, NotListed, SIGNED_OUT_MESSAGE, type Me, type WorkflowRun } from "./github.ts";
import { hasPendingSaves, initOptimistic } from "./optimistic.ts";
import { initBaseMaps, renderMaps, renderSlots } from "./base-maps.ts";
import { $, h, svg } from "./dom.ts";
import { dropSelection, editorOpening, initRegions, loadRegions, openRegionById, regionDisplayName, regionFeatures, renderRegions, watchEditing } from "./regions.ts";
import { initPins, loadPins } from "./pins.ts";
import { initRoutes, loadRoutes } from "./routes.ts";
import { initHealth, renderHealth } from "./health.ts";
import { initActivity, loadActivity } from "./activity.ts";
import { can, setMe } from "./session.ts";
import { adopt, colourMenu, connectAccount, forgetTheme, initTheme, modeButton, parsePrefs } from "./theme.ts";
import { sessionRemembers } from "./session-token.ts";
import { Renewer } from "./renew.ts";
import { forgetKept } from "./blob-store.ts";
import { initUsers, loadUsers, usersUnsaved } from "./users.ts";
import { initAccountMenu } from "./account-menu.ts";
import { initBackToTop } from "./back-to-top.ts";
import { initLive, liveWaiting, refreshLive } from "./live.ts";
import { initUsage, loadUsage } from "./usage.ts";
import { initStrip, setBranch, setChecks, setDeploysBadge, setStrip, type Check } from "./status.ts";
import { ago } from "../shared/activity.ts";
import { tryStorage } from "../shared/storage.ts";
import { initErrorBanner, initSnackbar, showError, showSnackbar } from "./snackbar.ts";
import { confirmBox } from "./region-dialogs.ts";
import { unreadText } from "./unread.ts";
import { currentRoute, navigate, onRoute, type Route } from "./router.ts";
import { initEditorRoute } from "./editor-route.ts";
import { warmEditor } from "./regions-open.ts";

declare const __REPO__: string;
/** The admin API (worker/). Set with VITE_ADMIN_API at build time; empty means it isn't set up yet. */
const ADMIN_API: string = (import.meta.env.VITE_ADMIN_API ?? "").trim().replace(/\/+$/, "");

const SESSION_KEY = "wge-admin-session";

/*
 * The session is a signed token. Without "Keep me signed in" it lives in sessionStorage (this tab only, 12 hours).
 * With it, it lives in localStorage for 30 days. Both are renewed while the page is open (see keepFresh), so an open
 * tab stays signed in and people who keep coming back are never signed out. The site has its own origin
 * (editor.garmeley.com) and a content security policy, so nothing else reads that storage.
 */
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

/**
 * The popup's Checks pane keeps the latest line (saving…, results, errors). Successes also pop up as a snackbar so they are seen
 * wherever you are on the page; errors also show in the banner at the top, with "Try again" when there is a `retry`.
 * A new action clears the old error.
 */
function setStatus(text: string, kind: "muted" | "error" | "ok" = "muted", retry?: () => void): void {
  const el = $("#status");
  el.textContent = text;
  el.className = kind;
  if (kind === "error") showError(text, retry && { label: "Try again", run: retry });
  else if (kind === "ok") {
    showError(null);
    showSnackbar(text);
  }
}

/** Will a commit from here deploy? Derived from the target branch and the latest workflow runs. */
let saveCheck: Check | null = null;
let lastRuns: WorkflowRun[] = [];
function renderChecks(runs: WorkflowRun[]): void {
  lastRuns = runs;
  const deploys = !gh || gh.branch === gh.defaultBranch;
  const busy = runs.some((r) => r.status !== "completed");
  // Only each workflow's latest run counts: a failure that a later run of the same workflow fixed is over.
  const failed = latestPerWorkflow(runs).find((r) => r.conclusion === "failure");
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
/** Why the first load failed (until one works), or null. */
let loadProblem: string | null = null;
/** Whether the latest load read the maps, pins and routes without an error (a slot's Delete depends on all three). */
let contentRead = false;
function updateStrip(): void {
  if (!gh) return;
  const test = gh.branch !== gh.defaultBranch;
  const runs = latestPerWorkflow(lastRuns);
  if (!loaded && loadProblem) return setStrip({ state: "failed", long: `The maps couldn't be loaded · ${loadProblem}`, short: "Not loaded · Details", pane: "checks" });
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
  // A failed read leaves that list empty: what a slot holds can't be judged then (contentRead).
  let allRead = true;
  const pinsDone = loadPins().catch((e) => ((allRead = false), setStatus(`Couldn't read the pins: ${(e as Error).message}`, "error", load)));
  const routesDone = loadRoutes().catch((e) => ((allRead = false), setStatus(`Couldn't read the routes: ${(e as Error).message}`, "error", load)));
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
  const unread = unreadText();
  contentRead = allRead && !unread;
  // The slot cards were drawn before the content they depend on (Delete) was read; the base map cards' flagged items link into it.
  renderSlots();
  renderMaps();
  renderHealth();
  if (unread) setStatus(`${unread} couldn't be downloaded. Everything else is here.`, "error", load);
}

/**
 * Loads everything: after sign-in, and again when someone presses Try again. A load that fails leaves the person signed
 * in, with the page as it is (or none yet, before the first one that works: maps without their slots all look broken).
 * Only the admin API saying that the session is over (signedOut) or that they aren't on the list any more leads away.
 */
async function load(): Promise<void> {
  loadProblem = null;
  $("#main").hidden = $("#tabs").hidden = false;
  showError(null);
  setStatus("Loading…");
  updateStrip();
  try {
    await loadAll();
  } catch (e) {
    if (e instanceof NotListed) return showWaiting(e.login);
    loadProblem = (e as Error).message;
    $("#main").hidden = $("#tabs").hidden = !loaded;
    setStatus(`Couldn't load the maps: ${loadProblem}`, "error", isSignedOut(e) ? undefined : load);
    return updateStrip();
  }
  loaded = true;
  updateStrip();
  // (Unless part of it couldn't be read, or a save failed meanwhile: that message stays.)
  if ($("#status").className !== "error") setStatus("Ready.");
  void loadUsage();
  void refreshLive();
  void refreshRuns();
  warmEditor();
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
      const failed = latestPerWorkflow(runs).find((r) => r.conclusion === "failure");
      if (failed) setStatus(`A workflow failed: open "${failed.name}" below to see why.`, "error");
      else setStatus("Live. Embeds update within about 10 minutes (GitHub Pages caching).", "ok");
      await loadAll().catch(() => {});
      return;
    }
    // Not after the session ended (signedOut): someone who stayed on the page has nothing left to poll with.
    if (!sessionEnded && Date.now() < until) pollTimer = window.setTimeout(tick, 10_000);
  };
  pollTimer = window.setTimeout(tick, 5_000);
}

/** After a commit: tell the user, watch the workflows, reload everything. */
async function afterCommit(sha: string, reload = true): Promise<void> {
  if (gh!.branch !== gh!.defaultBranch) setStatus(`Saved ${sha.slice(0, 7)} to the test branch ${gh!.branch}. It won't go live from here.`, "ok");
  else setStatus(`Saved ${sha.slice(0, 7)} to ${gh!.branch}. Publishing…`, "ok");
  pollRuns();
  if (can("users")) void loadUsers();
  if (reload) await loadAll().catch((e) => setStatus((e as Error).message, "error", load));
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
  else dropSelection();
  watchEditing(name === "regions");
  if (name === "health") renderHealth();
  if (name === "users") void loadUsers();
}

function wireTabs(): void {
  // A new history entry per tab, so Back returns to the tab before. The route listener below shows it.
  for (const t of TABS) $(`#tab-btn-${t}`).addEventListener("click", () => {
    // Already at this tab's own address (or on it by default, with no address yet): no second history entry for the
    // same place. From a sub-address (a picked map, a slot's settings) the click still goes back to the tab itself.
    const r = currentRoute();
    if (shown === t && r.parts.length === 0 && (r.tab === t || r.tab === "")) return;
    navigate(`#${t}`);
  });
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
  // Without sessionStorage sign-in can't be bound to this tab; takeFragment then refuses it.
  tryStorage(() => sessionStorage.setItem(NONCE_KEY, nonce), undefined);
  const remember = $<HTMLInputElement>("#signin-remember").checked;
  location.href = `${ADMIN_API}/auth/login?return=${encodeURIComponent(back)}&nonce=${nonce}${remember ? "&remember=1" : ""}`;
}

const NONCE_KEY = "wge-admin-signin-nonce";

/** What the sign-in left in the address: a session, or why it failed. The fragment is removed right away. */
function takeFragment(): { session?: string; error?: string } {
  const m = /^#(session|signin-error)=([^&]*)(?:&nonce=([A-Za-z0-9_-]*))?$/.exec(location.hash);
  if (!m) return {};
  history.replaceState(null, "", location.pathname + location.search);
  const mine = tryStorage(() => sessionStorage.getItem(NONCE_KEY), null);
  tryStorage(() => sessionStorage.removeItem(NONCE_KEY), undefined);
  const ours = !!mine && m[3] === mine;
  if (m[1] === "signin-error") {
    // The admin API always sends the tab's value back with the error too. Without it the link came from elsewhere:
    // ignore it, so it can't sign anyone out or put its own words on the sign-in screen.
    if (!ours) return {};
    try {
      return { error: decodeURIComponent(m[2]) };
    } catch {
      return { error: "Sign-in didn't work. Try again." };
    }
  }
  if (!ours) return { error: "That sign-in didn't start on this page, so it was ignored. Sign in again." };
  return { session: m[2] };
}

function showSignIn(error = ""): void {
  // Nobody is signed in here (a tab-only session ends with its tab, without a sign-out): the files it kept go too.
  void forgetKept(__REPO__);
  $("#signin").hidden = false;
  $("#main").hidden = true;
  $("#tabs").hidden = true;
  $("#strip-bar").hidden = true;
  $("#signin-error").textContent = error;
  const ready = !!ADMIN_API;
  $<HTMLButtonElement>("#signin-github").disabled = !ready;
  $("#signin-setup").hidden = ready;
}

/** Signed in, but nobody has added them yet (or they were taken off the list): the owner sees them in the Users tab. */
function showWaiting(login: string): void {
  renewer.stop();
  clearTimeout(pollTimer);
  watchEditing(false);
  void forgetKept(__REPO__);
  $("#theme-ctl").hidden = false;
  account.setLogin(login);
  account.show(true);
  $("#signin").hidden = true;
  $("#main").hidden = true;
  $("#tabs").hidden = true;
  $("#strip-bar").hidden = true;
  $("#waiting").hidden = false;
  $("#waiting-who").textContent = login;
  // Who to ask: the owner of the repository the site is built from.
  const owner = __REPO__.split("/")[0];
  $<HTMLAnchorElement>("#waiting-owner").textContent = owner;
  $<HTMLAnchorElement>("#waiting-owner").href = `https://github.com/${encodeURIComponent(owner)}`;
}

async function signIn(token: string): Promise<void> {
  const client = new GitHub(token, __REPO__, ADMIN_API);
  let me: Me;
  try {
    me = await client.whoAmI();
  } catch (e) {
    if (e instanceof NotListed) return showWaiting(e.login);
    if (isSignedOut(e)) {
      store.clear();
      return showSignIn((e as Error).message);
    }
    // The network or the admin API failed, not the sign-in: the session is kept, and signing in again wouldn't help.
    account.show(true);
    return setStatus(`Couldn't open the admin page: ${(e as Error).message}. You're still signed in.`, "error", () => void signIn(store.get() ?? token));
  }
  setMe(me);
  gh = client;
  client.onSignedOut = signedOut;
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
  await load();
}

/** Set when the session ended under the page: the reload that follows says so on the sign-in screen (once). */
const SIGNED_OUT_KEY = "wge-admin-signed-out";
let sessionEnded = false;
/**
 * A 401 from any request after sign-in (a load, a save, an upload, a renewal): the session ended under the page.
 * Forget it everywhere and start again from the sign-in screen, as signing out does: a reload, so nothing keeps
 * working on with the old session. Unsaved work asks first (the editor's and the settings' own leave prompts; who
 * stays sees the same message on each failed request) and the map editor keeps its draft.
 */
function signedOut(): void {
  if (sessionEnded) return;
  sessionEnded = true;
  renewer.stop();
  clearTimeout(pollTimer);
  store.clear();
  tryStorage(() => sessionStorage.setItem(SIGNED_OUT_KEY, "1"), undefined);
  void forgetKept(__REPO__).then(() => location.reload());
}

/**
 * The session is renewed when the page opens and then on a timer while it stays open: a remembered one only ends after
 * 30 days away, a tab-only one stays signed in while the tab is open.
 */
const renewer = new Renewer();
function keepFresh(client: GitHub, token: string): void {
  void renewer.start(client, token, (t) => store.set(t, sessionRemembers(t)));
}

/** Set once someone chose to sign out: they have been asked. */
let leaving = false;
/** What would be lost by leaving now and has no leave prompt of its own: a save the page waits for, and the Users table's changes. */
const unsavedHere = (): boolean => !leaving && ((!!acting && !sessionEnded) || usersUnsaved());
window.addEventListener("beforeunload", (e) => {
  if (unsavedHere()) e.preventDefault();
});

async function signOut(): Promise<void> {
  // Asked before anything is forgotten, so staying leaves the page working.
  if (unsavedHere() && !(await confirmBox("Sign out?", acting ? "A save is still under way and may be lost." : "The changes on the Users tab aren't saved yet and would be lost.", "Sign out", "Stay", true))) return;
  leaving = true;
  renewer.stop();
  store.clear();
  // Signing out on purpose: the sign-in screen needn't say the session expired.
  tryStorage(() => sessionStorage.removeItem(SIGNED_OUT_KEY), undefined);
  connectAccount(null);
  forgetTheme();
  clearTimeout(pollTimer);
  await forgetKept(__REPO__);
  gh = null;
  setMe(null);
  location.reload();
}

if (framed) {
  $("#app").replaceChildren(
    h("p", { className: "error", textContent: "The admin page can't be used inside a frame. " }, h("a", { href: location.href, target: "_top", rel: "noopener", textContent: "Open it directly" })),
  );
} else {
  // First, before anything starts following the address (router.ts remembers the hash it first sees): the session
  // token in #session=… is read and removed here, so no router state or route listener ever sees it.
  const back = takeFragment();
  initTheme();
  initSnackbar();
  initErrorBanner();
  initBackToTop();
  $("#theme-ctl").append(modeButton(), colourMenu());
  initStrip(__REPO__);
  railIcons();
  account = initAccountMenu(() => void signOut());
  $("#waiting-out").addEventListener("click", () => void signOut());
  $("#signin-github").addEventListener("click", signInWithGitHub);
  initOptimistic({ setCheck: (c) => { saveCheck = c; renderChecks(lastRuns); updateStrip(); }, setStatus, committed: afterCommit, reload: loadAll });
  initActivity({ gh: () => gh!, openRegion: openRegionById, regionName: regionDisplayName });
  initBaseMaps({ gh: () => gh!, maps: () => maps, slots: () => slots, loaded: () => loaded && contentRead, act, setStatus, afterCommit });
  initRegions({ gh: () => gh!, maps: () => maps, slots: () => slots, act, afterCommit, reload: () => void load() });
  initPins({ gh: () => gh!, regions: regionFeatures });
  initRoutes({ gh: () => gh! });
  initHealth({ slots: () => slots, loaded: () => loaded, openRegion: openRegionById, reload: () => void load() });
  initEditorRoute(openRegionById, () => loaded, editorOpening);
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

  if (back.session) store.set(back.session, sessionRemembers(back.session));
  const saved = store.get();
  // The session ended under the page before this reload (signedOut): say so once.
  const ended = tryStorage(() => sessionStorage.getItem(SIGNED_OUT_KEY), null) !== null;
  tryStorage(() => sessionStorage.removeItem(SIGNED_OUT_KEY), undefined);
  if (back.error) showSignIn(back.error);
  else if (saved && ADMIN_API) void signIn(saved);
  else showSignIn(ended ? SIGNED_OUT_MESSAGE : "");
}
