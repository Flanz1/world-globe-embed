# Design guide

How the admin page, the map and pin editors and the embed should look and behave. New UI follows these rules;
the design review checks plans and PRs against them.

## Principles
- **Calm and familiar.** One look across tabs: the same feature has the same name, control and place everywhere.
- **The embed stays simple.** No settings in `/v/<slot>/`; only the small corner buttons (lock, ruler, view, grid,
  fullscreen) and the legend. Slot settings live in the admin preview dialog, saved with *Save to slot*. The embed's
  UI colours come from the URL (`theme`, `accent`, `panel`, `text`) or the page around it, never from a control.
- **Always live.** No static image exports of maps: an embed must keep following the map.
- **Works at 375 px.** Nothing on the admin page scrolls sideways at phone width.

## Colours and type
- Material You (M3) colour roles, built in our own CSS (never @material/web). Every UI colour uses a role token from
  `src/admin/admin.css` `:root`: `--md-sys-color-primary`, `on-primary`, `primary-container`, `on-primary-container`,
  `secondary(-container)`, `on-secondary(-container)`, `surface`, `surface-container-lowest|low|(none)|high|highest`,
  `on-surface`, `on-surface-variant`, `outline`, `outline-variant`, `error(-container)`, `on-error(-container)`, plus
  project roles `--app-warn(-container)`, `--app-on-warn(-container)`, `--app-ok`. Values come from `schemeFromSeed()`
  in `src/shared/hct.ts` (default seed Gold #8a6a1f); never hard-code a UI colour or add a `var()` fallback.
- Old names (`--bg --fg --muted --card --line --accent --err --ok --warn`) are aliases for one release only: don't use
  them in new rules.
- Where things sit: page `surface`; header and editor toolbar `surface-container`; cards `surface-container-low`
  (with an `outline-variant` hairline); items inside cards `surface-container-high`; dialogs and floating panels
  `surface-container-high`; menus `surface-container`. Selected/pressed = `secondary-container` + a tick or outline.
- Themes: light/dark follow the system; `[data-theme=light|dark]` on `<html>` overrides it. Each account picks its
  own accent seed (header swatch menu: 8 presets + Custom…) and mode (sun/moon button; System in the menu), saved
  per account via the Worker `/prefs` (#135). Map, pin and base map colours are never themed; the embed's UI follows its own theme (see Embed).
- Map/canvas backgrounds use `--app-map-bg` (#14120f) in both themes. Map, pin and base map colours are data.
- Native controls follow the accent (`accent-color`).
- System UI font. Text 15 px; buttons and labels 13–14 px weight 500; tiny hints 12 px (`.small`). Card titles
  16 px, dialog titles 20 px, weight 600.
- Contrast WCAG AA (tests/theme.test.ts checks every on-colour). Never show state by colour alone.

## Spacing and shape
- Gaps: 4 px inside a control group, 6–8 px between buttons, 10–12 px between rows, 16 px between cards.
- Radius: 16 px cards, 12 px nested boxes (map cards, folders, panels), 8 px text fields, thumbnails and menus,
  28 px dialogs (16 px for the full-screen editor), buttons are pills.

## Buttons
- **Filled** (plain `<button>`, primary): one per view, the main action (Save, Upload, New map, Place a pin).
- **Tonal** (`.tonal`, secondary-container; primary-container inside map cards): Edit-type actions on an item.
- **Outlined** (`.ghost`): the default for everything else.
- **Text** (`.text`): low emphasis: More…, Recently deleted…, and all folder-head actions.
- **Danger**: `ghost danger` (error text) in rows; filled `danger` only in the confirm dialog.
- Sizes: 40 px; 32 px in card rows, folder heads and the editor; 28 px `.tiny`. State layers: hover 8%, focus and
  pressed 10% of the content colour, plus the 2 px focus ring.
- **Pressed toggles** (tools, Snap, Grid, layer buttons) use `aria-pressed`, `secondary-container` and a tick, never
  the primary fill. The editor's drawing tools are one connected segmented button.
- **Button rows** sit flush left on one line. When there's no room, the row scrolls sideways inside itself; buttons
  never wrap their text and never push the page wider (#119).
- Rows with many actions keep the 2–3 common ones visible and put the rest in **More…** (a menu button, keyboard
  operable, Delete last and separated).
- Labels: verb first, sentence case. A trailing `…` means it opens a dialog or menu. `+ X` adds a thing to the list.
- **Copy embed code** copies straight away (slot cards, atlas). **Embed code…** opens the dialog (map cards, pins).
  Both names are allowed, by that rule.

## Names (use exactly these)
Map, base map, part, colour folder, pin, route, folder / subfolder, slot, embed code, *Suggest changes*,
*Recently deleted*, *Save to slot*, *Collapse all* / *Expand all*.
- A **map** is what a person draws and files: borders (its parts), pins and routes, in one editor and one folder tree.
  A **base map** is the image of the world the map is drawn on (the Base maps tab, *Upload base map…*, Warp).
  Never say *region* to a person; say *borders* or *parts* when the drawn outline itself is meant, and *base map*
  whenever the image is meant, so the two are never confused.
- Code, files and addresses keep the old names: a map is a `region` file (`content/regions/`, `?region=`,
  `properties.region`, permission ids, the `#regions` hash) and a base map is a `map` file (`content/maps/`, the
  `map` field, the `#maps` hash). Only what a person reads changes.

## Folder trees
Collapsible folders with an arrow and a count, *Collapse all* above the tree (#121, #123, #124). Maps: a list +
inspector. Rows are compact (swatch, name, badges, part count); picking a folder or a map shows its actions (and the
map card) in the inspector beside the list, a bottom sheet at 860 px and below (Close and Esc close it). Folder
actions sit in the inspector as a two-column grid, Delete last. Pins have no tree of their own: they belong to a map
and are listed in the map editor's Pins section.

## Touch
On `(pointer: coarse)` every control has a 44 px hit area (admin, editor, embed). The editor toolbar uses 40 px.

## Embed
- One `.rstack` panel column holds every "what's shown" panel: the legend (layers inside it), then pin filters.
  Background `var(--wge-panel)`; the ruler panel uses it too (#169).
- Colours: every embed UI colour is a `--wge-*` token from `src/shared/embed-theme.ts` (`--wge-panel`, `--wge-solid`
  for cards and tooltips, `--wge-chip` for labels, `--wge-on`, `--wge-muted`, `--wge-hover`, `--wge-line`,
  `--wge-accent`, `--wge-on-accent`, `--wge-pressed`, `--wge-off`). Never hard-code one. Dark is the old gold-on-brown
  look; light is its counterpart. `?theme=auto` (default) follows `prefers-color-scheme` until the page sends a
  `wge-theme` message ([obsidian-theme.md](obsidian-theme.md)). Things drawn on the map (pins, ruler line, highlight)
  keep their own colours.
- Placement: left edge, vertically centred at ≥768 px; top-left on phones; folds to a *Legend* button when the
  embed is under 300 px tall.
- Bottom-right is for the reader corner buttons only, with the hint above the buttons.
- Top-right is the locator inset (a 48–96 px globe on a `--wge-panel` card, the corner buttons' radius), informative and
  `pointer-events:none` while the view is locked; the ruler panel sits below it, and the legend column and map labels
  keep clear of it. It hides when the embed is under 320×240 or the buttons leave no room.
- Map labels: min 12 px, even-pixel size steps, tilt ≤ 70 deg. On a clash shrink one step, then slide (≤ 110 px),
  then fade. Labels avoid the legend column, corner buttons and pins (#162). Not done yet: clamp globe label centres
  inside the visible disc.

## Editor
- The drawing tools form one segmented button, followed by the [Pin][Comments] place-mode group. Pin and Comments use
  a shared popover at 768/1440 px and a bottom sheet at 375 px.
- Inspector (`sheet.ts`): a card floating over the map's right side on wide screens (folds to an icon strip: one
  button per tab, Embed code, Open), a bottom sheet (peek / half / full) at 860 px and below.
  - One header row: the tabs (icon and name) share it with Embed code and Fold. No visible "Inspector" title; the
    panel keeps it as its accessible name. The sheet shows the same row without Fold. Editing maps together there is
    no Embed code button at all.
  - With five tabs (the Pins and Routes tabs show when the map has pins or routes) only the open tab shows its name; the others are
    icon-only, keeping the name as hidden text and tooltip.
  - Tabs: **Map** (a plain form: Name, Id as one quiet line, Description, Dates and eras, then *Appearance* as one grouped block of
    rows: Fill, Part labels, National borders, label left and control right, at most one short help line; the
    *Slot · base map* line only at 1100 px and below, where the title bar's subtitle hides), **Parts**, **Pins** and
    **Legend** (everything that changes the embed's legend). "Layers" means only the stacking order of parts.
  - Parts: a toolbar that doesn't scroll (counts, Collapse all, + Colour, ?), then the colour folders. A part row is
    always one line: number badge, label field, small state icons (locked, label hidden, contested) with text
    alternatives; selecting a part never changes the list's height. A click on the row selects (Shift/Ctrl picks
    several); moving the keyboard into a row's label field selects that part too.
  - The dock, at the bottom of the Parts tab while a part is selected: its badge and name, colour menu (and Map menu
    editing together), Centre, Contested, Lock, Delete and the *Label shown in embed* switch. With several parts
    picked, the menus change all of them and the buttons act on the selected one. On the sheet the four buttons go
    icon-only and share a line with the switch; at peek the dock and the toolbar are hidden.
  - Footer line under the dock: short statistics (full sentence as the tooltip) and an overlaps chip ("2 overlaps")
    that only appears when there are overlaps and opens the list above it.
  - **Pins** (between Parts and Legend): the map's own pins (icon, name, kind) with a search field and a Select mode
    (bulk Move / Delete); the tab hides itself when the map has no pins. Other pins of the slot draw dimmed (45%) under
    the *Show other pins* switch.
  - Legend: Legend title, then foldable sections with a count and their own *+ Group* button (Map groups, This
    map's own switch). A group card's header holds its name, count, a *Shown when the embed opens*
    switch (named, with the full wording as its tooltip) and a ⋯ menu (Move up, Move down, Delete group).
  - Help text: one short hint or a *?* button; the detail lives in Help → How it works.
- The minimap (bottom left of the map): the globe preview with *Centre on map* and *Bigger globe* buttons.
- Forward/Back for parts live only on the map's *Layer order* bar (top left while a part is selected) and `]` / `[`;
  the bar stays while *Other maps* is open, and that panel opens below it.
- Toolbar labels (#163): drawing tools have labels; secondary tools are icon-only (title, `aria-label` and visually
  hidden text). Under 1600 px Undo/Redo/Snap go icon-only; under 1400 px Pin/Comments too. *Other maps* stays
  visible without scrolling at ≥1280 px. Counts on icon buttons are a small pill at the top right.
- Mode-specific options (e.g. Freehand *Open line*, #175) are chips at the map's top-left, not toolbar buttons.
- Opened from the Health tab on a gap or sliver, the editor is centred on it with a dashed marker and a bar at the map's top-left (what it is, *Snap to neighbour*, *Hide marker*); the other maps involved are shown as outlines.

## Admin
- Shell: a navigation rail on the left (Base maps, Maps, Health, Users; icon in a pill over a short name, the
  selected one filled and bold), a 4-item bottom bar at 720 px and below, hidden while the bulk selection bar is up.
  Header: logo and title (title visually hidden under 600 px), sun/moon, accent swatch, Account avatar menu (repo/user
  and Sign out) at every width.
- The strip under the header always shows the save state: saved (tick), saving / deploying (spinner, wording differs),
  failed ("!", says what failed). The branch is an outlined tag when it isn't the default branch. The whole strip
  opens the Activity · Deploys · Checks popup (a bottom sheet on phones); a failed deploy opens it on Deploys.
- Card heads: title (with a count pill where it lists things) on the left, the card's main button on the right: Slots
  "+ Slot…", Base maps "+ Upload base map…", Health "Check again". Adding a slot and uploading a base map are dialogs, not inline forms.
- Top error banner (`role="alert"`, dismissible) only for errors with no inline home; field errors sit next to the
  field.
- Under 600 px, rows use the shared **More…** menu (`src/admin/more-menu.ts`); don't copy it.
- Reversible draft edits (e.g. removing a user before Save) need no confirm; the sticky Save/Undo bar shows only
  while there are unsaved changes.
- Bulk selection bar: count and Done on the first row, actions scroll below it; the page gets bottom padding so
  nothing hides behind the bar.

## Forms and dialogs
- Label above the input (`label` grid). Inputs shrink rather than overflow.
- Dialogs: title and Close in the header; the main action in a footer that stays visible (`.dlg-foot`), primary on the
  right. Escape closes. Focus goes to the first field and back to the opener on close.

## States
Every list or panel has: an **empty state** (what it is plus the button to start, in the `.empty` box), a
**loading** state, an **error** shown next to the thing that failed (`.error`, `role="alert"` when it needs action),
and **disabled** controls with a title explaining why.

**Feedback:** the snackbar is for success plus Undo only, shown for 5 s, paused on hover or focus, and it sits above
the bulk bar when that's open. Errors stay inline next to the thing that failed (the only exception is the Admin top
banner for errors with no inline home).

## Accessibility
- Semantic elements first: `button` for actions, `a` for navigation, `fieldset`/`legend` for groups, `dialog` for
  dialogs, `role="tab"` tabs.
- Everything reachable by keyboard with a visible focus ring (`:focus-visible`, 2 px accent outline), including the
  editor and pin canvases.
- Icon-only buttons have `aria-label` and `title`. Live status text uses `aria-live="polite"`.

## Checking a UI change
Screenshots at 375, 768 and 1440 px in light and dark, before and after, in the PR. No element wider than the screen
at 375 px. Editor changes run the full CI including e2e.
