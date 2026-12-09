# Matching the wiki's theme

The wiki is a [Quartz](https://quartz.jzhao.xyz/) site. Its source, and its theme in `quartz/styles/custom.scss`,
are in the public repository [LoopSimon/Garmeley](https://github.com/LoopSimon/Garmeley). We only read that repository:
nothing here opens pull requests or issues there.

The embed's buttons, legend, pin and region cards and ruler panel have their own colours (the map, regions and pins
never change). They come from, strongest first:

1. **The embed URL.** `theme=dark` or `theme=light` pins the mode; `accent`, `panel` and `text` (hex, `#` written as
   `%23`) pin single colours. The region *Embed code…* dialog has *Colours* and *Own accent colour* for this.
2. **The page around the embed**, if it sends a `wge-theme` message (below). The wiki doesn't; any other host page may.
3. **The reader's light/dark setting** (`prefers-color-scheme`), with **the wiki's own colours**. This is what an
   embed on the wiki uses.

## The wiki's colours, kept in step

The defaults in step 3 come from the wiki's stylesheet rather than being written by hand, so they follow the wiki
through a redesign:

- [`scripts/sync-wiki-theme.mjs`](../scripts/sync-wiki-theme.mjs) fetches `quartz/styles/custom.scss` from the wiki's
  default branch (at the last commit that changed it) and writes
  [`src/shared/wiki-theme.gen.ts`](../src/shared/wiki-theme.gen.ts), which records that commit.
  [`src/shared/embed-theme.ts`](../src/shared/embed-theme.ts) builds its DARK and LIGHT tokens from it. The build
  never fetches anything; the generated file is committed.
- It reads **roles**, not palette names, for light (`:root`, `[saved-theme="light"]`) and dark
  (`[saved-theme="dark"]`), following `var()` chains in that mode and then in the rules for both modes
  ([`scripts/lib/wiki-theme.mjs`](../scripts/lib/wiki-theme.mjs)):

  | Embed token | Wiki variable (fallbacks) |
  | --- | --- |
  | panel (`--wge-bg`) | `--background-primary` (Quartz's `--light`) |
  | text (`--wge-on`) | `--text-normal` (`--dark`, `--darkgray`) |
  | accent (`--wge-accent`) | `--interactive-accent` (`--secondary`) |
  | on-accent (`--wge-on-accent`) | the darkest background, dark mode's `--background-secondary`, while it reaches 4.5:1 on the accent; otherwise the mode's panel or text, whichever contrasts more |

  Colours may be hex, `rgb()` or `hsl()`.
- The **wiki-theme workflow** ([`.github/workflows/wiki-theme.yml`](../.github/workflows/wiki-theme.yml)) runs it
  daily. When the colours change it opens, or updates, one pull request, "Sync embed theme from the wiki (Garmeley
  &lt;commit&gt;)", on the branch `bot/wiki-theme`, with the colour changes in its body, and starts the checks on it.
  Marko merges it when the checks are green and the embeds look right; nothing merges it automatically. While it is
  open, a later change adds a commit to it; when the wiki's colours match main again, the run closes it.
- When the stylesheet can't be fetched or a role can't be read (likely while the wiki is being redesigned), the
  generated file stays as it is and the workflow opens, or comments on, a "Wiki theme sync failed" issue saying what
  is missing. The next run that reads the colours closes it.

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

**The one gap.** An embed follows the reader's system light/dark setting. Quartz's own toggle can override that for
the wiki page, and the embed can't see the toggle, so a reader who switches the wiki against their system setting
sees embeds in the other mode. Closing it needs a script on the wiki that sends the message below when the toggle
changes; that is the wiki's side, which we leave alone.

The admin page's default colour scheme (`DEFAULT_SCHEME` and `DEFAULT_SEED` in `src/shared/hct.ts`, the static copy
in `src/admin/css/tokens.css`) is also Rosé Pine but is not generated: it is a hand-mapped palette of 29 roles in two
modes, far more than the three roles the wiki sync reads, and `DEFAULT_SEED` also marks accounts that never picked a
colour. It stays as it is.

## The message

Any page that frames an embed may send it its theme:
`{ type: "wge-theme", theme?: "dark" | "light", panel?, text?, accent? }`, colours as `#rrggbb` or `rgb()`. The embed
accepts it from any page that frames it (it only changes colours), checks every field, and ignores anything the URL
already pins (with `theme=` pinned it takes only `accent`). On load the embed posts `{ type: "wge-theme-request" }` to
its parent. Code: `src/shared/embed-theme.ts` (parsing, tokens) and `src/viewer/boot.ts` (applying them). The timeline
embed (`?embed`) sends the same request and takes the same message
([`fantasy-timeline/src/shared/embed-theme.ts`](https://github.com/Flanz1/fantasy-timeline/blob/master/src/shared/embed-theme.ts));
the four tokens are shared by name ([diagram 2](architecture/02-embed-contract.md)).

Until the wiki moved to Quartz, it was an Obsidian Publish site whose `publish.js` sent this message to every globe
and timeline frame. That snippet is in the
[last version of this page under its old name](https://github.com/Flanz1/world-globe-embed/blob/b5f1ae9/docs/obsidian-theme.md#the-publishjs-snippet),
as an example for a host page that wants to.

## Transparent background

Browsers keep an iframe transparent only when its colour scheme matches the page's. The embed allows both, so this
normally just works; if a white or black box shows around the globe, set `bg` to the theme's background colour (see the
[user manual](manual.md#embedding-in-the-wiki)).
