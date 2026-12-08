/** Saving several maps edited together (live.ts): only the maps that changed, a big save in several commits, the linked map rebuilt from them; a save that lost to a change on GitHub; and "Maps…", which reopens the editor on another set of maps. */
import type { EditorAddress } from "../editor-route.ts";
import type { EditorOptions } from "./editor.ts";
import type { DocState } from "./doc-state.ts";
import type { LayerGroup } from "../../shared/groups.ts";
import type { History } from "./model.ts";
import { regionsPerCommit } from "../../shared/categories.ts";
import { combineRegions, linkedOwnProps } from "../../shared/combine.ts";
import { serialize } from "../../shared/json.ts";
import type { RegionFeature } from "../../shared/region.ts";
import { h } from "../dom.ts";
import { mapLimit } from "../github.ts";
import { stamp } from "../helpers.ts";
import { confirmBox, modal } from "../region-dialogs.ts";
import { regionPath } from "../regions-store.ts";
import { account, currentUser } from "../session.ts";
import { clearDraft } from "./draft.ts";
import { linkedNamesOf, liveState, splitLive, type LiveSource, type LiveSplit } from "./live.ts";
import type { EditorState } from "./model.ts";
import { Conflict, gitBlobSha } from "./save.ts";

type LiveOptions = NonNullable<EditorOptions["live"]>;

export interface LiveSaveOptions {
  o: EditorOptions;
  doc: DocState;
  hist: History;
  /** The maps edited together (their `sha` and `feature` follow each save), else null. */
  live: LiveOptions["sources"] | null;
  /** A linked map being edited together, else null. */
  link: NonNullable<LiveOptions["link"]> | null;
  liveSources: LiveSource[];
  /** How many maps may be in the view. */
  liveMax: number;
  slot: EditorOptions["slots"]["slots"][string];
  slotName: string;
  saveBtn: HTMLButtonElement;
  /** The editor's address (made once the dialog is open, after this). */
  address: () => EditorAddress;
  /** Where the map is looking now. */
  view: () => { cx: number; cy: number; k: number };
  /** The state as it splits back into the regions (a linked region's own names stay out of them). */
  splitNow: () => LiveSplit[];
  groupsNow: () => LayerGroup[];
  featureOf: (s: EditorState, fid: string) => RegionFeature | string;
  cleanLayerGroups: (gs: LayerGroup[]) => LayerGroup[];
  dirty: () => boolean;
  draftName: () => string;
  draftSync: (now?: boolean) => void;
  dropDraftAndClose: () => void;
  syncPanel: () => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  /** Closes this editor (without asking). */
  close: () => void;
  /** Opens the editor (editor.ts openEditor), here on another set of maps. */
  openEditor: (o: EditorOptions) => void;
}

export interface LiveSave {
  saveLive: () => Promise<void>;
  /** "Maps…": add maps to this view or take them out. */
  openLiveRegions: () => void;
}

export function createLiveSave(host: LiveSaveOptions): LiveSave {
  const { o, doc, hist, live, link, liveSources, liveMax, slot, slotName, saveBtn, address, view } = host;
  const { splitNow, groupsNow, featureOf, cleanLayerGroups, dirty, draftName, draftSync, dropDraftAndClose, syncPanel, setMsg, close, openEditor } = host;
  /** Each region's file as the editor would write it (without the save stamps), to save only the regions that changed. */
  const coreText = (sp: { id: string; state: EditorState }): string => {
    const f = featureOf(sp.state, sp.id);
    return typeof f === "string" ? `!${f}` : serialize(f);
  };
  /** Live: what each region's file is as saved (in editor form), by id. */
  const baseline = new Map<string, string>(live ? splitLive(liveState(liveSources), liveSources).map((x) => [x.id, coreText(x)]) : []);
  const liveChanged = () => splitNow().filter((x) => coreText(x) !== baseline.get(x.id));

  async function saveLive(): Promise<void> {
    if (!live) return;
    const snap = JSON.stringify(hist.state);
    const changedNow = liveChanged();
    const bad = changedNow.find((x) => x.problem);
    if (bad) return setMsg(bad.problem!, "error");
    const files: { src: (typeof live)[number]; feature: RegionFeature; text: string; core: string }[] = [];
    for (const x of changedNow) {
      const src = live.find((y) => y.id === x.id)!;
      const built = featureOf(x.state, x.id);
      if (typeof built === "string") return setMsg(`${x.id}: ${built}`, "error");
      const sp = src.feature.properties;
      const feature: RegionFeature = {
        ...built,
        properties: {
          ...built.properties,
          updated: stamp(),
          ...(sp.created ? { created: sp.created } : {}),
          ...(sp.createdBy ? { createdBy: sp.createdBy } : {}),
          updatedBy: account(),
        },
      };
      files.push({ src, feature, text: serialize(feature), core: serialize(built) });
    }
    // The linked region: rebuilt from the regions as they'll be saved, written when it changes (or is new).
    let linkFile: { feature: RegionFeature; text: string } | null = null;
    let linkWarning = "";
    if (link) {
      if (!link.sha && o.takenIds.has(link.id)) return setMsg(`The id "${link.id}" is taken. Close and pick another one.`, "error");
      const now = live.map((x) => files.find((f) => f.src === x)?.feature ?? x.feature);
      const names = linkedNamesOf(hist.state, liveSources);
      const r = combineRegions(now, { id: link.id, base: { slot: slotName, map: slot.map } }, 1, names);
      if (!r.feature) {
        // A linked region that already exists keeps its old snapshot (it's rebuilt from the regions when it's read), so the regions themselves still save.
        if (!link.sha) return setMsg(`The linked map ${link.id} can't be made from these: ${r.errors[0]}`, "error");
        linkWarning = ` ${link.id} wasn't updated: ${r.errors[0]}`;
      } else {
        const lp = link.feature.properties;
        const made = link.sha && lp.createdBy ? { ...(lp.created ? { created: lp.created } : {}), createdBy: lp.createdBy } : { created: stamp(), createdBy: account() };
        const groups = cleanLayerGroups(groupsNow());
        // Its own settings the editor doesn't change here carry over; its older under / underTitle were read into the groups (withNames), so the groups replace them.
        const core: RegionFeature = { ...r.feature, properties: { ...(lp.name ? { name: lp.name } : {}), ...r.feature.properties, linked: live.map((x) => x.id), ...(groups.length ? { layerGroups: groups } : {}), ...linkedOwnProps(lp), ...(names ? { linkedNames: names } : {}), ...made } };
        const strip = (f: RegionFeature) => {
          const rest = { ...f.properties };
          delete rest.updated;
          delete rest.updatedBy;
          return serialize({ ...f, properties: rest });
        };
        if (!link.sha || strip(core) !== strip(link.feature)) {
          const feature: RegionFeature = { ...core, properties: { ...core.properties, updated: stamp(), updatedBy: account() } };
          linkFile = { feature, text: serialize(feature) };
        }
      }
    }
    if (!files.length && !linkFile) return setMsg(linkWarning ? `Nothing to save.${linkWarning}` : "Nothing to save: no map changed.", linkWarning ? "error" : "ok");
    // The admin API checks a commit by reading every region in it, which only goes so far: a big save is several commits, the linked region in the last.
    type Item = { kind: "region"; f: (typeof files)[number] } | { kind: "link"; f: { feature: RegionFeature; text: string } };
    const items: Item[] = [...files.map((f): Item => ({ kind: "region", f })), ...(linkFile ? [{ kind: "link", f: linkFile } as Item] : [])];
    const per = regionsPerCommit(!!currentUser()?.owner);
    const chunks: Item[][] = [];
    for (let i = 0; i < items.length; i += per) chunks.push(items.slice(i, i + per));
    const idOf = (it: Item) => (it.kind === "link" ? link!.id : it.f.src.id);
    const ids = items.map(idOf);
    doc.saving = true;
    saveBtn.disabled = true;
    let done = 0;
    let lastSha = "";
    try {
      for (const [ci, chunk] of chunks.entries()) {
        const cids = chunk.map(idOf);
        setMsg(chunks.length > 1 ? `Saving ${done + 1}–${done + chunk.length} of ${ids.length} maps (commit ${ci + 1} of ${chunks.length})…` : `Saving ${ids.join(", ")}…`);
        const commitSha = await o.gh.commit(`Save map${cids.length > 1 ? "s" : ""} ${cids.length > 4 ? `${cids.slice(0, 3).join(", ")} and ${cids.length - 3} more` : cids.join(", ")}`, async () => {
          const stale: string[] = [];
          await mapLimit(chunk, 6, async (it) => {
            const cid = idOf(it);
            const want = it.kind === "link" ? link!.sha : it.f.src.sha;
            if ((await o.gh.fileSha(regionPath(cid))) !== want) stale.push(cid);
          });
          if (stale.length) throw new Conflict(stale.sort().join(", "));
          return chunk.map((it) => ({ path: regionPath(idOf(it)), content: it.f.text }));
        });
        lastSha = commitSha;
        for (const it of chunk) {
          if (it.kind === "link" && link) {
            link.sha = await gitBlobSha(it.f.text);
            link.feature = it.f.feature;
            o.takenIds.add(link.id);
          } else if (it.kind === "region") {
            it.f.src.sha = await gitBlobSha(it.f.text);
            it.f.src.feature = it.f.feature;
            baseline.set(it.f.src.id, it.f.core);
          }
        }
        done += chunk.length;
      }
      doc.saved = snap;
      draftSync(!dirty());
      void o.afterCommit(lastSha);
      setMsg(`Saved ${ids.length > 6 ? `${ids.length} maps` : ids.join(", ")} in ${chunks.length > 1 ? `${chunks.length} commits` : `commit ${lastSha.slice(0, 7)}`} to ${o.gh.branch}.${linkWarning}`, linkWarning ? "error" : "ok");
      syncPanel();
    } catch (e) {
      if (done) {
        syncPanel();
        void o.afterCommit(lastSha);
      }
      const partial = done ? ` ${done} of ${ids.length} maps were saved; save again to write the rest.` : "";
      if (e instanceof Conflict) void liveConflict(e.message);
      else setMsg(`${(e as Error).message}${partial}`, "error");
    } finally {
      doc.saving = false;
      saveBtn.disabled = false;
    }
  }

  /** Opens the editor again on another set of regions, keeping unsaved changes of the ones that stay. */
  function reopen(sources: NonNullable<EditorOptions["live"]>["sources"], keepLinkEdits = true): void {
    if (!o.live) return;
    // The new editor (other set of regions) keeps its own draft; this set's is stale.
    doc.draftHold = true;
    window.clearTimeout(doc.draftTimer);
    void clearDraft(draftName());
    // Names of the linked region's own that haven't been saved yet come along.
    if (link && keepLinkEdits) {
      const names = linkedNamesOf(hist.state, liveSources);
      const props = { ...link.feature.properties };
      delete props.linkedNames;
      delete props.under;
      delete props.underTitle;
      delete props.layerGroups;
      const groups = cleanLayerGroups(groupsNow());
      link.feature = { ...link.feature, properties: { ...props, ...(groups.length ? { layerGroups: groups } : {}), ...(names ? { linkedNames: names } : {}) } };
    }
    address().handOver();
    close();
    const ids = new Set(sources.map((x) => x.id));
    openEditor({ ...o, feature: sources[0].feature, sha: sources[0].sha, neighbours: o.live.neighboursFor(ids), live: { ...o.live, sources, view: { ...view() }, ...(link ? { link } : {}) } });
  }

  async function liveConflict(which: string): Promise<void> {
    const reload = await confirmBox(
      "Changed on GitHub",
      `Someone changed ${which} on GitHub since you opened it. Reload every map from GitHub (your unsaved changes here are lost), or keep editing without saving over their change.`,
      "Reload from GitHub",
      "Keep editing",
    );
    if (!reload || !live) return setMsg("Not saved. The version on GitHub is newer.", "error");
    try {
      const [fresh, freshLink] = await Promise.all([
        Promise.all(
          live.map(async (x) => {
            const f = await o.gh.readFile(regionPath(x.id)).catch(() => null);
            return f ? { id: x.id, sha: f.sha, feature: JSON.parse(f.text) as RegionFeature } : null;
          }),
        ),
        link ? o.gh.readFile(regionPath(link.id)).catch(() => null) : Promise.resolve(null),
      ]);
      const kept = fresh.filter((x): x is NonNullable<typeof x> => !!x);
      if (link && freshLink) {
        link.sha = freshLink.sha;
        link.feature = JSON.parse(freshLink.text) as RegionFeature;
      } else if (link && link.sha) {
        link.sha = null;
        // Gone on GitHub: saving writes it again under its id, which isn't taken any more.
        o.takenIds.delete(link.id);
      }
      if (!kept.length) return dropDraftAndClose();
      reopen(kept, false);
    } catch (e) {
      setMsg((e as Error).message, "error");
    }
  }

  /** "Regions…": add regions to this view or take them out. */
  function openLiveRegions(): void {
    if (!live || !o.live) return;
    if (doc.saving) return setMsg("Saving… Change the maps in this view once it's done.");
    const pool = o.live.pool();
    const inView = new Set(live.map((x) => x.id));
    const changedIds = new Set(liveChanged().map((x) => x.id));
    const m = modal("Maps in this view", "combine-dlg");
    const boxes = new Map<string, HTMLInputElement>();
    const out = h("p", { className: "small", role: "status", ariaLive: "polite" });
    const go = h("button", { type: "button", textContent: "Apply", dataset: { action: "live-apply" } });
    const order = [...live.map((x) => x.id), ...pool.map((x) => x.id).filter((x) => !inView.has(x)).sort()];
    const list = h(
      "div",
      { className: "combine-list" },
      ...order.map((rid) => {
        const box = h("input", { type: "checkbox", value: rid, checked: inView.has(rid) });
        boxes.set(rid, box);
        box.addEventListener("change", update);
        return h("label", { className: "check" }, box, h("span", { textContent: rid }), changedIds.has(rid) ? h("span", { className: "badge warn", textContent: "unsaved changes" }) : null);
      }),
    );
    function picked(): string[] {
      return order.filter((rid) => boxes.get(rid)!.checked);
    }
    function update(): void {
      const ids = picked();
      const dropped = live!.map((x) => x.id).filter((rid) => !ids.includes(rid) && changedIds.has(rid));
      go.disabled = !ids.length || ids.length > liveMax;
      out.className = dropped.length || go.disabled ? "warn small" : "muted small";
      out.textContent = !ids.length
        ? "Keep at least one map."
        : ids.length > liveMax
          ? `At most ${liveMax} maps can be ${link ? "linked" : "edited together"} at once.`
          : dropped.length
            ? `Taking out ${dropped.join(", ")} discards ${dropped.length > 1 ? "their" : "its"} unsaved changes. Save first to keep them.`
            : "Unsaved changes of the maps that stay are kept. Undo history starts again.";
    }
    go.addEventListener("click", () => {
      const ids = picked();
      if (!ids.length || ids.length > liveMax || doc.saving) return;
      // Unsaved changes of the regions that stay come along: the editor reopens from each one's current state.
      const now = new Map(splitNow().map((x) => [x.id, x]));
      const sources = ids.map((rid) => {
        const had = live!.find((x) => x.id === rid);
        if (had) return { id: rid, sha: had.sha, feature: had.feature, ...(changedIds.has(rid) ? { current: now.get(rid)!.state } : {}) };
        const p = pool.find((x) => x.id === rid)!;
        return { id: rid, sha: p.sha, feature: p.feature };
      });
      m.close();
      reopen(sources);
    });
    m.body.append(h("p", { className: "small", textContent: "Tick the maps to edit together. Only maps on this slot that you may edit are listed." }), list, out);
    m.foot.append(h("button", { type: "button", className: "ghost", textContent: "Cancel", onclick: m.close }), go);
    update();
  }

  return { saveLive, openLiveRegions };
}
