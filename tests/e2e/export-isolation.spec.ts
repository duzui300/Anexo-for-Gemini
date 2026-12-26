import { expect, test, type BrowserContext, type Download, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  extensionId,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openCommandCenter,
  openSidebar,
  type IsolatedExtensionContext,
} from './helpers';

interface HostExposureLog {
  anchors: number;
  iframes: number;
  blobUrls: number;
}

let isolated: IsolatedExtensionContext;
let workDir: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'anexo-e2e-export-isolation-'));
  isolated = await launchIsolatedExtensionContext('anexo-export-isolation');

  // Install a main-world monitor on gemini.google.com to detect any host-DOM anchor/iframe/blob leaks.
  await isolated.context.addInitScript(() => {
    if (location.hostname !== 'gemini.google.com') return;
    const log = { anchors: 0, iframes: 0, blobUrls: 0 };
    (window as unknown as { __anexoHostExposure?: typeof log }).__anexoHostExposure = log;

    const origCreateObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = ((obj: Blob | MediaSource) => {
      log.blobUrls += 1;
      return origCreateObjectURL(obj);
    }) as typeof URL.createObjectURL;

    const observe = () => {
      if (!document.body) return;
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.tagName === 'A' && node.hasAttribute('download')) log.anchors += 1;
            if (node.tagName === 'IFRAME') log.iframes += 1;
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    };

    if (document.body) {
      observe();
    } else {
      window.addEventListener('DOMContentLoaded', observe, { once: true });
    }
  });
});

test.afterAll(async () => {
  await isolated?.close();
  if (workDir) {
    await rm(workDir, { recursive: true, force: true });
  }
});

async function readHostExposure(page: Page): Promise<HostExposureLog> {
  return page.evaluate(
    () =>
      (window as unknown as { __anexoHostExposure?: HostExposureLog }).__anexoHostExposure ?? {
        anchors: -1,
        iframes: -1,
        blobUrls: -1,
      },
  );
}

async function waitForRunnerDownload(
  context: BrowserContext,
  trigger: () => Promise<void>,
): Promise<{ download: Download; runnerPage: Page; runnerUrl: string }> {
  let capturedPage: Page | null = null;
  let capturedUrl = '';

  const downloadPromise = new Promise<Download>((resolve, reject) => {
    const timer = setTimeout(() => {
      context.off('page', onPage);
      reject(new Error('Timed out waiting for extension-origin download'));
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
  return { download, runnerPage, runnerUrl };
}

test('routes backup, prompt, Markdown, HTML, and PDF exports through extension-origin runner with zero host-DOM exposure', async () => {
  const id = extensionId(isolated.context);
  const page = await newGeminiPage(isolated.context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // 1. Add a prompt with a distinct marker, then export backup & prompts from Command Center.
  await openCommandCenter(page);
  const commandCenter = page.locator('#anexo-overlay-host .ax-command');
  await commandCenter.locator('.ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = commandCenter.locator('.ax-prompt-library');
  await library.getByPlaceholder('e.g. Code review').fill('Isolated Secret Prompt');
  await library.getByPlaceholder(/Write the prompt/).fill('TOP_SECRET_PROMPT_PAYLOAD_12345');
  await library.getByRole('button', { name: 'Add prompt' }).click();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Isolated Secret Prompt' }),
  ).toBeVisible();

  // Export prompts via runner page.
  const promptExport = await waitForRunnerDownload(isolated.context, () =>
    library.locator('.ax-prompt-library__tools').getByRole('button', { name: 'Export' }).click(),
  );
  expect(promptExport.download.suggestedFilename()).toBe('anexo-prompts.json');
  expect(promptExport.runnerUrl).toMatch(
    new RegExp(`^chrome-extension://${id}/export-runner\\.html`),
  );
  expect(promptExport.runnerUrl).not.toContain('TOP_SECRET_PROMPT_PAYLOAD_12345');
  const promptFile = join(workDir, 'prompts.json');
  await promptExport.download.saveAs(promptFile);
  expect(await readFile(promptFile, 'utf8')).toContain('TOP_SECRET_PROMPT_PAYLOAD_12345');
  // Runner tab closes itself after download dispatch.
  await expect.poll(() => promptExport.runnerPage.isClosed(), { timeout: 5_000 }).toBe(true);

  // Export full database backup via runner page.
  await commandCenter.locator('.ax-nav-item').filter({ hasText: 'General' }).click();
  const backupExport = await waitForRunnerDownload(isolated.context, () =>
    commandCenter.getByRole('button', { name: 'Export data' }).click(),
  );
  expect(backupExport.download.suggestedFilename()).toMatch(
    /^anexo-backup-\d{4}-\d{2}-\d{2}\.json$/,
  );
  expect(backupExport.runnerUrl).toMatch(
    new RegExp(`^chrome-extension://${id}/export-runner\\.html`),
  );
  expect(backupExport.runnerUrl).not.toContain('TOP_SECRET_PROMPT_PAYLOAD_12345');
  const backupFile = join(workDir, 'backup.json');
  await backupExport.download.saveAs(backupFile);
  expect(await readFile(backupFile, 'utf8')).toContain('TOP_SECRET_PROMPT_PAYLOAD_12345');
  await expect.poll(() => backupExport.runnerPage.isClosed(), { timeout: 5_000 }).toBe(true);

  // Close Command Center.
  await commandCenter.getByRole('button', { name: 'Close' }).click();
  await expect(commandCenter).toBeHidden();
  await openSidebar(page);

  // 2. Export open conversation as Markdown and HTML via sidebar menu.
  const currentRow = sidebar
    .locator('.ax-conv-row')
    .filter({ hasText: 'Designing a local-first bookmark system' })
    .first();

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  const menu = sidebar.locator('.ax-conv-menu');
  await expect(menu).toBeVisible();

  const mdExport = await waitForRunnerDownload(isolated.context, () =>
    menu.getByRole('menuitem', { name: /Export Markdown/ }).click(),
  );
  expect(mdExport.download.suggestedFilename()).toMatch(/^gemini-.*\.md$/);
  expect(mdExport.runnerUrl).toMatch(new RegExp(`^chrome-extension://${id}/export-runner\\.html`));
  const mdFile = join(workDir, 'chat.md');
  await mdExport.download.saveAs(mdFile);
  expect(await readFile(mdFile, 'utf8')).toContain('# Designing a local-first bookmark system');
  await expect.poll(() => mdExport.runnerPage.isClosed(), { timeout: 5_000 }).toBe(true);

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(menu).toBeVisible();

  const htmlExport = await waitForRunnerDownload(isolated.context, () =>
    menu.getByRole('menuitem', { name: /Export HTML/ }).click(),
  );
  expect(htmlExport.download.suggestedFilename()).toMatch(/^gemini-.*\.html$/);
  expect(htmlExport.runnerUrl).toMatch(
    new RegExp(`^chrome-extension://${id}/export-runner\\.html`),
  );
  const htmlFile = join(workDir, 'chat.html');
  await htmlExport.download.saveAs(htmlFile);
  expect(await readFile(htmlFile, 'utf8')).toContain('Designing a local-first bookmark system');
  await expect.poll(() => htmlExport.runnerPage.isClosed(), { timeout: 5_000 }).toBe(true);

  // 3. Export open conversation as PDF via extension-origin print runner.
  // Stub window.print on extension pages so the native print dialog does not block Xvfb.
  await isolated.context.addInitScript(() => {
    if (location.protocol !== 'chrome-extension:') return;
    (window as unknown as { __anexoPrintCalled?: boolean }).__anexoPrintCalled = false;
    window.print = () => {
      (window as unknown as { __anexoPrintCalled?: boolean }).__anexoPrintCalled = true;
    };
  });

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(menu).toBeVisible();

  const [printPage] = await Promise.all([
    isolated.context.waitForEvent('page'),
    menu.getByRole('menuitem', { name: /Export PDF/ }).click(),
  ]);
  await printPage.waitForLoadState('load');
  expect(printPage.url()).toMatch(new RegExp(`^chrome-extension://${id}/export-runner\\.html`));
  await expect(printPage.locator('h1')).toHaveText('Designing a local-first bookmark system');
  await expect(printPage.locator('body script')).toHaveCount(0);
  await expect(printPage.locator('script:not([src])')).toHaveCount(0);
  await expect
    .poll(() =>
      printPage.evaluate(
        () => (window as unknown as { __anexoPrintCalled?: boolean }).__anexoPrintCalled === true,
      ),
    )
    .toBe(true);

  // Capture screenshot of the extension-origin print preview before afterprint closes it.
  await printPage.screenshot({ path: '/tmp/export-runner-print-preview.png', fullPage: true });

  // Trigger afterprint and verify runner cleans up and closes itself.
  await printPage.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await expect.poll(() => printPage.isClosed(), { timeout: 5_000 }).toBe(true);

  // 4. Verify ZERO anchors, iframes, or blob URLs were ever created in gemini.google.com.
  expect(await readHostExposure(page)).toEqual({
    anchors: 0,
    iframes: 0,
    blobUrls: 0,
  });

  await page.close();
});

test('Options page continues to download backups directly without opening export-runner', async () => {
  const id = extensionId(isolated.context);
  const options = await isolated.context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();

  let openedRunner = false;
  const onPage = (newPage: Page) => {
    if (newPage.url().includes('export-runner.html')) openedRunner = true;
  };
  isolated.context.on('page', onPage);

  try {
    const [download] = await Promise.all([
      options.waitForEvent('download'),
      options.locator('#ax-options-data').getByRole('button', { name: 'Export data' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^anexo-backup-\d{4}-\d{2}-\d{2}\.json$/);
    expect(openedRunner).toBe(false);
  } finally {
    isolated.context.off('page', onPage);
    await options.close();
  }
});
