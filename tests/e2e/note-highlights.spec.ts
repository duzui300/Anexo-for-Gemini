import { expect, test, type BrowserContext } from '@playwright/test';
import {
  GEMINI_PAGE,
  closeCommandCenter,
  expectJumpFlash,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openCommandCenter,
  openRailTab,
  settingToggle,
  type IsolatedExtensionContext,
} from './helpers';
import { readCssHighlightState, readNoteHighlightStyle } from './prompt-note-helpers';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-note-highlights');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

test('dismisses SelectionActions cleanly when clicking Copy', async () => {
  const page = await newGeminiPage(context, { url: GEMINI_PAGE, openSidebar: false });
  const pageErrors: Error[] = [];
  page.on('pageerror', (error) => pageErrors.push(error));

  const paragraph = page.locator('model-response message-content .markdown p').last();
  await expect(paragraph).toBeVisible();
  await paragraph.selectText();

  const toolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Copy', exact: true }).click();

  await expect(toolbar).toBeHidden();
  expect(pageErrors).toEqual([]);

  await page.close();
});

test('registers CSS.highlights for saved notes, flashes on anchor jump, and clears on disable or delete', async () => {
  const page = await newGeminiPage(context, { url: GEMINI_PAGE, openSidebar: false });

  // No highlight should be registered before saving a note.
  const initialHighlight = await readCssHighlightState(page);
  expect(initialHighlight.supported).toBe(true);
  expect(initialHighlight.exists).toBe(false);

  const paragraph = page.locator('model-response message-content .markdown p').last();
  await expect(paragraph).toBeVisible();
  const anchorText = (await paragraph.textContent())?.trim() ?? '';
  expect(anchorText.length).toBeGreaterThan(10);

  await paragraph.selectText();
  const toolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Note', exact: true }).click();
  await expect(toolbar).toBeHidden();

  const notes = page.locator('#anexo-rail-host .ax-notes');
  await expect(notes).toBeVisible();
  await expect(notes.locator('.ax-note-editor')).toContainText(anchorText.slice(0, 24));

  await notes.locator('.ax-note-editor__input').fill('Keep this bookmark architecture rule.');
  await notes.getByRole('button', { name: 'Add note', exact: true }).click();

  const noteRow = notes.locator('.ax-note-row');
  await expect(noteRow).toHaveCount(1);
  await expect(noteRow.first()).toContainText('Keep this bookmark architecture rule.');

  // Real Chromium CSS.highlights registration for `anexo-note-highlight`.
  await expect
    .poll(async () => {
      const state = await readCssHighlightState(page);
      return state.exists ? state.rangeCount : 0;
    })
    .toBeGreaterThan(0);

  const activeHighlight = await readCssHighlightState(page);
  expect(activeHighlight.supported).toBe(true);
  expect(activeHighlight.exists).toBe(true);
  expect(activeHighlight.rangeCount).toBe(1);
  expect(activeHighlight.rangeTexts[0]).toContain(anchorText.slice(0, 24));

  // Verify `#anexo-note-highlight-style` injection with dark-theme highlight rule.
  const highlightStyle = await readNoteHighlightStyle(page);
  expect(highlightStyle.exists).toBe(true);
  expect(highlightStyle.theme).toBe('dark');
  expect(highlightStyle.cssText).toContain('::highlight(anexo-note-highlight)');
  expect(highlightStyle.cssText).toContain('background-color:');
  await page.screenshot({ path: test.info().outputPath('note-highlights.png') });

  // Clicking the saved note triggers anchor-text jump flashing via jumpToMessage.
  await noteRow.first().locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, 'model-response');

  // Disabling Notes in Command Center clears the CSS.highlights registration.
  await openCommandCenter(page);
  const notesToggle = settingToggle(page, 'Notes');
  await expect(notesToggle).toHaveAttribute('aria-checked', 'true');
  await notesToggle.click();
  await expect(notesToggle).toHaveAttribute('aria-checked', 'false');
  await closeCommandCenter(page);

  await expect.poll(async () => (await readCssHighlightState(page)).exists).toBe(false);

  // Re-enabling Notes restores the CSS.highlights registration.
  await openCommandCenter(page);
  await settingToggle(page, 'Notes').click();
  await expect(settingToggle(page, 'Notes')).toHaveAttribute('aria-checked', 'true');
  await closeCommandCenter(page);

  await expect.poll(async () => (await readCssHighlightState(page)).rangeCount).toBe(1);

  // Deleting the saved note tears down the highlight entry in CSS.highlights.
  await openRailTab(page, 2, 'notes');
  await expect(noteRow).toHaveCount(1);
  await noteRow.first().getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(noteRow).toHaveCount(0);

  await expect.poll(async () => (await readCssHighlightState(page)).exists).toBe(false);

  await page.close();
});
