import { expect, test, type BrowserContext, type Locator } from '@playwright/test';
import {
  launchIsolatedExtensionContext,
  newGeminiPage,
  openRailTab,
  openSidebar,
  type IsolatedExtensionContext,
} from './helpers';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-bulk-filters');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

async function createFolder(sidebar: Locator, name: string): Promise<Locator> {
  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill(name);
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: name });
  await expect(folderRow).toBeVisible();
  return folderRow;
}

async function deleteFolder(sidebar: Locator, name: string): Promise<void> {
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: name });
  if ((await folderRow.count()) === 0) return;
  await folderRow.hover();
  await folderRow.locator('.ax-folder-row__menu-btn').click();
  await sidebar.locator('.ax-folder-menu').getByRole('menuitem', { name: 'Delete folder' }).click();
  await expect(folderRow).toHaveCount(0);
}

test('organizer sidebar select mode bulk-moves multiple conversations into a folder and back to Unfiled', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  const folderRow = await createFolder(sidebar, 'Bulk Organizer');
  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3);

  // Enter select mode in the Organizer sidebar.
  await sidebar
    .locator('.ax-conv-section__head')
    .getByRole('button', { name: 'Select', exact: true })
    .click();

  const bulkBar = sidebar.locator('.ax-bulk-bar');
  await expect(bulkBar).toBeVisible();
  await expect(bulkBar.locator('.ax-bulk-bar__summary')).toContainText('0 selected');
  const moveBtn = bulkBar.getByRole('button', { name: 'Move', exact: true });
  await expect(moveBtn).toBeDisabled();

  // Select two fixture conversations and bulk-move them into Bulk Organizer.
  await sidebar
    .locator('.ax-conv-check input[aria-label="Designing a local-first bookmark system"]')
    .check();
  await sidebar
    .locator('.ax-conv-check input[aria-label="Chrome MV3 service worker notes"]')
    .check();
  await expect(bulkBar.locator('.ax-bulk-bar__summary')).toContainText('2 selected');
  await expect(moveBtn).toBeEnabled();

  await bulkBar.locator('select').selectOption({ label: 'Bulk Organizer' });
  await moveBtn.click();

  // Exit select mode and verify both chats moved into Bulk Organizer.
  await bulkBar.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(bulkBar).toHaveCount(0);

  await folderRow.click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2);
  await expect(
    sidebar
      .locator('.ax-conv-row__link')
      .filter({ hasText: 'Designing a local-first bookmark system' }),
  ).toBeVisible();
  await expect(
    sidebar.locator('.ax-conv-row__link').filter({ hasText: 'Chrome MV3 service worker notes' }),
  ).toBeVisible();

  await sidebar.locator('.ax-folder-row').filter({ hasText: 'Unfiled' }).click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(1);
  await expect(sidebar.locator('.ax-conv-row__link').first()).toContainText(
    'Hidden note-taking chat',
  );

  // Reload to verify persisted folder assignments.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openSidebar(page);
  await expect(folderRow).toBeVisible({ timeout: 20_000 });
  await folderRow.click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(2);

  // Bulk-move both conversations back to Unfiled.
  await sidebar
    .locator('.ax-conv-section__head')
    .getByRole('button', { name: 'Select', exact: true })
    .click();
  await expect(bulkBar).toBeVisible();
  await sidebar
    .locator('.ax-conv-check input[aria-label="Designing a local-first bookmark system"]')
    .check();
  await sidebar
    .locator('.ax-conv-check input[aria-label="Chrome MV3 service worker notes"]')
    .check();
  await expect(bulkBar.locator('.ax-bulk-bar__summary')).toContainText('2 selected');

  await bulkBar.locator('select').selectOption('unfiled');
  await moveBtn.click();

  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(0);
  await expect(sidebar.getByText(/This folder is empty/)).toBeVisible();

  await sidebar.locator('.ax-folder-row').filter({ hasText: 'Unfiled' }).click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3);

  // Clean up created folder so subsequent tests see a clean folder tree.
  await deleteFolder(sidebar, 'Bulk Organizer');
  await page.close();
});

test('session board filters by notesOnly and bookmarksOnly and bulk-moves selected cards', async () => {
  const page = await newGeminiPage(context);

  // 1. Create a note on conv-1 ("Designing a local-first bookmark system").
  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });
  await minimap
    .locator('.ax-outline-row')
    .first()
    .getByRole('button', { name: 'Add note' })
    .click();

  const notes = page.locator('#anexo-rail-host .ax-notes');
  await expect(notes).toBeVisible();
  await notes.locator('.ax-note-editor__input').fill('Board filter chip note on conv-1.');
  await notes.getByRole('button', { name: 'Add note' }).click();
  await expect(notes.locator('.ax-note-row')).toHaveCount(1);

  // 2. Navigate to conv-2 ("Chrome MV3 service worker notes") and create a bookmark.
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

  // 3. Create a destination folder in the sidebar and open Session Board.
  await openSidebar(page);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await createFolder(sidebar, 'Board Bulk Folder');
  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();

  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);
  await expect(board.locator('.ax-board-main__scope .ax-badge')).toHaveText('3');

  const conv1Card = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Designing a local-first bookmark system' });
  const conv2Card = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Chrome MV3 service worker notes' });
  await expect(conv1Card.locator('.ax-board-card__meta [title="Notes"]')).toHaveText('1');
  await expect(conv2Card.locator('.ax-board-card__meta [title="Bookmarks"]')).toHaveText('1');

  // 4. Verify notesOnly and bookmarksOnly filter chips and combined filtering.
  const notesChip = board.locator('.ax-board-chip').filter({ hasText: 'Has notes' });
  const bookmarksChip = board.locator('.ax-board-chip').filter({ hasText: 'Has bookmarks' });

  await notesChip.click();
  await expect(notesChip).toHaveAttribute('data-active', 'true');
  await expect(board.locator('.ax-board-main__scope .ax-badge')).toHaveText('1');
  await expect(board.locator('.ax-board-card')).toHaveCount(1);
  await expect(board.locator('.ax-board-card')).toContainText(
    'Designing a local-first bookmark system',
  );

  // Enabling both filters at once narrows to chats with both notes and bookmarks (0).
  await bookmarksChip.click();
  await expect(bookmarksChip).toHaveAttribute('data-active', 'true');
  await expect(board.locator('.ax-board-main__scope .ax-badge')).toHaveText('0');
  await expect(board.locator('.ax-board-card')).toHaveCount(0);
  await expect(board.locator('.ax-board-empty')).toBeVisible();

  // Toggling notesOnly off leaves bookmarksOnly active (1 card: conv-2).
  await notesChip.click();
  await expect(notesChip).toHaveAttribute('data-active', 'false');
  await expect(bookmarksChip).toHaveAttribute('data-active', 'true');
  await expect(board.locator('.ax-board-main__scope .ax-badge')).toHaveText('1');
  await expect(board.locator('.ax-board-card')).toHaveCount(1);
  await expect(board.locator('.ax-board-card')).toContainText('Chrome MV3 service worker notes');

  await page.screenshot({ path: test.info().outputPath('session-board-filters.png') });

  // Clear filters restores all 3 cards.
  await board.locator('.ax-board-clear').click();
  await expect(notesChip).toHaveAttribute('data-active', 'false');
  await expect(bookmarksChip).toHaveAttribute('data-active', 'false');
  await expect(board.locator('.ax-board-main__scope .ax-badge')).toHaveText('3');
  await expect(board.locator('.ax-board-card')).toHaveCount(3);

  // 5. Exercise Session Board select mode and bulkMove into Board Bulk Folder.
  await board.locator('.ax-board-main__select').click();
  const boardBulkBar = board.locator('.ax-board-bulk');
  await expect(boardBulkBar).toBeVisible();
  await expect(boardBulkBar.locator('.ax-board-bulk__summary')).toContainText('0 selected');
  const boardMoveBtn = boardBulkBar.getByRole('button', { name: 'Move', exact: true });
  await expect(boardMoveBtn).toBeDisabled();

  await board
    .locator('.ax-board-card__check input[aria-label="Designing a local-first bookmark system"]')
    .check();
  await board
    .locator('.ax-board-card__check input[aria-label="Chrome MV3 service worker notes"]')
    .check();
  await expect(boardBulkBar.locator('.ax-board-bulk__summary')).toContainText('2 selected');

  await boardBulkBar.locator('select').selectOption({ label: 'Board Bulk Folder' });
  await expect(boardMoveBtn).toBeEnabled();
  await boardMoveBtn.click();

  await expect(board.locator('.ax-board__notice')).toContainText('Chats moved: 2.');
  await expect(boardBulkBar).toHaveCount(0);

  const railFolder = board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Board Bulk Folder' });
  await expect(railFolder.locator('.ax-row-badge')).toHaveText('2');
  await railFolder.click();
  await expect(board.locator('.ax-board-card')).toHaveCount(2);

  await board.locator('.ax-board-rail__row').filter({ hasText: 'Unfiled' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(1);
  await expect(board.locator('.ax-board-card')).toContainText('Hidden note-taking chat');

  // Reload to confirm persisted assignments on the Session Board.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openSidebar(page);
  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  await expect(board).toBeVisible();
  await railFolder.click();
  await expect(board.locator('.ax-board-card')).toHaveCount(2);

  // Bulk-move both cards back to Unfiled.
  await board.locator('.ax-board-main__select').click();
  await expect(boardBulkBar).toBeVisible();
  await board
    .locator('.ax-board-card__check input[aria-label="Designing a local-first bookmark system"]')
    .check();
  await board
    .locator('.ax-board-card__check input[aria-label="Chrome MV3 service worker notes"]')
    .check();
  await boardBulkBar.locator('select').selectOption('unfiled');
  await boardMoveBtn.click();

  await expect(board.locator('.ax-board__notice')).toContainText('Chats moved: 2.');
  await expect(board.locator('.ax-board-card')).toHaveCount(0);
  await board.locator('.ax-board-rail__row').filter({ hasText: 'Unfiled' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);

  await page.keyboard.press('Escape');
  await expect(board).toBeHidden();

  // 6. Clean up created folder, bookmark, and note.
  await openSidebar(page);
  await deleteFolder(sidebar, 'Board Bulk Folder');

  await openRailTab(page, 1, 'bookmarks');
  const bookmarkRows = page.locator('#anexo-rail-host .ax-bookmarks .ax-outline-row');
  if ((await bookmarkRows.count()) > 0) {
    await bookmarkRows.first().getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(bookmarkRows).toHaveCount(0);
  }

  await page.goto('https://gemini.google.com/app/conv-1?theme=dark&clean=1', {
    waitUntil: 'domcontentloaded',
  });
  await openRailTab(page, 2, 'notes');
  const noteRows = page.locator('#anexo-rail-host .ax-notes .ax-note-row');
  if ((await noteRows.count()) > 0) {
    await noteRows.first().getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(noteRows).toHaveCount(0);
  }

  await page.close();
});
