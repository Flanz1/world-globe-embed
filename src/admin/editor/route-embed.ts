/** The Route tool's Embed code dialog (route-tool.ts): the iframe for a saved route's kind, every route of the slot, or the route's map. */
import { escapeHtml } from "../../shared/page.ts";
import { EMBED_FRAME_STYLE } from "../../shared/embed.ts";
import { routeKindInfo, type RouteFeature } from "../../shared/routes.ts";
import { SITE, copyText, h } from "../dom.ts";
import { modal } from "../region-dialogs.ts";
import type { RouteToolOptions } from "./route-tool.ts";

export interface RouteEmbedOptions {
  o: RouteToolOptions;
}

export interface RouteEmbed {
  embedDialog: (f: RouteFeature) => void;
}

export function createRouteEmbed(host: RouteEmbedOptions): RouteEmbed {
  const { o } = host;
  /** Embed code for a saved route: its kind, every route, or its map (which shows its pins and routes). */
  function embedDialog(f: RouteFeature): void {
    const slot = o.slot;
    const m = modal(`Embed “${f.properties.name}”`, "embed-dlg");
    const kind = routeKindInfo(f.properties.kind);
    const home = f.properties.region;
    const options: [string, string, string][] = [
      ["kind", `${kind.label} routes (?routes=${kind.id})`, `routes=${kind.id}`],
      ["all", "Every route of the slot (?routes=1)", "routes=1"],
      ...(home ? [["map", `Its map's pins and routes (?pins=${home})`, `pins=${home}`] as [string, string, string]] : []),
    ];
    const radios = options.map(([id, , q], i) => ({ q, box: h("input", { type: "radio", name: "route-embed", value: id, checked: i === 0 }) }));
    const code = h("textarea", { className: "code", readOnly: true, rows: 5, spellcheck: false, ariaLabel: "Embed code" });
    const copied = h("span", { className: "ok small", role: "status" });
    const update = () => {
      const q = radios.find((r) => r.box.checked)?.q ?? "routes=1";
      const url = new URL(`v/${encodeURIComponent(slot)}/?${q}`, SITE);
      code.value =
        `<iframe src="${escapeHtml(url.href.replace(/%2C/gi, ","))}" width="100%" height="480" style="${EMBED_FRAME_STYLE}" ` +
        `loading="lazy" allow="fullscreen" title="${escapeHtml(`${f.properties.name} (${slot})`)}"></iframe>`;
      copied.textContent = "";
    };
    for (const r of radios) r.box.addEventListener("change", update);
    m.body.append(
      h("fieldset", { className: "rt-embed-opts" }, h("legend", { textContent: "Show" }), ...options.map(([, label], i) => h("label", { className: "check" }, radios[i].box, label))),
      code,
      h("p", { className: "muted small", textContent: "The map's own embed shows its routes too. Add &routes=… to any embed of this slot. New and changed routes show up in embeds after the next deploy." }),
    );
    m.foot.append(copied, h("button", { type: "button", textContent: "Copy embed code", onclick: () => copyText(code.value, copied, code) }));
    update();
  }

  return { embedDialog };
}
