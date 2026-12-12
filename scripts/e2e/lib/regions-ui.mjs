/**
 * The Maps tab is a list (folders and map rows) with a detail pane beside it: a map's card and every action on it
 * (Edit map, More…, Folder, Pin) only exist once the map is picked, and a folder's actions once the folder is picked.
 * New map, Recently deleted… and the filters sit in the toolbar; ticking a row's box opens the selection bar.
 * These helpers do it the way a person does: open the folders on the way, click the row.
 */

/** Shows region `id`'s card in the inspector (no-op when it already shows). */
export async function pickRegion(page, id) {
  const card = page.locator(`#r-inspector .rcard[data-region="${id}"]`);
  if (await card.count()) return;
  await page.waitForSelector(`#r-tree .rrow[data-region="${id}"]`, { state: "attached", timeout: 20000 });
  await openFoldersAround(page, `#r-tree .rrow[data-region="${id}"]`);
  await page.locator(`#r-tree .rrow[data-region="${id}"] .rrow-pick`).click();
  await card.waitFor({ timeout: 10000 });
}

/** Shows folder `id`'s actions and regions in the inspector (no-op when it already shows). */
export async function pickFolder(page, id) {
  const box = page.locator(`#r-inspector [data-insp-folder="${id}"]`);
  if (await box.count()) return;
  await page.waitForSelector(`#r-tree .rfolder[data-category="${id}"]`, { state: "attached", timeout: 20000 });
  await openFoldersAround(page, `#r-tree .rfolder[data-category="${id}"] > .rfolder-head`);
  await page.locator(`#r-tree .rfolder-pick[data-pick-folder="${id}"]`).click();
  await box.waitFor({ timeout: 10000 });
}

/** Ticks region `id`'s box while selecting regions (opening its folders first). */
export async function tickRegion(page, id) {
  const sel = `#r-tree .rrow[data-region="${id}"]`;
  await page.waitForSelector(sel, { state: "attached", timeout: 20000 });
  await openFoldersAround(page, sel);
  await page.locator(`${sel} input.bulk-box`).check();
}

/** Opens every closed folder that holds `selector`, so it can be clicked. */
export async function openFoldersAround(page, selector) {
  await page.evaluate((sel) => {
    let el = document.querySelector(sel)?.parentElement;
    while (el && el.id !== "r-tree") {
      if (el.classList.contains("rfolder") && el.classList.contains("closed")) el.querySelector(":scope > .rfolder-head .rfolder-toggle")?.click();
      el = el.parentElement;
    }
  }, selector);
}

/**
 * Shows part `row`'s colour, region and actions: they are in the dock at the bottom of the Parts tab while the part is
 * selected, so this selects it (a click on its row) unless the dock already shows it.
 */
export async function openPartRow(page, row) {
  const dock = page.locator("dialog.editor .ed-dock");
  if ((await dock.isVisible()) && (await dock.locator('select[name="part-colour"]').getAttribute("data-part")) === String(row)) return;
  await selectPartRow(page, row);
  await page.waitForSelector(`dialog.editor .ed-dock:not([hidden]) select[data-part="${row}"]`, { state: "attached", timeout: 5000 });
}

/** Selects part `row` the way a person does: a click on its row in the Parts list (on the number badge, not the label field). */
export async function selectPartRow(page, row) {
  await page.click(`dialog.editor .ed-part-row[data-row="${row}"] .ed-badge`);
}

/** Clicks part `row`'s action button `act` in the dock (selecting the part first). */
export async function partAct(page, row, act) {
  await openPartRow(page, row);
  await page.click(`dialog.editor .ed-dock [data-act="${act}"]`);
}

/** Opens colour folder `key`'s ⋯ line (labels, contested, order, remove) if it is closed. */
export async function openFolderMore(page, key) {
  const f = `dialog.editor .ed-folder[data-key="${key}"]`;
  if (await page.locator(`${f} .ed-folder-more`).isVisible()) return;
  await page.click(`${f} [data-act="folder-more"]`);
}

/** Starts a new map on slot `slug` the way a person does: New map, then the slot in its menu when there are several. */
export async function newMap(page, slug) {
  await page.click("#r-new");
  const item = page.locator(`.rmenu [data-new-slot="${slug}"]`);
  if (await item.count()) await item.click();
}

/** Opens Recently deleted… from the Maps tab's ⋮ menu. */
export async function openRecentlyDeleted(page) {
  await page.click('#r-more button[data-action="more"]');
  await page.click('.rmenu [data-action="trash"]');
}

/** Ticks maps `ids` (the box at the start of each row), which opens the selection bar, then presses its `action` (bulk-combine, bulk-together, bulk-move…). */
export async function selectionAct(page, ids, action) {
  for (const id of ids) await tickRegion(page, id);
  await page.click(`.bulk-bar [data-action="${action}"]`);
}

/** Sets a field of the Filter popup (`#r-creator`, `#r-notices`) or the Sort menu (`#r-sort`, in the popup on phones) to `value`, opening the popup when it has to. */
export async function setFilter(page, field, value) {
  if (!(await page.locator(field).isVisible())) await page.click("#r-filter");
  if (typeof value === "boolean") await page.setChecked(field, value);
  else await page.selectOption(field, value);
  if (await page.locator("#r-filter-pop:popover-open").count()) await page.keyboard.press("Escape");
}
