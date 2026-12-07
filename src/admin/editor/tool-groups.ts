/**
 * The editor's 15 tools and how the palette groups them (pure: no DOM, so it is unit-tested).
 *
 * Select first on its own, then four named groups. A tool that needs something first answers `toolWhy` with the reason
 * (the same words the tool itself uses when it refuses); an empty string means it can be used now. The conditions are
 * the ones the tools already check in editor.ts, comments.ts and the pin and route tools: nothing here adds a rule.
 */

export type ToolKey =
  | "select" | "polygon" | "freehand" | "fill" | "part"
  | "cut" | "split" | "combine" | "extend" | "border"
  | "simplify" | "smooth"
  | "pin" | "route" | "comment";

export type GroupKey = "draw" | "reshape" | "tidy" | "place";

export interface ToolGroup {
  key: GroupKey;
  /** The heading (desktop) and the tab (phone). */
  title: string;
  tools: readonly ToolKey[];
}

export const GROUPS: readonly ToolGroup[] = [
  { key: "draw", title: "Draw", tools: ["polygon", "freehand", "fill", "part"] },
  { key: "reshape", title: "Reshape", tools: ["cut", "split", "combine", "extend", "border"] },
  { key: "tidy", title: "Tidy", tools: ["simplify", "smooth"] },
  { key: "place", title: "Place", tools: ["pin", "route", "comment"] },
];

/** Every tool in palette order: Select, then each group's tools. */
export const TOOL_ORDER: readonly ToolKey[] = ["select", ...GROUPS.flatMap((g) => g.tools)];

/** The group a tool lives in; Select belongs to none (the phone shows it in every group). */
export function groupOf(tool: ToolKey): GroupKey | null {
  return GROUPS.find((g) => g.tools.includes(tool))?.key ?? null;
}

/** The tool the palette shows as the current one: a placing tool, else a shape tool (Cut, Split, Border, Extend), else the drawing tool. */
export function activeTool(o: { pin: boolean; route: boolean; comment: boolean; tool: "select" | "polygon" | "freehand" | "fill"; target: string }): ToolKey {
  if (o.comment) return "comment";
  if (o.pin) return "pin";
  if (o.route) return "route";
  if (o.tool === "polygon" || o.tool === "freehand") {
    if (o.target === "cut" || o.target === "split" || o.target === "border" || o.target === "extend") return o.target;
  }
  return o.tool;
}

/** What the palette needs to know to dim tools. */
export interface ToolFacts {
  /** Parts drawn so far. */
  parts: number;
  /** Whether a part is selected. */
  selected: boolean;
  /** Parts picked together with Shift+click. */
  picked: number;
  /** Whether the map exists on GitHub yet (pins and routes belong to a saved map). Editing several maps together counts as saved. */
  saved: boolean;
}

const FIRST = "Draw a part first";

/** Why a tool can't be used right now, or "" when it can. Pin, Route and Comment are told in `commentWhy` (comments.ts sets its own). */
export function toolWhy(tool: ToolKey, f: ToolFacts): string {
  switch (tool) {
    case "cut":
      return f.parts ? "" : `${FIRST}, then cut it.`;
    case "split":
      return f.parts ? "" : `${FIRST}, then split it.`;
    case "border":
      return f.parts ? "" : `${FIRST}, then draw province borders in it.`;
    case "extend":
      return f.parts ? "" : `${FIRST}, then extend it.`;
    case "combine":
      if (f.parts < 2) return "Combine needs at least two parts.";
      // With exactly two parts, Combine takes both; otherwise one part selected or two or more picked.
      return f.picked >= 2 || f.selected || f.parts === 2 ? "" : "Pick the parts to combine first: click one, then Shift+click the others.";
    case "simplify":
      return f.parts ? "" : `${FIRST}, then simplify it.`;
    case "smooth":
      return f.parts ? "" : `${FIRST}, then smooth it.`;
    case "pin":
      return f.saved ? "" : "Save the map first: a pin belongs to a saved map.";
    case "route":
      return f.saved ? "" : "Save the map first: a route belongs to a saved map.";
    default:
      return "";
  }
}

/** The tooltip of a dimmed tool: its name and key, then why. */
export function dimTitle(name: string, key: string, why: string): string {
  return `${name}${key ? ` (${key})` : ""}: ${why}`;
}

/** Whether two sets of facts dim the same tools (so a frame that changed nothing touches no DOM). */
export function sameFacts(a: ToolFacts, b: ToolFacts): boolean {
  return a.parts === b.parts && a.selected === b.selected && a.picked === b.picked && a.saved === b.saved;
}

/**
 * The next tool for an arrow key, over the tools that are visible. Left / Right step through them in order (and stop at
 * the ends); Up / Down jump to the nearest tool in the row above or below, by the tool's centre. `rects` are the
 * visible tools' boxes in palette order. Home / End go to the first / last. Returns the index to focus, or -1 for none.
 */
export function arrowTarget(rects: readonly { x: number; y: number; w: number; h: number }[], from: number, key: string): number {
  const n = rects.length;
  if (!n || from < 0 || from >= n) return -1;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  if (key === "ArrowLeft") return Math.max(0, from - 1);
  if (key === "ArrowRight") return Math.min(n - 1, from + 1);
  if (key !== "ArrowUp" && key !== "ArrowDown") return -1;
  const here = rects[from];
  const cx = here.x + here.w / 2;
  const dir = key === "ArrowDown" ? 1 : -1;
  // The nearest row in that direction (a row is a different vertical centre), then the tool closest across in it.
  const cy = here.y + here.h / 2;
  let rowY: number | null = null;
  for (const r of rects) {
    const y = r.y + r.h / 2;
    if ((y - cy) * dir > here.h / 2 && (rowY === null || (y - rowY) * dir < 0)) rowY = y;
  }
  if (rowY === null) return from;
  let best = from;
  let bestD = Infinity;
  rects.forEach((r, i) => {
    if (Math.abs(r.y + r.h / 2 - rowY) > here.h / 4) return;
    const d = Math.abs(r.x + r.w / 2 - cx);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}
