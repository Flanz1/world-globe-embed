/** The editor's part badges (render.ts): each part's colour, the numbered badges with their padlocks, and which badge a click hits. */
import type { Position } from "../../shared/geo.ts";
import { partColours } from "../../shared/region-paint.ts";
import { partAnchor, type Parts } from "./model.ts";
import type { EditorCtx } from "./ctx.ts";

export interface RenderBadges {
  clearBadges: () => void;
  drawBadges: (offs: number[]) => void;
  hitBadge: (x: number, y: number) => number;
  partColour: (p: number) => string;
}

export function createRenderBadges(c: EditorCtx): RenderBadges {
  const { hist, wx, sx, nearest, sy, parts, size, tsel } = c;
  const g = c.mainCtx;
  /** Each part's colour, worked out once per change of the colours or the parts (badges ask for it per part per frame). */
  let colours: { color: string; legend: unknown; styles: unknown; n: number; at: string[] } | null = null;
  /** The colour part p is drawn in. */
  const partColour = (p: number): string => {
    const st = hist.state;
    if (!colours || colours.color !== st.props.color || colours.legend !== st.props.legend || colours.styles !== st.styles || colours.n !== st.parts.length) {
      colours = { color: st.props.color, legend: st.props.legend, styles: st.styles, n: st.parts.length, at: partColours({ color: st.props.color, legend: st.props.legend, parts: st.styles }, st.parts.length) };
    }
    return colours.at[p] ?? st.props.color;
  };
  // Badge positions, recomputed only when the parts change (not on every pan or hover), and then only for the parts that did.
  let anchors: { parts: Parts | null; at: (Position | null)[] } = { parts: null, at: [] };
  /** Where a part's badge goes, by its outer ring (rings are never edited in place), with the holes it was worked out with. */
  const anchorOf = new WeakMap<Position[], { holes: Position[][]; at: Position | null }>();
  function anchor(rings: Position[][]): Position | null {
    const [outer, ...holes] = rings;
    if (!outer) return null;
    let a = anchorOf.get(outer);
    if (!a || a.holes.length !== holes.length || holes.some((ring, r) => ring !== a!.holes[r])) anchorOf.set(outer, (a = { holes, at: partAnchor(rings) }));
    return a.at;
  }
  /** Badge positions as last drawn (none when badges aren't shown), for clicking them. */
  let badgeAt: (Position | null)[] = [];
  /** No badges this frame: none to click. */
  function clearBadges(): void {
    badgeAt = [];
  }
  function hitBadge(x: number, y: number): number {
    // badgeAt is empty when no badges are drawn; a single part has one when it is locked.
    if (c.simp.preview) return -1;
    const cl = wx(x);
    for (let p = badgeAt.length - 1; p >= 0; p--) {
      const a = badgeAt[p];
      if (a && Math.hypot(sx(nearest(a[0], cl)) - x, sy(a[1]) - y) <= 12) return p;
    }
    return -1;
  }
  /** A small padlock (locked part) centred at x, y, on the badge's top-right. */
  function drawLock(x: number, y: number): void {
    g.save();
    g.beginPath();
    g.arc(x, y, 7.5, 0, Math.PI * 2);
    g.fillStyle = "#ffd400";
    g.fill();
    g.strokeStyle = "rgba(20,18,14,.9)";
    g.lineWidth = 1.5;
    g.stroke();
    // Shackle and body.
    g.beginPath();
    g.arc(x, y - 1.5, 2.3, Math.PI, 0);
    g.stroke();
    g.fillStyle = "rgba(20,18,14,.9)";
    g.fillRect(x - 3.5, y - 1.5, 7, 5);
    g.restore();
  }
  /** Numbered badges ("1", "2", …) on each part, matching the Parts list in the side panel. */
  function drawBadges(offs: number[]): void {
    if (anchors.parts !== parts()) anchors = { parts: parts(), at: parts().map(anchor) };
    badgeAt = anchors.at;
    const { w, h: hh } = size();
    g.save();
    g.textAlign = "center";
    g.textBaseline = "middle";
    anchors.at.forEach((a, p) => {
      if (!a) return;
      const hot = p === tsel.hoverPart || p === tsel.selPart;
      const r = hot ? 14 : 11;
      const fill = partColour(p);
      g.font = `600 ${hot ? 13 : 11}px system-ui, sans-serif`;
      for (const off of offs) {
        const x = sx(a[0] + off);
        const y = sy(a[1]);
        if (x < -r || x > w + r || y < -r || y > hh + r) continue;
        // A dark chip with a ring in the part's colour reads on any fill and any map.
        g.beginPath();
        g.arc(x, y, r, 0, Math.PI * 2);
        // The selected part's badge is filled with its colour.
        g.fillStyle = p === tsel.selPart ? fill : "rgba(20,18,14,.85)";
        g.fill();
        g.lineWidth = hot ? 3.5 : 2.5;
        g.strokeStyle = hot ? "#fff" : fill;
        g.stroke();
        g.fillStyle = "#fff";
        if (p === tsel.selPart) {
          g.lineWidth = 3;
          g.strokeStyle = "rgba(0,0,0,.7)";
          g.strokeText(String(p + 1), x, y + 0.5);
        }
        g.fillText(String(p + 1), x, y + 0.5);
        if (hist.state.locked[p] !== false) drawLock(x + r * 0.8, y - r * 0.8);
      }
    });
    g.restore();
  }

  return { clearBadges, drawBadges, hitBadge, partColour };
}
