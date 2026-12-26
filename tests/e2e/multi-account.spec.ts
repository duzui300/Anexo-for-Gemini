import { expect, test, type BrowserContext, type Locator } from '@playwright/test';
import {
  clearConversationCache,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openSidebar,
  readConversationCache,
  readLocalStorage,
  type IsolatedExtensionContext,
} from './helpers';

const CROSS_ACCOUNT_FOLDER = 'Cross-Account Folder';

interface StoredFolder {
  id: string;
  name: string;
}

interface StoredAnexoDb {
  folders?: Record<string, StoredFolder>;
  conversationFolders?: Record<string, string>;
}

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-multi-account');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

async function ensureFolder(sidebar: Locator, name: string): Promise<Locator> {
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: name });
  if ((await folderRow.count()) === 0) {
    await sidebar.locator('.ax-sidebar__new').click();
    await sidebar.locator('.ax-folder-form input').fill(name);
    await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  }
  await expect(folderRow).toBeVisible();
  return folderRow;
}

async function assignConversationToFolder(
  sidebar: Locator,
  conversationTitle: string,
  folderName: string,
): Promise<void> {
  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  const row = sidebar.locator('.ax-conv-row').filter({ hasText: conversationTitle }).first();
  await row.hover();
  await row.locator('.ax-conv-row__menu-btn').click();
  await sidebar.locator('.ax-conv-menu__folders button').filter({ hasText: folderName }).click();
}

async function ensureCrossAccountFolderAndAssignments(): Promise<void> {
  const stored = await readLocalStorage(context, 'anexo:db');
  const db = stored['anexo:db'] as StoredAnexoDb | undefined;
  const folder = Object.values(db?.folders ?? {}).find((f) => f.name === CROSS_ACCOUNT_FOLDER);
  if (
    folder &&
    db?.conversationFolders?.['u0-conv-1'] === folder.id &&
    db?.conversationFolders?.['u1-conv-1'] === folder.id
  ) {
    return;
  }

  const setupPage = await newGeminiPage(context, {
    url: 'https://gemini.google.com/u/0/app/u0-conv-1?theme=dark',
    preserveCache: true,
  });
  const sidebar = setupPage.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2, { timeout: 20_000 });
  await ensureFolder(sidebar, CROSS_ACCOUNT_FOLDER);
  await assignConversationToFolder(sidebar, 'Personal trip itinerary', CROSS_ACCOUNT_FOLDER);
  await expect
    .poll(async () => (await readConversationCache(context))['u0-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/0');

  await setupPage.goto('https://gemini.google.com/u/1/app/u1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(setupPage);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2, { timeout: 20_000 });
  await assignConversationToFolder(sidebar, 'Work Q4 roadmap review', CROSS_ACCOUNT_FOLDER);
  await expect
    .poll(async () => (await readConversationCache(context))['u1-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/1');

  await setupPage.close();
}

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

  const folderRow = await ensureFolder(sidebar, CROSS_ACCOUNT_FOLDER);
  await assignConversationToFolder(sidebar, 'Personal trip itinerary', CROSS_ACCOUNT_FOLDER);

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
  await assignConversationToFolder(sidebar, 'Work Q4 roadmap review', CROSS_ACCOUNT_FOLDER);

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

  await page.screenshot({ path: test.info().outputPath('multi-account-sidebar.png') });
  await page.close();
});

test('preserves saved folders and assignments across disjoint sidebar reconciliation on account switches', async () => {
  await ensureCrossAccountFolderAndAssignments();

  // Open /u/0 with preserved cache and storage (seeded above when run alone).
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/u/0/app/u0-conv-1?theme=dark',
    preserveCache: true,
  });
  const sidebar = page.locator('#anexo-sidebar-host');
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: CROSS_ACCOUNT_FOLDER });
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

  // Poll until lifecycle's debounced mutation observer reconciles the replaced
  // DOM rows and re-indexes the organizer list on reopen.
  await expect
    .poll(
      async () => {
        if (
          await sidebar
            .locator('.ax-sidebar')
            .isVisible()
            .catch(() => false)
        ) {
          await page.keyboard.press('Escape');
          await expect(sidebar.locator('.ax-sidebar')).toBeHidden();
        }
        await openSidebar(page);
        await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
        return sidebar
          .locator('.ax-conv-row__link')
          .filter({ hasText: 'Work Q4 roadmap review' })
          .count();
      },
      { timeout: 10_000 },
    )
    .toBe(1);

  // Disjoint replacement must not drop the saved folder or its /u/0 assignment.
  await expect(folderRow).toBeVisible();

  // Confirm /u/1's assignment in the same folder was preserved and restore /u/1's cache scope.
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
  await expect
    .poll(async () => (await readConversationCache(context))['u1-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/1');

  // Reload /u/0 and confirm both the folder and /u/0 assignment are still intact.
  await page.goto('https://gemini.google.com/u/0/app/u0-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(folderRow).toBeVisible({ timeout: 20_000 });
  await folderRow.click();
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toHaveCount(1);

  await page.close();
});

test('handles bare /app to /u/0/app transitions and account-prefixed Gem and Share routes', async () => {
  await clearConversationCache(context);

  // 1. Bare /app route keeps unprefixed links while scoping cache entries to u/0.
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/app/conv-1?theme=dark',
    preserveCache: true,
  });
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/app/conv-1"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/conv-1"]')).toHaveCount(0);
  await expect
    .poll(async () => (await readConversationCache(context))['conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/0');

  // 2. Transition from bare /app to explicit /u/0/app without clearing storage.
  await page.goto('https://gemini.google.com/u/0/app/u0-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect(sidebar.locator('a.ax-conv-row__link[href="/u/0/app/u0-conv-1"]')).toContainText(
    'Personal trip itinerary',
  );
  await expect
    .poll(async () => (await readConversationCache(context))['u0-conv-1']?.account, {
      timeout: 10_000,
    })
    .toBe('u/0');

  // 3. Account-prefixed Gem route (/u/1/gem/...) preserves /u/1 prefix and Gem metadata.
  await page.goto('https://gemini.google.com/u/1/gem/work-gem/u1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(
    sidebar.locator('a.ax-conv-row__link[href="/u/1/gem/work-gem/u1-conv-1"]'),
  ).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(
      async () => {
        const record = (await readConversationCache(context))['u1-conv-1'];
        return record
          ? { account: record.account, routeKind: record.routeKind, gemId: record.gemId }
          : null;
      },
      { timeout: 10_000 },
    )
    .toEqual({ account: 'u/1', routeKind: 'gem', gemId: 'work-gem' });

  // 4. Account-prefixed Share route (/b/1/share/...) preserves /b/1 prefix and Share metadata.
  await page.goto('https://gemini.google.com/b/1/share/b1-conv-1?theme=dark', {
    waitUntil: 'domcontentloaded',
  });
  await openSidebar(page);
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/share/b1-conv-1"]')).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(
      async () => {
        const record = (await readConversationCache(context))['b1-conv-1'];
        return record ? { account: record.account, routeKind: record.routeKind } : null;
      },
      { timeout: 10_000 },
    )
    .toEqual({ account: 'b/1', routeKind: 'share' });

  // Account-scoped search on /b/1/share/... does not leak /u/1 or /u/0 entries.
  const searchInput = sidebar.locator('.ax-sidebar__search');
  await searchInput.fill('Work Q4');
  await expect(
    sidebar.locator('a.ax-conv-row__link[href="/u/1/gem/work-gem/u1-conv-1"]'),
  ).toHaveCount(0);
  await searchInput.fill('Brand workspace');
  await expect(sidebar.locator('a.ax-conv-row__link[href="/b/1/share/b1-conv-1"]')).toBeVisible({
    timeout: 10_000,
  });

  await page.close();
});
