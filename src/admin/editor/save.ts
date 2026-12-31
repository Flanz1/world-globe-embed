/** Saving one map (editor.ts's Save): the file the editor writes, the commit, a suggestion sent or accepted, "Add this map at another date…", and a save that lost to a change on GitHub. Editing several maps together saves through live-save.ts. */
import { type Era, eraCopy, eraGroup } from "../../shared/eras.ts";
import { checkGeometry, round, wrapLon, type Position } from "../../shared/geo.ts";
import { GROUPS_MAX, GROUP_NAME_MAX, type LayerGroup } from "../../shared/groups.ts";
import { serialize } from "../../shared/json.ts";
import { cleanLegend, type PinLegend } from "../../shared/pins.ts";
import { LEGEND_LABEL_MAX, LEGEND_TITLE_MAX, NAME_MAX, PART_LABEL_MAX, checkParts, underFill, uniqueId, type RegionFeature } from "../../shared/region.ts";
import { dateText, formatDate, isYear, type Dated } from "../../shared/timeline.ts";
import { stamp } from "../helpers.ts";
import { askText, confirmBox } from "../region-dialogs.ts";
import { regionPath } from "../regions-store.ts";
import { account } from "../session.ts";
import { creatorOf } from "./doc-state.ts";
import { askNewEra } from "./era.ts";
import { stateOf, toStyledGeometry, type EditorState } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

/** A save that lost: the file changed ("changed", or the ids that did) or was deleted ("gone") on GitHub since it was read. */
export class Conflict extends Error {}

/** Git's blob SHA-1 of a text file, to know the file's SHA after our own commit without asking GitHub. */
export async function gitBlobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const d = new Uint8Array(await crypto.subtle.digest("SHA-1", all));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface Save {
  save: () => Promise<void>;
  newEra: () => Promise<void>;
  /** The file for state `s` saved as region `fid`, without who saved it when, or why it can't be saved. */
  featureOf: (s: EditorState, fid: string) => RegionFeature | string;
  cleanLayerGroups: (gs: LayerGroup[]) => LayerGroup[];
  keptPinLegend: (fid: string) => PinLegend | undefined;
}

export function createSave(c: EditorCtx): Save {
  const { o, doc, hist, live, link, slot, slotName, review, propose } = c;
  const { eraUi, nameIn, saveBtn } = c.ui;
  const { regionName, idFor, dirty, drafts, dropDraftAndClose, renderId, syncOwn, syncPanel, changed, setMsg } = c;
  /** Editing together: the legend words of each region's own pins (`pinLegend`) are its own, kept as they were (the Legend names… dialog is for one map). */
  const keptPinLegend = (fid: string): PinLegend | undefined => live?.find((x) => x.id === fid)?.feature.properties.pinLegend;
  function creatorFields(fresh: boolean): Pick<RegionFeature["properties"], "created" | "createdBy"> {
    if (fresh || !doc.creator) doc.creator = { created: stamp(), createdBy: account() };
    return doc.creator;
  }
  /**
   * The file for state `s` saved as region `fid`, without who saved it when (the caller adds that), or
   * why it can't be saved.
   */
  /** Groups with nothing in them are not saved; a nameless one is named after its first member. */
  const cleanLayerGroups = (gs: LayerGroup[]): LayerGroup[] =>
    gs
      .filter((g) => g.regions.length)
      .slice(0, GROUPS_MAX)
      .map((g) => ({
        name: (g.name.trim() || regionName(g.regions[0].id)).slice(0, GROUP_NAME_MAX),
        regions: g.regions.map((e) => ({ id: e.id, ...(e.label?.trim() ? { label: e.label.trim().slice(0, LEGEND_LABEL_MAX) } : {}), ...(underFill(e.fill) !== undefined ? { fill: underFill(e.fill) } : {}) })),
        ...(typeof g.on === "boolean" ? { on: g.on } : {}),
        ...(underFill(g.fill) !== undefined ? { fill: underFill(g.fill) } : {}),
      }));

  function featureOf(s: EditorState, fid: string): RegionFeature | string {
    const { geometry, partLegend, partLabels, partLabelHidden, partLabelOffsets, partOccupied, partLocked } = toStyledGeometry(
      s.parts,
      s.styles,
      s.labels,
      s.contested,
      s.locked,
      s.labelHidden,
      s.labelOffsets,
    );
    const provinceLines = c.storedLines(s.lines ?? []);
    const errs = [
      ...checkGeometry(geometry),
      ...checkParts({ slot: slotName, map: slot.map, color: s.props.color, ...(provinceLines.length ? { provinceBorders: provinceLines } : {}) }, geometry, "Province borders"),
    ];
    if (errs.length) return errs[0];
    const props = s.props;
    const keptGroups = cleanLayerGroups(props.layerGroups ?? []);
    const cleanAnnotations = (props.annotations ?? [])
      .filter((a) => a.text.trim())
      .map((a) => ({
        id: a.id,
        text: a.text.trim().slice(0, 140),
        at: [round(wrapLon(a.at[0])), round(Math.max(-90, Math.min(90, a.at[1])))] as Position,
        ...(a.anchor ? { anchor: [round(wrapLon(a.anchor[0])), round(Math.max(-90, Math.min(90, a.anchor[1])))] as Position } : {}),
        ...(a.leader && a.anchor ? { leader: true } : {}),
        ...(a.style ? { style: a.style } : {}),
        ...(a.tier ? { tier: a.tier } : {}),
      }));
    const cleanFrame = props.frame
      ? ([round(props.frame[0]), round(props.frame[1]), round(props.frame[2]), round(props.frame[3])] as [number, number, number, number])
      : undefined;
    const cleanPinStyle = props.pinStyle && Object.keys(props.pinStyle).length ? { ...props.pinStyle } : undefined;
    return {
      $schema: "../../schema/region.schema.json",
      type: "Feature",
      id: fid,
      properties: {
        ...(props.name?.trim() ? { name: props.name.trim().slice(0, NAME_MAX) } : {}),
        slot: slotName,
        map: slot.map,
        color: props.color,
        ...(props.colorLabel.trim() ? { colorLabel: props.colorLabel.trim().slice(0, LEGEND_LABEL_MAX) } : {}),
        ...(props.colorStripe ? { colorStripe: props.colorStripe } : {}),
        fillOpacity: Math.round(props.fillOpacity * 100) / 100,
        label: props.label,
        ...(props.description.trim() ? { description: props.description.trim().slice(0, 500) } : {}),
        ...((props.legend.length || props.colorLabel.trim()) && props.legendTitle.trim() ? { legendTitle: props.legendTitle.trim().slice(0, LEGEND_TITLE_MAX) } : {}),
        ...(props.legend.length
          ? {
              legend: props.legend.map((e) => ({
                label: e.label.trim().slice(0, LEGEND_LABEL_MAX),
                color: e.color,
                ...(e.stripeColor ? { stripeColor: e.stripeColor } : {}),
              })),
              partLegend,
            }
          : {}),
        ...(partLabels.some((t) => t.trim()) ? { partLabels: partLabels.map((t) => t.trim().slice(0, PART_LABEL_MAX)) } : {}),
        ...(partOccupied.some(Boolean) ? { partOccupied } : {}),
        ...(partLabelHidden.some(Boolean) && partLabels.some((t) => t.trim()) ? { partLabelHidden } : {}),
        ...(partLabelOffsets?.some(Boolean) ? { partLabelOffsets } : {}),
        ...(partLocked.some((l) => !l) ? { partLocked } : {}),
        ...(provinceLines.length ? { provinceBorders: provinceLines } : {}),
        ...(props.nationalBorders ? { nationalBorders: true } : {}),
        ...(props.internalBorders ? { internalBorders: true } : {}),
        ...(props.basemapStyle && props.basemapStyle !== "default" ? { basemapStyle: props.basemapStyle } : {}),
        ...(typeof props.basemapBrightness === "number" && props.basemapBrightness !== 1 ? { basemapBrightness: Math.round(props.basemapBrightness * 100) / 100 } : {}),
        ...(props.fillBlend && props.fillBlend !== "wash" ? { fillBlend: props.fillBlend } : {}),
        ...(cleanFrame ? { frame: cleanFrame } : {}),
        ...(props.legendPosition && props.legendPosition !== "left" ? { legendPosition: props.legendPosition } : {}),
        ...(props.legendUnified ? { legendUnified: true } : {}),
        ...(cleanAnnotations.length ? { annotations: cleanAnnotations } : {}),
        ...(cleanPinStyle ? { pinStyle: cleanPinStyle } : {}),
        ...(isYear(props.from) ? { from: props.from } : {}),
        ...(isYear(props.to) ? { to: props.to } : {}),
        ...(props.eraOf ? { eraOf: props.eraOf } : {}),
        ...((live ? keptPinLegend(fid) : cleanLegend(props.pinLegend)) ? { pinLegend: live ? keptPinLegend(fid) : cleanLegend(props.pinLegend) } : {}),
        ...(keptGroups.length
          ? {
              layerGroups: keptGroups,
              ...(props.underClip === false ? { underClip: false } : {}),
              ...(props.ownToggle ? { ownToggle: true } : {}),
              ...(typeof props.layerFill === "number" ? { layerFill: Math.round(Math.min(1, Math.max(0, props.layerFill)) * 100) / 100 } : {}),
              ...(props.ownToggle && props.layerLabel?.trim() ? { layerLabel: props.layerLabel.trim().slice(0, LEGEND_LABEL_MAX) } : {}),
            }
          : {}),
      },
      geometry,
    };
  }
  async function save(): Promise<void> {
    if (doc.saving) return;
    if (!(await c.pinTool.okToLeave()) || !(await c.routeTool.okToLeave())) return;
    if (live) return c.saveLive();
    const s = hist.state;
    const snap = JSON.stringify(s);
    if (doc.isNew) {
      if (o.takenIds.has(doc.id)) {
        // Someone saved a region with this id since the editor opened: take the next free one.
        doc.id = o.feature ? uniqueId(doc.id, o.takenIds) : idFor(hist.state.props.name ?? "");
        renderId();
        if (o.takenIds.has(doc.id)) return setMsg("Couldn't find a free id. Change the name.", "error"), nameIn.focus();
      }
    }
    // A map may have no parts (it holds pins, or will): a new one needs a name, so there is something to find it by.
    if (!s.parts.length && doc.isNew && !s.props.name?.trim()) return setMsg("Give the map a name, or draw a part, before saving.", "error"), nameIn.focus();
    if (eraUi.problem()) return setMsg(eraUi.problem(), "error");
    const built = featureOf(s, doc.id);
    if (typeof built === "string") return setMsg(built, "error");
    const feature: RegionFeature = { ...built, properties: { ...built.properties, updated: stamp(), ...creatorFields(doc.isNew), updatedBy: account() } };
    const path = regionPath(doc.id);
    const text = serialize(feature);
    if (propose) {
      if (!dirty()) return setMsg("Change something first: your suggestion must differ from the map.", "error");
      const note = await askText("Send suggestion", `Tell ${doc.id}'s owner what you changed and why (optional). They can accept or decline.`, "Send", { placeholder: "e.g. Moved the northern border to the river", max: 160 });
      if (note === null) return;
      doc.saving = true;
      saveBtn.disabled = true;
      setMsg("Sending…");
      try {
        await propose.send(feature, note);
        doc.saved = snap;
        drafts.sync(!dirty());
        setMsg("Suggestion sent. Editors of this map see it in their Maps tab. Sending again replaces it.", "ok");
      } catch (e) {
        setMsg((e as Error).message, "error");
      } finally {
        doc.saving = false;
        saveBtn.disabled = false;
      }
      return;
    }
    doc.saving = true;
    saveBtn.disabled = true;
    setMsg("Saving…");
    try {
      const commitSha = await o.gh.commit(review ? review.commitMessage : `Save map ${doc.id}`, async () => {
        const cur = await o.gh.fileSha(path);
        if (cur !== doc.sha) throw new Conflict(cur ? "changed" : "gone");
        return [{ path, content: text }];
      });
      doc.sha = await gitBlobSha(text);
      doc.lastFeature = feature;
      const wasNew = doc.isNew;
      // A new map's draft was kept under its slot; from now on it is under the map's id (drafts.sync below).
      if (wasNew) void drafts.forget();
      doc.isNew = false;
      o.takenIds.add(doc.id);
      // Saved for the first time: it has an id now, so pins can be placed on it, and an address to reload.
      if (wasNew) {
        syncOwn();
        c.lists.renderPinsList();
        c.address.rename(doc.id);
        if (!propose && !review) {
          c.commentTool.setRegion(doc.id);
          c.palette.commentReady();
        }
      }
      doc.saved = snap;
      drafts.sync(!dirty());
      setMsg(`Saved in commit ${commitSha.slice(0, 7)} to ${o.gh.branch}.`, "ok");
      syncPanel();
      if (review) await review.accepted().catch(() => setMsg(`Saved in commit ${commitSha.slice(0, 7)}, but couldn't mark the suggestion accepted. Close it in the Maps tab.`, "error"));
      void o.afterCommit(commitSha);
    } catch (e) {
      if (e instanceof Conflict) void conflict(e.message === "gone");
      else setMsg((e as Error).message, "error");
    } finally {
      doc.saving = false;
      saveBtn.disabled = false;
    }
  }

  /**
   * Add this map at another date…: a copy of this region (with any unsaved edits) is tied to the date asked for, anywhere
   * on the timeline, as a new region of the same group (shared/eras.ts eraCopy). Each map shows until the next one starts,
   * so only this region (its unsaved edits) and the copy are written, in one commit; the editor stays here.
   */
  /** Maps written by newEra since the editor opened (`o.neighbours` doesn't have them), by id. */
  const erasMade = new Map<string, RegionFeature["properties"]>();
  async function newEra(): Promise<void> {
    if (doc.saving || doc.isNew || live || link || propose || review) return;
    if (!(await c.pinTool.okToLeave()) || !(await c.routeTool.okToLeave())) return;
    if (eraUi.problem()) return setMsg(eraUi.problem(), "error");
    if (!hist.state.parts.length) return setMsg("Draw the map first.", "error");
    const snap = JSON.stringify(hist.state);
    const built = featureOf(hist.state, doc.id);
    if (typeof built === "string") return setMsg(built, "error");
    const base = built.properties.eraOf ?? doc.id;
    const cal = slot.timeline;
    // The group as it is (with the maps added from here since the editor opened), with this region's own (unsaved) dates.
    const props = new Map<string, RegionFeature["properties"]>(o.neighbours.map((f) => [String(f.id), f.properties]));
    for (const [k, v] of erasMade) props.set(k, v);
    props.set(doc.id, built.properties);
    const group: Era[] = eraGroup((x) => props.get(x), props.keys(), doc.id);
    const when = (e: Dated) => (isYear(e.from) ? formatDate(e.from, cal) : "the beginning");
    const all: Era[] = group.length ? group : [{ id: doc.id, ...(isYear(built.properties.from) ? { from: built.properties.from } : {}) }];
    const maps = `It has ${all.length === 1 ? "one map" : `${all.length} maps`} so far: ${all.map((e) => `"${e.id}" from ${when(e)}`).join(", ")}.`;
    const ans = await askNewEra({
      id: doc.id,
      base,
      maps,
      calendar: cal,
      check: (year, newId) => {
        const r = eraCopy(built, group, year, newId, o.takenIds);
        if (typeof r === "string") return { error: r };
        const after = all.filter((e) => isYear(e.from) && e.from > year).sort((a, b) => a.from! - b.from!)[0];
        const end = isYear(r.properties.to) && (!after || r.properties.to < after.from!) ? ` until ${formatDate(r.properties.to, cal)}` : after ? ` until "${after.id}" starts (${when(after)})` : " on";
        return { summary: `Saving: "${newId}" shows from ${formatDate(year, cal)}${end}.` };
      },
    });
    if (!ans) return;
    const copy = eraCopy(built, group, ans.year, ans.id, o.takenIds);
    if (typeof copy === "string") return setMsg(copy, "error");
    const me = account();
    const now = stamp();
    const cur: RegionFeature = { ...built, properties: { ...built.properties, updated: now, ...creatorFields(false), updatedBy: me } };
    // The copy is a new region, owned by whoever makes it (the Worker's rules for new regions apply).
    const next: RegionFeature = { ...copy, properties: { ...copy.properties, created: now, createdBy: me, updated: now, updatedBy: me } };
    const path = regionPath(doc.id);
    const nextPath = regionPath(next.id);
    const text = serialize(cur);
    const date = formatDate(ans.year, cal);
    doc.saving = true;
    saveBtn.disabled = true;
    setMsg("Saving the new map…");
    try {
      const commitSha = await o.gh.commit(`Map ${base} at ${dateText(ans.year)}: ${next.id}`, async () => {
        const now = await o.gh.fileSha(path);
        if (now !== doc.sha) throw new Conflict(now ? "changed" : "gone");
        if (await o.gh.fileSha(nextPath)) throw new Error(`There's already a map called "${next.id}".`);
        return [
          { path, content: text },
          { path: nextPath, content: serialize(next) },
        ];
      });
      doc.sha = await gitBlobSha(text);
      o.takenIds.add(next.id);
      erasMade.set(next.id, next.properties);
      doc.lastFeature = cur;
      // What was written, not what is on the map now: the map can be edited while the commit is on its way.
      doc.saved = snap;
      drafts.sync(!dirty());
      changed();
      setMsg(`Saved in commit ${commitSha.slice(0, 7)}: "${next.id}" is this map from ${date}. Open it in the Maps tab to redraw borders.`, "ok");
      void o.afterCommit(commitSha);
    } catch (e) {
      if (e instanceof Conflict) void conflict(e.message === "gone");
      else setMsg((e as Error).message, "error");
    } finally {
      doc.saving = false;
      saveBtn.disabled = false;
    }
  }

  async function conflict(gone: boolean): Promise<void> {
    if (doc.isNew) {
      o.takenIds.add(doc.id);
      doc.id = o.feature ? uniqueId(doc.id, o.takenIds) : idFor(hist.state.props.name ?? "");
      renderId();
      setMsg(`That id was just taken. Press Save again to save as "${doc.id}".`, "error");
      return nameIn.focus();
    }
    const reload = await confirmBox(
      "Changed on GitHub",
      gone
        ? "This map was deleted. Close the editor, or keep editing and duplicate it to save under a new id."
        : "Someone else changed this map. Reload (you lose your unsaved changes), or keep editing without saving over theirs.",
      gone ? "Close editor" : "Reload from GitHub",
      "Keep editing",
    );
    if (!reload) return setMsg("Not saved: GitHub has a newer version.", "error");
    if (gone) return dropDraftAndClose();
    try {
      const f = await o.gh.readFile(regionPath(doc.id));
      const fresh = JSON.parse(f.text) as RegionFeature;
      doc.sha = f.sha;
      doc.lastFeature = fresh;
      doc.creator = creatorOf(fresh);
      hist.apply("Reload from GitHub", stateOf(fresh, hist.state.props.color, { region: regionName }));
      doc.saved = JSON.stringify(hist.state);
      drafts.sync(true);
      setMsg("Reloaded the latest version.", "ok");
      changed();
    } catch (e) {
      setMsg((e as Error).message, "error");
    }
  }

  return { save, newEra, featureOf, cleanLayerGroups, keptPinLegend };
}
