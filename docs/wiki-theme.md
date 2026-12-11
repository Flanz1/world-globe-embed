# Matching the wiki's theme

The wiki is a [Quartz](https://quartz.jzhao.xyz/) site. Its source, and its theme in `quartz/styles/custom.scss`,
are in the public repository [LoopSimon/Garmeley](https://github.com/LoopSimon/Garmeley). We only read that repository:
nothing here opens pull requests or issues there.

The embed's buttons, legend, pin and region cards and ruler panel have their own colours (the map, regions and pins
never change). They come from, strongest first:

1. **The embed URL.** `theme=dark` or `theme=light` pins the mode; `accent`, `panel` and `text` (hex, `#` written as
   `%23`) pin single colours. The region *Embed code…* dialog has *Colours* and *Own accent colour* for this. A colour
   pinned in the URL always wins, so an embed with `accent=` ignores the accent a reader picked on the wiki.
2. **The page around the embed**, by a `wge-theme` message (below). **The wiki sends it**, and so may any other host
   page. With `theme=` pinned the embed takes only `accent` from it.
3. **The bundled defaults**: the reader's light/dark setting (`prefers-color-scheme`) with **the wiki's own colours**,
   generated from its stylesheet (next section). This is what an embed shows on a host that sends nothing, and on the
   wiki until its message arrives (first paint, or a frame that never asked).

The same order applies to the timeline embed ([design-core.md](design-core.md#embeds-and-theme)).

## What the wiki sends

The wiki's `wiki-theme` plugin (`.quartz-plugins/wiki-theme/src/client.ts` in LoopSimon/Garmeley) posts
`{ type: "wge-theme", theme, panel, text, accent }` to the globe and timeline iframes on its pages:

| Field | Value |
| --- | --- |
| `theme` | the mode showing, `light` or `dark`, so Quartz's own toggle (and *Mode* in its colour theme menu) is followed |
| `panel` | the page's `surface-container-low` (its card colour) |
| `text` | `on-surface` |
| `accent` | `primary`, so the accent a reader picks in the wiki's colour theme menu reaches the embeds |

The values are read from the page's resolved `--md-sys-color-*` properties at that moment. It posts when an embed asks
(`wge-theme-request`, which every embed sends as it loads), on Quartz's `themechange`, when the reader picks an accent
and after every in-page navigation (`nav`). A message goes only to an embed that has asked, addressed to the origin it
asked from (never `"*"`); any frame on the page may ask, so a timeline hosted elsewhere gets the theme too.

## The wiki's colours, kept in step

The defaults in step 3 come from the wiki's stylesheet rather than being written by hand, so they follow the wiki
through a redesign:

- [`scripts/sync-wiki-theme.mjs`](../scripts/sync-wiki-theme.mjs) fetches `quartz/styles/custom.scss` from the wiki's
  default branch (at the last commit that changed it) and writes
  [`src/shared/wiki-theme.gen.ts`](../src/shared/wiki-theme.gen.ts), which records that commit
  (`WIKI_THEME_COMMIT`). [`src/shared/embed-theme.ts`](../src/shared/embed-theme.ts) builds its DARK and LIGHT tokens
  from it. The build never fetches anything; the generated file is committed.
- It reads **roles**, not palette names, as the stylesheet declares them today. The Material roles
  (`--md-sys-color-*`) are written once, as the `light` and `dark` Sass mixins, and included for the page root:
  `html:root` and `html:root[saved-theme="light"]` (light), `html:root[saved-theme="dark"]` (dark), and under
  `prefers-color-scheme: dark` while no theme is saved. The role aliases then point at them
  (`--background-primary: #{role(surface)}`, where `role(x)` is Sass for `var(--md-sys-color-x)`). The sync expands the
  mixins for the modes that include them, resolves `#{role(…)}` and follows `var()` chains in that mode and then in the
  rules for both modes ([`scripts/lib/wiki-theme.mjs`](../scripts/lib/wiki-theme.mjs)):

  | Embed token | Wiki variable (fallbacks) | Role it resolves to today |
  | --- | --- | --- |
  | panel (`--wge-bg`) | `--background-primary` (Quartz's `--light`) | `surface` |
  | text (`--wge-on`) | `--text-normal` (`--dark`, `--darkgray`) | `on-surface` |
  | accent (`--wge-accent`) | `--interactive-accent` (`--secondary`) | `primary` |
  | on-accent (`--wge-on-accent`) | the darkest background, dark mode's `--background-secondary`, while it reaches 4.5:1 on the accent; otherwise the mode's panel or text, whichever contrasts more | derived, not a role |

  Colours may be hex, `rgb()` or `hsl()`.
- **The fallback panel is the page `surface`; the live panel is `surface-container-low`.** The generated panel is
  `--background-primary`, the colour of the wiki's page, while the message above sends the card colour. A host-less embed
  therefore sits one tone from a live one on the same page, and text contrast has to hold on both. To make them match,
  the sync would read the card colour for the panel (`--background-secondary`, also `surface-container-low`) instead;
  whichever way it goes, change this paragraph with it.
- The **wiki-theme workflow** ([`.github/workflows/wiki-theme.yml`](../.github/workflows/wiki-theme.yml)) runs it
  daily. When the colours change it opens, or updates, one pull request, "Sync embed theme from the wiki (Garmeley
  &lt;commit&gt;)", on the branch `bot/wiki-theme`, with the colour changes in its body, and starts the checks on it.
  Marko merges it when the checks are green and the embeds look right; nothing merges it automatically. While it is
  open, a later change adds a commit to it; when the wiki's colours match main again, the run closes it.
- When the stylesheet can't be fetched or a role can't be read (a redesign, or a form of Sass the reader doesn't know
  yet), the generated file stays as it is and the workflow opens, or comments on, a "Wiki theme sync failed" issue
  saying what is missing. The next run that reads the colours closes it. Until then the defaults are those of the last
  commit that was read, so a failed run is how the defaults go out of date. Compare `WIKI_THEME_COMMIT` with the wiki's
  latest commit on `custom.scss`, or run `--check`, to see whether they are current.
- The generated file is checked by `tests/wiki-theme.test.ts`: four `#rrggbb` per mode, the text on the accent picked
  by the rule above, and the embed's tokens built from it. The exact colours of the first sync are checked only while
  it still records that wiki commit (`6a0ea24`), so the bot's pull request can bring new ones.
  `tests/embed-theme.test.ts` still asks for readable defaults (text 7:1 on the panel, text on the accent 4.5:1, the
  accent 3:1 on the panel): a redesign below that fails the bot's pull request, which then needs a look before merging.
- fantasy-timeline runs the same generator and workflow for its own embed (hand-kept copies, ported in
  [fantasy-timeline#67](https://github.com/Flanz1/fantasy-timeline/pull/67); see "Hand-kept copies" in
  [diagram 2](architecture/02-embed-contract.md)), writing a stylesheet instead of a module.

To run it by hand: `node scripts/sync-wiki-theme.mjs` (it needs no dependencies), or `--scss <file>` with a local copy
of the stylesheet, and `--check` to compare without writing.

**Hosts that send nothing.** A page that frames an embed and sends no message gets the reader's system light/dark
setting and the bundled colours. If that page lets readers override its own mode (as Quartz's toggle does), the embed
can't see the override and shows the other mode; the host closes the gap by sending `wge-theme` when its mode changes.
The wiki already does.

The admin page's default colour scheme (`DEFAULT_SCHEME` and `DEFAULT_SEED` in `src/shared/hct.ts`, the static copy
in `src/admin/css/tokens.css`) is also Rosé Pine but is not generated: it is a hand-mapped palette of 29 roles in two
modes, far more than the three roles the wiki sync reads, and `DEFAULT_SEED` also marks accounts that never picked a
colour. It stays as it is. The wiki copies it by hand ([design-core.md](design-core.md#colour)).

## The message

Any page that frames an embed may send it its theme:
`{ type: "wge-theme", theme?: "dark" | "light", panel?, text?, accent? }`, colours as `#rrggbb` or `rgb()`. The embed
accepts it from any page that frames it (it only changes colours), checks every field, and ignores anything the URL
already pins (with `theme=` pinned it takes only `accent`). On load the embed posts `{ type: "wge-theme-request" }` to
its parent. Code: `src/shared/embed-theme.ts` (parsing, tokens) and `src/viewer/boot.ts` (applying them). The timeline
embed (`?embed`) sends the same request and takes the same message
([`fantasy-timeline/src/shared/embed-theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/embed-theme.ts));
the four tokens are shared by name ([diagram 2](architecture/02-embed-contract.md)).

Before the wiki moved to Quartz, it was an Obsidian Publish site whose `publish.js` sent this message. That snippet is
in the
[last version of this page under its old name](https://github.com/Flanz1/world-globe-embed/blob/b5f1ae9/docs/obsidian-theme.md#the-publishjs-snippet),
as an example for a host page that wants to send its own.

## Transparent background

Browsers keep an iframe transparent only when its colour scheme matches the page's. The embed allows both, so this
normally just works; if a white or black box shows around the globe, set `bg` to the theme's background colour (see the
[user manual](manual.md#embedding-in-the-wiki)).
