import { expect, test, type BrowserContext, type Download, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  expectJumpFlash,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openCommandCenter,
  openRailTab,
  openSidebar,
  type IsolatedExtensionContext,
} from './helpers';

const ISLAND_LONG_URL = 'https://gemini.google.com/app/conv-island-long?theme=dark&ui=island';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

async function waitForRunnerDownload(trigger: () => Promise<void>): Promise<Download> {
  let onPage: ((newPage: Page) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const downloadPromise = new Promise<Download>((resolve, reject) => {
    timer = setTimeout(() => {
      if (onPage) context.off('page', onPage);
      reject(new Error('Timed out waiting for extension-origin download'));
    }, 15_000);

    onPage = (newPage: Page) => {
      newPage.once('download', (dl) => {
        if (timer) clearTimeout(timer);
        if (onPage) context.off('page', onPage);
        resolve(dl);
      });
    };

    context.on('page', onPage);
  });

  try {
    await trigger();
  } catch (error) {
    if (timer) clearTimeout(timer);
    if (onPage) context.off('page', onPage);
    throw error;
  }
  return downloadPromise;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-island-ui');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

test('extracts Island UI minimap turns while stripping thinking steps and action-bar noise', async () => {
  const page = await newGeminiPage(context, {
    url: ISLAND_LONG_URL,
    openSidebar: false,
  });

  await expect(page.locator('declared-route-island-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-testid="spark-thinking-steps"]')).toHaveCount(6);
  await expect(page.locator('[data-testid="chat-response-action-bar"]')).toHaveCount(6);

  // Verify the ancestor overflow scroll container is taller than 240px and overflows vertically.
  const scrollMetrics = await page
    .locator('[data-testid="island-scroll-container"]')
    .evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }));
  expect(['auto', 'scroll']).toContain(scrollMetrics.overflowY);
  expect(scrollMetrics.clientHeight).toBeGreaterThan(240);
  expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight + 300);

  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await expect(minimap).toBeVisible();

  // Prompts tab lists the 6 user prompts with collapse pills and action buttons stripped.
  await minimap.getByRole('button', { name: 'Prompts', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(6, { timeout: 15_000 });
  const promptTexts = await minimap.locator('.ax-outline-row__text').allTextContents();
  expect(promptTexts[0]).toContain('Outline the Island UI DOM hierarchy');
  for (const label of promptTexts) {
    expect(label).not.toContain('Show less');
    expect(label).not.toContain('Edit');
  }

  // All tab lists all 12 turns (6 user + 6 assistant) without thinking or action-bar noise.
  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(12);
  const allTexts = await minimap.locator('.ax-outline-row__text').allTextContents();
  expect(allTexts[1]).toContain('Each turn is rendered inside declared-route-island-page');
  expect(allTexts[11]).toContain('Verify minimap turn counts');
  for (const label of allTexts) {
    expect(label).not.toContain('THINKING_NOISE');
    expect(label).not.toContain('ACTION_BAR_NOISE');
    expect(label).not.toContain('Show less');
  }

  await page.screenshot({ path: test.info().outputPath('island-ui-minimap.png') });
  await page.close();
});

test('scrolls the ancestor overflow container on Island UI minimap jumps and bookmarks', async () => {
  const page = await newGeminiPage(context, {
    url: ISLAND_LONG_URL,
    openSidebar: false,
  });

  const scroller = page.locator('[data-testid="island-scroll-container"]');
  await expect(scroller).toBeVisible({ timeout: 20_000 });

  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(12, { timeout: 15_000 });

  const initialScrollTop = await scroller.evaluate((element) => element.scrollTop);
  expect(initialScrollTop).toBe(0);

  // Jump to the final assistant turn (turn 6) and verify real scrollTop movement.
  const lastRow = minimap.locator('.ax-outline-row').last();
  await lastRow.locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-testid="model-response"][data-turn-id="island-turn-6"]');
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop), { timeout: 5_000 })
    .toBeGreaterThan(200);
  const bottomScrollTop = await scroller.evaluate((element) => element.scrollTop);

  // Jump back to the first user turn (turn 1) and verify scrollTop moves back toward the top.
  const firstRow = minimap.locator('.ax-outline-row').first();
  await firstRow.locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-testid="user-query"][data-turn-id="island-turn-1"]');
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop), { timeout: 5_000 })
    .toBeLessThan(bottomScrollTop - 200);

  // Bookmark the final assistant turn from the minimap, reset scroll, and jump via Bookmarks.
  await lastRow.getByRole('button', { name: 'Bookmark message' }).click();
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);

  await openRailTab(page, 1, 'bookmarks');
  const bookmarks = page.locator('#anexo-rail-host .ax-bookmarks');
  const bookmarkRows = bookmarks.locator('.ax-outline-row');
  await expect(bookmarkRows).toHaveCount(1);

  const bookmarkText = await bookmarkRows.first().textContent();
  expect(bookmarkText).toContain('Verify minimap turn counts');
  expect(bookmarkText).not.toContain('THINKING_NOISE');
  expect(bookmarkText).not.toContain('ACTION_BAR_NOISE');

  await bookmarkRows.first().locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-testid="model-response"][data-turn-id="island-turn-6"]');
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop), { timeout: 5_000 })
    .toBeGreaterThan(200);

  await page.close();
});

test('supports selection actions and stripped Markdown export on Island UI', async () => {
  const page = await newGeminiPage(context, {
    url: ISLAND_LONG_URL,
    openSidebar: false,
  });

  const paragraph = page
    .locator('[data-testid="model-response"][data-turn-id="island-turn-1"] > .markdown p')
    .first();
  await expect(paragraph).toBeVisible({ timeout: 20_000 });
  await paragraph.selectText();

  const toolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Note' }).click();

  const notes = page.locator('#anexo-rail-host .ax-notes');
  await expect(notes).toBeVisible();
  await expect(notes.locator('.ax-note-editor')).toContainText(
    'Each turn is rendered inside declared-route-island-page',
  );
  await expect(notes.locator('.ax-note-editor')).not.toContainText('THINKING_NOISE');
  await notes.getByRole('button', { name: 'Cancel' }).click();

  await openSidebar(page);
  const sidebar = page.locator('#anexo-sidebar-host');
  const currentRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Island UI long architecture walkthrough' })
    .first();
  await expect(currentRow).toBeVisible({ timeout: 20_000 });
  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();

  const menu = sidebar.locator('.ax-conv-menu');
  await expect(menu).toBeVisible();
  const download = await waitForRunnerDownload(() =>
    menu.getByRole('menuitem', { name: /Export Markdown/ }).click(),
  );
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const markdown = await readFile(downloadPath!, 'utf8');
  expect(markdown).toContain('# Island UI long architecture walkthrough');
  expect(markdown).toContain('Outline the Island UI DOM hierarchy for transcript turns.');
  expect(markdown).toContain('Each turn is rendered inside declared-route-island-page');
  expect(markdown).not.toContain('THINKING_NOISE');
  expect(markdown).not.toContain('ACTION_BAR_NOISE');
  expect(markdown).not.toContain('Export to Docs');
  expect(markdown).not.toContain('Show less');

  await page.close();
});

test('auto-reveals and restores a collapsed sidebar on Island UI', async () => {
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/app/conv-2?theme=dark&ui=island&collapsed=1&toggle=1',
    openSidebar: false,
  });

  await expect(page.locator('declared-route-island-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar-launcher')).toBeVisible({
    timeout: 20_000,
  });

  const sidenav = page.locator('bard-sidenav');
  await expect(sidenav).toHaveClass(/collapsed/);
  await expect(sidenav.locator('.conversation')).toHaveCount(0);

  await openSidebar(page);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await expect(
    sidebar
      .locator('.ax-conv-row__link')
      .filter({ hasText: 'Designing a local-first bookmark system' }),
  ).toBeVisible();

  await expect(sidenav).toHaveClass(/collapsed/);
  await expect(sidenav.locator('button[aria-expanded="false"]')).toBeVisible();

  await page.close();
});

test('exercises hyphenated data-test-id selectors for minimap, selection, and composer', async () => {
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/app/conv-1?theme=dark&ui=island&testid=hyphen',
    openSidebar: false,
  });

  await expect(page.locator('declared-route-island-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-testid]')).toHaveCount(0);
  await expect(page.locator('[data-test-id="user-query"]')).toHaveCount(1);
  await expect(page.locator('[data-test-id="model-response"]')).toHaveCount(1);
  await expect(page.locator('[data-test-id="spark-thinking-steps"]')).toHaveCount(1);
  await expect(page.locator('[data-test-id="chat-response-action-bar"]')).toHaveCount(1);
  await expect(page.locator('[data-test-id="composer"]')).toHaveCount(1);

  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(2, { timeout: 15_000 });
  const labels = await minimap.locator('.ax-outline-row__text').allTextContents();
  expect(labels[0]).toContain('How should I design bookmarks');
  expect(labels[1]).toContain('Anchor to stable identifiers.');
  for (const label of labels) {
    expect(label).not.toContain('THINKING_NOISE');
    expect(label).not.toContain('ACTION_BAR_NOISE');
  }

  await minimap.locator('.ax-outline-row').first().locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-test-id="user-query"]');
  await minimap.locator('.ax-outline-row').nth(1).locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-test-id="model-response"]');

  const assistantParagraph = page.locator('[data-test-id="model-response"] > .markdown p').last();
  await expect(assistantParagraph).toBeVisible();
  await assistantParagraph.selectText();
  const toolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await expect(toolbar).toBeVisible();
  await page.keyboard.press('Escape');

  await openCommandCenter(page);
  await page.locator('#anexo-overlay-host .ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = page.locator('#anexo-overlay-host .ax-prompt-library');
  await expect(library).toBeVisible();
  await library.getByPlaceholder('e.g. Code review').fill('Hyphen prompt');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('Inserted via hyphenated data-test-id composer.');
  await library.getByRole('button', { name: 'Add prompt' }).click();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Hyphen prompt' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  const editor = page.locator('[data-test-id="composer"] [contenteditable="true"][role="textbox"]');
  await expect(editor).toBeVisible();
  await editor.fill('//');
  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Hyphen prompt' }).click();
  await expect(editor).toContainText('Inserted via hyphenated data-test-id composer.');

  await page.close();
});
