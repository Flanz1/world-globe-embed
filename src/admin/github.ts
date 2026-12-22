/**
 * Minimal GitHub REST client for the admin page. It talks to the admin API (worker/), which signs people
 * in with GitHub, checks their permissions and makes the commits as the site's GitHub App: /gh/... there
 * is an allow-listed copy of the GitHub REST endpoints this file uses. The session token is only ever
 * placed in the Authorization header of requests to the admin API.
 */
import type { Permission } from "../shared/access.ts";
import { pageRuns, type HistoryPage } from "../shared/history.ts";

/** `fn` over `items`, at most `limit` at a time; results in order, the first failure rejects. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/** How many files are read at the same time (as on load): before a save that re-reads each file it changes, for one. */
export const READS_AT_ONCE = 8;

/** Whether a failed request is worth sending again: the network dropped it, GitHub is busy, or a rate limit. */
const transient = (e: unknown): boolean => e instanceof GitHubError ? [0, 429, 500, 502, 503, 504].includes(e.status) || (e.status === 403 && /rate limit|abuse/i.test(e.message)) : e instanceof TypeError;

/** A read also goes again when it failed for a passing reason, except when told to slow down: more requests would only make that last. */
const passing = (e: unknown): boolean => transient(e) && !(e instanceof GitHubError && [403, 429].includes(e.status));

/** Runs `fn`, again up to `tries` times (with a growing pause) when it fails for a passing reason. */
export async function retrying<T>(fn: () => Promise<T>, tries = 3, pause = 1000, again = transient): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= tries || !again(e)) throw e;
      await new Promise((r) => setTimeout(r, pause * attempt));
    }
  }
}

/** What every 401 from the admin API means: the session ended. One wording, shown once (see GitHub.onSignedOut). */
export const SIGNED_OUT_MESSAGE = "You're signed out (the session expired). Sign in again; the editor's unsaved work is kept in this browser.";

export const isSignedOut = (e: unknown): boolean => e instanceof GitHubError && e.status === 401;

export class GitHubError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface FileChange {
  path: string;
  /** UTF-8 text, or base64 when `base64` is true. Ignored when `delete` is set. */
  content: string;
  base64?: boolean;
  /** Remove the file in this commit instead of writing it. */
  delete?: boolean;
  /** A blob already uploaded with createBlob (then `content` is ignored). */
  sha?: string;
}

/** The last commit that touched a file. */
export interface FileCommit {
  author: string;
  date: string;
}

/** A branch name that is safe to put in an API path (no "..", no spaces or odd characters). */
export const BRANCH = /^(?!.*\.\.)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;

export interface WorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  event?: string;
  html_url: string;
  created_at: string;
  run_started_at?: string;
  updated_at?: string;
  head_commit?: { message: string } | null;
}

/** Who is signed in, from the admin API. */
export interface Me {
  id: number;
  login: string;
  /** The repository owner: every permission, always. */
  owner: boolean;
  permissions: Permission[];
  /** The account's saved colour theme (null: never chose). */
  prefs?: unknown;
}

/** A suggested change to a region, as lists show it. */
export interface SuggestionSummary {
  /** `<region>~<proposer id>` */
  id: string;
  region: string;
  by: { id: number; login: string };
  at: string;
  note: string;
  /** Account id of the region's creator when it was sent. */
  owner: number;
  /** Blob SHA of the region file the suggestion started from. */
  base: string;
  status: "pending" | "accepted" | "declined";
  decidedBy?: string;
  decidedAt?: string;
  reason?: string;
}

export interface Suggestion extends SuggestionSummary {
  feature: import("../shared/region.ts").RegionFeature;
}

/** A reviewer comment at a spot on a region (worker/src/comments.ts). */
export interface MapComment {
  /** `<region>~<8 hex>` */
  id: string;
  region: string;
  by: { id: number; login: string };
  at: string;
  text: string;
  lon: number;
  lat: number;
  /** Account id of the region's creator when it was posted. */
  owner: number;
  status: "open" | "resolved";
  resolvedBy?: string;
  resolvedAt?: string;
}

export interface Editing {
  id: number;
  login: string;
  tab: string;
  regions: string[];
  at: string;
}

/** People who signed in but aren't on the list yet. */
export interface Waiting {
  id: number;
  login: string;
  at: string;
}

const utf8ToBase64 = (s: string): string => {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
/** The browser's own decoder where it has one: the maps are a few MB of base64 on every load. */
const nativeFromBase64 = (Uint8Array as { fromBase64?: (s: string) => Uint8Array<ArrayBuffer> }).fromBase64;
export function base64ToBytes(b64: string, native: typeof nativeFromBase64 | null = nativeFromBase64): Uint8Array<ArrayBuffer> {
  if (native) return native.call(Uint8Array, b64); // skips GitHub's line breaks, as atob does
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const base64ToUtf8 = (b64: string): string => new TextDecoder().decode(base64ToBytes(b64));

/** The admin API refused a request because the person isn't on the admin list (yet). */
export class NotListed extends GitHubError {
  constructor(
    message: string,
    public login: string,
  ) {
    super(403, message);
  }
}

export class GitHub {
  /** The branch every read and commit goes to (the admin API decides which). */
  branch = "main";
  /** The repository's default branch (what GitHub Pages deploys). */
  defaultBranch = "main";
  private readonly API: string;
  private readonly root: string;

  /**
   * @param api the admin API's address (VITE_ADMIN_API at build time).
   */
  constructor(
    private token: string,
    public repo: string,
    api: string,
  ) {
    this.API = `${api.replace(/\/+$/, "")}/gh`;
    this.root = api.replace(/\/+$/, "");
  }

  /**
   * Called once, at the first 401 from any request (a load, a save, an upload, a renewal): the session ended under the
   * page. One rule for every caller, so a 401 on a save signs out just like one at start-up.
   */
  onSignedOut: (() => void) | null = null;

  private signedOut(): void {
    const f = this.onSignedOut;
    this.onSignedOut = null;
    f?.();
  }

  /** Asks for a fresh token (30 more days when remembered, else 12 hours for this tab) and uses it from now on. Returns it so the page can store it. */
  async refreshSession(): Promise<string> {
    const r = await fetch(`${this.root}/session/refresh`, { method: "POST", headers: { Authorization: `Bearer ${this.token}` }, cache: "no-store" });
    const body = (await r.json().catch(() => ({}))) as { session?: string };
    if (r.status === 401) {
      this.signedOut();
      throw new GitHubError(401, SIGNED_OUT_MESSAGE);
    }
    if (!r.ok || typeof body.session !== "string") throw new Error(`Couldn't renew the session (${r.status})`);
    this.token = body.session;
    return body.session;
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    return (await this.send<T>(path, init)).data;
  }

  /**
   * Uploads one blob (base64) and returns its sha, reporting upload progress. Uses XHR because fetch
   * can't report upload progress. Big files go up as several of these (see the admin upload).
   */
  createBlob(base64: string, onProgress?: (loaded: number, total: number) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", `${this.API}/repos/${this.repo}/git/blobs`);
      x.setRequestHeader("Accept", "application/vnd.github+json");
      x.setRequestHeader("X-GitHub-Api-Version", "2022-11-28");
      x.setRequestHeader("Authorization", `Bearer ${this.token}`);
      x.setRequestHeader("Content-Type", "application/json");
      if (onProgress) x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total);
      x.onerror = () => reject(new GitHubError(0, "The upload was cut off (network error). Try again."));
      x.onload = () => {
        let body: { sha?: string; message?: string } = {};
        try {
          body = JSON.parse(x.responseText) as typeof body;
        } catch {
          /* no JSON body */
        }
        if (x.status >= 200 && x.status < 300 && body.sha) return resolve(body.sha);
        let msg = body.message ?? x.statusText;
        if (x.status === 401) {
          msg = SIGNED_OUT_MESSAGE;
          this.signedOut();
        }
        reject(new GitHubError(x.status, msg));
      };
      x.send(JSON.stringify({ content: base64, encoding: "base64" }));
    });
  }

  /** One request. A read that fails for a passing reason is sent again; a write never is (its caller knows whether it may be). */
  private send<T>(path: string, init: RequestInit = {}, base = this.API): Promise<{ data: T; headers: Headers }> {
    const once = () => this.sendOnce<T>(path, init, base);
    return init.method ? once() : retrying(once, 3, 500, passing);
  }

  private async sendOnce<T>(path: string, init: RequestInit, base: string): Promise<{ data: T; headers: Headers }> {
    // The admin API's own answers say what may be kept: "no-store" on all but blobs and trees by hash. Asking for
    // "no-store" here as well would only make the browser forget its preflights, and send one before every request.
    const r = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${this.token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
    if (!r.ok) {
      let body: { message?: string; notListed?: boolean; login?: string } = {};
      try {
        body = (await r.json()) as typeof body;
      } catch {
        /* no JSON body */
      }
      const msg = r.status === 401 ? SIGNED_OUT_MESSAGE : (body.message ?? r.statusText);
      if (r.status === 401) this.signedOut();
      if (r.status === 403 && body.notListed) throw new NotListed(msg, body.login ?? "");
      throw new GitHubError(r.status, msg);
    }
    return { data: (r.status === 204 ? undefined : await r.json()) as T, headers: r.headers };
  }

  /** Who is signed in and what they may do; also learns the branch to work on. Throws NotListed for someone not on the list. */
  async whoAmI(): Promise<Me> {
    const [me, repo] = await Promise.all([
      this.send<Me & { branch: string }>("/session", {}, this.root),
      this.send<{ default_branch: string }>(`/repos/${this.repo}`),
    ]);
    this.defaultBranch = repo.data.default_branch;
    if (!BRANCH.test(me.data.branch)) throw new Error("The admin API named an odd branch.");
    this.branch = me.data.branch;
    const { id, login, owner, permissions, prefs } = me.data;
    return { id, login, owner, permissions, prefs };
  }

  /** Save the account's colour theme (PUT /prefs). Called a moment after the last change, never on a timer. */
  async savePrefs(prefs: { seed: string; mode: string }): Promise<void> {
    await this.send("/prefs", { method: "PUT", body: JSON.stringify(prefs) }, this.root);
  }

  /** A GitHub account by username (Users tab). */
  async lookupUser(login: string): Promise<{ id: number; login: string }> {
    return (await this.send<{ id: number; login: string }>(`/users/${encodeURIComponent(login)}`, {}, this.root)).data;
  }

  async waiting(): Promise<Waiting[]> {
    return (await this.send<Waiting[]>("/waiting", {}, this.root)).data;
  }

  /** A live connection to the "who has a region open" room (editing.ts). The token rides as the second subprotocol. */
  editingSocket(): WebSocket {
    return new WebSocket(`${this.root.replace(/^http/, "ws")}/editing/live`, ["presence", this.token]);
  }

  async dismissWaiting(id: number): Promise<void> {
    await this.send(`/waiting/${id}`, { method: "DELETE" }, this.root);
  }

  /** Suggested changes (see worker/src/proposals.ts): the ones this person may see. */
  async suggestions(): Promise<SuggestionSummary[]> {
    return (await this.send<SuggestionSummary[]>("/proposals", {}, this.root)).data;
  }

  async suggestion(id: string): Promise<Suggestion> {
    return (await this.send<Suggestion>(`/proposals/${encodeURIComponent(id)}`, {}, this.root)).data;
  }

  /** Sends (or replaces) one's own suggestion for a region. */
  async suggest(region: string, feature: unknown, note: string): Promise<SuggestionSummary> {
    return (await this.send<SuggestionSummary>("/proposals", { method: "POST", body: JSON.stringify({ region, feature, note }) }, this.root)).data;
  }

  /** `at` is when the version being decided was sent: the API answers 409 when a newer one has replaced it. */
  async decideSuggestion(id: string, status: "accepted" | "declined", reason?: string, at?: string): Promise<void> {
    await this.send(`/proposals/${encodeURIComponent(id)}/${status}`, { method: "POST", body: JSON.stringify({ reason: reason ?? "", at }) }, this.root);
  }

  async removeSuggestion(id: string): Promise<void> {
    await this.send(`/proposals/${encodeURIComponent(id)}`, { method: "DELETE" }, this.root);
  }

  /** Reviewer comments this person may see (one region, or all). One read on the API's side; never poll it. */
  async comments(region?: string): Promise<MapComment[]> {
    return (await this.send<MapComment[]>(`/comments${region ? `?region=${encodeURIComponent(region)}` : ""}`, {}, this.root)).data;
  }

  async addComment(region: string, text: string, lon: number, lat: number): Promise<MapComment> {
    return (await this.send<MapComment>("/comments", { method: "POST", body: JSON.stringify({ region, text, lon, lat }) }, this.root)).data;
  }

  async setCommentStatus(id: string, status: "open" | "resolved"): Promise<MapComment> {
    return (await this.send<MapComment>(`/comments/${encodeURIComponent(id)}/${status}`, { method: "POST", body: "{}" }, this.root)).data;
  }

  async removeComment(id: string): Promise<void> {
    await this.send(`/comments/${encodeURIComponent(id)}`, { method: "DELETE" }, this.root);
  }

  async readText(path: string): Promise<string> {
    return (await this.readFile(path)).text;
  }

  /** A file's text and blob SHA (to notice when someone else changed it). */
  async readFile(path: string): Promise<{ text: string; sha: string }> {
    const f = await this.request<{ content: string; encoding: string; sha: string; size?: number }>(
      `/repos/${this.repo}/contents/${path}?ref=${encodeURIComponent(this.branch)}`,
    );
    // The contents API leaves the content out of files over 1 MB (a big region is a few MB): read the blob instead.
    if (f.encoding === "none" || (!f.content && (f.size ?? 0) > 0)) {
      const b = await this.request<{ content: string; encoding: string }>(`/repos/${this.repo}/git/blobs/${f.sha}`);
      return { text: b.encoding === "base64" ? base64ToUtf8(b.content) : b.content, sha: f.sha };
    }
    return { text: base64ToUtf8(f.content), sha: f.sha };
  }

  /** Blob SHA of a file on the branch (or as of a commit), or null if it doesn't exist. */
  async fileSha(path: string, ref = this.branch): Promise<string | null> {
    try {
      return (await this.request<{ sha: string }>(`/repos/${this.repo}/contents/${path}?ref=${encodeURIComponent(ref)}`)).sha;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  /** Author and date of the last commit on the branch that touched `path`. */
  async lastCommit(path: string): Promise<FileCommit | null> {
    const list = await this.request<{ commit: { author?: { name?: string; date?: string } }; author?: { login?: string } | null }[]>(
      `/repos/${this.repo}/commits?path=${encodeURIComponent(path)}&sha=${encodeURIComponent(this.branch)}&per_page=1`,
    );
    const c = list[0];
    if (!c) return null;
    return { author: c.author?.login ?? c.commit.author?.name ?? "unknown", date: c.commit.author?.date ?? "" };
  }

  /** The save log (see src/shared/history.ts): saves that touched `path` (default all of content/), newest first. */
  async history(opts: { path?: string; limit?: number; page?: number; files?: boolean; since?: string } = {}): Promise<HistoryPage> {
    const q = new URLSearchParams();
    if (opts.path) q.set("path", opts.path);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.page) q.set("page", String(opts.page));
    if (opts.files) q.set("files", "1");
    if (opts.since) q.set("since", opts.since);
    return (await this.send<HistoryPage>(`/history${q.size ? `?${q}` : ""}`, {}, this.root)).data;
  }

  /** A file as it was in an earlier save (a commit SHA from the save log), or null if it didn't exist then. */
  async readFileAt(path: string, sha: string): Promise<string | null> {
    try {
      const f = await this.request<{ content: string; encoding: string; sha: string; size?: number }>(`/repos/${this.repo}/contents/${path}?ref=${encodeURIComponent(sha)}`);
      if (f.encoding === "none" || (!f.content && (f.size ?? 0) > 0)) return await this.readBlob(f.sha);
      return base64ToUtf8(f.content);
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Every file in a folder of the branch with its blob SHA, listed through the git trees API: unlike the
   * contents API it isn't cut off at 1,000 files, and one request per folder level is all it takes (no
   * request per file). A missing folder is empty.
   */
  async listTree(path: string): Promise<{ name: string; path: string; sha: string; type: string }[]> {
    let sha = await this.branchTree();
    for (const part of path.split("/").filter(Boolean)) {
      const t = await this.treeAt(sha);
      const next = t.tree.find((e) => e.path === part && e.type === "tree");
      if (!next) return [];
      sha = next.sha;
    }
    const t = await this.treeAt(sha);
    if (t.truncated) throw new GitHubError(422, `The folder ${path} is too big to list.`);
    return t.tree.map((e) => ({ name: e.path, path: `${path.replace(/\/$/, "")}/${e.path}`, sha: e.sha, type: e.type === "blob" ? "file" : "dir" }));
  }

  /*
   * Requests that are in flight right now are shared: the page lists several folders at once on load (regions,
   * pins), and they all start from the same branch head and walk through the same root tree. Nothing is kept
   * once the request has finished, so a later call always sees the branch as it is then.
   */
  private inflight = new Map<string, Promise<unknown>>();
  private shared<T>(key: string, run: () => Promise<T>): Promise<T> {
    let p = this.inflight.get(key) as Promise<T> | undefined;
    if (!p) {
      const mine: Promise<T> = run().finally(() => {
        // Only its own entry: commit() may have dropped it already, and a newer request taken its place.
        if (this.inflight.get(key) === mine) this.inflight.delete(key);
      });
      p = mine;
      this.inflight.set(key, p);
    }
    return p;
  }

  /** The root tree of the branch's latest commit. */
  private branchTree(): Promise<string> {
    return this.shared(`head:${this.branch}`, async () => {
      const ref = await this.request<{ object: { sha: string } }>(`/repos/${this.repo}/git/ref/heads/${this.branch}`);
      const commit = await this.request<{ tree: { sha: string } }>(`/repos/${this.repo}/git/commits/${ref.object.sha}`);
      return commit.tree.sha;
    });
  }

  private treeAt(sha: string): Promise<{ tree: { path: string; type: string; sha: string }[]; truncated?: boolean }> {
    return this.shared(`tree:${sha}`, () => this.request(`/repos/${this.repo}/git/trees/${sha}`));
  }

  /** A file's text by blob SHA. A blob never changes, so the browser caches it and the next listing only fetches new ones. */
  async readBlob(sha: string): Promise<string> {
    const b = await this.request<{ content: string; encoding: string }>(`/repos/${this.repo}/git/blobs/${sha}`);
    return b.encoding === "base64" ? base64ToUtf8(b.content) : b.content;
  }

  async listDir(path: string): Promise<{ name: string; path: string; type: string }[]> {
    try {
      return await this.request(`/repos/${this.repo}/contents/${path}?ref=${encodeURIComponent(this.branch)}`);
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return [];
      throw e;
    }
  }

  /** The blob SHA this page's own commits last gave each file they wrote (null: deleted it), to tell them from someone else's until the file is read back (see feature-store.ts). */
  readonly wrote = new Map<string, string | null>();

  /**
   * Makes exactly one commit containing all `changes`, via the Git Data API.
   * `build` is called with fresh state on each attempt, so a concurrent push just causes a retry. It gets the commit
   * this attempt builds on: a check against that one can't miss a push, since a later push makes the attempt fail.
   */
  async commit(message: string, build: (head: string) => Promise<FileChange[]>): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      const ref = await this.request<{ object: { sha: string } }>(`/repos/${this.repo}/git/ref/heads/${this.branch}`);
      const parent = await this.request<{ tree: { sha: string } }>(`/repos/${this.repo}/git/commits/${ref.object.sha}`);
      const changes = await build(ref.object.sha);
      // A few uploads at a time, each retried when GitHub or the network hiccups: a save of dozens of big files
      // sent all at once trips GitHub's rate limits and the Worker's limits, and one failure loses the whole save.
      const tree = await mapLimit(changes, 4, async (c) => {
        // A null sha removes the file from the tree.
        if (c.delete) return { path: c.path, mode: "100644", type: "blob", sha: null };
        if (c.sha) return { path: c.path, mode: "100644", type: "blob", sha: c.sha };
        const body = JSON.stringify({ content: c.base64 ? c.content : utf8ToBase64(c.content), encoding: "base64" });
        const blob = await retrying(() => this.request<{ sha: string }>(`/repos/${this.repo}/git/blobs`, { method: "POST", body }));
        return { path: c.path, mode: "100644", type: "blob", sha: blob.sha };
      });
      const newTree = await this.request<{ sha: string }>(`/repos/${this.repo}/git/trees`, {
        method: "POST",
        body: JSON.stringify({ base_tree: parent.tree.sha, tree }),
      });
      const commit = await this.request<{ sha: string }>(`/repos/${this.repo}/git/commits`, {
        method: "POST",
        body: JSON.stringify({ message, tree: newTree.sha, parents: [ref.object.sha] }),
      });
      try {
        await this.request(`/repos/${this.repo}/git/refs/heads/${this.branch}`, {
          method: "PATCH",
          body: JSON.stringify({ sha: commit.sha, force: false }),
        });
        // A branch head read that started before this commit is out of date now: later reads mustn't join it.
        this.inflight.delete(`head:${this.branch}`);
        for (const t of tree) this.wrote.set(t.path, t.sha);
        return commit.sha;
      } catch (e) {
        // 422 = not a fast-forward: someone else pushed in between. Rebuild on the new head.
        if (e instanceof GitHubError && e.status === 422 && attempt < 3) continue;
        throw e;
      }
    }
  }

  /** Every page-made run the last latestRuns() saw (newest first): the deploy time estimate reads their durations. */
  recentRuns: WorkflowRun[] = [];

  async latestRuns(): Promise<WorkflowRun[]> {
    // Only runs for commits the page made (see PAGE_COMMIT_TRAILER): code pushes and CI runs aren't this page's deploys.
    // The list holds every run on the branch, so look further back than the four shown (pushes only: scheduled runs can't crowd them out).
    const r = await this.request<{ workflow_runs: WorkflowRun[] }>(
      `/repos/${this.repo}/actions/runs?per_page=50&event=push&branch=${encodeURIComponent(this.branch)}`,
    );
    this.recentRuns = pageRuns(r.workflow_runs);
    return this.recentRuns.slice(0, 4);
  }
}
