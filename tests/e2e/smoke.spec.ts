import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const EXTENSION_PATH = resolve(process.cwd(), '.output/chrome-mv3');
const GEMINI_PAGE = 'https://gemini.google.com/app/conv-1?theme=dark&clean=1';
const MOCK_PROVIDER = 'http://127.0.0.1:11435';
// The fixture runs in Gemini's dark theme, so the jump uses the dark accent.
const JUMP_FLASH = 'rgb(168, 199, 250)';

// Conversation menu items that Gemini's DOM adapter cannot provide. They must
// never render, while folder rename/delete stay available as local folder tools.
const NATIVE_MUTATION =
  /^\s*(star|unstar|star chat|archive|unarchive|archive chat|delete chat|rename|rename chat)\s*$/i;
// The global scan skips bare "Rename" because folder rows legitimately expose a
// local folder rename button; the conversation menu check covers it.
const NATIVE_MUTATION_GLOBAL =
  /^\s*(star|unstar|star chat|archive|unarchive|archive chat|delete chat)\s*$/i;

let context: BrowserContext;
let fixtureHtml = '';

async function installRoutes(target: BrowserContext): Promise<void> {
  fixtureHtml = await readFile(resolve(process.cwd(), 'tests/fixtures/gemini/page.html'), 'utf8');

  await target.route('https://gemini.google.com/**', async (route) => {
    if (route.request().resourceType() === 'document') {
      await route.fulfill({
        status: 200,
        contentType: 'text/html; charset=utf-8',
        body: fixtureHtml,
      });
      return;
    }
    await route.fulfill({ status: 200, body: '' });
  });
}

async function expectJumpFlash(page: Page, selector: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate((target) => {
          const node = document.querySelector(target);
          if (!node) return null;
          const turn = node.closest(
            '.conversation-container, declared-route-island-page section, [data-test-id="user-query"], [data-testid="user-query"], [data-test-id="model-response"], [data-testid="model-response"]',
          );
          const candidates = [
            node,
            turn,
            ...node.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, table'),
          ].filter((element): element is Element => element !== null);
          const flashed = candidates.find((element) => {
            const style = getComputedStyle(element);
            return (
              style.outlineStyle !== 'none' &&
              style.outlineColor !== 'rgba(0, 0, 0, 0)' &&
              style.outlineColor !== 'rgb(0, 0, 0)'
            );
          });
          return flashed ? getComputedStyle(flashed).outlineColor : null;
        }, selector),
      { timeout: 3_000 },
    )
    .toBe(JUMP_FLASH);
}

async function openSidebar(page: Page): Promise<void> {
  const panel = page.locator('#anexo-sidebar-host .ax-sidebar');
  if (!(await panel.isVisible().catch(() => false))) {
    await page.locator('#anexo-sidebar-host .ax-sidebar-launcher').click();
  }
  await expect(panel).toBeVisible({ timeout: 20_000 });
}

async function openRailTab(page: Page, index: number, tab: string): Promise<void> {
  const panel = page.locator('#anexo-rail-host .ax-rail__panel');
  const openSameTab =
    (await panel.isVisible().catch(() => false)) &&
    (await panel.getAttribute('data-tab').catch(() => null)) === tab;
  if (openSameTab) return;
  await page.locator('#anexo-rail-host .ax-whisker-tab').nth(index).click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-tab', tab);
}

async function openCommandCenter(page: Page): Promise<void> {
  const railPanel = page.locator('#anexo-rail-host .ax-rail__panel');
  if (!(await railPanel.isVisible().catch(() => false))) {
    await page.locator('#anexo-rail-host .ax-whisker-tab').first().click();
  }
  const railButton = page
    .locator('#anexo-rail-host .ax-rail__footer')
    .getByRole('button', { name: 'Open Command Center' });
  if (await railButton.isVisible().catch(() => false)) {
    await railButton.click();
  } else {
    await page
      .locator('#anexo-sidebar-host .ax-sidebar')
      .getByRole('button', { name: 'Open Command Center' })
      .click();
  }
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeVisible();
}

async function closeCommandCenter(page: Page): Promise<void> {
  await page
    .locator('#anexo-overlay-host .ax-command__header')
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();
}

function settingToggle(page: Page, label: string) {
  return page
    .locator('#anexo-overlay-host .ax-setting-row')
    .filter({
      has: page.locator('.ax-setting-label', { hasText: new RegExp(`^${label}$`) }),
    })
    .first()
    .getByRole('switch');
}

async function clearConversationCache(): Promise<void> {
  const [worker] = context.serviceWorkers();
  if (!worker) return;
  await worker
    .evaluate(() => {
      const api = (
        globalThis as unknown as {
          chrome: { storage: { local: { remove: (key: string) => Promise<void> } } };
        }
      ).chrome;
      return api.storage.local.remove('anexo:gemini-conversation-cache');
    })
    .catch(() => {});
}

async function newGeminiPage(options: { openSidebar?: boolean; url?: string } = {}): Promise<Page> {
  // Tests share one extension profile; drop cached titles from prior tests.
  await clearConversationCache();
  const page = await context.newPage();
  await page.goto(options.url ?? GEMINI_PAGE, { waitUntil: 'domcontentloaded' });
  if (options.openSidebar !== false) await openSidebar(page);
  return page;
}

function extensionId(): string {
  const [worker] = context.serviceWorkers();
  expect(worker).toBeDefined();
  return new URL(worker!.url()).host;
}

async function setProviderModel(id: string, model: string): Promise<void> {
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();
  await options.getByPlaceholder('gpt-5', { exact: true }).fill(model);
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.locator('.ax-badge').filter({ hasText: 'Saved' })).toBeVisible();
  await options.close();
}

async function lastMockRequest(): Promise<Record<string, unknown>> {
  const response = await fetch(`${MOCK_PROVIDER}/v1/_last`);
  return (await response.json()) as Record<string, unknown>;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const userDataDir = resolve(process.cwd(), 'test-results', `anexo-gemini-${Date.now()}`);
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  await installRoutes(context);

  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 20_000 });
  expect(worker.url()).toMatch(/^chrome-extension:\/\//);
});

test.afterAll(async () => {
  await context.close();
});

test('renders the three surfaces on the Gemini page without console errors', async () => {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(GEMINI_PAGE, { waitUntil: 'domcontentloaded' });
  await openSidebar(page);

  await expect(page.locator('#anexo-rail-host .ax-rail')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#anexo-overlay-host')).toHaveCount(1);
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar__title')).toHaveText(
    'Anexo for Gemini',
  );
  await expect(page.locator('[data-ax-turn-time]')).toHaveCount(0);

  await page.screenshot({
    path: resolve(process.cwd(), 'test-results/anexo-gemini-surfaces.png'),
  });

  expect(
    errors.filter((text) => !/favicon|ERR_FAILED|Failed to load resource/i.test(text)),
  ).toEqual([]);
  await page.close();
});

test('persists a settings toggle through the Command Center', async () => {
  const page = await newGeminiPage();
  await openCommandCenter(page);

  const toggle = settingToggle(page, 'Conversation organizer');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#anexo-sidebar-host')).toBeHidden();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#anexo-overlay-host')).toHaveCount(1);
  await expect(page.locator('#anexo-sidebar-host')).toBeHidden();

  await openCommandCenter(page);
  const restored = settingToggle(page, 'Conversation organizer');
  await expect(restored).toHaveAttribute('aria-checked', 'false');
  await restored.click();

  const launcher = page.locator('#anexo-sidebar-host .ax-sidebar-launcher');
  await expect(launcher).toBeVisible();
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();
  await launcher.click();
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar')).toBeVisible();

  await page.close();
});

test('opens the organizer from the launcher and closes it on an outside click or Escape', async () => {
  const page = await newGeminiPage({ openSidebar: false });
  const launcher = page.locator('#anexo-sidebar-host .ax-sidebar-launcher');
  const panel = page.locator('#anexo-sidebar-host .ax-sidebar');

  await expect(launcher).toBeVisible({ timeout: 20_000 });
  await expect(panel).toBeHidden();
  await expect(launcher).toHaveAttribute('aria-expanded', 'false');

  await launcher.click();
  await expect(panel).toBeVisible();
  await expect(launcher).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.locator('.ax-sidebar__search')).toBeVisible();

  // Gemini's own sidebar brand is outside the Anexo drawer.
  await page.locator('.side-brand').click();
  await expect(panel).toBeHidden();

  await launcher.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  await page.close();
});

test('lists conversations and files one into a folder', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill('QA Folder');
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: 'QA Folder' });
  await expect(folderRow).toBeVisible();
  await expect(sidebar.locator('.ax-folder-form')).toHaveCount(0);

  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  const bookmarkRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Designing a local-first bookmark system' })
    .first();
  await bookmarkRow.hover();
  await bookmarkRow.locator('.ax-conv-row__menu-btn').click();
  await sidebar.locator('.ax-conv-menu__folders button').filter({ hasText: 'QA Folder' }).click();

  await folderRow.click();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(1);
  await expect(sidebar.locator('.ax-conv-row__link').first()).toContainText(
    'Designing a local-first bookmark system',
  );

  await sidebar.locator('.ax-sidebar__search').fill('zzzz');
  await expect(sidebar.getByText('No conversations match your filters.')).toBeVisible();

  await page.close();
});

test('keeps known history when Gemini collapses its sidebar', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  // Let the local conversation cache flush before the sidebar rows disappear.
  await page.waitForTimeout(1_200);

  await page.goto('https://gemini.google.com/app/conv-2?theme=dark&collapsed=1', {
    waitUntil: 'domcontentloaded',
  });
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar-launcher')).toBeVisible({
    timeout: 20_000,
  });
  await openSidebar(page);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await expect(
    sidebar
      .locator('.ax-conv-row__link')
      .filter({ hasText: 'Designing a local-first bookmark system' }),
  ).toBeVisible();
  await page.close();
});

test('expands a collapsed Gemini sidebar to read history, then restores it', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');

  await page.goto('https://gemini.google.com/app/conv-2?theme=dark&collapsed=1&toggle=1', {
    waitUntil: 'domcontentloaded',
  });
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar-launcher')).toBeVisible({
    timeout: 20_000,
  });
  const sidenav = page.locator('bard-sidenav');
  await expect(sidenav).toHaveClass(/collapsed/);
  await expect(sidenav.locator('.conversation')).toHaveCount(0);

  await openSidebar(page);
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await expect(
    sidebar
      .locator('.ax-conv-row__link')
      .filter({ hasText: 'Designing a local-first bookmark system' }),
  ).toBeVisible();

  // The native sidebar is put back the way the user had it.
  await expect(sidenav).toHaveClass(/collapsed/);
  await expect(sidenav.locator('button[aria-expanded="false"]')).toBeVisible();
  await page.close();
});

test('loads older conversations when the list reaches the bottom', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');

  await page.goto('https://gemini.google.com/app?theme=dark&lazy=1', {
    waitUntil: 'domcontentloaded',
  });
  await expect(sidebar.locator('.ax-sidebar-launcher')).toBeVisible({ timeout: 20_000 });
  await openSidebar(page);
  await expect
    .poll(() => sidebar.locator('.ax-conv-row__link').count(), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(30);
  // Let the first page settle; earlier tests may have left cached titles.
  await page.waitForTimeout(800);
  const initialCount = await sidebar.locator('.ax-conv-row__link').count();

  // Scrolling Anexo's list scrolls Gemini's native list, which appends a batch.
  await sidebar.locator('.ax-conv-section').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() => sidebar.locator('.ax-conv-row__link').count(), { timeout: 20_000 })
    .toBeGreaterThan(initialCount + 10);
  const firstBatchCount = await sidebar.locator('.ax-conv-row__link').count();

  await sidebar.locator('.ax-conv-section').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() => sidebar.locator('.ax-conv-row__link').count(), { timeout: 20_000 })
    .toBeGreaterThan(firstBatchCount + 10);
  await expect(
    sidebar.locator('.ax-conv-row__link').filter({ hasText: 'Older conversation 070' }),
  ).toBeVisible();
  await page.close();
});

test('searches loaded titles and uses quick switch', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  await sidebar.locator('.ax-sidebar__search').fill('Chrome MV3');
  await expect(
    sidebar.locator('.ax-conv-row__link').filter({ hasText: 'Chrome MV3 service worker notes' }),
  ).toBeVisible();
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(1);
  await sidebar.locator('.ax-sidebar__search').fill('');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3);

  await page.keyboard.press('Escape');
  await expect(sidebar.locator('.ax-sidebar')).toBeHidden();

  await page.keyboard.press('Control+Shift+K');
  const palette = page.locator('#anexo-overlay-host .ax-palette');
  await expect(palette).toBeVisible();
  const input = palette.locator('input');
  await expect(input).toBeFocused();
  await input.fill('Chrome MV3');
  await expect(
    palette.getByRole('option').filter({ hasText: 'Chrome MV3 service worker notes' }),
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/app\/conv-2$/);
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar-launcher')).toBeVisible({
    timeout: 20_000,
  });

  await page.keyboard.press('Control+Shift+K');
  await expect(palette).toBeVisible();
  await palette.locator('input').fill('all chats');
  await palette.getByRole('option').filter({ hasText: 'All chats' }).click();
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar')).toBeVisible();
  await expect(page.locator('#anexo-sidebar-host .ax-conv-section__head')).toContainText(
    'All chats',
  );

  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-sidebar-host .ax-sidebar')).toBeHidden();

  await page.keyboard.press('Control+Shift+K');
  await expect(palette).toBeVisible();
  await palette.locator('input').fill('Start a new chat');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/app$/);

  await page.close();
});

test('reports Gemini adapter diagnostics', async () => {
  const page = await newGeminiPage();
  await openCommandCenter(page);
  await page.locator('#anexo-overlay-host .ax-nav-item').last().click();

  const adapterCard = page.locator('#anexo-overlay-host .ax-card').last();
  await expect(adapterCard).toContainText('Gemini adapter');
  await expect(adapterCard.locator('dd').first()).toHaveText('conv-1');
  await expect(adapterCard.locator('.ax-badge[title="sidebar"]')).toHaveText('sidebar: ✓');
  await expect(adapterCard.locator('.ax-badge[title="composer"]')).toHaveText('composer: ✓');
  await expect(adapterCard.locator('.ax-badge[title="timestamps"]')).toHaveText('timestamps: —');
  await expect(adapterCard.locator('.ax-badge[title="nativeMutations"]')).toHaveText(
    'nativeMutations: —',
  );

  await adapterCard.getByRole('button', { name: 'Check adapter' }).click();
  await expect(adapterCard.locator('dd').last()).toHaveText('ok', { timeout: 10_000 });

  await page.close();
});

test('feature toggles remove their tools from the surface', async () => {
  const page = await newGeminiPage();
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab')).toHaveCount(5);

  await openCommandCenter(page);
  await settingToggle(page, 'Minimap').click();
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab')).toHaveCount(4);
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab[title="Minimap"]')).toHaveCount(0);

  await settingToggle(page, 'Bookmarks').click();
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab')).toHaveCount(3);
  await settingToggle(page, 'Notes').click();
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab')).toHaveCount(2);

  await settingToggle(page, 'Export').click();
  await closeCommandCenter(page);
  await openSidebar(page);

  const currentRow = page
    .locator('#anexo-sidebar-host .ax-conv-row')
    .filter({ hasText: 'Designing a local-first bookmark system' })
    .first();
  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  const menu = page.locator('#anexo-sidebar-host .ax-conv-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Export Markdown/ })).toHaveCount(0);
  await currentRow.locator('.ax-conv-row__menu-btn').click();

  await openCommandCenter(page);
  await settingToggle(page, 'Export').click();
  await settingToggle(page, 'Notes').click();
  await settingToggle(page, 'Bookmarks').click();
  await settingToggle(page, 'Minimap').click();
  await expect(page.locator('#anexo-rail-host .ax-whisker-tab')).toHaveCount(5);
  await closeCommandCenter(page);
  await openSidebar(page);

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(menu.getByRole('menuitem', { name: /Export Markdown/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await page.close();
});

test('builds the minimap and creates bookmarks and notes', async () => {
  const page = await newGeminiPage();
  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await expect(minimap).toBeVisible();
  // The default depth is "prompts", so only the user message is listed first.
  await expect(page.locator('#anexo-rail-host .ax-outline-row')).toHaveCount(1, {
    timeout: 15_000,
  });

  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('#anexo-rail-host .ax-outline-row')).toHaveCount(2);

  const first = page.locator('#anexo-rail-host .ax-minimap .ax-outline-row').first();
  await first.locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, 'user-query');

  const second = page.locator('#anexo-rail-host .ax-minimap .ax-outline-row').nth(1);
  await second.locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, 'model-response');

  await first.getByRole('button', { name: 'Bookmark message' }).click();

  await openRailTab(page, 1, 'bookmarks');
  await expect(page.locator('#anexo-rail-host .ax-bookmarks .ax-outline-row')).toHaveCount(1);

  await openRailTab(page, 0, 'minimap');
  const rows = page.locator('#anexo-rail-host .ax-minimap .ax-outline-row');
  await expect(rows).toHaveCount(2);
  await rows.first().getByRole('button', { name: 'Add note' }).click();

  const notes = page.locator('#anexo-rail-host .ax-notes');
  await expect(notes).toBeVisible();
  await notes.locator('.ax-note-editor__input').fill('A note anchored to the user message.');
  await notes.getByRole('button', { name: 'Add note' }).click();
  await expect(notes.locator('.ax-note-row')).toHaveCount(1);

  await page.close();
});

test('shows all messages when a chat has no text prompts', async () => {
  const page = await newGeminiPage({
    url: 'https://gemini.google.com/app/conv-assistant-only',
  });
  await openRailTab(page, 0, 'minimap');
  await expect(page.locator('#anexo-rail-host .ax-outline-row')).toHaveCount(2, {
    timeout: 15_000,
  });
  const tabs = page.locator('#anexo-rail-host .ax-subtab');
  await expect(tabs.nth(0)).toBeDisabled();
  await expect(tabs.nth(1)).toHaveAttribute('data-active', 'true');
  await page.close();
});

test('offers note and prompt actions for a selected Gemini reply', async () => {
  const page = await newGeminiPage();
  const paragraph = page.locator('model-response message-content .markdown p').last();
  await expect(paragraph).toBeVisible();

  await paragraph.selectText();
  const toolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Note' }).click();

  const notes = page.locator('#anexo-rail-host .ax-notes');
  await expect(notes).toBeVisible();
  await expect(notes.locator('.ax-note-editor')).toContainText('Store a conversation ID');
  await notes.getByRole('button', { name: 'Cancel' }).click();

  await paragraph.selectText();
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Save prompt' }).click();

  const library = page.locator('#anexo-overlay-host .ax-prompt-library');
  await expect(library).toBeVisible();
  await expect(library.getByPlaceholder(/Write the prompt/)).toHaveValue(/Store a conversation ID/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  await page.close();
});

test('adds a prompt and inserts it from the // palette', async () => {
  const page = await newGeminiPage();
  await openCommandCenter(page);
  await page.locator('#anexo-overlay-host .ax-nav-item').filter({ hasText: 'Library' }).click();

  const library = page.locator('#anexo-overlay-host .ax-prompt-library');
  await expect(library).toBeVisible();
  await library.getByPlaceholder('e.g. Code review').fill('Review prompt');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('Review this code for bugs and edge cases.');
  await library.getByRole('button', { name: 'Add prompt' }).click();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Review prompt' }),
  ).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  const editor = page.locator('rich-textarea .ql-editor');
  await editor.fill('//');
  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Review prompt' }).click();
  await expect(editor).toContainText('Review this code for bugs and edge cases.');

  await page.close();
});

test('exports the open conversation and hides export for other rows', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');

  const currentRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Designing a local-first bookmark system' })
    .first();
  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  const menu = sidebar.locator('.ax-conv-menu');
  await expect(menu).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    menu.getByRole('menuitem', { name: /Export Markdown/ }).click(),
  ]);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  const text = await readFile(downloadPath!, 'utf8');
  expect(text).toContain('# Designing a local-first bookmark system');
  expect(text).toContain('How should I design bookmarks that survive DOM changes?');
  expect(download.suggestedFilename()).toMatch(/^gemini-.*\.md$/);

  const otherRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Chrome MV3 service worker notes' })
    .first();
  await otherRow.hover();
  await otherRow.locator('.ax-conv-row__menu-btn').click();
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Export Markdown/ })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: /Export HTML/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.close();
});

test('opens the session board, filters, files and drags chats', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill('Board Folder');
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  await expect(sidebar.locator('.ax-folder-row').filter({ hasText: 'Board Folder' })).toBeVisible();
  await sidebar.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();

  await sidebar.getByRole('button', { name: 'Open session board' }).click();
  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  await expect(board.getByRole('heading', { name: 'Sessions' })).toBeVisible();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);
  await expect(board.getByRole('button', { name: NATIVE_MUTATION })).toHaveCount(0);
  await page.screenshot({ path: resolve(process.cwd(), 'test-results/session-board.png') });

  // A card's folder chip opens a move menu, so one chat moves without select mode.
  const chromeCard = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Chrome MV3 service worker notes' });
  await chromeCard.locator('.ax-board-card__folder').click();
  const moveMenu = board.locator('.ax-board-move-menu');
  await expect(moveMenu).toBeVisible();
  await page.screenshot({
    path: resolve(process.cwd(), 'test-results/session-move-menu.png'),
  });
  await moveMenu.locator('input').fill('Board');
  await moveMenu.getByRole('menuitem', { name: /Board Folder/ }).click();
  await expect(moveMenu).toBeHidden();
  await expect(chromeCard.locator('.ax-board-card__folder')).toContainText('Board Folder');

  // Escape closes the menu without closing the board.
  await chromeCard.locator('.ax-board-card__folder').click();
  await expect(moveMenu).toBeVisible();
  await expect(moveMenu.locator('input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(moveMenu).toBeHidden();
  await expect(board).toBeVisible();
  await expect(chromeCard.locator('.ax-board-card__folder')).toBeFocused();

  await board.locator('.ax-board-rail__filter').fill('Board');
  await expect(
    board.locator('.ax-board-rail__folder').filter({ hasText: 'Board Folder' }),
  ).toBeVisible();
  await board.locator('.ax-board-rail__folder').filter({ hasText: 'Board Folder' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(1);
  await expect(board.locator('.ax-board-card')).toContainText('Chrome MV3 service worker notes');
  await board.locator('.ax-board-rail__row').filter({ hasText: 'All chats' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);

  await board.locator('.ax-board__search input').fill('Chrome MV3');
  await expect(
    board.locator('.ax-board-card').filter({ hasText: 'Chrome MV3 service worker notes' }),
  ).toBeVisible();
  await board.locator('.ax-board__search input').fill('');
  await expect(board.locator('.ax-board-card')).toHaveCount(3);

  const designingCard = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Designing a local-first bookmark system' });
  await designingCard.dragTo(
    board.locator('.ax-board-rail__folder').filter({ hasText: 'Board Folder' }),
  );
  await expect(designingCard.locator('.ax-board-card__folder')).toContainText('Board Folder');
  await expect(board.getByText('Chats moved: 1.')).toBeVisible();

  await board.locator('.ax-board-rail__folder').filter({ hasText: 'Board Folder' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(2);
  await board.locator('.ax-board-rail__row').filter({ hasText: 'Unfiled' }).click();
  await expect(board.locator('.ax-board-card')).toHaveCount(1);
  await expect(board.locator('.ax-board-card')).toContainText('Hidden note-taking chat');

  await board.locator('.ax-board-rail__row').filter({ hasText: 'All chats' }).click();
  await page.keyboard.press('Escape');
  await expect(board).toBeHidden();
  await expect(sidebar.locator('.ax-sidebar')).toBeHidden();

  await page.close();
});

test('drags a folder to nest it and to reorder siblings', async () => {
  const page = await newGeminiPage();
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  for (const name of ['Drag A', 'Drag B', 'Drag C']) {
    await sidebar.locator('.ax-sidebar__new').click();
    await sidebar.locator('.ax-folder-form input').fill(name);
    await sidebar.locator('.ax-folder-form button[type="submit"]').click();
    await expect(sidebar.locator('.ax-folder-row').filter({ hasText: name })).toBeVisible();
  }

  const rowA = sidebar.locator('.ax-folder-row').filter({ hasText: 'Drag A' });
  const rowB = sidebar.locator('.ax-folder-row').filter({ hasText: 'Drag B' });
  const rowC = sidebar.locator('.ax-folder-row').filter({ hasText: 'Drag C' });

  await rowA.dragTo(rowB);
  await expect.poll(async () => rowA.evaluate((element) => element.style.paddingLeft)).toBe('18px');

  await rowC.dragTo(rowB, { targetPosition: { x: 20, y: 2 } });
  await expect
    .poll(async () => {
      const cBox = await rowC.boundingBox();
      const bBox = await rowB.boundingBox();
      return Boolean(cBox && bBox && cBox.y < bBox.y);
    })
    .toBe(true);

  await page.close();
});

test('renders popup, welcome and options pages', async () => {
  const id = extensionId();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${id}/popup.html`, { waitUntil: 'load' });
  await expect(popup.getByRole('heading', { name: 'Anexo for Gemini' })).toBeVisible();
  await expect(popup.getByText('No account · Local data', { exact: true })).toBeVisible();
  await expect(popup.getByRole('switch', { name: 'Minimap' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Open Gemini' })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Command Center' })).toBeVisible();
  await popup.close();

  const welcome = await context.newPage();
  await welcome.goto(`chrome-extension://${id}/welcome.html`, { waitUntil: 'load' });
  await expect(welcome.getByText('Anexo for Gemini').first()).toBeVisible();
  await expect(welcome.getByText('Language', { exact: true }).first()).toBeVisible();
  await expect(welcome.getByText('简体中文', { exact: true })).toBeVisible();
  await welcome.close();

  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();
  await expect(options.getByPlaceholder(/Paste an API key/i)).toBeEnabled();
  await expect(options.getByRole('button', { name: 'Test connection' })).toBeEnabled();
  await options.close();
});

test('configures BYOK and streams the optimizer and side chat', async () => {
  test.slow();
  const id = extensionId();

  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();

  await options.getByPlaceholder('https://api.openai.com/v1').fill('http://127.0.0.1:11435/v1');
  await options.getByPlaceholder('gpt-5', { exact: true }).fill('mock-optimizer');
  await options.locator('details.ax-disclosure summary').click();
  await options.locator('select').nth(1).selectOption('max');
  await options.locator('input[type="password"]').fill('test-key');

  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.locator('.ax-badge').filter({ hasText: 'Saved' })).toBeVisible();

  await options.getByRole('button', { name: 'Test connection' }).click();
  await expect(options.getByText(/Connected in \d+ ms/)).toBeVisible({ timeout: 20_000 });

  // The raw key must never be written to chrome.storage.local (the DB file).
  const stored = await options.evaluate(async () => {
    const chromeApi = (
      globalThis as unknown as {
        chrome: { storage: { local: { get: (keys: null) => Promise<Record<string, unknown>> } } };
      }
    ).chrome;
    return JSON.stringify(await chromeApi.storage.local.get(null));
  });
  expect(stored).not.toContain('test-key');
  await options.close();

  const page = await newGeminiPage();

  const chip = page.locator('#anexo-overlay-host .ax-optimize-chip');
  await expect(chip).toHaveCount(0);

  const composer = page.locator('rich-textarea .ql-editor');
  await composer.click();
  await page.keyboard.type('write about cats');

  await expect(chip).toBeVisible({ timeout: 20_000 });

  const pageLeak = await page.evaluate(
    () =>
      document.documentElement.innerHTML.includes('test-key') ||
      JSON.stringify(localStorage).includes('test-key'),
  );
  expect(pageLeak).toBe(false);

  await chip.click();
  const dialog = page.locator('#anexo-overlay-host .ax-optimizer');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.ax-optimizer__output')).toContainText(
    'Rewrite this as a clear, detailed prompt',
    { timeout: 20_000 },
  );

  const optimizerRequest = await lastMockRequest();
  expect(optimizerRequest).toMatchObject({
    model: 'mock-optimizer',
    stream: true,
    reasoning_effort: 'max',
    firstRole: 'system',
    messageCount: 2,
    hasAuth: true,
  });
  expect(optimizerRequest.max_tokens).toBe(2048);

  await dialog.getByRole('button', { name: 'Use prompt' }).click();
  await expect(dialog).toBeHidden();
  await expect(composer).toContainText('Rewrite this as a clear, detailed prompt');

  await openRailTab(page, 3, 'sideChat');
  const sideInput = page.locator('#anexo-rail-host .ax-sidechat__input');
  await expect(sideInput).toBeVisible();
  await sideInput.fill('What is this chat about?');
  await sideInput.press('Enter');

  await expect(page.locator('#anexo-rail-host .ax-sidechat__msg--user').last()).toContainText(
    'What is this chat about?',
  );
  await expect(page.locator('#anexo-rail-host .ax-sidechat__msg--assistant').last()).toContainText(
    'Rewrite this as a clear',
    { timeout: 20_000 },
  );

  await page.close();
});

test('suggests follow-ups with the configured provider', async () => {
  const id = extensionId();

  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();
  await options.getByPlaceholder('gpt-5', { exact: true }).fill('mock-followups');
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.locator('.ax-badge').filter({ hasText: 'Saved' })).toBeVisible();

  await options.evaluate(async () => {
    const chromeApi = (
      globalThis as unknown as {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } };
      }
    ).chrome;
    await chromeApi.runtime.sendMessage({
      type: 'db:command',
      command: { kind: 'settings/patch', patch: { features: { followUps: 'ai' } } },
    });
  });
  await options.close();

  const page = await newGeminiPage();
  await openRailTab(page, 4, 'followups');
  const panel = page.locator('#anexo-rail-host .ax-followups');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Suggest follow-ups' }).click();
  await expect(panel.locator('.ax-followups__item')).toHaveCount(3, { timeout: 20_000 });
  await expect(panel.locator('.ax-followups__item').first()).toHaveText('Tell me more');

  await panel.locator('.ax-followups__item').nth(1).click();
  await expect(page.locator('rich-textarea .ql-editor')).toContainText('Show me an example');

  const followupRequest = await lastMockRequest();
  expect(followupRequest).toMatchObject({
    model: 'mock-followups',
    firstRole: 'system',
    messageCount: 2,
    hasAuth: true,
  });
  expect(followupRequest.max_tokens).toBe(1024);

  await page.close();
});

test('surfaces provider authentication and rate-limit errors', async () => {
  const id = extensionId();
  await setProviderModel(id, 'mock-401');

  const page = await newGeminiPage();
  const composer = page.locator('rich-textarea .ql-editor');
  await composer.click();
  await page.keyboard.type('rewrite this prompt');

  const chip = page.locator('#anexo-overlay-host .ax-optimize-chip');
  await expect(chip).toBeVisible({ timeout: 20_000 });
  await chip.click();

  const dialog = page.locator('#anexo-overlay-host .ax-optimizer');
  await expect(dialog.locator('.ax-optimizer__error')).toContainText('Invalid API key', {
    timeout: 10_000,
  });
  await dialog.locator('.ax-optimizer__header .ax-icon-btn').click();
  await expect(dialog).toBeHidden();

  await setProviderModel(id, 'mock-429');
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(dialog.locator('.ax-optimizer__error')).toContainText('Rate limit reached', {
    timeout: 10_000,
  });
  await dialog.locator('.ax-optimizer__header .ax-icon-btn').click();
  await expect(dialog).toBeHidden();

  await page.close();
});

test('stops an in-flight side chat stream', async () => {
  const id = extensionId();
  await setProviderModel(id, 'mock-abort');

  const page = await newGeminiPage();
  await openRailTab(page, 3, 'sideChat');
  const sideInput = page.locator('#anexo-rail-host .ax-sidechat__input');
  await expect(sideInput).toBeVisible();

  await sideInput.fill('Start a stream that never ends');
  await sideInput.press('Enter');

  const streamed = page.locator('#anexo-rail-host .ax-sidechat__msg--assistant').last();
  await expect(streamed).toContainText('This stream will never finish.', { timeout: 10_000 });

  const stop = page.locator('#anexo-rail-host .ax-sidechat__send');
  await expect(stop).toHaveAttribute('title', 'Stop');
  await stop.click();
  await expect(stop).toHaveAttribute('title', 'Send');
  await expect(page.locator('#anexo-rail-host .ax-sidechat__msg--assistant').last()).toContainText(
    'This stream will never finish.',
  );

  await page.close();
});

test('has no timestamps or native conversation mutation controls', async () => {
  const page = await newGeminiPage();
  await expect(page.locator('[data-ax-turn-time]')).toHaveCount(0);

  const sidebar = page.locator('#anexo-sidebar-host');
  const row = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Designing a local-first bookmark system' })
    .first();
  await row.hover();
  await row.locator('.ax-conv-row__menu-btn').click();
  const menu = sidebar.locator('.ax-conv-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: NATIVE_MUTATION })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The adapter is read-only: no injected surface offers native mutations.
  for (const host of ['sidebar', 'rail', 'overlay']) {
    await expect(
      page.locator(`#anexo-${host}-host`).getByRole('button', { name: NATIVE_MUTATION_GLOBAL }),
    ).toHaveCount(0);
  }

  await page.close();
});

test('supports Island UI minimap jumps, non-Quill composer insertion, and organizer indexing', async () => {
  const page = await newGeminiPage({
    url: 'https://gemini.google.com/app/conv-1?theme=dark&ui=island',
  });

  await expect(page.locator('declared-route-island-page')).toBeVisible();
  await expect(page.locator('rich-textarea')).toHaveCount(0);
  await expect(page.locator('[data-testid="model-response"] pre code')).toBeVisible();

  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await expect(
    sidebar
      .locator('.ax-conv-row__link')
      .filter({ hasText: 'Designing a local-first bookmark system' }),
  ).toBeVisible();

  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
  await expect(minimap).toBeVisible();
  await minimap.getByRole('button', { name: 'Prompts', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, { timeout: 15_000 });

  await minimap.getByRole('button', { name: 'All', exact: true }).click();
  await expect(minimap.locator('.ax-outline-row')).toHaveCount(2);

  await minimap.locator('.ax-outline-row').first().locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-testid="user-query"]');

  await minimap.locator('.ax-outline-row').nth(1).locator('.ax-outline-row__main').click();
  await expectJumpFlash(page, '[data-testid="model-response"]');

  await openCommandCenter(page);
  await page.locator('#anexo-overlay-host .ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = page.locator('#anexo-overlay-host .ax-prompt-library');
  await expect(library).toBeVisible();
  await library.getByPlaceholder('e.g. Code review').fill('Island prompt');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('Summarize the Island UI changes clearly.');
  await library.getByRole('button', { name: 'Add prompt' }).click();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Island prompt' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  const editor = page.locator('[data-testid="composer"] [contenteditable="true"][role="textbox"]');
  await expect(editor).toBeVisible();
  await editor.fill('//');
  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Island prompt' }).click();
  await expect(editor).toContainText('Summarize the Island UI changes clearly.');

  await page.screenshot({
    path: resolve(process.cwd(), 'test-results/anexo-gemini-island-ui.png'),
  });
  await page.close();
});

test('handles multi-account, Gem, and Share routes in the fixture', async () => {
  const routes = [
    { path: '/u/1/app/conv-1', expectedHref: '/u/1/app/conv-1' },
    { path: '/b/0/app/conv-1', expectedHref: '/b/0/app/conv-1' },
    { path: '/gem/my-gem/conv-1', expectedHref: '/gem/my-gem/conv-1' },
    { path: '/share/conv-1', expectedHref: '/share/conv-1' },
  ];

  for (const { path, expectedHref } of routes) {
    const page = await newGeminiPage({
      url: `https://gemini.google.com${path}?theme=dark`,
    });

    await expect(page.locator('.zero-state')).toHaveCount(0);
    await expect(page.locator('user-query')).toBeVisible();

    const sidebar = page.locator('#anexo-sidebar-host');
    await expect(sidebar.locator(`a.ax-conv-row__link[href="${expectedHref}"]`)).toBeVisible({
      timeout: 20_000,
    });

    if (path === '/u/1/app/conv-1') {
      await openRailTab(page, 0, 'minimap');
      const minimap = page.locator('#anexo-rail-host .ax-minimap');
      await minimap.getByRole('button', { name: 'Prompts', exact: true }).click();
      await expect(minimap.locator('.ax-outline-row')).toHaveCount(1, {
        timeout: 15_000,
      });
    }

    await page.close();
  }
});

test('handles stalled sidebar paging timeout without hanging', async () => {
  const page = await newGeminiPage({
    url: 'https://gemini.google.com/app?theme=dark&lazy=stall',
  });
  const sidebar = page.locator('#anexo-sidebar-host');

  await expect
    .poll(() => sidebar.locator('.ax-conv-row__link').count(), { timeout: 20_000 })
    .toBeGreaterThanOrEqual(30);
  const initialCount = await sidebar.locator('.ax-conv-row__link').count();

  await sidebar.locator('.ax-conv-section').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });

  const retryButton = sidebar.locator('.ax-conv-sentinel').getByRole('button', { name: 'Retry' });
  await expect(retryButton).toBeVisible({ timeout: 10_000 });
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(initialCount);

  await page.close();
});
