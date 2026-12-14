/**
 * The alignment step of the Upload dialog. When a new image goes up under the id of a base map that has content on it
 * (regions, pins, routes, slots), process-maps moves that content to match the new image, so the person uploading
 * checks first how the old image sits inside the new one: this file decodes the new image small, finds the placement
 * (shared/align.ts in a worker, align-client.ts), shows both with the content moved, lets the person nudge it, and in
 * the end says what to send next to the image: `{placement}`, `{keep: true}` or nothing (the server detects).
 *
 * base-maps.ts calls `update(file, id)` whenever either changes and `decision()` on submit.
 */
import { h } from "./dom.ts";
import { loadMapImage } from "./images.ts";
import { MATCH_WIDTH, createAligner, grayOf, type Aligner } from "./align-client.ts";
import { createAlignView, type AlignShape, type AlignView } from "./align-view.ts";
import { contentWords, describePlacement, nudgePlacement, samePlacement, scalePlacement, scoreWords, type MapContent, type ScaleAxis } from "./align-math.ts";
import { imageSize } from "./upload-image.ts";
import { SURE_SCORE, type Registration } from "../shared/align.ts";
import type { MapMeta, Placement } from "../shared/types.ts";

/** Widest the new image is decoded for the preview. */
const PREVIEW_DECODE = 2048;

export type AlignDecision =
  | { active: false }
  | { active: true; blocked: string }
  /** `choice` "auto": send no sidecar (process-maps finds the placement itself). */
  | { active: true; blocked?: undefined; choice: Placement | "keep" | "auto" };

export interface UploadAlignDeps {
  maps: () => MapMeta[];
  /** What is drawn on this map (counts and shapes); null while the content is still being read. */
  content: (id: string) => MapContent | null;
}

export interface UploadAlign {
  /** The step's section, to put in the form (hidden until it applies). */
  el: HTMLElement;
  /** The chosen file or id changed. */
  update: (file: File | undefined, id: string) => void;
  /** What the upload has to do for the step, or why it can't go yet. */
  decision: () => AlignDecision;
  /** The form was reset or closed: forget everything. */
  reset: () => void;
}

/** The new image's real size from its header, when the first bytes show it. */
async function headerSize(file: File): Promise<{ width: number; height: number } | null> {
  try {
    const info = imageSize(new Uint8Array(await file.slice(0, 4 * 1024 * 1024).arrayBuffer()));
    return info ? { width: info.width, height: info.height } : null;
  } catch {
    return null;
  }
}

export function createUploadAlign(deps: UploadAlignDeps): UploadAlign {
  const el = h("section", { className: "al-step", hidden: true, ariaLabel: "Aligning the old map's content to the new image", dataset: { role: "align-step" } });
  let key = "";
  let seq = 0;
  let timer = 0;
  let aligner: Aligner | null = null;
  /** The new image decoded at preview size, for the run in progress or on show: closed on teardown (it holds GPU/CPU memory). */
  let bitmap: ImageBitmap | null = null;
  let view: AlignView | null = null;
  let state: "off" | "loading" | "ready" | "failed" = "off";
  let detected: Registration | null = null;
  let current: Placement | null = null;
  let touched = false;
  let sure = false;
  let fullW = 0;
  let fullH = 0;
  let mode: "move" | "keep" | "auto" = "move";
  let confirmed = false;

  function teardown(): void {
    seq++;
    clearTimeout(timer);
    view?.destroy();
    view = null;
    aligner?.destroy();
    aligner = null;
    bitmap?.close();
    bitmap = null;
    state = "off";
    detected = null;
    current = null;
    touched = false;
    confirmed = false;
    mode = "move";
    key = "";
    el.hidden = true;
    el.replaceChildren();
    el.closest("dialog")?.classList.remove("al-wide");
  }

  function note(map: MapMeta, c: MapContent): HTMLElement {
    return h(
      "p",
      { className: "al-note", dataset: { role: "align-note" } },
      h("strong", { textContent: `${contentWords(c)} on “${map.name}” will be moved in the same save` }),
      ` to match the new image, so they stay on the same places. Check below that the old map lines up with the new one.`,
    );
  }

  async function run(file: File, map: MapMeta, c: MapContent, mine: number): Promise<void> {
    const live = () => mine === seq;
    state = "loading";
    el.hidden = false;
    el.closest("dialog")?.classList.add("al-wide");
    const progress = h("p", { className: "muted", role: "status", textContent: "Reading the new image…", dataset: { role: "align-status" } });
    el.replaceChildren(h("h3", { textContent: "Matching the content to the new image" }), note(map, c), progress, h("progress", { max: 1 }));
    try {
      const size = await headerSize(file);
      if (!live()) return;
      fullW = size?.width ?? 0;
      fullH = size?.height ?? 0;
      // Decoded at preview size only: a 32768 px map is never held at full size here.
      const bmp = await createImageBitmap(file, !size || size.width > PREVIEW_DECODE ? { resizeWidth: PREVIEW_DECODE, resizeQuality: "high" } : undefined);
      if (!live()) return void bmp.close();
      // Owned by this run from here: teardown (a newer run, the dialog closing) or a failure below closes it.
      bitmap = bmp;
      progress.textContent = "Reading the current image of this map…";
      const oldImg = await loadMapImage(map, 2048);
      if (!live()) return;
      if (oldImg.naturalWidth < 512) throw new Error(`The current image of “${map.name}” isn't available in this browser yet (it may still be processing).`);
      progress.textContent = "Comparing the old and new maps… (a few seconds, the page stays usable)";
      const a = (aligner = createAligner());
      const reg = await a.register(grayOf(oldImg, MATCH_WIDTH), grayOf(bmp, MATCH_WIDTH));
      if (!live()) return;
      detected = reg;
      current = { ...reg.placement };
      sure = reg.sure;
      state = "ready";
      build(map, c, bmp, oldImg);
    } catch (e) {
      if (!live()) return;
      bitmap?.close();
      bitmap = null;
      state = "failed";
      mode = "auto";
      el.replaceChildren(
        h("h3", { textContent: "Matching the content to the new image" }),
        note(map, c),
        h("p", { className: "error", role: "alert", textContent: `The old and new maps couldn't be compared here: ${(e as Error).message}` }),
        choices(),
      );
    }
  }

  /** The "what to do with the content" choice, as radios. */
  function choices(): HTMLElement {
    const radio = (value: typeof mode, text: string, hint: string) => {
      const r = h("input", { type: "radio", name: "align-choice", value, checked: mode === value });
      r.addEventListener("change", () => {
        mode = value;
        refreshConfirm();
      });
      return h("label", { className: "al-choice" }, r, h("span", {}, h("strong", { textContent: text }), h("span", { className: "small muted", textContent: hint })));
    };
    const failed = state === "failed";
    return h(
      "fieldset",
      { className: "al-choices" },
      h("legend", { textContent: "What should happen to the content?" }),
      ...(failed
        ? [
            radio("auto", "Let the server work it out", "It finds the placement itself and refuses the upload if it isn't sure."),
            radio("keep", "Leave them where they are", "Nothing moves."),
          ]
        : [
            radio("move", "Move pins, regions and routes to match (recommended)", "They follow the old map to where it sits in the new image."),
            radio("keep", "Leave them where they are", "Choose this for a redrawn map, or when the content was already moved to the new image."),
          ]),
    );
  }

  let matchEl: HTMLElement;
  let wordsEl: HTMLElement;
  let confirmBox: HTMLElement;
  let confirmInput: HTMLInputElement;
  let scoreSeq = 0;
  let scoreTimer = 0;
  let live: number | null = null;

  /** Strong: the detection was sure and not moved yet, or the live score of the moved placement is as high as a sure one. */
  const strong = (): boolean => (live === null ? sure : live >= SURE_SCORE);

  function refreshWords(): void {
    const { w, h: hh } = view?.size() ?? { w: 1000, h: 500 };
    const moved = detected && !samePlacement(current!, detected.placement, w, hh) ? " — moved from what was detected" : "";
    matchEl.textContent = `${scoreWords(live ?? detected!.score, strong())}${moved}`;
    matchEl.dataset.strong = String(strong());
    wordsEl.textContent = describePlacement(current!, fullW, fullH);
    view?.setLabel(`The old map laid over the new image. ${wordsEl.textContent}`);
  }

  function refreshConfirm(): void {
    // A weak match nobody has touched needs a yes; moving it by hand is an answer too.
    const need = mode === "move" && !strong() && !touched;
    confirmBox.hidden = !need;
    if (!need) confirmed = false;
    confirmInput.checked = confirmed;
  }
  function change(next: Placement): void {
    current = next;
    const { w, h: hh } = view!.size();
    touched = !samePlacement(next, detected!.placement, w, hh);
    view!.setPlacement(next);
    refreshWords();
    refreshConfirm();
    // Live score, at most every 200 ms, and only the newest answer counts.
    clearTimeout(scoreTimer);
    scoreTimer = window.setTimeout(() => {
      const my = ++scoreSeq;
      void aligner
        ?.score(next)
        .then((s) => {
          if (my !== scoreSeq || !current) return;
          live = s;
          refreshWords();
          refreshConfirm();
        })
        .catch(() => undefined);
    }, 200);
  }

  function build(map: MapMeta, c: MapContent, bmp: ImageBitmap, oldImg: HTMLImageElement): void {
    live = null;
    const shapes: AlignShape[] = c.shapes;
    view = createAlignView({
      oldName: "Old map",
      newName: "New image",
      neu: bmp,
      old: oldImg,
      placement: current!,
      shapes,
      moveShapes: true,
      label: "The old map laid over the new image",
      onDrag: (dx, dy) => {
        const { w, h: hh } = view!.size();
        change(nudgePlacement(current!, dx, dy, w, hh));
      },
    });
    const step = (e: { shiftKey: boolean }) => (e.shiftKey ? 10 : 1);
    const move = (dx: number, dy: number, e: { shiftKey: boolean }) => {
      const { w, h: hh } = view!.size();
      change(nudgePlacement(current!, dx * step(e), dy * step(e), w, hh));
    };
    let axis: ScaleAxis = "both";
    const grow = (dir: 1 | -1, e: { shiftKey: boolean }) => {
      const { w, h: hh } = view!.size();
      change(scalePlacement(current!, dir * step(e), axis, w, hh));
    };
    view.stage.tabIndex = 0;
    view.stage.dataset.role = "align-stage";
    view.stage.addEventListener("keydown", (e) => {
      const k = e.key;
      if (k === "ArrowLeft") move(-1, 0, e);
      else if (k === "ArrowRight") move(1, 0, e);
      else if (k === "ArrowUp") move(0, -1, e);
      else if (k === "ArrowDown") move(0, 1, e);
      else if (k === "+" || k === "=") grow(1, e);
      else if (k === "-" || k === "_") grow(-1, e);
      else return;
      e.preventDefault();
    });
    const btn = (text: string, label: string, act: string, fn: (e: MouseEvent) => void) =>
      h("button", { type: "button", className: "ghost", textContent: text, ariaLabel: label, title: label, dataset: { action: act }, onclick: fn });
    const axisSel = h(
      "select",
      { name: "align-axis", ariaLabel: "What the size buttons change" },
      h("option", { value: "both", textContent: "Width and height together" }),
      h("option", { value: "x", textContent: "Width only" }),
      h("option", { value: "y", textContent: "Height only" }),
    );
    axisSel.addEventListener("change", () => void (axis = axisSel.value as ScaleAxis));
    const reset = btn("Reset to detected", "Put the old map back where it was detected", "align-reset", () => change({ ...detected!.placement }));
    matchEl = h("p", { className: "al-match", role: "status", dataset: { role: "align-match" } });
    wordsEl = h("p", { className: "small", dataset: { role: "align-words" } });
    const nudge = h(
      "fieldset",
      { className: "al-nudge" },
      h("legend", { textContent: "Move the old map by hand" }),
      h(
        "div",
        { className: "al-pad" },
        btn("←", "Move the old map left (Shift: 10 px)", "align-left", (e) => move(-1, 0, e)),
        btn("↑", "Move the old map up (Shift: 10 px)", "align-up", (e) => move(0, -1, e)),
        btn("↓", "Move the old map down (Shift: 10 px)", "align-down", (e) => move(0, 1, e)),
        btn("→", "Move the old map right (Shift: 10 px)", "align-right", (e) => move(1, 0, e)),
        btn("−", "Make the old map smaller (Shift: 10 px)", "align-smaller", (e) => grow(-1, e)),
        btn("+", "Make the old map larger (Shift: 10 px)", "align-larger", (e) => grow(1, e)),
        axisSel,
        reset,
      ),
      h("p", { className: "small muted", textContent: "On the picture: drag, or arrow keys (Shift for 10 px) and + / −. One step is one pixel of the 1000 px wide preview." }),
    );
    confirmInput = h("input", { type: "checkbox", name: "align-confirm" });
    confirmInput.addEventListener("change", () => void (confirmed = confirmInput.checked));
    confirmBox = h("label", { className: "al-confirm", dataset: { role: "align-confirm" } }, confirmInput, h("span", { textContent: "The match is weak. I checked the preview and the old map lines up with the new one." }));
    confirmBox.hidden = true;
    el.replaceChildren(h("h3", { textContent: "Matching the content to the new image" }), note(map, c), matchEl, wordsEl, view.el, nudge, choices(), confirmBox);
    refreshWords();
    refreshConfirm();
    view.draw();
  }

  return {
    el,
    update(file, id) {
      const map = deps.maps().find((m) => m.id === id);
      const content = map ? deps.content(id) : null;
      const k = file && map ? `${file.name}:${file.size}:${file.lastModified}:${id}` : "";
      if (!file || !map || !content || content.regions + content.pins + content.routes + content.slots === 0) {
        if (key) teardown();
        return;
      }
      if (k === key) return;
      teardown();
      key = k;
      clearTimeout(timer);
      // Typing an id shouldn't start a comparison per letter.
      const mine = ++seq;
      timer = window.setTimeout(() => void run(file, map, content, mine), 250);
      state = "loading";
      el.hidden = false;
      el.replaceChildren(h("p", { className: "muted", textContent: "Checking what is drawn on this map…" }));
    },
    decision() {
      if (!key || state === "off") return { active: false };
      if (state === "loading") return { active: true, blocked: "Still comparing the old and new maps. Wait a moment, then upload." };
      if (state === "failed") return { active: true, choice: mode === "keep" ? "keep" : "auto" };
      if (mode === "keep") return { active: true, choice: "keep" };
      if (!strong() && !touched && !confirmed) return { active: true, blocked: "The match is weak. Check the preview, then tick the box under it to confirm (or move the old map into place)." };
      return { active: true, choice: current! };
    },
    reset: teardown,
  };
}
