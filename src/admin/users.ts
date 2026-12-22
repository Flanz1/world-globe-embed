/**
 * The Users tab: who may use the admin page and what they may do (content/access.json), plus the people
 * who signed in but aren't on the list yet (Asked for access, above People while someone is waiting, one button each).
 * Editing happens in the table; "Save changes" is one commit. "+ Add person…" opens a dialog.
 * The admin API checks the same rules on save (src/shared/access.ts): someone who isn't the owner can't
 * change their own entry or the owner's, and can only give or take away permissions they hold themselves.
 */
import { ACCESS_PATH, LOGIN, PERMISSIONS, PERMISSION_LABELS, PRESETS, presetOf, summaryOf, type AccessFile, type AccessUser, type Permission } from "../shared/access.ts";
import { $, h, switchPopup, switchRow } from "./dom.ts";
import { GitHubError, type GitHub } from "./github.ts";
import { stamp } from "./helpers.ts";
import { moreMenu } from "./more-menu.ts";
import { modal } from "./region-dialogs.ts";
import { OWNER_ID, can, currentUser } from "./session.ts";

export interface UsersDeps {
  gh: () => GitHub;
  act: (label: string, fn: () => Promise<string>) => Promise<void>;
}

let deps: UsersDeps;
/** As loaded (to undo), the blob SHA (to notice someone else saving meanwhile), and the table being edited. */
let loaded: AccessFile = { users: [] };
let loadedSha: string | null = null;
/** The text this page last committed, so the reload after it isn't taken for someone else's change. */
let lastSaved: string | null = null;
let saving = false;
let draft: AccessUser[] = [];

const clone = (u: AccessUser[]) => u.map((x) => ({ ...x, permissions: [...x.permissions] }));
const sortPerms = (p: Permission[]) => PERMISSIONS.filter((x) => p.includes(x));
const dirty = () => JSON.stringify(draft) !== JSON.stringify(loaded.users);
/** Whether the table holds changes that aren't saved: leaving the page asks first. */
export const usersUnsaved = dirty;

/** The open permissions popup; a change redraws the table, so the popup is reopened on the new row (and the focused switch kept). */
let permPopup: { login: string; close(): void } | null = null;
let reopen: string | null = null;
let reopenPerm: string | undefined;

function openPermissions(u: AccessUser, btn: HTMLElement, focusPerm?: string): void {
  permPopup?.close();
  const isOwner = u.id === OWNER_ID;
  const build = () =>
    PERMISSIONS.map((p) => {
      const box = h("input", {
        type: "checkbox",
        checked: isOwner || u.permissions.includes(p),
        disabled: isOwner || !editable(u, p),
        dataset: { perm: p },
        onchange: () => {
          u.permissions = sortPerms(box.checked ? [...u.permissions, p] : u.permissions.filter((x) => x !== p));
          reopen = u.login;
          reopenPerm = p;
          render();
        },
      });
      return switchRow(PERMISSION_LABELS[p].label, box, { help: PERMISSION_LABELS[p].help });
    });
  const handle = switchPopup(btn, build, { title: "What they can do", sheetTitle: `${u.login} · Permissions ${isOwner ? PERMISSIONS.length : u.permissions.length}/${PERMISSIONS.length}`, label: `Permissions for ${u.login}`, onClose: () => { if (permPopup === handle2) permPopup = null; } });
  const handle2 = { login: u.login, close: handle.close };
  permPopup = handle2;
  reopen = null;
  if (focusPerm) document.querySelector<HTMLElement>(`.sw-menu [data-perm="${focusPerm}"]`)?.focus();
}

const note = (text: string, cls = "muted small") => {
  const el = $("#users-note");
  el.textContent = text;
  el.className = cls;
};

/** Whether the signed-in person may change this row (and this permission in it). */
function editable(u: AccessUser, p?: Permission): boolean {
  const me = currentUser();
  if (!me) return false;
  if (me.owner) return u.id !== OWNER_ID;
  if (u.id === me.id || u.id === OWNER_ID) return false;
  return p ? can(p) : true;
}

function row(u: AccessUser): HTMLElement {
  const isOwner = u.id === OWNER_ID;
  const me = currentUser();
  const preset = h("select", { ariaLabel: `Access for ${u.login}`, disabled: !editable(u) });
  const current = presetOf(u.permissions);
  preset.append(
    ...PRESETS.map((p) => h("option", { value: p.name, textContent: p.name, selected: p.name === current, disabled: !p.permissions.every((x) => editable(u, x) || u.permissions.includes(x)) })),
    h("option", { value: "", textContent: "Custom", selected: !current }),
  );
  preset.addEventListener("change", () => {
    const p = PRESETS.find((x) => x.name === preset.value);
    if (!p) return;
    // Keep permissions the editor can't touch exactly as they are.
    const keep = u.permissions.filter((x) => !editable(u, x));
    const set = p.permissions.filter((x) => editable(u, x));
    u.permissions = sortPerms([...new Set([...keep, ...set])]);
    render();
  });
  const isNew = !loaded.users.some((x) => x.id === u.id);
  // The individual permissions sit behind "Permissions n/6": a popup of switches over the page (a bottom sheet on phones),
  // so the card never grows. Flipping one switch makes the role Custom.
  const permBtn = h("button", { type: "button", className: "ghost sw-dd", ariaHasPopup: "dialog", ariaExpanded: "false", dataset: { perms: u.login } }, h("span", { textContent: "Permissions" }), h("span", { className: "sw-count", textContent: `${isOwner ? PERMISSIONS.length : u.permissions.length}/${PERMISSIONS.length}`, title: "Permissions on" }), h("span", { className: "sw-chev", ariaHidden: "true" }));
  // Under 600 px Permissions is hidden and opens from More…: the popup anchors to (and returns focus to) whichever one is showing.
  let moreBtn: HTMLElement | null = null;
  const opener = () => (moreBtn && getComputedStyle(permBtn).display === "none" ? moreBtn : permBtn);
  permBtn.addEventListener("click", () => {
    if (permPopup?.login === u.login) permPopup.close();
    else openPermissions(u, permBtn);
  });
  if (reopen === u.login) queueMicrotask(() => openPermissions(u, opener(), reopenPerm));
  const removable = editable(u) && !u.permissions.some((p) => !editable(u, p));
  const remove = () => {
    draft = draft.filter((x) => x !== u);
    render();
  };
  const removeWhy = editable(u) ? "" : "You can't change this person.";
  const more = moreMenu(
    `More actions for ${u.login}`,
    [
      { text: "Permissions…", action: "permissions", onclick: () => openPermissions(u, opener()) },
      { text: "Remove", action: "remove", danger: true, onclick: remove, why: removable ? "" : removeWhy || "You can't take away permissions you don't hold yourself." },
    ],
    { data: { userMenu: u.login }, wrap: "rmore umore" },
  );
  moreBtn = more.querySelector<HTMLElement>('[data-action="more"]');
  return h(
    "div",
    { className: `urow${isNew ? " new" : ""}`, dataset: { user: u.login } },
    h(
      "div",
      { className: "uname" },
      h("span", { className: "uavatar", ariaHidden: "true", textContent: u.login.slice(0, 1).toUpperCase() }),
      h("a", { href: `https://github.com/${encodeURIComponent(u.login)}`, target: "_blank", rel: "noopener noreferrer", textContent: u.login }),
      isOwner ? h("span", { className: "badge", textContent: "owner" }) : null,
      me && u.id === me.id ? h("span", { className: "badge", textContent: "you" }) : null,
      isNew ? h("span", { className: "badge warn", textContent: "not saved" }) : null,
    ),
    isOwner ? h("span", { className: "muted small uowner", textContent: "Can always do everything." }) : preset,
    isOwner
      ? null
      : h(
          "div",
          { className: "uaccess" },
          h("p", { className: "usummary small", textContent: summaryOf(u.permissions), dataset: { summary: "1" } }),
          permBtn,
        ),
    isOwner
      ? null
      : h("button", {
          type: "button",
          className: "ghost danger uremove",
          textContent: "Remove",
          disabled: !removable,
          // The same reason the More… menu gives (removeWhy is empty when only some permissions are out of reach).
          title: removable ? "" : removeWhy || "You can't take away permissions you don't hold yourself.",
          dataset: { action: "remove-user" },
          onclick: remove,
        }),
    // Under 600 px Permissions and Remove sit in the shared More… menu instead of in the row.
    isOwner ? null : more,
  );
}

function render(): void {
  permPopup?.close();
  const owner = draft.find((u) => u.id === OWNER_ID);
  const rest = draft.filter((u) => u !== owner);
  // A header over the columns (name, role, what they may do); under 600 px the rows stack and it is hidden.
  const head = h("div", { className: "urow uhead", ariaHidden: "true" }, h("span", { textContent: "Name" }), h("span", { textContent: "Role" }), h("span", { textContent: "What they may do" }), h("span"));
  const rows = [...(owner ? [owner] : []), ...rest].map(row);
  $("#users").replaceChildren(...(rows.length ? [head] : []), ...rows);
  $("#users-count").textContent = String(draft.length);
  if (!owner) $("#users").prepend(h("p", { className: "muted small", textContent: "The repository owner isn't listed, but can always do everything." }));
  const d = dirty();
  $<HTMLButtonElement>("#users-save").disabled = !d;
  $<HTMLButtonElement>("#users-reset").disabled = !d;
  // The Save / Undo bar only shows while something is unsaved.
  $("#users-bar").hidden = !d;
}

export async function loadUsers(): Promise<void> {
  if (!can("users")) return;
  const gh = deps.gh();
  try {
    const f = await gh.readFile(ACCESS_PATH).catch((e) => {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    });
    // Unsaved edits survive a reload (after any commit, or on coming back to the tab). If someone else saved the list
    // underneath them, keep the old version too, so Save still reports the conflict instead of overwriting theirs.
    const keep = dirty();
    if (!keep || (f?.sha ?? null) === loadedSha || f?.text === lastSaved) {
      loaded = f ? (JSON.parse(f.text) as AccessFile) : { users: [] };
      loadedSha = f?.sha ?? null;
      if (!keep) draft = clone(loaded.users);
    }
    note("");
    render();
  } catch (e) {
    note(`Couldn't load the user list: ${(e as Error).message}`, "error small");
  }
  void renderWaiting();
}

/** Errors from the Asked for access card show in that card, not in People's note. */
const waitNote = (text: string) => {
  let el = document.querySelector<HTMLElement>("#waiting-note");
  if (!el) {
    el = h("p", { id: "waiting-note", className: "error small", role: "alert" });
    $("#waiting-list").before(el);
  }
  el.textContent = text;
  el.hidden = !text;
};

async function renderWaiting(): Promise<void> {
  const box = $("#waiting-list");
  let list: Awaited<ReturnType<GitHub["waiting"]>>;
  try {
    list = (await deps.gh().waiting()).filter((w) => !draft.some((u) => u.id === w.id)).sort((a, b) => b.at.localeCompare(a.at));
  } catch (e) {
    box.replaceChildren(h("p", { className: "error small", textContent: (e as Error).message }));
    return;
  }
  waitNote("");
  // Someone is waiting: that card goes above People (users.css).
  $("#tab-users").dataset.waiting = list.length ? "some" : "none";
  // One button per person: they join as Contributor (the first preset); the role can be changed in People afterwards.
  const preset = PRESETS[0];
  const may = preset.permissions.every(can);
  $("#waiting-count").textContent = String(list.length);
  box.replaceChildren(
    ...(list.length
      ? list.map((w) => {
          const dismiss = () => void deps.gh().dismissWaiting(w.id).then(renderWaiting, (e) => waitNote((e as Error).message));
          return h(
            "div",
            { className: "urow", dataset: { waiting: w.login } },
            h(
              "div",
              { className: "uname" },
              h("span", { className: "uavatar", ariaHidden: "true", textContent: w.login.slice(0, 1).toUpperCase() }),
              h("a", { href: `https://github.com/${encodeURIComponent(w.login)}`, target: "_blank", rel: "noopener noreferrer", textContent: w.login }),
              h("span", { className: "muted small", textContent: `asked ${new Date(w.at).toLocaleString()}` }),
            ),
            h("button", {
              type: "button",
              className: "tonal",
              textContent: `Add as ${preset.name}`,
              disabled: !may,
              title: may ? "" : `You can't give ${preset.name} access.`,
              dataset: { action: "approve" },
              onclick: () => {
                if (dirty()) return waitNote("Save or undo your other changes first.");
                const before = clone(draft);
                draft.push(newUser(w, preset.permissions));
                void save(`Give ${w.login} ${preset.name} access to the admin page`, () => deps.gh().dismissWaiting(w.id).catch(() => {})).then((ok) => {
                  if (!ok) {
                    draft = before;
                    render();
                  }
                });
              },
            }),
            // Not letting someone in is the less common answer, so it sits in the row's More… menu.
            moreMenu(`More actions for ${w.login}`, [{ text: "Dismiss", action: "dismiss", onclick: dismiss }], { data: { waitingMenu: w.login } }),
          );
        })
      : [h("p", { className: "muted small", textContent: "Nobody is waiting." })]),
  );
}

function newUser(a: { id: number; login: string }, permissions: Permission[]): AccessUser {
  return { id: a.id, login: a.login, permissions: sortPerms(permissions), added: stamp(), addedBy: currentUser()?.login ?? "" };
}

function summary(): string {
  const before = new Map(loaded.users.map((u) => [u.id, u]));
  const after = new Map(draft.map((u) => [u.id, u]));
  const parts: string[] = [];
  for (const u of draft) if (!before.has(u.id)) parts.push(`add ${u.login}`);
  for (const u of loaded.users) if (!after.has(u.id)) parts.push(`remove ${u.login}`);
  for (const u of draft) if (before.has(u.id) && JSON.stringify(before.get(u.id)!.permissions) !== JSON.stringify(u.permissions)) parts.push(`change ${u.login}`);
  return `Admin users: ${parts.join(", ") || "update"}`;
}

async function save(message = summary(), then?: () => Promise<unknown>): Promise<boolean> {
  // A second Save while the first is still committing would see the first one's change as someone else's.
  if (saving) return false;
  saving = true;
  const file: AccessFile = { $schema: "../schema/access.schema.json", users: draft.map((u) => ({ ...u, permissions: sortPerms(u.permissions) })) };
  const content = JSON.stringify(file, null, 2) + "\n";
  let ok = false;
  try {
    await deps.act("Saving users…", async () => {
      const sha = await deps.gh().commit(message, async () => {
        const cur = await deps.gh().fileSha(ACCESS_PATH);
        if (cur !== loadedSha) throw new Error("Someone else changed the user list since you opened it. Undo your changes (or reload the page) and try again.");
        return [{ path: ACCESS_PATH, content }];
      });
      ok = true;
      lastSaved = content;
      await then?.();
      return sha;
    });
  } finally {
    saving = false;
  }
  return ok;
}

export function initUsers(d: UsersDeps): void {
  deps = d;
  $("#users-save").addEventListener("click", () => void save());
  $("#users-reset").addEventListener("click", () => {
    draft = clone(loaded.users);
    note("");
    render();
    // The list may have changed underneath the edits just dropped (see loadUsers).
    void loadUsers();
  });
  const addBtn = $<HTMLButtonElement>("#user-add-btn");
  addBtn.addEventListener("click", () => openAddDialog(addBtn));
}

/** + Add person…: a dialog (title and Close, the main action in the footer); focus goes to the username and back to the button. */
function openAddDialog(opener: HTMLElement): void {
  const m = modal("Add person", "user-dlg");
  const login = h("input", { id: "user-login", name: "login", required: true, autocomplete: "off", spellcheck: false, maxLength: 39, placeholder: "e.g. octocat" });
  const sel = h("select", { id: "user-preset", name: "access" }, ...PRESETS.filter((p) => p.permissions.every(can)).map((p) => h("option", { value: p.name, textContent: p.name })));
  const err = h("p", { id: "user-add-error", className: "error small", role: "alert", hidden: true });
  const say = (text: string, cls = "error small") => {
    err.textContent = text;
    err.className = cls;
    err.hidden = !text;
  };
  const fail = (text: string) => say(text);
  const form = h(
    "form",
    { id: "user-add", className: "dlg-form dlg-body", noValidate: true },
    h("p", { className: "muted small", textContent: "They can sign in with that GitHub account. What they may do is set by the access level; you can change it in the list afterwards." }),
    h("label", {}, "GitHub username", login),
    h("label", {}, "Access", sel),
    err,
  );
  const go = h("button", { type: "submit", textContent: "Add person", dataset: { action: "user-add-go" } });
  go.setAttribute("form", "user-add");
  m.body.replaceWith(form);
  m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
  // A lookup still running when the dialog goes away is dropped; Enter while one runs does nothing.
  let closed = false;
  let busy = false;
  m.dlg.addEventListener("close", () => {
    closed = true;
    opener.focus();
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy || closed) return;
    const name = login.value.trim().replace(/^@/, "");
    if (!LOGIN.test(name)) return fail("That isn't a GitHub username.");
    if (draft.some((u) => u.login.toLowerCase() === name.toLowerCase())) return fail(`${name} is already on the list.`);
    const preset = PRESETS.find((p) => p.name === sel.value) ?? PRESETS[0];
    busy = true;
    go.disabled = true;
    say(`Looking up ${name}…`, "muted small");
    void deps
      .gh()
      .lookupUser(name)
      .then(
        (a) => {
          if (closed) return;
          if (draft.some((u) => u.id === a.id)) return fail(`${a.login} is already on the list.`);
          draft.push(newUser(a, preset.permissions.filter(can)));
          render();
          m.close();
          note(`${a.login} added as ${preset.name}. Press Save changes to give them access.`, "warn small");
        },
        (e) => {
          if (!closed) fail((e as Error).message);
        },
      )
      .finally(() => {
        busy = false;
        go.disabled = false;
      });
  });
  login.focus();
}
