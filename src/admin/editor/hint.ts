/**
 * The hint bar at the bottom centre of the map: the tool's name in bold, then the next step with its keys
 * ("Polygon · click to add points · Enter closes · Esc cancels"), then the vertex count once a part is selected.
 * It replaced the status line and keeps its class (`.ed-status`), so its text reads the same way.
 *
 * A tool's resting words live in TOOL_HINTS; editor.ts adds what is going on (points drawn, the part selected,
 * where the pointer snaps). In a step, `{Key}` is shown as a key: "{Enter} closes".
 */
import { h } from "../dom.ts";

export interface Hint {
  /** The tool's name, shown first and in bold. */
  tool: string;
  /** What to do next, in order; `{Key}` marks a key. */
  steps: readonly string[];
}

/** What each tool says while nothing is going on. Keys are the editor's tool and draw-target names. */
export const TOOL_HINTS: Record<string, readonly string[]> = {
  select: ["click a part to select it", "{Shift}+click picks several", "drag the map to pan"],
  polygon: ["click to add points", "click the first point or {Enter} closes", "{Esc} cancels"],
  freehand: ["drag to draw a part", "{Ctrl} places a point freely"],
  fill: ["click inside an area to fill it out to the coast and the borders around it"],
  cut: ["draw a shape to cut away", "inside a part it makes a hole", "{Esc} cancels"],
  split: ["draw a line right across a part to split it", "{Enter} finishes", "{Esc} cancels"],
  extend: ["draw a shape that touches the part to add it", "{Esc} cancels"],
  border: ["draw a province border inside the map", "{Enter} finishes", "{Esc} cancels"],
  pin: ["click the map to place a pin, click a pin to edit it"],
  route: ["click the map to draw a route, click a route to edit it"],
  comment: ["click the map to leave a comment, click a marker to read it"],
};

/** The hint as plain text, as screen readers and the tests read it. */
export function hintText(hint: Hint): string {
  return [hint.tool, ...hint.steps].join(" · ").replace(/\{([^}]+)\}/g, "$1");
}

/** One step: text with its `{Key}` parts as <kbd>. */
function stepNodes(step: string): (Node | string)[] {
  return step.split(/\{([^}]+)\}/).map((s, i) => (i % 2 ? h("kbd", { textContent: s }) : s));
}

/** How long a reason stays in the hint bar when nothing else changes. */
const NOTE_MS = 6000;

export function hintBar(): { el: HTMLElement; set: (hint: Hint) => void; at: (text: string) => void; note: (tool: string, why: string) => void; dispose: () => void } {
  const words = h("span", { className: "ed-hint-words" });
  const where = h("span", { className: "ed-hint-at" });
  // Not announced: it changes as the pointer moves. What a tool does is said by its button's name and tooltip.
  const el = h("div", { className: "ed-status ed-hint", ariaLive: "off" }, words, where);
  let shown = "";
  let at = "";
  /** The reason a dimmed tool gave, kept until the tool changes, the hint changes or it times out; `latest` is what to show after it. */
  let note: { key: string; timer: number } | null = null;
  let latest: Hint | null = null;
  const render = (hint: Hint): void => words.replaceChildren(h("b", { className: "ed-hint-tool", textContent: hint.tool }), ...hint.steps.flatMap((s) => [" · ", ...stepNodes(s)]));
  const keyOf = (hint: Hint): string => `${hint.tool}\n${hint.steps.join("\n")}`;
  const clear = (): void => {
    if (!note) return;
    window.clearTimeout(note.timer);
    note = null;
    el.classList.remove("ed-hint-note");
    shown = "";
    if (latest) {
      shown = keyOf(latest);
      render(latest);
    }
  };
  return {
    el,
    // Called every frame: the DOM only changes when the words do.
    set: (hint) => {
      latest = hint;
      const key = keyOf(hint);
      // A reason stays while the same words are on show; choosing another tool (other words) replaces it.
      if (note && key !== note.key) clear();
      if (note || key === shown) return;
      shown = key;
      render(hint);
    },
    at: (text) => {
      if (text === at) return;
      at = text;
      where.textContent = text ? ` · ${text}` : "";
    },
    dispose: () => {
      if (note) window.clearTimeout(note.timer);
      note = null;
    },
    /** A tool that can't be used now was chosen: show why in place of the hint. */
    note: (tool, why) => {
      if (note) window.clearTimeout(note.timer);
      note = { key: latest ? keyOf(latest) : shown, timer: window.setTimeout(clear, NOTE_MS) };
      el.classList.add("ed-hint-note");
      shown = `note\n${tool}\n${why}`;
      words.replaceChildren(h("b", { className: "ed-hint-tool", textContent: tool }), ` · ${why}`);
    },
  };
}
