import { expect, test, type BrowserContext } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureByokProvider,
  lastMockRequest,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openRailTab,
  openSidebar,
  type IsolatedExtensionContext,
} from './helpers';
import {
  captureRunnerPrint,
  installExtensionPrintSpy,
  waitForRunnerDownload,
} from './search-export-helpers';

const EXPORT_NOTE_MARKER = 'EXPORT_APPENDIX_NOTE_MARKER_42';
const EXPECTED_TITLE = 'Designing a local-first bookmark system';
const EXPECTED_USER_PROMPT = 'How should I design bookmarks that survive DOM changes?';
const EXPECTED_ASSISTANT_REPLY = 'Anchor to stable identifiers.';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;
let workDir: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'anexo-e2e-exports-shortcuts-'));
  isolated = await launchIsolatedExtensionContext('anexo-exports-shortcuts');
  context = isolated.context;
  await installExtensionPrintSpy(context);
});

test.afterAll(async () => {
  await isolated?.close();
  if (workDir) {
    await rm(workDir, { recursive: true, force: true });
  }
});

function expectAnnotatedMarkdown(content: string): void {
  expect(content).toContain(`# ${EXPECTED_TITLE}`);
  expect(content).toContain(EXPECTED_USER_PROMPT);
  expect(content).toContain(EXPECTED_ASSISTANT_REPLY);
  expect(content).toContain('## Notes & Bookmarks');
  expect(content).toContain('### Notes');
  expect(content).toContain(EXPORT_NOTE_MARKER);
  expect(content).toContain('### Bookmarks');
}

function expectAnnotatedHtml(content: string): void {
  expect(content).toContain(EXPECTED_TITLE);
  expect(content).toContain(EXPECTED_USER_PROMPT);
  expect(content).toContain(EXPECTED_ASSISTANT_REPLY);
  expect(content).toContain('Notes &amp; Bookmarks');
  expect(content).toContain('appendix-notes');
  expect(content).toContain(EXPORT_NOTE_MARKER);
  expect(content).toContain('appendix-bookmarks');
}

test('generates default local heuristic follow-ups in a clean profile and inserts into composer', async () => {
  // Run in the fresh isolated profile before any BYOK provider or settings override.
  const page = await newGeminiPage(context);

  await openRailTab(page, 4, 'followups');
  const panel = page.locator('#anexo-rail-host .ax-followups');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.ax-followups__label')).toContainText('Local suggestions');

  await panel.getByRole('button', { name: 'Suggest follow-ups' }).click();

  const suggestions = panel.locator('.ax-followups__item');
  await expect(suggestions).toHaveCount(3);
  await expect(panel.locator('.ax-followups__label')).toContainText('Local suggestions');
  await expect(panel.locator('.ax-followups__notice')).toHaveCount(0);
  await expect(suggestions.first()).toHaveText('Can you give a concrete example?');

  const firstSuggestion = (await suggestions.first().textContent())?.trim() ?? '';
  expect(firstSuggestion.length).toBeGreaterThan(0);

  await suggestions.first().click();
  await expect(page.locator('rich-textarea .ql-editor')).toContainText(firstSuggestion);

  await page.close();
});

test('exports annotated Markdown, HTML, and Print-to-PDF from sidebar, Quick Switch, and right rail', async () => {
  test.slow();
  const page = await newGeminiPage(context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // 1. Add both a bookmark and a note to conv-1 so the Notes & Bookmarks appendix is populated.
  await openRailTab(page, 0, 'minimap');
  const minimap = page.locator('#anexo-rail-host .ax-minimap');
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
  await notesPanel.locator('.ax-note-editor__input').fill(EXPORT_NOTE_MARKER);
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  await expect(notesPanel.locator('.ax-note-row')).toHaveCount(1);

  // 2. Sidebar conversation menu triggers (Markdown, HTML, PDF).
  await openSidebar(page);
  const currentRow = sidebar.locator('.ax-conv-row').filter({ hasText: EXPECTED_TITLE }).first();
  const convMenu = sidebar.locator('.ax-conv-menu');

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(convMenu).toBeVisible();
  const sidebarMd = await waitForRunnerDownload(
    context,
    () => convMenu.getByRole('menuitem', { name: /Export Markdown/ }).click(),
    workDir,
    'sidebar.md',
  );
  expect(sidebarMd.filename).toMatch(/^gemini-.*\.md$/);
  expectAnnotatedMarkdown(sidebarMd.content);

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(convMenu).toBeVisible();
  const sidebarHtml = await waitForRunnerDownload(
    context,
    () => convMenu.getByRole('menuitem', { name: /Export HTML/ }).click(),
    workDir,
    'sidebar.html',
  );
  expect(sidebarHtml.filename).toMatch(/^gemini-.*\.html$/);
  expectAnnotatedHtml(sidebarHtml.content);

  await currentRow.hover();
  await currentRow.locator('.ax-conv-row__menu-btn').click();
  await expect(convMenu).toBeVisible();
  const sidebarPdf = await captureRunnerPrint(
    context,
    () => convMenu.getByRole('menuitem', { name: /Export PDF/ }).click(),
    { screenshotPath: test.info().outputPath('annotated-print-preview.png') },
  );
  expect(sidebarPdf.printCallCount).toBe(1);
  expect(sidebarPdf.title).toContain(EXPECTED_TITLE);
  expectAnnotatedHtml(sidebarPdf.html);

  // 3. Quick Switch (CommandPalette) triggers (Markdown, HTML, PDF).
  await page.keyboard.press('Escape');
  await expect(sidebar.locator('.ax-sidebar')).toBeHidden();

  const runQuickSwitchExport = async (label: string) => {
    await page.keyboard.press('Control+Shift+K');
    const palette = page.locator('#anexo-overlay-host .ax-palette');
    await expect(palette).toBeVisible();
    await palette.locator('input').fill(label);
    const option = palette.getByRole('option', { name: label });
    await expect(option).toBeVisible();
    await option.click();
    await expect(palette).toBeHidden();
  };

  const paletteMd = await waitForRunnerDownload(
    context,
    () => runQuickSwitchExport('Export current chat as Markdown'),
    workDir,
    'palette.md',
  );
  expect(paletteMd.filename).toMatch(/^gemini-.*\.md$/);
  expectAnnotatedMarkdown(paletteMd.content);

  const paletteHtml = await waitForRunnerDownload(
    context,
    () => runQuickSwitchExport('Export current chat as HTML'),
    workDir,
    'palette.html',
  );
  expect(paletteHtml.filename).toMatch(/^gemini-.*\.html$/);
  expectAnnotatedHtml(paletteHtml.content);

  const palettePdf = await captureRunnerPrint(context, () =>
    runQuickSwitchExport('Export current chat as PDF'),
  );
  expect(palettePdf.printCallCount).toBe(1);
  expect(palettePdf.title).toContain(EXPECTED_TITLE);
  expectAnnotatedHtml(palettePdf.html);

  // 4. Right rail export menu triggers (Markdown, HTML, PDF).
  await openRailTab(page, 0, 'minimap');
  const railExportBtn = page.locator('#anexo-rail-host button[aria-label="Export chat"]');
  const railExportMenu = page.locator('#anexo-rail-host .ax-rail-export-menu');

  await expect(railExportBtn).toBeEnabled();
  await railExportBtn.click();
  await expect(railExportMenu).toBeVisible();
  const railMd = await waitForRunnerDownload(
    context,
    () => railExportMenu.getByRole('menuitem', { name: /Export Markdown/ }).click(),
    workDir,
    'rail.md',
  );
  expect(railMd.filename).toMatch(/^gemini-.*\.md$/);
  expectAnnotatedMarkdown(railMd.content);

  await expect(railExportBtn).toBeEnabled();
  await railExportBtn.click();
  await expect(railExportMenu).toBeVisible();
  const railHtml = await waitForRunnerDownload(
    context,
    () => railExportMenu.getByRole('menuitem', { name: /Export HTML/ }).click(),
    workDir,
    'rail.html',
  );
  expect(railHtml.filename).toMatch(/^gemini-.*\.html$/);
  expectAnnotatedHtml(railHtml.content);

  await expect(railExportBtn).toBeEnabled();
  await railExportBtn.click();
  await expect(railExportMenu).toBeVisible();
  const railPdf = await captureRunnerPrint(context, () =>
    railExportMenu.getByRole('menuitem', { name: /Export PDF/ }).click(),
  );
  expect(railPdf.printCallCount).toBe(1);
  expect(railPdf.title).toContain(EXPECTED_TITLE);
  expectAnnotatedHtml(railPdf.html);

  // Clean up created note and bookmark.
  await openRailTab(page, 2, 'notes');
  if ((await notesPanel.locator('.ax-note-row').count()) > 0) {
    await notesPanel
      .locator('.ax-note-row')
      .first()
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(notesPanel.locator('.ax-note-row')).toHaveCount(0);
  }

  await openRailTab(page, 1, 'bookmarks');
  const bookmarkRows = page.locator('#anexo-rail-host .ax-bookmarks .ax-outline-row');
  if ((await bookmarkRows.count()) > 0) {
    await bookmarkRows.first().getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(bookmarkRows).toHaveCount(0);
  }

  await page.close();
});

test('opens Prompt Optimizer with active composer draft via Ctrl+Shift+E shortcut', async () => {
  await ensureByokProvider(context, { model: 'mock-optimizer' });

  const page = await newGeminiPage(context);
  const composer = page.locator('rich-textarea .ql-editor');
  const draft = 'summarize chrome mv3 migration steps';

  await composer.click();
  await page.keyboard.type(draft);
  await expect(page.locator('#anexo-overlay-host .ax-optimize-chip')).toBeVisible({
    timeout: 15_000,
  });

  // Trigger the optimizer via trusted keyboard shortcut (not by clicking .ax-optimize-chip).
  await page.keyboard.press('Control+Shift+E');

  const dialog = page.locator('#anexo-overlay-host .ax-optimizer');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(draft);
  await expect(dialog.locator('.ax-optimizer__output')).toContainText(
    'Rewrite this as a clear, detailed prompt',
    { timeout: 20_000 },
  );

  const req = await lastMockRequest();
  expect(req).toMatchObject({
    model: 'mock-optimizer',
    stream: true,
    hasAuth: true,
  });

  await dialog.getByRole('button', { name: 'Use prompt' }).click();
  await expect(dialog).toBeHidden();
  await expect(composer).toContainText('Rewrite this as a clear, detailed prompt');

  await page.close();
});
