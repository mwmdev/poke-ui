const { test: base, expect, chromium } = require('@playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { prepareExtension } = require('./extension-dir');
const FIXTURE = fs.readFileSync(path.join(__dirname, 'fixture', 'index.html'));

const test = base.extend({
  server: [async ({}, use) => {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'text/html');
      res.end(FIXTURE);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await use(`http://127.0.0.1:${server.address().port}/`);
    server.close();
  }, { scope: 'worker' }],

  context: async ({}, use) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'poke-ui-'));
    const extension = prepareExtension();
    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    await use(context);
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(extension, { recursive: true, force: true });
  },
});

const readClipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
const selectorsIn = (markdown) => [...markdown.matchAll(/^- Selector: `([^`]+)`$/gm)].map((m) => m[1]);

test('annotate, persist, edit, delete, copy one and all', async ({ context, server }) => {
  // The extension has no clipboardWrite permission: Chromium allows writes from a clicked button by default.
  // Playwright's explicit grant list switches every unlisted permission off, so clipboard-write is listed here.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(server).origin });
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');

  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();

  // Same code path as the toolbar icon.
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const markers = page.locator('poke-ui-root .marker:visible');
  const marker = (n) => page.getByRole('button', { name: `Note ${n}`, exact: true });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const addNote = async (testid, text) => {
    await page.locator(`[data-testid="${testid}"]`).click();
    await expect(page.locator('poke-ui-root .editor')).not.toContainText('null');
    await page.getByRole('textbox', { name: 'Note' }).fill(text);
    await page.getByRole('textbox', { name: 'Note' }).press('Enter');
  };
  const testidFor = (selector) => page.evaluate((sel) => {
    const all = document.querySelectorAll(sel);
    return all.length === 1 ? all[0].dataset.testid : `matches:${all.length}`;
  }, selector);

  // Create two notes; the page's own click handler must not fire in annotation mode.
  await toggle();
  await addNote('buy', 'Make the button larger');
  await addNote('li-two', 'Align this list item');
  await expect(markers).toHaveCount(2);
  expect(await page.title()).toBe('poke-ui fixture');

  // Notes survive a reload, but the pins stay hidden until the extension is activated on the page again.
  await page.reload();
  await expect(markers).toHaveCount(0);
  await toggle();
  await expect(markers).toHaveCount(2);
  await expect(page.locator('poke-ui-root .panel')).toBeVisible();
  await toggle();
  await expect(page.locator('poke-ui-root .panel')).toBeHidden();
  await expect(markers).toHaveCount(2);

  // Clicking a pin while the panel is hidden opens the note and the panel.
  await expect(page.locator('poke-ui-root .panel')).toBeHidden();
  await marker(1).click();
  await expect(page.locator('poke-ui-root .panel')).toBeVisible();
  await expect(page.locator('poke-ui-root .editor button')).toHaveCount(2);
  await expect(button('Select parent')).toBeVisible();
  await expect(button('Select child')).toBeVisible();
  await page.getByRole('textbox', { name: 'Note' }).fill('Make the button green');
  await page.getByRole('textbox', { name: 'Note' }).press('Enter');

  // Delete note 2 from its panel row (the first click only arms it), then add a third note.
  await button('Delete note 2').click();
  await expect(button('Confirm delete note 2')).toBeVisible();
  await expect(markers).toHaveCount(2);
  await button('Confirm delete note 2').click();
  await expect(markers).toHaveCount(1);
  await expect(page.locator('poke-ui-root .row')).toHaveText(['1  Make the button green']);
  await addNote('title', 'Tighten the heading');
  await expect(markers).toHaveCount(2);

  // Copy a single note (note 2 = heading) from its panel row.
  await button('Copy note 2').click();
  await expect(button('Copied')).toBeVisible();
  const single = await readClipboard(page);
  expect(single).toContain('Tighten the heading');
  expect(single).not.toContain('Make the button green');
  expect(single).toContain(`- URL: ${server}`);
  expect(single).toMatch(/- Box \(document px\): x=\d+ y=\d+ width=\d+ height=\d+/);
  expect(single).toMatch(/- Styles: `.*font-size: .*`/);
  expect(single).toContain('<h1 class="title" data-testid="title">');
  expect(selectorsIn(single)).toHaveLength(1);
  expect(await testidFor(selectorsIn(single)[0])).toBe('title');

  // Copy all notes. The row's own "Copied" can still be showing, so look in the footer.
  await button('Copy all').click();
  await expect(page.locator('poke-ui-root .foot').getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  const all = await readClipboard(page);
  expect(all).toContain('Make the button green');
  expect(all).toContain('Tighten the heading');
  expect(all).not.toContain('Align this list item');
  const selectors = selectorsIn(all);
  expect(selectors).toHaveLength(2);
  expect(await testidFor(selectors[0])).toBe('buy');
  expect(await testidFor(selectors[1])).toBe('title');

  // A note on an element with no id gets a unique structural selector.
  await addNote('li-three', 'Third item spacing');
  await button('Copy all').click();
  const withList = selectorsIn(await readClipboard(page));
  expect(await testidFor(withList[2])).toBe('li-three');
});

test('panel can be dragged by its grip', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  const panel = page.locator('poke-ui-root .panel');
  const before = await panel.boundingBox();
  // It first appears in the top-right corner.
  expect(Math.round(before.y)).toBe(16);
  expect(Math.round(page.viewportSize().width - (before.x + before.width))).toBe(16);
  const grip = await page.locator('poke-ui-root .grip').boundingBox();
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 200, y + 150, { steps: 5 });
  await page.mouse.up();
  const after = await panel.boundingBox();
  expect(Math.round(before.x - after.x)).toBe(200);
  expect(Math.round(after.y - before.y)).toBe(150);

  // Hovering afterwards must not move it.
  await page.mouse.move(x - 200, y + 150);
  await page.mouse.move(x - 260, y + 190, { steps: 5 });
  expect(await panel.boundingBox()).toEqual(after);

  // A second drag still works.
  await page.mouse.move(x - 200, y + 150);
  await page.mouse.down();
  await page.mouse.move(x - 150, y + 150, { steps: 5 });
  await page.mouse.up();
  expect(Math.round((await panel.boundingBox()).x - after.x)).toBe(50);
});

test('clear all needs a second click and removes every note', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  await toggle();
  const markers = page.locator('poke-ui-root .marker:visible');
  for (const [id, text] of [['buy', 'one'], ['title', 'two']]) {
    await page.locator(`[data-testid="${id}"]`).click();
    await page.getByRole('textbox', { name: 'Note' }).fill(text);
    await page.getByRole('textbox', { name: 'Note' }).press('Enter');
  }
  await expect(markers).toHaveCount(2);

  await page.getByRole('button', { name: 'Clear all', exact: true }).click();
  await expect(markers).toHaveCount(2);
  await page.getByRole('button', { name: 'Confirm clear all', exact: true }).click();
  await expect(markers).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toBeDisabled();
  await page.reload();
  await toggle();
  await expect(markers).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Clear all', exact: true })).toBeDisabled();
});

test('marker color is chosen from five and applies to every page', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const addNote = async (page, testid) => {
    await page.locator(`[data-testid="${testid}"]`).click();
    await page.getByRole('textbox', { name: 'Note' }).fill('note');
    await page.getByRole('textbox', { name: 'Note' }).press('Enter');
  };
  const markerColor = (page) => page.locator('poke-ui-root .marker').first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);

  const a = await context.newPage();
  await a.goto(server);
  await a.bringToFront();
  await toggle();
  await addNote(a, 'buy');

  const b = await context.newPage();
  await b.goto(server + '?b');
  await b.bringToFront();
  await toggle();
  await addNote(b, 'title');
  expect(await markerColor(b)).toBe('rgb(180, 67, 42)');
  await expect(b.locator('poke-ui-root .panel')).not.toContainText(/false|null/);

  await b.getByRole('button', { name: 'Marker color' }).click();
  const swatches = b.locator('poke-ui-root .swatch');
  await expect(swatches).toHaveCount(5);
  await b.getByRole('button', { name: 'Moss', exact: true }).click();
  await expect(swatches).toHaveCount(0);
  await expect(b.locator('poke-ui-root .panel')).not.toContainText(/false|null/);
  await expect.poll(() => markerColor(b)).toBe('rgb(77, 107, 44)');
  await expect.poll(() => markerColor(a)).toBe('rgb(77, 107, 44)');

  await a.reload();
  await a.bringToFront();
  await toggle();
  await expect.poll(() => markerColor(a)).toBe('rgb(77, 107, 44)');
  await b.bringToFront();
  await b.getByRole('button', { name: 'Marker color' }).click();
  await expect(b.getByRole('button', { name: 'Moss', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Every selectable color has a toolbar icon (setIcon rejects when the image is missing).
  const hexes = await swatches.evaluateAll((els) => els.map((el) => el.getAttribute('style').match(/#[0-9a-f]{6}/i)[0]));
  expect(hexes).toHaveLength(5);
  await worker.evaluate((list) => Promise.all(list.map((hex) => chrome.action.setIcon(iconFor(hex)))), hexes);
});

test('a legacy marker color migrates to its replacement', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  // Blue from before the redesign; the service worker migrates it at startup.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({ markerColor: '#0090ff' });
    await migrateColor();
  });
  expect(await worker.evaluate(() => chrome.storage.local.get('markerColor'))).toEqual({ markerColor: '#22696f' });

  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  await page.locator('[data-testid="buy"]').click();
  await page.getByRole('textbox', { name: 'Note' }).fill('note');
  await page.getByRole('textbox', { name: 'Note' }).press('Enter');
  await expect.poll(() => page.locator('poke-ui-root .marker').first()
    .evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(34, 105, 111)');
  await page.getByRole('button', { name: 'Marker color' }).click();
  await expect(page.getByRole('button', { name: 'Teal', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('Enter saves a note and Esc cancels the editor', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const markers = page.locator('poke-ui-root .marker:visible');
  const field = page.getByRole('textbox', { name: 'Note' });
  const editor = page.locator('poke-ui-root .editor');
  const rows = page.locator('poke-ui-root .row');

  // Enter saves a new note.
  await page.locator('[data-testid="buy"]').click();
  await expect(field).toBeFocused();
  await field.pressSequentially('Bigger button');
  await field.press('Enter');
  await expect(editor).toBeHidden();
  await expect(markers).toHaveCount(1);
  await expect(rows).toHaveText(['1  Bigger button']);
  // No caret is left behind in the panel (it used to land at the end of the new row's text).
  expect(await page.evaluate(() => document.querySelector('poke-ui-root').shadowRoot.getSelection().rangeCount)).toBe(0);

  // Esc on a new note discards it.
  await page.locator('[data-testid="title"]').click();
  await field.pressSequentially('Throwaway');
  await field.press('Escape');
  await expect(editor).toBeHidden();
  await expect(markers).toHaveCount(1);

  // Esc while editing keeps the saved text; Enter saves the edit.
  await page.getByRole('button', { name: 'Note 1', exact: true }).click();
  await field.fill('Changed my mind');
  await field.press('Escape');
  await expect(rows).toHaveText(['1  Bigger button']);
  await page.getByRole('button', { name: 'Note 1', exact: true }).click();
  await expect(field).toHaveValue('Bigger button');
  await field.fill('Much bigger button');
  await field.press('Enter');
  await expect(rows).toHaveText(['1  Much bigger button']);

  // Esc only closed the editor, not annotation mode.
  await expect(page.locator('poke-ui-root .panel')).toBeVisible();

  // Clicking a pin again closes its note; clicking once more reopens it with the saved text.
  const pin = page.getByRole('button', { name: 'Note 1', exact: true });
  await pin.click();
  await expect(editor).toBeVisible();
  await pin.click();
  await expect(editor).toBeHidden();
  await expect(page.locator('poke-ui-root .highlight')).toBeHidden();
  await expect(page.locator('poke-ui-root .panel')).toBeVisible();
  await pin.click();
  await expect(field).toHaveValue('Much bigger button');
  await field.press('Escape');

  // The field starts one line tall and grows as the text wraps; Enter still saves without a line break.
  await page.locator('[data-testid="title"]').click();
  const height = async () => (await field.boundingBox()).height;
  const oneLine = await height();
  await field.pressSequentially('Tighten the heading and reduce');
  expect(await height()).toBe(oneLine);
  await field.pressSequentially(' the space below it so the list starts closer to it');
  const grown = await height();
  expect(grown).toBeGreaterThan(oneLine * 1.5);
  await field.pressSequentially(' please');
  await field.press('Enter');
  await expect(editor).toBeHidden();
  await expect(rows.nth(1)).toHaveText(
    '2  Tighten the heading and reduce the space below it so the list starts closer to it please',
  );
});

test('the element of the open note stays highlighted', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const highlight = page.locator('poke-ui-root .highlight');
  const field = page.getByRole('textbox', { name: 'Note' });
  const boxOf = async (locator) => {
    const b = await locator.boundingBox();
    return b && [b.x, b.y, b.width, b.height].map(Math.round);
  };
  const buy = page.locator('[data-testid="buy"]');
  const title = page.locator('[data-testid="title"]');

  await toggle();
  await buy.click();
  await expect(highlight).toBeVisible();
  expect(await boxOf(highlight)).toEqual(await boxOf(buy));

  // Hovering other elements while the note is open doesn't move the box.
  await title.hover();
  await page.locator('[data-testid="li-two"]').hover();
  expect(await boxOf(highlight)).toEqual(await boxOf(buy));

  // Saving releases it; the box follows the hover again.
  await field.fill('Bigger');
  await field.press('Enter');
  await title.hover();
  expect(await boxOf(highlight)).toEqual(await boxOf(title));

  // Opening a saved note from its marker, outside annotation mode, highlights its element.
  await toggle();
  await expect(highlight).toBeHidden();
  await page.getByRole('button', { name: 'Note 1', exact: true }).click();
  await expect(highlight).toBeVisible();
  expect(await boxOf(highlight)).toEqual(await boxOf(buy));
  await field.press('Escape');
  await expect(highlight).toBeHidden();
});

test('theme button cycles Auto, Light and Dark and applies everywhere', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const DARK = 'rgb(31, 27, 23)';
  const LIGHT = 'rgb(247, 242, 232)';
  const bg = (page, part) => page.locator(`poke-ui-root .${part}`).evaluate((el) => getComputedStyle(el).backgroundColor);
  const themeBtn = (page, name) => page.getByRole('button', { name: `Theme: ${name}`, exact: true });

  const a = await context.newPage();
  await a.goto(server);
  await a.bringToFront();
  await toggle();
  await a.getByRole('button', { name: 'Marker color' }).click();

  // Auto follows the browser's color scheme.
  await a.emulateMedia({ colorScheme: 'dark' });
  expect(await bg(a, 'panel')).toBe(DARK);
  await a.emulateMedia({ colorScheme: 'light' });
  expect(await bg(a, 'panel')).toBe(LIGHT);

  // The theme button sits after the five colors, against the right edge of the row.
  const [lastSwatch, btn, row] = await Promise.all([
    a.locator('poke-ui-root .swatch').last().boundingBox(),
    themeBtn(a, 'Auto').boundingBox(),
    a.locator('poke-ui-root .swatches').boundingBox(),
  ]);
  expect(btn.x).toBeGreaterThan(lastSwatch.x + lastSwatch.width);
  expect(Math.round(row.x + row.width - (btn.x + btn.width))).toBe(4);

  // Light and Dark override the browser; the picker stays open while cycling.
  await themeBtn(a, 'Auto').click();
  await a.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => bg(a, 'panel')).toBe(LIGHT);
  await themeBtn(a, 'Light').click();
  await a.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => bg(a, 'panel')).toBe(DARK);
  await expect(themeBtn(a, 'Dark')).toBeVisible();

  // Stored globally: another tab and a reload use it, including the note editor.
  const b = await context.newPage();
  await b.emulateMedia({ colorScheme: 'light' });
  await b.goto(server + '?b');
  await b.bringToFront();
  await toggle();
  await b.locator('[data-testid="buy"]').click();
  expect(await bg(b, 'panel')).toBe(DARK);
  expect(await bg(b, 'editor')).toBe(DARK);
  await b.keyboard.press('Escape');
  await a.reload();
  await a.bringToFront();
  await toggle();
  await expect.poll(() => bg(a, 'panel')).toBe(DARK);

  // Back to Auto.
  await a.getByRole('button', { name: 'Marker color' }).click();
  await themeBtn(a, 'Dark').click();
  await expect(themeBtn(a, 'Auto')).toBeVisible();
  await expect.poll(() => bg(a, 'panel')).toBe(LIGHT);
  await expect.poll(() => bg(b, 'panel')).toBe(LIGHT);
});

test('notes follow in-page navigation', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server + 'a');
  await page.bringToFront();
  const toggle = () => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });
  const markers = page.locator('poke-ui-root .marker:visible');
  const rows = page.locator('poke-ui-root .row');
  const addNote = async (testid, text) => {
    await page.locator(`[data-testid="${testid}"]`).click();
    await page.getByRole('textbox', { name: 'Note' }).fill(text);
    await page.getByRole('textbox', { name: 'Note' }).press('Enter');
  };

  await toggle();
  await addNote('buy', 'on a');
  await expect(markers).toHaveCount(1);

  // pushState keeps the script alive: page a's note must neither show on /b nor be overwritten by /b's.
  await page.evaluate(() => history.pushState({}, '', '/b'));
  await expect(markers).toHaveCount(0);
  await expect(rows).toHaveCount(0);
  await addNote('title', 'on b');
  await expect(markers).toHaveCount(1);

  await page.goBack();
  await expect(markers).toHaveCount(1);
  await expect(rows).toHaveText(['1  on a']);

  const stored = await worker.evaluate(() => chrome.storage.local.get(null));
  const textsAt = (suffix) => Object.entries(stored)
    .filter(([key]) => key.endsWith(suffix))
    .flatMap(([, list]) => list.map((note) => note.text));
  expect(textsAt('/a')).toEqual(['on a']);
  expect(textsAt('/b')).toEqual(['on b']);
});

test('editor steps target up to parent and back down to child', async ({ context, server }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(server).origin });
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  // Add a nested card > button > span structure to test multi-level stepping.
  await page.evaluate(() => {
    const card = document.createElement('section');
    card.className = 'promo-card';
    card.dataset.testid = 'card';
    card.innerHTML = '<button class="card-cta" data-testid="card-btn"><span class="label" data-testid="card-span">Start</span></button>';
    document.body.append(card);
  });
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  const upBtn = page.getByRole('button', { name: 'Select parent', exact: true });
  const downBtn = page.getByRole('button', { name: 'Select child', exact: true });
  const field = page.getByRole('textbox', { name: 'Note' });
  const editor = page.locator('poke-ui-root .editor');
  const highlight = page.locator('poke-ui-root .highlight');
  const boxOf = async (locator) => {
    const b = await locator.boundingBox();
    return b && [b.x, b.y, b.width, b.height].map(Math.round);
  };
  const testidFor = (selector) => page.evaluate((sel) => {
    const all = document.querySelectorAll(sel);
    return all.length === 1 ? all[0].dataset.testid : `matches:${all.length}`;
  }, selector);

  // 1. Click inner span, step up to button, step down to span, step up to button, and press Enter directly.
  await page.locator('[data-testid="card-span"]').click();
  await expect(editor).toBeVisible();
  const editorBox = await boxOf(editor);
  await expect(downBtn).toBeDisabled();
  await expect(upBtn).toBeEnabled();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('span[data-testid="card-span"]');

  await upBtn.click();
  await expect(field).toBeFocused();
  await expect(downBtn).toBeEnabled();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('button[data-testid="card-btn"]');
  expect(await boxOf(highlight)).toEqual(await boxOf(page.locator('[data-testid="card-btn"]')));
  // Editor stays anchored where it opened so the stepper buttons don't jump under the cursor.
  expect(await boxOf(editor)).toEqual(editorBox);

  // Stepping up to card (direct child of body) hits the ceiling and disables Select parent.
  await upBtn.click();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('section[data-testid="card"]');
  await expect(upBtn).toBeDisabled();
  expect(await boxOf(highlight)).toEqual(await boxOf(page.locator('[data-testid="card"]')));

  // Step back down to button, then span (Select child disables again), then Alt+ArrowUp to button.
  await downBtn.click();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('button[data-testid="card-btn"]');
  await expect(upBtn).toBeEnabled();
  await downBtn.click();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('span[data-testid="card-span"]');
  await expect(downBtn).toBeDisabled();

  await field.press('Alt+ArrowUp');
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('button[data-testid="card-btn"]');
  await field.press('Alt+ArrowDown');
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('span[data-testid="card-span"]');
  await field.press('Alt+ArrowUp');
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('button[data-testid="card-btn"]');

  await field.fill('Bigger CTA');
  await field.press('Enter');
  await expect(editor).toBeHidden();

  await page.getByRole('button', { name: 'Copy note 1', exact: true }).click();
  const copiedNew = await readClipboard(page);
  expect(await testidFor(selectorsIn(copiedNew)[0])).toBe('card-btn');
  expect(copiedNew).toContain('<button class="card-cta"');

  // 2. Re-targeting an existing note: Esc discards target change; Enter commits it.
  await page.getByRole('button', { name: 'Note 1', exact: true }).click();
  await expect(editor).toBeVisible();
  await upBtn.click();
  await expect(page.locator('poke-ui-root .editor .sel')).toHaveText('section[data-testid="card"]');
  await field.press('Escape');
  await page.getByRole('button', { name: 'Copy note 1', exact: true }).click();
  expect(await testidFor(selectorsIn(await readClipboard(page))[0])).toBe('card-btn');

  await page.getByRole('button', { name: 'Note 1', exact: true }).click();
  await upBtn.click();
  await field.press('Enter');
  await page.getByRole('button', { name: 'Copy note 1', exact: true }).click();
  const copiedRetargeted = await readClipboard(page);
  expect(await testidFor(selectorsIn(copiedRetargeted)[0])).toBe('card');
  expect(copiedRetargeted).toContain('<section class="promo-card"');

  // 3. Missing element disables both steppers while still allowing text edits.
  await page.evaluate(() => document.querySelector('[data-testid="card"]').remove());
  await page.locator('poke-ui-root .row .open').first().click();
  await expect(upBtn).toBeDisabled();
  await expect(downBtn).toBeDisabled();
  await field.fill('Card was removed');
  await field.press('Enter');
  await expect(page.locator('poke-ui-root .row')).toHaveText(['1  Card was removed']);
});

test('off-screen and hidden pins hide, and opening an off-screen note scrolls it into view', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  // Create a tall page with a far-below button so we can scroll elements out of view.
  await page.evaluate(() => {
    const spacer = document.createElement('div');
    spacer.style.height = '2400px';
    const far = document.createElement('button');
    far.id = 'far-btn';
    far.dataset.testid = 'far';
    far.textContent = 'Far button';
    document.body.append(spacer, far);
  });
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  const field = page.getByRole('textbox', { name: 'Note' });
  const editor = page.locator('poke-ui-root .editor');
  const marker1 = page.getByRole('button', { name: 'Note 1', exact: true });
  const marker2 = page.getByRole('button', { name: 'Note 2', exact: true });

  // Annotate top heading (note 1) and far-bottom button (note 2).
  await page.locator('[data-testid="title"]').click();
  await field.fill('Top heading');
  await field.press('Enter');
  await page.locator('[data-testid="far"]').scrollIntoViewIfNeeded();
  await page.locator('[data-testid="far"]').click();
  await field.fill('Bottom button');
  await field.press('Enter');

  // While scrolled to the bottom, note 1's pin (above viewport) must be hidden instead of clamped at top: 2px.
  await expect(marker1).toBeHidden();
  await expect(marker2).toBeVisible();

  // Scroll back to top: note 1 is visible, note 2 (below viewport) is hidden.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(marker1).toBeVisible();
  await expect(marker2).toBeHidden();

  // Clicking note 2 in the panel scrolls the far element into view and keeps the editor inside the viewport.
  await page.locator('poke-ui-root .row .open').nth(1).click();
  await expect(editor).toBeVisible();
  const vp = page.viewportSize();
  const farBox = await page.locator('[data-testid="far"]').boundingBox();
  const edBox = await editor.boundingBox();
  expect(farBox.y).toBeGreaterThanOrEqual(0);
  expect(farBox.y + farBox.height).toBeLessThanOrEqual(vp.height);
  expect(edBox.y).toBeGreaterThanOrEqual(0);
  expect(edBox.y + edBox.height).toBeLessThanOrEqual(vp.height);
  await field.press('Escape');

  // Hiding an annotated element with display: none hides its pin instead of pinning at (2, 2).
  await page.evaluate(() => {
    document.querySelector('[data-testid="far"]').style.display = 'none';
  });
  await expect(marker2).toBeHidden();
});

test('pins and missing rows track dynamic DOM and async SPA updates', async ({ context, server }) => {
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server + 'async');
  await page.bringToFront();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  const field = page.getByRole('textbox', { name: 'Note' });
  const marker1 = page.getByRole('button', { name: 'Note 1', exact: true });
  const row1 = page.locator('poke-ui-root .row').first();

  await page.locator('[data-testid="buy"]').click();
  await field.fill('Watch this button');
  await field.press('Enter');
  await expect(marker1).toBeVisible();

  // 1. Layout shift without scroll/resize moves the pin automatically.
  const before = await marker1.boundingBox();
  const buyBefore = await page.locator('[data-testid="buy"]').boundingBox();
  await page.evaluate(() => {
    const banner = document.createElement('div');
    banner.style.height = '120px';
    document.body.prepend(banner);
  });
  const buyAfter = await page.locator('[data-testid="buy"]').boundingBox();
  const expectedShift = Math.round(buyAfter.y - buyBefore.y);
  expect(expectedShift).toBeGreaterThanOrEqual(120);
  await expect.poll(async () => Math.round((await marker1.boundingBox()).y - before.y)).toBe(expectedShift);

  // 2. Removing and re-inserting the element toggles .missing in place without clearing an armed delete button.
  await page.getByRole('button', { name: 'Delete note 1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm delete note 1', exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__savedBuy = document.querySelector('[data-testid="buy"]');
    window.__savedBuy.remove();
  });
  await expect(marker1).toBeHidden();
  await expect(row1).toHaveClass(/\bmissing\b/);
  await expect(page.getByRole('button', { name: 'Confirm delete note 1', exact: true })).toBeVisible();

  await page.evaluate(() => document.body.append(window.__savedBuy));
  await expect(marker1).toBeVisible();
  await expect(row1).not.toHaveClass(/\bmissing\b/);

  // 3. Async SPA mount after pushState recovers pin and clears .missing automatically.
  await page.evaluate(() => {
    window.__savedBuy.remove();
    history.pushState({}, '', '/other');
  });
  await expect(page.locator('poke-ui-root .row')).toHaveCount(0);
  await page.evaluate(() => history.pushState({}, '', '/async'));
  await expect(row1).toHaveClass(/\bmissing\b/);
  await expect(marker1).toBeHidden();

  await page.evaluate(() => document.body.append(window.__savedBuy));
  await expect(marker1).toBeVisible();
  await expect(row1).not.toHaveClass(/\bmissing\b/);
});

test('handoff includes viewport, attribute selectors, smart HTML truncation, and refreshes on edit', async ({ context, server }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(server).origin });
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server + 'context');
  await page.bringToFront();

  await page.evaluate(() => {
    const longClasses = Array.from({ length: 30 }, (_, i) => `tw-utility-class-name-${i}`).join(' ');
    const card = document.createElement('article');
    card.className = longClasses;
    card.setAttribute('aria-label', 'Pricing "Pro" plan');
    card.innerHTML = '<h2>Pro Plan</h2><ul><li>Unlimited projects</li><li>Priority support</li></ul>';
    const plain = document.createElement('div');
    plain.className = 'plain-box';
    plain.textContent = 'Initial copy';
    document.body.append(card, plain);
  });

  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  const field = page.getByRole('textbox', { name: 'Note' });
  const vp = page.viewportSize();

  // 1. Long Tailwind-like element with aria-label: attribute selector + smart <=400 char snippet + viewport.
  await page.locator('article h2').click();
  await field.press('Alt+ArrowUp');
  await field.fill('Tighten card padding');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Copy note 1', exact: true }).click();
  const md1 = await readClipboard(page);
  expect(md1).toContain(`(viewport ${vp.width}x${vp.height})`);
  expect(selectorsIn(md1)[0]).toBe('article[aria-label="Pricing \\"Pro\\" plan"]');
  const htmlBlock = md1.match(/```html\n([\s\S]*?)\n```/)[1];
  expect(htmlBlock.length).toBeLessThanOrEqual(400);
  expect(htmlBlock).toMatch(/^<article [^>]+>/);
  expect(htmlBlock).toContain('Pro Plan Unlimited projects Priority support');
  expect(htmlBlock).toMatch(/<\/article>$/);

  // 2. Editing text on an existing note refreshes its HTML/Box when the element still resolves.
  await page.locator('.plain-box').click();
  await field.fill('Fix wording');
  await field.press('Enter');
  await page.evaluate(() => {
    const el = document.querySelector('.plain-box');
    el.textContent = 'Updated copy';
    el.style.width = '333px';
  });
  await page.getByRole('button', { name: 'Note 2', exact: true }).click();
  await field.fill('Fix wording again');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Copy note 2', exact: true }).click();
  const md2 = await readClipboard(page);
  expect(md2).toContain('Updated copy');
  expect(md2).toContain('width=333');

  // 3. Legacy stored note without viewport formats cleanly without "undefined".
  await worker.evaluate(async (url) => {
    const key = 'notes:' + url;
    const stored = await chrome.storage.local.get(key);
    const list = stored[key] || [];
    delete list[0].viewport;
    await chrome.storage.local.set({ [key]: list });
  }, server + 'context');
  await page.getByRole('button', { name: 'Copy note 1', exact: true }).click();
  const legacyMd = await readClipboard(page);
  expect(legacyMd).not.toContain('undefined');
  expect(legacyMd).not.toContain('(viewport');
});

test('rapid copy clicks restore the original label and restricted pages show a badge', async ({ context, server }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(server).origin });
  let [worker] = context.serviceWorkers();
  worker ||= await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto(server);
  await page.bringToFront();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
  });

  await page.locator('[data-testid="buy"]').click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Check copy');
  await page.getByRole('textbox', { name: 'Note' }).press('Enter');

  // Double-clicking Copy all within 1.2s must still restore its label to "Copy all" (not stick on "Copied").
  const copyAll = page.locator('poke-ui-root .copy-all');
  await copyAll.click();
  await expect(copyAll).toHaveText('Copied');
  await copyAll.click();
  await expect(copyAll).toHaveText('Copy all', { timeout: 3000 });

  // Clicking the toolbar icon on a restricted chrome:// page sets a brief '!' badge and tooltip.
  const restricted = await context.newPage();
  await restricted.goto('chrome://version');
  await restricted.bringToFront();
  const feedback = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    await toggleTab(tab);
    return {
      badge: await chrome.action.getBadgeText({ tabId: tab.id }),
      title: await chrome.action.getTitle({ tabId: tab.id }),
    };
  });
  expect(feedback).toEqual({ badge: '!', title: 'Poke UI cannot annotate this page' });
});
