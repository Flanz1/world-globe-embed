# Matching the Obsidian theme

The embed's buttons, legend, pin and region cards and ruler panel have their own colours (the map, regions and pins
never change). They come from, strongest first:

1. **The embed URL.** `theme=dark` or `theme=light` pins the mode; `accent`, `panel` and `text` (hex, `#` written as
   `%23`) pin single colours. The region *Embed code…* dialog has *Colours* and *Own accent colour* for this.
2. **The page around the embed**, with the script below. The embed then uses the Obsidian theme's own background,
   text and accent colours and switches the moment the reader toggles light/dark.
3. **The reader's light/dark setting** (`prefers-color-scheme`). This is what embeds do without 1 or 2.

## The publish.js snippet

Obsidian Publish runs a `publish.js` file from the vault root on every page, **only on sites with a custom domain**.
Add this to it (create the file if there isn't one) and publish it:

```js
// World globe embeds: send the Obsidian theme's colours to every embed on the page.
(() => {
  const EMBED = "https://editor.garmeley.com"; // where the embeds are hosted, no trailing slash
  const probe = document.createElement("span");
  probe.style.display = "none";
  const colour = (name) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color; // "rgb(r, g, b)"
  };
  const theme = () => {
    document.body.append(probe);
    const msg = {
      type: "wge-theme",
      theme: document.body.classList.contains("theme-light") ? "light" : "dark",
      panel: colour("--background-primary"),
      text: colour("--text-normal"),
      accent: colour("--interactive-accent"),
    };
    probe.remove();
    return msg;
  };
  const sendAll = () => {
    for (const f of document.querySelectorAll("iframe")) {
      if (f.src.startsWith(EMBED + "/")) f.contentWindow?.postMessage(theme(), EMBED);
    }
  };
  // Light/dark toggle: Obsidian swaps theme-light / theme-dark on <body>.
  new MutationObserver(sendAll).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // Each embed asks once when it loads (notes open without a full page load, and embeds load lazily).
  addEventListener("message", (e) => {
    if (e.origin === EMBED && e.data?.type === "wge-theme-request") e.source?.postMessage(theme(), EMBED);
  });
  sendAll();
})();
```

To keep Obsidian's mode but not its colours, send only `type` and `theme`. To keep the embed's own (Rosé Pine) accent, leave out
`accent`.

## The message

`{ type: "wge-theme", theme?: "dark" | "light", panel?, text?, accent? }`, colours as `#rrggbb` or `rgb()`. The embed
accepts it from any page that frames it (it only changes colours), checks every field, and ignores anything the URL
already pins (with `theme=` pinned it takes only `accent`). On load the embed posts `{ type: "wge-theme-request" }` to
its parent. Code: `src/shared/embed-theme.ts` (parsing, tokens) and `src/viewer/boot.ts` (applying them).

## Transparent background

Browsers keep an iframe transparent only when its colour scheme matches the page's. The embed allows both, so this
normally just works; if a white or black box shows around the globe, set `bg` to the theme's background colour (see the
[user manual](manual.md#embedding-in-obsidian-publish)).
