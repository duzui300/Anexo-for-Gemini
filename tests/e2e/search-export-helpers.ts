import {
  expect,
  type BrowserContext,
  type Download,
  type Locator,
  type Page,
} from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { extensionId } from './helpers';

export interface SeededConversationRecord {
  id: string;
  title: string;
  lastSeen: number;
  lastActiveAt?: number;
  account?: string;
  routeKind?: string;
  gemId?: string;
}

export interface RecencyBucketTimestamps {
  today: number;
  yesterday: number;
  previousWeek: number;
  previousMonth: number;
  older: number;
}

export interface RunnerDownloadResult {
  download: Download;
  filename: string;
  content: string;
  runnerUrl: string;
}

export interface RunnerPrintResult {
  runnerUrl: string;
  title: string;
  html: string;
  printCallCount: number;
}

export interface CaptureRunnerPrintOptions {
  screenshotPath?: string;
}

interface ExtensionPrintSpyState {
  calls: number;
  title: string;
  html: string;
}

/**
 * Compute deterministic local-timezone timestamps that fall cleanly inside each
 * recency bucket defined in `src/domain/time-buckets.ts`.
 */
export function buildRecencyBucketTimestamps(now = Date.now()): RecencyBucketTimestamps {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayBase = startOfToday.getTime();

  const noonDaysAgo = (days: number): number => {
    const date = new Date(todayBase);
    date.setDate(date.getDate() - days);
    date.setHours(12, 0, 0, 0);
    return date.getTime();
  };

  return {
    today: Math.max(todayBase + 1_000, now - 60_000),
    yesterday: noonDaysAgo(1),
    previousWeek: noonDaysAgo(3),
    previousMonth: noonDaysAgo(15),
    older: noonDaysAgo(45),
  };
}

/**
 * Seed `anexo:gemini-conversation-cache` including `lastActiveAt` timestamps
 * used by `cachedConversationSummaries()` to populate recency buckets.
 */
export async function seedConversationCacheWithActivity(
  context: BrowserContext,
  records: Record<string, SeededConversationRecord>,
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

/**
 * Stub `window.print` on extension-origin pages (including `export-runner.html`)
 * so Print-to-PDF tests never open a blocking native print dialog in Chromium/Xvfb.
 */
export async function installExtensionPrintSpy(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:') return;
    const state: ExtensionPrintSpyState = {
      calls: 0,
      title: '',
      html: '',
    };
    (window as unknown as { __anexoPrintSpy?: ExtensionPrintSpyState }).__anexoPrintSpy = state;
    window.print = () => {
      state.calls += 1;
      state.title = document.title;
      state.html = document.documentElement.outerHTML;
    };
  });
}

/**
 * Trigger an export routed through the extension-origin `export-runner.html`,
 * save and read the downloaded file, and verify the runner tab closes itself.
 */
export async function waitForRunnerDownload(
  context: BrowserContext,
  trigger: () => Promise<void>,
  workDir: string,
  localFileName: string,
): Promise<RunnerDownloadResult> {
  const id = extensionId(context);
  let capturedPage: Page | null = null;
  let capturedUrl = '';

  const downloadPromise = new Promise<Download>((resolve, reject) => {
    const timer = setTimeout(() => {
      context.off('page', onPage);
      reject(new Error('Timed out waiting for extension-origin export download'));
    }, 15_000);

    const onPage = (newPage: Page) => {
      capturedPage = newPage;
      capturedUrl = newPage.url();
      newPage.once('download', (dl) => {
        clearTimeout(timer);
        context.off('page', onPage);
        resolve(dl);
      });
    };

    context.on('page', onPage);
  });

  await trigger();
  const download = await downloadPromise;
  const runnerPage = capturedPage!;
  const runnerUrl = capturedUrl || runnerPage.url();
  expect(runnerUrl).toMatch(new RegExp(`^chrome-extension://${id}/export-runner\\.html`));

  const outputPath = join(workDir, localFileName);
  await download.saveAs(outputPath);
  const content = await readFile(outputPath, 'utf8');

  // Verify the extension-origin export runner tab closes itself after dispatching the download.
  await expect.poll(() => runnerPage.isClosed(), { timeout: 5_000 }).toBe(true);

  return {
    download,
    filename: download.suggestedFilename(),
    content,
    runnerUrl,
  };
}

/**
 * Trigger a Print-to-PDF export routed through `export-runner.html`, verify that
 * `window.print()` was called non-blockingly with sanitized HTML, dispatch `afterprint`,
 * and assert the runner tab cleans up and closes itself.
 */
export async function captureRunnerPrint(
  context: BrowserContext,
  trigger: () => Promise<void>,
  options: CaptureRunnerPrintOptions = {},
): Promise<RunnerPrintResult> {
  const id = extensionId(context);

  const [printPage] = await Promise.all([context.waitForEvent('page'), trigger()]);
  await printPage.waitForLoadState('load');

  const runnerUrl = printPage.url();
  expect(runnerUrl).toMatch(new RegExp(`^chrome-extension://${id}/export-runner\\.html`));

  // Wait until export-runner invokes our non-blocking window.print() spy.
  await expect
    .poll(
      () =>
        printPage.evaluate(
          () =>
            ((window as unknown as { __anexoPrintSpy?: ExtensionPrintSpyState }).__anexoPrintSpy
              ?.calls ?? 0) > 0,
        ),
      { timeout: 10_000 },
    )
    .toBe(true);

  // Ensure no inline scripts were injected into the sanitized print document.
  await expect(printPage.locator('body script')).toHaveCount(0);
  await expect(printPage.locator('script:not([src])')).toHaveCount(0);

  const snapshot = await printPage.evaluate(() => {
    const spy = (window as unknown as { __anexoPrintSpy?: ExtensionPrintSpyState }).__anexoPrintSpy;
    return {
      calls: spy?.calls ?? 0,
      title: spy?.title || document.title,
      html: spy?.html || document.documentElement.outerHTML,
    };
  });

  if (options.screenshotPath) {
    await printPage.screenshot({ path: options.screenshotPath, fullPage: true });
  }

  // Dispatch afterprint and verify export-runner cleans up and closes the tab.
  await printPage.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect.poll(() => printPage.isClosed(), { timeout: 5_000 }).toBe(true);

  return {
    runnerUrl,
    title: snapshot.title,
    html: snapshot.html,
    printCallCount: snapshot.calls,
  };
}

export async function createSidebarFolder(sidebar: Locator, name: string): Promise<Locator> {
  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill(name);
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: name });
  await expect(folderRow).toBeVisible();
  return folderRow;
}

export async function deleteSidebarFolder(sidebar: Locator, name: string): Promise<void> {
  const folderRow = sidebar.locator('.ax-folder-row').filter({ hasText: name });
  if ((await folderRow.count()) === 0) return;
  await folderRow.hover();
  await folderRow.locator('.ax-folder-row__menu-btn').click();
  await sidebar.locator('.ax-folder-menu').getByRole('menuitem', { name: 'Delete folder' }).click();
  await expect(folderRow).toHaveCount(0);
}
