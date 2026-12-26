import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const EXTENSION_PATH = resolve(process.cwd(), '.output/chrome-mv3');
export const GEMINI_PAGE = 'https://gemini.google.com/app/conv-1?theme=dark&clean=1';
export const MOCK_PROVIDER = 'http://127.0.0.1:11435';
// The fixture runs in Gemini's dark theme, so the jump uses the dark accent.
export const JUMP_FLASH = 'rgb(168, 199, 250)';

export interface CachedConversationRecord {
  id: string;
  title: string;
  lastSeen: number;
  account?: string;
  routeKind?: string;
  gemId?: string;
}

export interface NewGeminiPageOptions {
  openSidebar?: boolean;
  url?: string;
  /** Keep `anexo:gemini-conversation-cache` intact across page navigations. */
  preserveCache?: boolean;
}

export interface IsolatedExtensionContext {
  context: BrowserContext;
  userDataDir: string;
  close: () => Promise<void>;
}

export interface ByokProviderOptions {
  baseUrl?: string;
  model: string;
  apiKey?: string;
  reasoningEffort?: string;
}

interface StoredAiSettings {
  enabled?: boolean;
  baseUrl?: string;
  model?: string;
  reasoningEffort?: string;
}

interface StoredAnexoDb {
  settings?: {
    ai?: StoredAiSettings;
  };
}

export async function installRoutes(target: BrowserContext): Promise<void> {
  const fixtureHtml = await readFile(
    resolve(process.cwd(), 'tests/fixtures/gemini/page.html'),
    'utf8',
  );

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

async function launchExtensionContextAt(userDataDir: string): Promise<BrowserContext> {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const context = await chromium.launchPersistentContext(userDataDir, {
    ...(executablePath ? { executablePath } : {}),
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

  return context;
}

export async function launchIsolatedExtensionContext(
  profilePrefix = 'anexo-isolated',
): Promise<IsolatedExtensionContext> {
  const userDataDir = await mkdtemp(join(tmpdir(), `${profilePrefix}-`));
  let context: BrowserContext;
  try {
    context = await launchExtensionContextAt(userDataDir);
  } catch (error) {
    await rm(userDataDir, { recursive: true, force: true });
    throw error;
  }
  return {
    context,
    userDataDir,
    close: async () => {
      try {
        await context.close();
      } finally {
        await rm(userDataDir, { recursive: true, force: true });
      }
    },
  };
}

export async function expectJumpFlash(page: Page, selector: string): Promise<void> {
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

export async function openSidebar(page: Page): Promise<void> {
  const panel = page.locator('#anexo-sidebar-host .ax-sidebar');
  if (!(await panel.isVisible().catch(() => false))) {
    await page.locator('#anexo-sidebar-host .ax-sidebar-launcher').click();
  }
  await expect(panel).toBeVisible({ timeout: 20_000 });
}

export async function openRailTab(page: Page, index: number, tab: string): Promise<void> {
  const panel = page.locator('#anexo-rail-host .ax-rail__panel');
  const openSameTab =
    (await panel.isVisible().catch(() => false)) &&
    (await panel.getAttribute('data-tab').catch(() => null)) === tab;
  if (openSameTab) return;
  await page.locator('#anexo-rail-host .ax-whisker-tab').nth(index).click();
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-tab', tab);
}

export async function openCommandCenter(page: Page): Promise<void> {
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

export async function closeCommandCenter(page: Page): Promise<void> {
  await page
    .locator('#anexo-overlay-host .ax-command__header')
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();
}

export function settingToggle(page: Page, label: string): Locator {
  return page
    .locator('#anexo-overlay-host .ax-setting-row')
    .filter({
      has: page.locator('.ax-setting-label', { hasText: new RegExp(`^${label}$`) }),
    })
    .first()
    .getByRole('switch');
}

export async function clearConversationCache(context: BrowserContext): Promise<void> {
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

export async function readConversationCache(
  context: BrowserContext,
): Promise<Record<string, CachedConversationRecord>> {
  const stored = await readLocalStorage(context, 'anexo:gemini-conversation-cache');
  return (stored['anexo:gemini-conversation-cache'] ?? {}) as Record<
    string,
    CachedConversationRecord
  >;
}

export async function readLocalStorage(
  context: BrowserContext,
  keys: string | string[] | null = null,
): Promise<Record<string, unknown>> {
  const [worker] = context.serviceWorkers();
  if (!worker) return {};
  return worker.evaluate(async (targetKeys) => {
    const api = (
      globalThis as unknown as {
        chrome: {
          storage: {
            local: {
              get: (key: string | string[] | null) => Promise<Record<string, unknown>>;
            };
          };
        };
      }
    ).chrome;
    return api.storage.local.get(targetKeys);
  }, keys);
}

export async function seedConversationCache(
  context: BrowserContext,
  records: Record<string, CachedConversationRecord>,
): Promise<void> {
  const [worker] = context.serviceWorkers();
  expect(worker).toBeDefined();
  await worker!.evaluate(async (entries) => {
    const api = (
      globalThis as unknown as {
        chrome: {
          storage: {
            local: {
              set: (items: Record<string, unknown>) => Promise<void>;
            };
          };
        };
      }
    ).chrome;
    await api.storage.local.set({ 'anexo:gemini-conversation-cache': entries });
  }, records);
}

export async function hasStoredApiKey(
  context: BrowserContext,
): Promise<{ device: boolean; session: boolean }> {
  const [worker] = context.serviceWorkers();
  expect(worker).toBeDefined();
  return worker!.evaluate(async () => {
    const device = await new Promise<boolean>((resolveKey) => {
      const request = indexedDB.open('anexo-secrets', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('keys')) {
          db.createObjectStore('keys');
        }
      };
      request.onerror = () => resolveKey(false);
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction('keys', 'readonly');
          const getReq = tx.objectStore('keys').get('aiApiKey');
          let value: unknown;
          getReq.onsuccess = () => {
            value = getReq.result;
          };
          tx.oncomplete = () => {
            db.close();
            resolveKey(typeof value === 'string' && value.length > 0);
          };
          tx.onerror = () => {
            db.close();
            resolveKey(false);
          };
        } catch {
          db.close();
          resolveKey(false);
        }
      };
    });

    const api = (
      globalThis as unknown as {
        chrome: {
          storage: {
            session?: {
              get: (key: string) => Promise<Record<string, unknown>>;
            };
          };
        };
      }
    ).chrome;
    let session = false;
    try {
      const stored = (await api.storage.session?.get('anexo:sessionKey')) ?? {};
      const value = stored['anexo:sessionKey'];
      session = typeof value === 'string' && value.length > 0;
    } catch {
      // Session storage unavailable; keep default false.
    }

    return { device, session };
  });
}

export async function newGeminiPage(
  context: BrowserContext,
  options: NewGeminiPageOptions = {},
): Promise<Page> {
  // Tests share one extension profile; drop cached titles unless preserving cache.
  if (!options.preserveCache) {
    await clearConversationCache(context);
  }
  const page = await context.newPage();
  await page.goto(options.url ?? GEMINI_PAGE, { waitUntil: 'domcontentloaded' });
  if (options.openSidebar !== false) await openSidebar(page);
  return page;
}

export function extensionId(context: BrowserContext): string {
  const [worker] = context.serviceWorkers();
  expect(worker).toBeDefined();
  return new URL(worker!.url()).host;
}

export async function ensureByokProvider(
  context: BrowserContext,
  { baseUrl = `${MOCK_PROVIDER}/v1`, model, apiKey, reasoningEffort }: ByokProviderOptions,
): Promise<void> {
  const [stored, keyState] = await Promise.all([
    readLocalStorage(context, 'anexo:db'),
    hasStoredApiKey(context),
  ]);
  const ai = (stored['anexo:db'] as StoredAnexoDb | undefined)?.settings?.ai;
  const hasKey = keyState.device || keyState.session;
  const needsKeyUpdate = apiKey !== undefined || !hasKey;
  const needsBaseUrlUpdate = ai?.baseUrl !== baseUrl;
  const needsModelUpdate = ai?.model !== model;
  const needsReasoningUpdate =
    reasoningEffort !== undefined && ai?.reasoningEffort !== reasoningEffort;

  if (
    ai?.enabled &&
    !needsKeyUpdate &&
    !needsBaseUrlUpdate &&
    !needsModelUpdate &&
    !needsReasoningUpdate
  ) {
    return;
  }

  const id = extensionId(context);
  const options = await context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();

  const baseUrlInput = options.getByPlaceholder('https://api.openai.com/v1');
  await expect(baseUrlInput).toBeVisible();
  if ((await baseUrlInput.inputValue()) !== baseUrl) {
    await baseUrlInput.fill(baseUrl);
  }

  const modelInput = options.getByPlaceholder('gpt-5', { exact: true });
  if ((await modelInput.inputValue()) !== model) {
    await modelInput.fill(model);
  }

  if (reasoningEffort !== undefined) {
    const disclosure = options.locator('details.ax-disclosure');
    if ((await disclosure.getAttribute('open')) === null) {
      await disclosure.locator('summary').click();
    }
    const reasoningSelect = options.locator('select').nth(1);
    if ((await reasoningSelect.inputValue()) !== reasoningEffort) {
      await reasoningSelect.selectOption(reasoningEffort);
    }
  }

  if (needsKeyUpdate) {
    await options.locator('input[type="password"]').fill(apiKey ?? 'test-key');
  }

  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.locator('.ax-badge').filter({ hasText: 'Saved' })).toBeVisible();
  await options.close();
}

export async function setProviderModel(
  context: BrowserContext,
  _id: string,
  model: string,
): Promise<void> {
  await ensureByokProvider(context, { model });
}

export async function lastMockRequest(): Promise<Record<string, unknown>> {
  const response = await fetch(`${MOCK_PROVIDER}/v1/_last`);
  return (await response.json()) as Record<string, unknown>;
}
