import { expect, test, type BrowserContext } from '@playwright/test';
import {
  clearConversationCache,
  launchExtensionContext,
  newGeminiPage,
  openSidebar,
  readConversationCache,
} from './helpers';

let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  context = await launchExtensionContext('anexo-multi-account');
});

test.afterAll(async () => {
  await context?.close();
});

test('persists account-scoped conversation cache and owning-account links across /u/0, /u/1, and /b/1', async () => {
  await clearConversationCache(context);

  // 1. Start on /u/0, verify its catalog, create a folder, and file a /u/0 chat.
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/u/0/app/u0-conv-1?theme=dark',
    preserveCache: true,
  });
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2, { timeout: 20_000 });
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toContainText(
    'Personal trip itinerary',
  );
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-2"]')).toContainText(
    'Home espresso dial-in log',
  );

  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill('Cross-Account Folder');
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: 'Cross-Account Folder' });
  await expect(folderRow).toBeVisible();

  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  const u0Row = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Personal trip itinerary' })
    .first();
  await u0Row.hover();
  await u0Row.locator('.ax-conv-row__menu-btn').click();
  await sidebar
    .locator('.ax-conv-menu__folders button')
    .filter({ hasText: 'Cross-Account Folder' })
    .click();

  // Wait for the debounced conversation cache flush (800ms) to write /u/0 entries.
  await expect
    .poll(async () => (await readConversationCache(context))['u0-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/0');

  // 2. Navigate to /u/1 without clearing extension storage.
  await page.goto('https://gemini.google.com/u/1/app/u1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2, { timeout: 20_000 });
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/1/app/u1-conv-1"]')).toContainText(
    'Work Q4 roadmap review',
  );
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/1/app/u1-conv-2"]')).toContainText(
    'Incident postmortem template',
  );

  // Saved folder survives switching to /u/1; file a /u/1 chat into it as well.
  await expect(folderRow).toBeVisible();
  const u1Row = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Work Q4 roadmap review' })
    .first();
  await u1Row.hover();
  await u1Row.locator('.ax-conv-row__menu-btn').click();
  await sidebar
    .locator('.ax-conv-menu__folders button')
    .filter({ hasText: 'Cross-Account Folder' })
    .click();

  await expect
    .poll(async () => (await readConversationCache(context))['u1-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/1');

  // 3. Navigate to /b/1 without clearing extension storage.
  await page.goto('https://gemini.google.com/b/1/app/b1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2, { timeout: 20_000 });
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/app/b1-conv-1"]')).toContainText(
    'Brand workspace campaign brief',
  );
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/app/b1-conv-2"]')).toContainText(
    'Partner co-marketing checklist',
  );

  await expect
    .poll(async () => (await readConversationCache(context))['b1-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('b/1');

  // Assert all three accounts coexist with account-scoped entries in chrome.storage.local.
  const cache = await readConversationCache(context);
  expect(cache['u0-conv-1']).toMatchObject({
    id: 'u0-conv-1',
    title: 'Personal trip itinerary',
    account: 'u/0',
  });
  expect(cache['u0-conv-2']).toMatchObject({
    id: 'u0-conv-2',
    title: 'Home espresso dial-in log',
    account: 'u/0',
  });
  expect(cache['u1-conv-1']).toMatchObject({
    id: 'u1-conv-1',
    title: 'Work Q4 roadmap review',
    account: 'u/1',
  });
  expect(cache['b1-conv-1']).toMatchObject({
    id: 'b1-conv-1',
    title: 'Brand workspace campaign brief',
    account: 'b/1',
  });

  // 4. Account-scoped search from /b/1 excludes other accounts' cached chats and matches /b/1 chats.
  const searchInput = sidebar.locator('.ax-sidebar__search');
  await searchInput.fill('Personal trip');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/app/b1-conv-1"]')).toHaveCount(0);
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toHaveCount(0);

  await searchInput.fill('Work Q4');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/1/app/u1-conv-1"]')).toHaveCount(0);

  await searchInput.fill('Brand workspace');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/app/b1-conv-1"]')).toBeVisible({
    timeout: 10_000,
  });

  await searchInput.fill('');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/app/b1-conv-1"]')).toBeVisible();

  await page.screenshot({ path: '/tmp/multi-account-sidebar.png' });
  await page.close();
});

test('preserves saved folders and assignments across disjoint sidebar reconciliation on account switches', async () => {
  // Open /u/0 with preserved cache and storage from the previous test.
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/u/0/app/u0-conv-1?theme=dark',
    preserveCache: true,
  });
  const sidebar = page.locator('#anexo-sidebar-host');
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: 'Cross-Account Folder' });
  await expect(folderRow).toBeVisible({ timeout: 20_000 });

  // Verify the /u/0 folder assignment survived switching through /u/1 and /b/1.
  await folderRow.click();
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toHaveCount(1);
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toContainText(
    'Personal trip itinerary',
  );

  // Simulate an in-place disjoint sidebar replacement (all /u/0 rows swapped for
  // disjoint /u/1 rows while expanded) to exercise detectRemovedSidebarIds.
  await page.evaluate(() => {
    const nav = document.querySelector('.side-nav');
    if (!nav) return;
    nav.replaceChildren();
    const rows: readonly [string, string][] = [
      ['u1-conv-1', 'Work Q4 roadmap review'],
      ['u1-conv-2', 'Incident postmortem template'],
    ];
    for (const [id, title] of rows) {
      const row = document.createElement('div');
      row.className = 'conversation';
      row.setAttribute('jslog', JSON.stringify([`c_${id}`]));
      const span = document.createElement('span');
      span.className = 'conversation-title';
      span.textContent = title;
      row.append(span);
      nav.append(row);
    }
  });

  // Wait past lifecycle's 400ms mutation debounce so reconciliation runs.
  await page.waitForTimeout(800);

  // Disjoint replacement must not drop the saved folder or its /u/0 assignment.
  await expect(folderRow).toBeVisible();

  // Reload /u/0 and confirm both the folder and /u/0 assignment are still intact.
  await page.goto('https://gemini.google.com/u/0/app/u0-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(folderRow).toBeVisible({ timeout: 20_000 });
  await folderRow.click();
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toHaveCount(1);

  // Also confirm /u/1's assignment in the same folder was preserved.
  await page.goto('https://gemini.google.com/u/1/app/u1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(folderRow).toBeVisible({ timeout: 20_000 });
  await folderRow.click();
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/1/app/u1-conv-1"]')).toHaveCount(1);
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/1/app/u1-conv-1"]')).toContainText(
    'Work Q4 roadmap review',
  );

  await page.close();
});
