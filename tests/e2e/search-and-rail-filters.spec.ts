import { expect, test, type BrowserContext } from '@playwright/test';
import {
  clearConversationCache,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openRailTab,
  openSidebar,
  seedConversationCache,
  type IsolatedExtensionContext,
} from './helpers';
import {
  buildRecencyBucketTimestamps,
  createSidebarFolder,
  deleteSidebarFolder,
} from './search-export-helpers';

const NOTE_TEXT_CONV1 = 'QUARTZ_NOTE_TOKEN_77 remember stable ids';
const NOTE_TEXT_CONV2 = 'COBALT_NOTE_TOKEN_88 service worker checklist';
const FOLDER_NAME = 'Orchid Archive';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-search-rail-filters');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

test('searches local metadata across sidebar, Quick Switch, and Session Board with match-source badges', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // 1. Create a folder and move conv-search-only ("Hidden note-taking chat") into it.
  await createSidebarFolder(sidebar, FOLDER_NAME);
  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3);

  const searchOnlyRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Hidden note-taking chat' })
    .first();
  await searchOnlyRow.hover();
  await searchOnlyRow.locator('.ax-conv-row__menu-btn').click();
  await sidebar.locator('.ax-conv-menu').getByRole('menuitem', { name: FOLDER_NAME }).click();

  // 2. Add a note on conv-1 anchored to its user prompt ("How should I design bookmarks that survive DOM changes?").
  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Add note' })
    .click();

  const notesPanel = page.locator('#anexo-rail-host .ax-notes');
  await expect(notesPanel).toBeVisible();
  await notesPanel.locator('.ax-note-editor__input').fill(NOTE_TEXT_CONV1);
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // 3. Navigate to conv-2 ("Chrome MV3 service worker notes") and bookmark its prompt ("How do I keep a service worker alive?").
  await page.goto('https://gemini.google.com/app/conv-2?theme=dark&clean=1', {
    waitUntil: 'domcontentloaded',
  });
  await openRailTab(page, 0, 'minimap');
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Bookmark message' })
    .click();

  await openRailTab(page, 1, 'bookmarks');
  await expect(page.locator('#anexo-rail-host .ax-bookmarks .ax-outline-row')).toHaveCount(1);

  // 4. Verify sidebar metadata search and .ax-match-hint badges.
  await openSidebar(page);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  const sidebarSearch = sidebar.locator('.ax-sidebar__search');

  const sidebarCases: Array<{ query: string; expectedTitle: string; expectedBadge: string }> = [
    {
      query: 'QUARTZ_NOTE_TOKEN_77',
      expectedTitle: 'Designing a local-first bookmark system',
      expectedBadge: 'Note',
    },
    {
      query: 'survive DOM changes',
      expectedTitle: 'Designing a local-first bookmark system',
      expectedBadge: 'Note',
    },
    {
      query: 'service worker alive',
      expectedTitle: 'Chrome MV3 service worker notes',
      expectedBadge: 'Bookmark',
    },
    {
      query: FOLDER_NAME,
      expectedTitle: 'Hidden note-taking chat',
      expectedBadge: 'Folder',
    },
  ];

  for (const { query, expectedTitle, expectedBadge } of sidebarCases) {
    await sidebarSearch.fill(query);
    await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(1);
    const hit = sidebar.locator('.ax-conv-row__link').first();
    await expect(hit).toContainText(expectedTitle);
    await expect(hit.locator('.ax-match-hint')).toHaveText(expectedBadge);
  }

  // Clear sidebar search and verify all 3 chats return.
  await sidebarSearch.fill('');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3);

  // 5. Verify Quick Switch metadata search and match-source hint badges.
  await page.keyboard.press('Escape');
  await expect(sidebar.locator('.ax-sidebar')).toBeHidden();

  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('#anexo-overlay-host .ax-palette');
  await expect(palette).toBeVisible();
  const paletteInput = palette.locator('input');
  await expect(paletteInput).toBeFocused();

  for (const { query, expectedTitle, expectedBadge } of sidebarCases) {
    await paletteInput.fill(query);
    const chatOption = palette
      .locator('[role="group"][aria-label="Chats"] [role="option"]')
      .filter({ hasText: expectedTitle });
    await expect(chatOption).toHaveCount(1);
    await expect(chatOption.locator('.ax-palette__hint')).toHaveText(expectedBadge);
  }

  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  // 6. Verify Session Board metadata search and .ax-match-hint badges.
  await openSidebar(page);
  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);
  const boardSearch = board.locator('.ax-board__search-input');

  for (const { query, expectedTitle, expectedBadge } of sidebarCases) {
    await boardSearch.fill(query);
    await expect(board.locator('.ax-board-card')).toHaveCount(1);
    const card = board.locator('.ax-board-card').first();
    await expect(card).toContainText(expectedTitle);
    await expect(card.locator('.ax-match-hint')).toHaveText(expectedBadge);
  }

  await page.screenshot({ path: test.info().outputPath('session-board-metadata-search.png') });

  await boardSearch.fill('');
  await expect(board.locator('.ax-board-card')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(board).toBeHidden();

  // Clean up folder, bookmark, and note.
  await openSidebar(page);
  await deleteSidebarFolder(sidebar, FOLDER_NAME);

  await openRailTab(page, 1, 'bookmarks');
  const conv2Bookmarks = page.locator('#anexo-rail-host .ax-bookmarks .ax-outline-row');
  if ((await conv2Bookmarks.count()) > 0) {
    await conv2Bookmarks.first().getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(conv2Bookmarks).toHaveCount(0);
  }

  await page.goto('https://gemini.google.com/app/conv-1?theme=dark&clean=1', {
    waitUntil: 'domcontentloaded',
  });
  await openRailTab(page, 2, 'notes');
  const conv1Notes = page.locator('#anexo-rail-host .ax-notes .ax-note-row');
  if ((await conv1Notes.count()) > 0) {
    await conv1Notes.first().getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(conv1Notes).toHaveCount(0);
  }

  await page.close();
});

test('filters right rail Notes and Bookmarks across Current and All scopes with empty states and clear controls', async () => {
  const page = await newGeminiPage(context);
  const minimap = page.locator('#anexo-rail-host .ax-minimap');

  // 1. Seed a note and bookmark on conv-1.
  await openRailTab(page, 0, 'minimap');
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Bookmark message' })
    .click();
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Add note' })
    .click();

  const notesPanel = page.locator('#anexo-rail-host .ax-notes');
  await expect(notesPanel).toBeVisible();
  await notesPanel.locator('.ax-note-editor__input').fill(NOTE_TEXT_CONV1);
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // 2. Seed a note and bookmark on conv-2.
  await page.goto('https://gemini.google.com/app/conv-2?theme=dark&clean=1', {
    waitUntil: 'domcontentloaded',
  });
  await openRailTab(page, 0, 'minimap');
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Bookmark message' })
    .click();
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Add note' })
    .click();

  await expect(notesPanel).toBeVisible();
  await notesPanel.locator('.ax-note-editor__input').fill(NOTE_TEXT_CONV2);
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // 3. Return to conv-1 and exercise NotesPanel filter across Current chat and All scopes.
  await page.goto('https://gemini.google.com/app/conv-1?theme=dark&clean=1', {
    waitUntil: 'domcontentloaded',
  });
  await openRailTab(page, 2, 'notes');

  const notesFilter = notesPanel.locator('.ax-rail__search');
  const notesCurrentTab = notesPanel.locator('.ax-subtab').filter({ hasText: 'Current chat' });
  const notesAllTab = notesPanel.locator('.ax-subtab').filter({ hasText: /^All$/ });

  await expect(notesCurrentTab).toHaveAttribute('data-active', 'true');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);
  await expect(notesPanel.locator('.ax-note-row').first()).toContainText(NOTE_TEXT_CONV1);

  // Match in Current chat scope, then clear via inline clear button.
  await notesFilter.fill('QUARTZ_NOTE_TOKEN_77');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);
  await notesPanel.locator('.ax-rail__search-clear').click();
  await expect(notesFilter).toHaveValue('');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // Miss in Current chat scope (token exists only on conv-2) -> empty state + Clear filter button.
  await notesFilter.fill('COBALT_NOTE_TOKEN_88');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(0);
  await expect(notesPanel.locator('.ax-empty-state')).toContainText('No notes match your filter.');
  await notesPanel.locator('.ax-empty-state').getByRole('button', { name: 'Clear filter' }).click();
  await expect(notesFilter).toHaveValue('');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // Switch to All scope -> both notes visible; filter to conv-2 note; then miss and clear.
  await notesAllTab.click();
  await expect(notesAllTab).toHaveAttribute('data-active', 'true');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(2);

  await notesFilter.fill('COBALT_NOTE_TOKEN_88');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);
  await expect(notesPanel.locator('.ax-note-row').first()).toContainText(NOTE_TEXT_CONV2);

  await notesFilter.fill('NON_EXISTENT_NOTE_XYZ');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(0);
  await expect(notesPanel.locator('.ax-empty-state')).toContainText('No notes match your filter.');
  await notesPanel.locator('.ax-empty-state').getByRole('button', { name: 'Clear filter' }).click();
  await expect(notesFilter).toHaveValue('');
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(2);

  // 4. Exercise BookmarksPanel filter across Current chat and All scopes.
  await openRailTab(page, 1, 'bookmarks');
  const bookmarksPanel = page.locator('#anexo-rail-host .ax-bookmarks');
  const bookmarksFilter = bookmarksPanel.locator('.ax-rail__search');
  const bookmarksCurrentTab = bookmarksPanel
    .locator('.ax-subtab')
    .filter({ hasText: 'Current chat' });
  const bookmarksAllTab = bookmarksPanel.locator('.ax-subtab').filter({ hasText: /^All$/ });

  await expect(bookmarksCurrentTab).toHaveAttribute('data-active', 'true');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(1);
  await expect(bookmarksPanel.locator('.ax-outline-row').first()).toContainText(
    'survive DOM changes',
  );

  // Match in Current chat scope, then clear via inline clear button.
  await bookmarksFilter.fill('survive DOM changes');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(1);
  await bookmarksPanel.locator('.ax-rail__search-clear').click();
  await expect(bookmarksFilter).toHaveValue('');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(1);

  // Miss in Current chat scope (preview exists only on conv-2) -> empty state + Clear filter button.
  await bookmarksFilter.fill('service worker alive');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(0);
  await expect(bookmarksPanel.locator('.ax-empty-state')).toContainText(
    'No bookmarks match your filter.',
  );
  await bookmarksPanel
    .locator('.ax-empty-state')
    .getByRole('button', { name: 'Clear filter' })
    .click();
  await expect(bookmarksFilter).toHaveValue('');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(1);

  // Switch to All scope -> both bookmarks visible; filter to conv-2; then miss and clear.
  await bookmarksAllTab.click();
  await expect(bookmarksAllTab).toHaveAttribute('data-active', 'true');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(2);

  await bookmarksFilter.fill('service worker alive');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(1);
  await expect(bookmarksPanel.locator('.ax-outline-row').first()).toContainText(
    'How do I keep a service worker alive?',
  );

  await bookmarksFilter.fill('NON_EXISTENT_BOOKMARK_XYZ');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(0);
  await expect(bookmarksPanel.locator('.ax-empty-state')).toContainText(
    'No bookmarks match your filter.',
  );
  await bookmarksPanel
    .locator('.ax-empty-state')
    .getByRole('button', { name: 'Clear filter' })
    .click();
  await expect(bookmarksFilter).toHaveValue('');
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(2);

  // Clean up all created bookmarks and notes via All scope.
  while ((await bookmarksPanel.locator('.ax-outline-row').count()) > 0) {
    await bookmarksPanel
      .locator('.ax-outline-row')
      .first()
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
  }
  await expect(bookmarksPanel.locator('.ax-outline-row')).toHaveCount(0);

  await openRailTab(page, 2, 'notes');
  await notesAllTab.click();
  while ((await notesPanel.locator('.ax-note-row').count()) > 0) {
    await notesPanel
      .locator('.ax-note-row')
      .first()
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
  }
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(0);

  await page.close();
});

test('renders all five sidebar recency bucket headers from seeded conversation cache timestamps', async () => {
  const now = Date.now();
  const timestamps = buildRecencyBucketTimestamps(now);

  await clearConversationCache(context);
  await seedConversationCache(context, {
    'bucket-today': {
      id: 'bucket-today',
      title: 'Today architecture sync',
      lastSeen: now,
      lastActiveAt: timestamps.today,
      account: 'u/0',
    },
    'bucket-yesterday': {
      id: 'bucket-yesterday',
      title: 'Yesterday debugging log',
      lastSeen: now - 1_000,
      lastActiveAt: timestamps.yesterday,
      account: 'u/0',
    },
    'bucket-week': {
      id: 'bucket-week',
      title: 'Weekly sprint notes',
      lastSeen: now - 2_000,
      lastActiveAt: timestamps.previousWeek,
      account: 'u/0',
    },
    'bucket-month': {
      id: 'bucket-month',
      title: 'Monthly roadmap review',
      lastSeen: now - 3_000,
      lastActiveAt: timestamps.previousMonth,
      account: 'u/0',
    },
    'bucket-older': {
      id: 'bucket-older',
      title: 'Archived design spec',
      lastSeen: now - 4_000,
      lastActiveAt: timestamps.older,
      account: 'u/0',
    },
  });

  // Load with collapsed=1 so Gemini's native sidebar has no live rows and Anexo
  // hydrates the sidebar directly from the seeded local cache.
  const page = await newGeminiPage(context, {
    url: 'https://gemini.google.com/app?theme=dark&collapsed=1',
    preserveCache: true,
  });

  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(5, { timeout: 20_000 });

  const groupTitles = sidebar.locator('.ax-conv-group__title');
  await expect(groupTitles).toHaveText([
    'Today',
    'Yesterday',
    'Previous 7 days',
    'Previous 30 days',
    'Older',
  ]);

  const expectedGroups: Array<[string, string]> = [
    ['Today', 'Today architecture sync'],
    ['Yesterday', 'Yesterday debugging log'],
    ['Previous 7 days', 'Weekly sprint notes'],
    ['Previous 30 days', 'Monthly roadmap review'],
    ['Older', 'Archived design spec'],
  ];

  for (const [bucketLabel, chatTitle] of expectedGroups) {
    const group = sidebar.locator('.ax-conv-group').filter({
      has: page.locator('.ax-conv-group__title', { hasText: new RegExp(`^${bucketLabel}$`) }),
    });
    await expect(group.locator('.ax-conv-row__link')).toHaveCount(1);
    await expect(group.locator('.ax-conv-row__link').first()).toContainText(chatTitle);
  }

  await page.screenshot({ path: test.info().outputPath('sidebar-recency-buckets.png') });

  await clearConversationCache(context);
  await page.close();
});
