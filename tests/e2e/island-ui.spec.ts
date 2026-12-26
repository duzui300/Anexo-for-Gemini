import { expect, test, type BrowserContext } from '@playwright/test';
import {
  expectJumpFlash,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openRailTab,
  type IsolatedExtensionContext,
} from './helpers';

const ISLAND_LONG_URL = 'https://gemini.google.com/app/conv-island-long?theme=dark&ui=island';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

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
