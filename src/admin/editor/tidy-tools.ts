/** The Tidy tools on the whole region: Simplify (previewed while its panel is open, then one undo step) and Smooth. */
import { MAX_VERTICES, WARN_VERTICES } from "../../shared/geo.ts";
import { countVertices, ringProblem, simplifyParts, smoothParts, type Parts } from "./model.ts";
import type { ViewState } from "./view-state.ts";

export interface SimplifyState {
  /** The simplified parts shown while the Simplify panel is open (null when it is closed). */
  preview: Parts | null;
}

export function createSimplifyState(): SimplifyState {
  return { preview: null };
}

export interface TidyToolsHost {
  ky: number;
  simplifyBtn: HTMLButtonElement;
  simpRange: HTMLInputElement;
  simpInfo: HTMLSpanElement;
  simpPanel: HTMLDivElement;
  cam: ViewState;
  simp: SimplifyState;
  parts: () => Parts;
  setParts: (label: string, next: Parts) => void;
  setMsg: (text: string, kind?: "muted" | "error" | "ok") => void;
  draw: () => void;
  changed: () => void;
}

export function createTidyTools(host: TidyToolsHost) {
  const { ky, simplifyBtn, simpRange, simpInfo, simpPanel, cam, simp, parts, setParts, setMsg, draw, changed } = host;
  const simplifyTol = () => 0.001 * Math.pow(3000, Number(simpRange.value) / 100);
  function toggleSimplify(show = simpPanel.hidden): void {
    simpPanel.hidden = !show;
    simplifyBtn.setAttribute("aria-pressed", String(show));
    simp.preview = show ? simplifyParts(parts(), simplifyTol(), ky).parts : null;
    if (show) updateSimplify();
    draw();
  }
  function updateSimplify(): void {
    const res = simplifyParts(parts(), simplifyTol(), ky);
    simp.preview = res.parts;
    simpInfo.textContent = `${countVertices(parts()).toLocaleString()} → ${countVertices(res.parts).toLocaleString()} vertices (tolerance ≈ ${(simplifyTol() * cam.view.k).toFixed(1)} px at this zoom)${res.kept ? ` · ${res.kept} ring(s) kept as they were, simplifying them would make them cross` : ""}`;
    draw();
  }
  simpRange.addEventListener("input", updateSimplify);
  function applySimplify(): void {
    const res = simplifyParts(parts(), simplifyTol(), ky);
    const before = countVertices(parts());
    setParts("Simplify", res.parts);
    toggleSimplify(false);
    setMsg(`Simplified: ${before} → ${countVertices(res.parts)} vertices.`, "ok");
    changed();
  }
  function smooth(): void {
    if (!parts().length) return;
    const next = smoothParts(parts());
    if (!next) return setMsg(`Smoothing would go over the ${MAX_VERTICES.toLocaleString()}-vertex limit.`, "error");
    const prob = ringProblem(next);
    if (prob) return setMsg(`Can't smooth: ${prob.message.toLowerCase()}`, "error");
    setParts("Smooth", next);
    const n = countVertices(next);
    setMsg(`Smoothed: ${n.toLocaleString()} vertices.${n >= WARN_VERTICES ? ` Close to the ${MAX_VERTICES.toLocaleString()} limit.` : ""}`, n >= WARN_VERTICES ? "error" : "ok");
    changed();
  }
  return { toggleSimplify, applySimplify, smooth };
}
