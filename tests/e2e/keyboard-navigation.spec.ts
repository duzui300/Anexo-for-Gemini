import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
  expectJumpFlash,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openRailTab,
  type IsolatedExtensionContext,
} from './helpers';
import {
  expectDeepFocused,
  expectFocusInside,
  expectFocusedHost,
  expectRovingTabIndex,
  tabbableLocators,
} from './keyboard-helpers';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-keyboard-nav');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

async function createRootFolder(page: Page, name: string): Promise<void> {
  const sidebar = page.locator('#anexo-sidebar-host');
  await sidebar.locator('.ax-sidebar__new').click();
  const form = sidebar.locator('.ax-folder-form');
  await expect(form).toBeVisible();
  await form.locator('input').fill(name);
  await form.locator('button[type="submit"]').click();
  await expect(
    sidebar.locator('[role="treeitem"]').filter({ hasText: name }).first(),
  ).toBeVisible();
}

async function createSubfolder(page: Page, parentName: string, childName: string): Promise<void> {
  const sidebar = page.locator('#anexo-sidebar-host');
  const parentRow = sidebar
    .locator('.ax-folder-row')
    .filter({ has: page.locator('.ax-row-label', { hasText: new RegExp(`^${parentName}$`) }) })
    .first();
  await parentRow.hover();
  await parentRow.locator('.ax-folder-row__menu-btn').click();
  const menu = sidebar.locator('.ax-folder-menu');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Add subfolder' }).click();
  const form = sidebar.locator('.ax-folder-form');
  await expect(form).toBeVisible();
  await form.locator('input').fill(childName);
  await form.locator('button[type="submit"]').click();
  await expect(
    sidebar.locator('[role="treeitem"]').filter({ hasText: childName }).first(),
  ).toBeVisible();
}

async function assertDialogFocusTrapWrap(page: Page, dialog: Locator): Promise<void> {
  const tabbables = tabbableLocators(dialog);
  const count = await tabbables.count();
  expect(count).toBeGreaterThanOrEqual(2);

  const first = tabbables.first();
  const last = tabbables.last();

  // Focusing the first tabbable and pressing Shift+Tab wraps to the last tabbable
  // inside #anexo-overlay-host without leaking focus to the host page.
  await first.focus();
  await expectDeepFocused(first, 'anexo-overlay-host');
  await page.keyboard.press('Shift+Tab');
  await expectDeepFocused(last, 'anexo-overlay-host');

  // Pressing Tab from the last tabbable wraps back to the first tabbable.
  await page.keyboard.press('Tab');
  await expectDeepFocused(first, 'anexo-overlay-host');
}

test('traps Tab/Shift+Tab inside SessionBoard, CommandPalette, and CommandCenter and restores focus on Escape', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  const launcher = sidebar.locator('.ax-sidebar-launcher');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // 1. SessionBoard: opened from sidebar header (hands off return target to launcher).
  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  await expectFocusInside(board, 'anexo-overlay-host');
  await assertDialogFocusTrapWrap(page, board);

  await page.keyboard.press('Escape');
  await expect(board).toBeHidden();
  await expectDeepFocused(launcher, 'anexo-sidebar-host');

  // 2. CommandPalette: opened via Control+Shift+K while focused on launcher.
  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('#anexo-overlay-host .ax-palette');
  const combobox = palette.getByRole('combobox');
  await expect(palette).toBeVisible();
  await expectDeepFocused(combobox, 'anexo-overlay-host');

  // Tab and Shift+Tab keep focus trapped on the single tabbable combobox without leaking to host page.
  await page.keyboard.press('Tab');
  await expectDeepFocused(combobox, 'anexo-overlay-host');
  await page.keyboard.press('Shift+Tab');
  await expectDeepFocused(combobox, 'anexo-overlay-host');

  // ArrowDown / ArrowUp / End / Home update aria-activedescendant inside the palette.
  const firstActiveId = await combobox.getAttribute('aria-activedescendant');
  expect(firstActiveId).toBeTruthy();
  await page.keyboard.press('ArrowDown');
  await expect(combobox).not.toHaveAttribute('aria-activedescendant', firstActiveId!);
  await page.keyboard.press('Home');
  await expect(combobox).toHaveAttribute('aria-activedescendant', firstActiveId!);

  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expectDeepFocused(launcher, 'anexo-sidebar-host');

  // 3. CommandCenter: opened from the rail footer trigger button.
  await openRailTab(page, 0, 'minimap');
  const railSettingsBtn = page
    .locator('#anexo-rail-host .ax-rail__footer')
    .getByRole('button', { name: 'Open Command Center' });
  await railSettingsBtn.focus();
  await expectDeepFocused(railSettingsBtn, 'anexo-rail-host');
  await page.keyboard.press('Enter');

  const commandCenter = page.locator('#anexo-overlay-host .ax-command');
  const closeBtn = commandCenter
    .locator('.ax-command__header')
    .getByRole('button', { name: 'Close' });
  await expect(commandCenter).toBeVisible();
  await expectDeepFocused(closeBtn, 'anexo-overlay-host');
  await assertDialogFocusTrapWrap(page, commandCenter);

  await page.keyboard.press('Escape');
  await expect(commandCenter).toBeHidden();
  await expectDeepFocused(railSettingsBtn, 'anexo-rail-host');

  await page.close();
});

test('unwinds stacked Escape layers across Shadow DOM boundaries back to .ax-sidebar-launcher', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  const sidebarDrawer = sidebar.locator('.ax-sidebar');
  const launcher = sidebar.locator('.ax-sidebar-launcher');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // Stack A: sidebar drawer -> conversation context menu (.ax-conv-menu).
  const firstConvRow = sidebar.locator('.ax-conv-row').first();
  await firstConvRow.hover();
  const convMenuBtn = firstConvRow.locator('.ax-conv-row__menu-btn');
  await convMenuBtn.click();
  const convMenu = sidebar.locator('.ax-conv-menu');
  await expect(convMenu).toBeVisible();
  await expectFocusInside(convMenu, 'anexo-sidebar-host');

  // 1st Escape closes only the context menu; sidebar drawer stays open and trigger regains focus.
  await page.keyboard.press('Escape');
  await expect(convMenu).toBeHidden();
  await expect(sidebarDrawer).toBeVisible();
  await expectDeepFocused(convMenuBtn, 'anexo-sidebar-host');

  // 2nd Escape closes the sidebar drawer and restores focus to .ax-sidebar-launcher.
  await page.keyboard.press('Escape');
  await expect(sidebarDrawer).toBeHidden();
  await expectDeepFocused(launcher, 'anexo-sidebar-host');

  // Stack B: launcher -> sidebar drawer -> SessionBoard (#anexo-overlay-host) -> SessionMoveMenu.
  await page.keyboard.press('Enter');
  await expect(sidebarDrawer).toBeVisible();
  await sidebar.getByRole('button', { name: 'Open session board' }).click();

  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  const folderChip = board.locator('.ax-board-card').first().locator('.ax-board-card__folder');
  await folderChip.click();

  const moveMenu = board.locator('.ax-board-move-menu');
  await expect(moveMenu).toBeVisible();
  await expectFocusInside(moveMenu, 'anexo-overlay-host');

  // 1st Escape closes SessionMoveMenu only; SessionBoard stays open and folder chip regains focus.
  await page.keyboard.press('Escape');
  await expect(moveMenu).toBeHidden();
  await expect(board).toBeVisible();
  await expectDeepFocused(folderChip, 'anexo-overlay-host');

  // 2nd Escape closes SessionBoard and restores focus across shadow roots to .ax-sidebar-launcher.
  await page.keyboard.press('Escape');
  await expect(board).toBeHidden();
  await expectDeepFocused(launcher, 'anexo-sidebar-host');

  await page.close();
});

test('navigates folder tree with arrow keys, Home/End, Enter, and launches folder menu via Shift+F10', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  await createRootFolder(page, 'Alpha');
  await createSubfolder(page, 'Alpha', 'Alpha Child');
  await createRootFolder(page, 'Beta');

  const tree = sidebar.locator('[role="tree"]');
  const treeItems = tree.locator('[role="treeitem"]');
  await expect(treeItems).toHaveCount(3);

  const alpha = treeItems.filter({ hasText: /^Alpha$/ });
  const alphaChild = treeItems.filter({ hasText: /^Alpha Child$/ });
  const beta = treeItems.filter({ hasText: /^Beta$/ });

  await alpha.focus();
  await expectDeepFocused(alpha, 'anexo-sidebar-host');
  await expectRovingTabIndex(treeItems, 0);

  // ArrowDown moves through visible tree items with roving tabIndex.
  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(alphaChild, 'anexo-sidebar-host');
  await expectRovingTabIndex(treeItems, 1);

  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(beta, 'anexo-sidebar-host');
  await expectRovingTabIndex(treeItems, 2);

  // ArrowUp moves back to previous item.
  await page.keyboard.press('ArrowUp');
  await expectDeepFocused(alphaChild, 'anexo-sidebar-host');

  // Home and End jump to first and last visible tree items.
  await page.keyboard.press('Home');
  await expectDeepFocused(alpha, 'anexo-sidebar-host');
  await page.keyboard.press('End');
  await expectDeepFocused(beta, 'anexo-sidebar-host');

  // ArrowLeft collapses expanded parent; ArrowRight expands it and then enters first child.
  await page.keyboard.press('Home');
  await expectDeepFocused(alpha, 'anexo-sidebar-host');
  await expect(alpha).toHaveAttribute('aria-expanded', 'true');

  await page.keyboard.press('ArrowLeft');
  await expect(alpha).toHaveAttribute('aria-expanded', 'false');
  await expect(treeItems).toHaveCount(2);

  await page.keyboard.press('ArrowRight');
  await expect(alpha).toHaveAttribute('aria-expanded', 'true');
  await expect(treeItems).toHaveCount(3);

  await page.keyboard.press('ArrowRight');
  await expectDeepFocused(alphaChild, 'anexo-sidebar-host');

  // ArrowLeft on a leaf child jumps back to its parent folder.
  await page.keyboard.press('ArrowLeft');
  await expectDeepFocused(alpha, 'anexo-sidebar-host');

  // Enter selects the focused folder.
  await page.keyboard.press('End');
  await expectDeepFocused(beta, 'anexo-sidebar-host');
  await page.keyboard.press('Enter');
  await expect(beta).toHaveAttribute('aria-selected', 'true');

  // Shift+F10 opens the folder context menu and focuses its first enabled menuitem.
  await page.keyboard.press('Shift+F10');
  const folderMenu = sidebar.locator('.ax-folder-menu[role="menu"]');
  await expect(folderMenu).toBeVisible();
  const enabledItems = folderMenu.locator('[role="menuitem"]:not(:disabled)');
  await expectDeepFocused(enabledItems.first(), 'anexo-sidebar-host');

  await page.keyboard.press('Escape');
  await expect(folderMenu).toBeHidden();

  await page.close();
});

test('handles context menu ArrowDown/ArrowUp/Home/End/Tab/Escape in sidebar and overlay menus', async () => {
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // 1. Sidebar context menu (.ax-folder-menu) on an existing folder from previous test.
  const betaRow = sidebar
    .locator('.ax-folder-row')
    .filter({ has: page.locator('.ax-row-label', { hasText: /^Beta$/ }) })
    .first();
  await expect(betaRow).toBeVisible();
  await betaRow.hover();
  const betaMenuBtn = betaRow.locator('.ax-folder-row__menu-btn');
  await betaMenuBtn.click();

  const folderMenu = sidebar.locator('.ax-folder-menu[role="menu"]');
  await expect(folderMenu).toBeVisible();
  const sidebarItems = folderMenu.locator('[role="menuitem"]:not(:disabled)');
  const sidebarItemCount = await sidebarItems.count();
  expect(sidebarItemCount).toBeGreaterThanOrEqual(3);

  await expectDeepFocused(sidebarItems.first(), 'anexo-sidebar-host');

  // ArrowDown advances; ArrowUp wraps from first to last; End/Home jump to bounds.
  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(sidebarItems.nth(1), 'anexo-sidebar-host');
  await page.keyboard.press('ArrowUp');
  await expectDeepFocused(sidebarItems.first(), 'anexo-sidebar-host');
  await page.keyboard.press('ArrowUp');
  await expectDeepFocused(sidebarItems.last(), 'anexo-sidebar-host');
  await page.keyboard.press('Home');
  await expectDeepFocused(sidebarItems.first(), 'anexo-sidebar-host');
  await page.keyboard.press('End');
  await expectDeepFocused(sidebarItems.last(), 'anexo-sidebar-host');

  // Tab closes the menu and restores focus to the trigger button.
  await page.keyboard.press('Tab');
  await expect(folderMenu).toBeHidden();
  await expectDeepFocused(betaMenuBtn, 'anexo-sidebar-host');

  // Re-open and verify Escape also closes and restores focus.
  await betaMenuBtn.click();
  await expect(folderMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(folderMenu).toBeHidden();
  await expectDeepFocused(betaMenuBtn, 'anexo-sidebar-host');

  // 2. Overlay context menu (SessionMoveMenu inside SessionBoard).
  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();

  const folderChip = board.locator('.ax-board-card').first().locator('.ax-board-card__folder');
  await folderChip.click();

  const moveMenu = board.locator('.ax-board-move-menu[role="menu"]');
  const filterInput = moveMenu.locator('.ax-board-move-menu__filter');
  const moveItems = moveMenu.locator('[role="menuitem"]:not(:disabled)');
  await expect(moveMenu).toBeVisible();
  await expectDeepFocused(filterInput, 'anexo-overlay-host');
  expect(await moveItems.count()).toBeGreaterThanOrEqual(3);

  // ArrowDown from filter input moves to first menuitem; ArrowDown/ArrowUp/End/Home navigate items.
  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(moveItems.first(), 'anexo-overlay-host');
  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(moveItems.nth(1), 'anexo-overlay-host');
  await page.keyboard.press('End');
  await expectDeepFocused(moveItems.last(), 'anexo-overlay-host');
  await page.keyboard.press('Home');
  await expectDeepFocused(moveItems.first(), 'anexo-overlay-host');
  await page.keyboard.press('ArrowUp');
  await expectDeepFocused(moveItems.last(), 'anexo-overlay-host');

  // Tab dismisses SessionMoveMenu (keeping SessionBoard open) and restores focus to folderChip.
  await page.keyboard.press('Tab');
  await expect(moveMenu).toBeHidden();
  await expect(board).toBeVisible();
  await expectDeepFocused(folderChip, 'anexo-overlay-host');

  // Re-open and verify Escape dismisses and restores focus.
  await folderChip.click();
  await expect(moveMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(moveMenu).toBeHidden();
  await expectDeepFocused(folderChip, 'anexo-overlay-host');

  await page.close();
});

test('navigates rail tablist with roving tabIndex and jumps to conversation turns via minimap Enter', async () => {
  const page = await newGeminiPage(context, { openSidebar: false });
  const rail = page.locator('#anexo-rail-host');
  const tablist = rail.locator('[role="tablist"]');
  const tabs = tablist.locator('[role="tab"]');
  await expect(tablist).toBeVisible({ timeout: 20_000 });

  const tabCount = await tabs.count();
  expect(tabCount).toBeGreaterThanOrEqual(4);

  // Ensure the rail starts collapsed (vertical orientation) so we test both orientations.
  const railPanel = rail.locator('.ax-rail__panel');
  if (await railPanel.isVisible().catch(() => false)) {
    await railPanel.getByRole('button', { name: 'Close panel' }).click();
    await expect(railPanel).toBeHidden();
  }
  await expect(tablist).toHaveAttribute('aria-orientation', 'vertical');

  const firstTab = tabs.first();
  await firstTab.focus();
  await expectDeepFocused(firstTab, 'anexo-rail-host');
  await expectRovingTabIndex(tabs, 0);

  // Vertical arrow keys, End, and Home update focus and roving tabIndex.
  await page.keyboard.press('ArrowDown');
  await expectDeepFocused(tabs.nth(1), 'anexo-rail-host');
  await expectRovingTabIndex(tabs, 1);

  await page.keyboard.press('End');
  await expectDeepFocused(tabs.last(), 'anexo-rail-host');
  await expectRovingTabIndex(tabs, tabCount - 1);

  await page.keyboard.press('Home');
  await expectDeepFocused(firstTab, 'anexo-rail-host');
  await expectRovingTabIndex(tabs, 0);

  // Enter activates the focused tab (Minimap) and switches tablist to horizontal orientation.
  await page.keyboard.press('Enter');
  await expect(railPanel).toBeVisible();
  await expect(railPanel).toHaveAttribute('data-tab', 'minimap');
  await expect(tablist).toHaveAttribute('aria-orientation', 'horizontal');
  await expect(firstTab).toHaveAttribute('aria-selected', 'true');

  // Horizontal arrow keys update focus and roving tabIndex while rail is open.
  await firstTab.focus();
  await expectDeepFocused(firstTab, 'anexo-rail-host');
  await page.keyboard.press('ArrowRight');
  await expectDeepFocused(tabs.nth(1), 'anexo-rail-host');
  await expectRovingTabIndex(tabs, 1);

  await page.keyboard.press('ArrowLeft');
  await expectDeepFocused(firstTab, 'anexo-rail-host');
  await expectRovingTabIndex(tabs, 0);

  // Minimap Enter jump: switch to All turns, navigate with ArrowDown/ArrowUp, and press Enter.
  const minimap = rail.locator('.ax-minimap');
  await expect(minimap).toBeVisible();
  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(2, { timeout: 15_000 });

  const filterInput = minimap.locator('input.ax-input');
  await filterInput.focus();
  await expectDeepFocused(filterInput, 'anexo-rail-host');
  await expect(filterInput).toHaveAttribute('aria-activedescendant', 'ax-minimap-option-0');

  // Move to option 1 (assistant response) and press Enter to jump + flash.
  await page.keyboard.press('ArrowDown');
  await expect(filterInput).toHaveAttribute('aria-activedescendant', 'ax-minimap-option-1');
  await page.keyboard.press('Enter');
  await expectJumpFlash(page, 'model-response');

  // Move back to option 0 (user query) and press Enter to jump + flash.
  await page.keyboard.press('ArrowUp');
  await expect(filterInput).toHaveAttribute('aria-activedescendant', 'ax-minimap-option-0');
  await page.keyboard.press('Enter');
  await expectJumpFlash(page, 'user-query');

  // Escape inside the rail panel closes the rail and returns focus to the active rail tab.
  await expectFocusedHost(page, 'anexo-rail-host');
  await page.keyboard.press('Escape');
  await expect(railPanel).toBeHidden();
  await expectDeepFocused(firstTab, 'anexo-rail-host');

  await page.close();
});
