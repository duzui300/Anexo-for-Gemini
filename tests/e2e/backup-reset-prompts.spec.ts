import { expect, test, type Download, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  closeCommandCenter,
  extensionId,
  hasStoredApiKey,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openCommandCenter,
  openSidebar,
  readLocalStorage,
  seedConversationCache,
  settingToggle,
  type IsolatedExtensionContext,
} from './helpers';

interface StoredAnexoDb {
  schemaVersion: number;
  revision: number;
  folders: Record<string, { id: string; name: string }>;
  prompts: Record<string, { id: string; label: string; content: string; source: string }>;
  settings: {
    features: {
      minimap: boolean;
    };
    ai: {
      enabled: boolean;
      baseUrl: string;
      model: string;
      keyHint: string | null;
    };
  };
}

let isolated: IsolatedExtensionContext;
let workDir: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'anexo-e2e-portability-'));
  isolated = await launchIsolatedExtensionContext('anexo-backup-reset-prompts');
});

test.afterAll(async () => {
  await isolated?.close();
  if (workDir) {
    await rm(workDir, { recursive: true, force: true });
  }
});

async function saveDownload(download: Download, filenamePrefix: string): Promise<string> {
  const destination = join(workDir, `${filenamePrefix}-${download.suggestedFilename()}`);
  await download.saveAs(destination);
  return destination;
}

async function createFolder(page: Page, name: string): Promise<void> {
  const sidebar = page.locator('#anexo-sidebar-host');
  await sidebar.locator('.ax-sidebar__new').click();
  await sidebar.locator('.ax-folder-form input').fill(name);
  await sidebar.locator('.ax-folder-form button[type="submit"]').click();
  await expect(sidebar.locator('.ax-folder-row').filter({ hasText: name })).toBeVisible();
}

async function openOptionsPage(): Promise<Page> {
  const id = extensionId(isolated.context);
  const options = await isolated.context.newPage();
  await options.goto(`chrome-extension://${id}/options.html`, { waitUntil: 'load' });
  await expect(options.getByRole('heading', { name: 'Anexo for Gemini settings' })).toBeVisible();
  return options;
}

async function configureAiProvider(
  options: Page,
  {
    baseUrl = 'http://127.0.0.1:11435/v1',
    model,
    apiKey,
  }: { baseUrl?: string; model: string; apiKey?: string },
): Promise<void> {
  await options.getByPlaceholder('https://api.openai.com/v1').fill(baseUrl);
  await options.getByPlaceholder('gpt-5', { exact: true }).fill(model);
  if (apiKey !== undefined) {
    await options.locator('input[type="password"]').fill(apiKey);
  }
  await options.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(options.locator('.ax-badge').filter({ hasText: 'Saved' })).toBeVisible();
}

async function readAnexoDb(): Promise<StoredAnexoDb> {
  const stored = await readLocalStorage(isolated.context, 'anexo:db');
  return stored['anexo:db'] as StoredAnexoDb;
}

test('exports, validates, and restores JSON backups from the Command Center', async () => {
  const page = await newGeminiPage(isolated.context);
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });

  // Create recognizable workspace state: a folder, a prompt, and a non-default toggle.
  await createFolder(page, 'Backup Anchor Folder');

  await openCommandCenter(page);
  const commandCenter = page.locator('#anexo-overlay-host .ax-command');
  const minimapToggle = settingToggle(page, 'Minimap');
  await expect(minimapToggle).toHaveAttribute('aria-checked', 'true');
  await minimapToggle.click();
  await expect(minimapToggle).toHaveAttribute('aria-checked', 'false');

  await commandCenter.locator('.ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = commandCenter.locator('.ax-prompt-library');
  await library.getByPlaceholder('e.g. Code review').fill('Backup Prompt');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('Summarize {{topic}} with clear action items.');
  await library.getByRole('button', { name: 'Add prompt' }).click();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Backup Prompt' }),
  ).toBeVisible();

  // Export JSON backup from Command Center General tab.
  await commandCenter.locator('.ax-nav-item').filter({ hasText: 'General' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    commandCenter.getByRole('button', { name: 'Export data' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^anexo-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backupPath = await saveDownload(download, 'cc');
  const exported = JSON.parse(await readFile(backupPath, 'utf8')) as {
    app: string;
    schemaVersion: number;
    db: StoredAnexoDb;
  };
  expect(exported.app).toBe('anexo');
  expect(exported.schemaVersion).toBeGreaterThanOrEqual(1);
  expect(Object.values(exported.db.folders).some((f) => f.name === 'Backup Anchor Folder')).toBe(
    true,
  );
  expect(Object.values(exported.db.prompts).some((p) => p.label === 'Backup Prompt')).toBe(true);
  expect(exported.db.settings.features.minimap).toBe(false);

  // Mutate workspace state so valid import must actually replace it.
  await minimapToggle.click();
  await expect(minimapToggle).toHaveAttribute('aria-checked', 'true');
  await closeCommandCenter(page);
  await openSidebar(page);
  await createFolder(page, 'Ephemeral Drift Folder');

  // Reopen Command Center and verify malformed JSON and non-Anexo JSON are rejected cleanly.
  await openCommandCenter(page);
  const fileInput = commandCenter.locator('input[type="file"]');

  const malformedPath = join(workDir, 'malformed.json');
  await writeFile(malformedPath, '{not valid json', 'utf8');
  await fileInput.setInputFiles(malformedPath);
  await expect(commandCenter.locator('.ax-error')).toHaveText(
    'The selected file is not valid JSON',
  );

  const nonAnexoPath = join(workDir, 'non-anexo.json');
  await writeFile(nonAnexoPath, JSON.stringify({ app: 'other', items: [1, 2, 3] }), 'utf8');
  await fileInput.setInputFiles(nonAnexoPath);
  await expect(commandCenter.locator('.ax-error')).toHaveText(
    'The selected file is not an Anexo backup',
  );

  // Confirm existing workspace data survived both invalid imports.
  const dbBeforeRestore = await readAnexoDb();
  expect(
    Object.values(dbBeforeRestore.folders).some((f) => f.name === 'Ephemeral Drift Folder'),
  ).toBe(true);
  expect(dbBeforeRestore.settings.features.minimap).toBe(true);

  // Import the valid backup and confirm db/replace restores the exported snapshot.
  await fileInput.setInputFiles(backupPath);
  await expect(commandCenter.locator('.ax-error')).toHaveCount(0);
  await expect(settingToggle(page, 'Minimap')).toHaveAttribute('aria-checked', 'false');

  await expect
    .poll(async () => {
      const db = await readAnexoDb();
      return {
        hasAnchor: Object.values(db.folders).some((f) => f.name === 'Backup Anchor Folder'),
        hasDrift: Object.values(db.folders).some((f) => f.name === 'Ephemeral Drift Folder'),
        hasPrompt: Object.values(db.prompts).some((p) => p.label === 'Backup Prompt'),
        minimap: db.settings.features.minimap,
      };
    })
    .toEqual({
      hasAnchor: true,
      hasDrift: false,
      hasPrompt: true,
      minimap: false,
    });

  await closeCommandCenter(page);
  await openSidebar(page);
  await expect(
    sidebar.locator('.ax-folder-row').filter({ hasText: 'Backup Anchor Folder' }),
  ).toBeVisible();
  await expect(
    sidebar.locator('.ax-folder-row').filter({ hasText: 'Ephemeral Drift Folder' }),
  ).toHaveCount(0);

  await page.close();
});

test('exports, validates, and restores JSON backups from options.html', async () => {
  const options = await openOptionsPage();

  // Configure AI provider settings and API key before exporting from options.html.
  await configureAiProvider(options, {
    model: 'gpt-options-backup',
    apiKey: 'sk-options-backup-4321',
  });
  await expect(options.getByText(/•••• 4321/)).toBeVisible();

  const dataSection = options.locator('#ax-options-data');
  const [download] = await Promise.all([
    options.waitForEvent('download'),
    dataSection.getByRole('button', { name: 'Export data' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^anexo-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backupPath = await saveDownload(download, 'options');
  const exported = JSON.parse(await readFile(backupPath, 'utf8')) as {
    app: string;
    db: StoredAnexoDb;
  };
  expect(exported.app).toBe('anexo');
  expect(Object.values(exported.db.folders).some((f) => f.name === 'Backup Anchor Folder')).toBe(
    true,
  );
  expect(exported.db.settings.ai.model).toBe('gpt-options-backup');

  // Mutate workspace folders (via db:command) and AI model so we can verify both
  // workspace restoration and local AI config preservation on db/replace.
  await options.evaluate(async () => {
    const chromeApi = (
      globalThis as unknown as {
        chrome: { runtime: { sendMessage: (message: unknown) => Promise<unknown> } };
      }
    ).chrome;
    await chromeApi.runtime.sendMessage({
      type: 'db:command',
      command: {
        kind: 'folder/create',
        folder: {
          id: 'folder-options-drift',
          name: 'Options Drift Folder',
          color: '#3b82f6',
          parentId: null,
          order: 99,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });
  });
  await configureAiProvider(options, { model: 'gpt-options-mutated' });
  await expect(options.getByPlaceholder('gpt-5', { exact: true })).toHaveValue(
    'gpt-options-mutated',
  );
  expect(
    Object.values((await readAnexoDb()).folders).some((f) => f.name === 'Options Drift Folder'),
  ).toBe(true);

  const fileInput = dataSection.locator('input[type="file"]');

  // Malformed JSON should show an error banner and preserve existing workspace records.
  const malformedPath = join(workDir, 'options-malformed.json');
  await writeFile(malformedPath, 'not-json-at-all', 'utf8');
  await fileInput.setInputFiles(malformedPath);
  await expect(options.locator('.ax-error')).toHaveText('The selected file is not valid JSON');
  expect(
    Object.values((await readAnexoDb()).folders).some((f) => f.name === 'Options Drift Folder'),
  ).toBe(true);

  // Non-Anexo JSON should also be rejected without overwriting data.
  const nonAnexoPath = join(workDir, 'options-non-anexo.json');
  await writeFile(nonAnexoPath, JSON.stringify({ version: 1, data: {} }), 'utf8');
  await fileInput.setInputFiles(nonAnexoPath);
  await expect(options.locator('.ax-error')).toHaveText('The selected file is not an Anexo backup');
  expect(
    Object.values((await readAnexoDb()).folders).some((f) => f.name === 'Options Drift Folder'),
  ).toBe(true);

  // Importing the valid backup should clear the error, restore workspace folders/prompts,
  // and preserve the local AI provider config (db/replace security invariant).
  await fileInput.setInputFiles(backupPath);
  await expect(options.locator('.ax-error')).toHaveCount(0);

  await expect
    .poll(async () => {
      const db = await readAnexoDb();
      return {
        hasAnchor: Object.values(db.folders).some((f) => f.name === 'Backup Anchor Folder'),
        hasDrift: Object.values(db.folders).some((f) => f.name === 'Options Drift Folder'),
        hasPrompt: Object.values(db.prompts).some((p) => p.label === 'Backup Prompt'),
        aiModel: db.settings.ai.model,
      };
    })
    .toEqual({
      hasAnchor: true,
      hasDrift: false,
      hasPrompt: true,
      aiModel: 'gpt-options-mutated',
    });
  await expect(options.getByPlaceholder('gpt-5', { exact: true })).toHaveValue(
    'gpt-options-mutated',
  );

  await options.close();
});

test('edits prompts, restores deleted prompts via undo toast, and exports/imports anexo-prompts.json', async () => {
  const page = await newGeminiPage(isolated.context);
  await openCommandCenter(page);

  const commandCenter = page.locator('#anexo-overlay-host .ax-command');
  await commandCenter.locator('.ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = commandCenter.locator('.ax-prompt-library');

  // Create a new prompt to edit and delete.
  await library.getByPlaceholder('e.g. Code review').fill('Daily Standup');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('List yesterday, today, and blockers for {{project}}.');
  await library.getByRole('button', { name: 'Add prompt' }).click();

  const standupRow = library.locator('.ax-prompt-row').filter({ hasText: 'Daily Standup' });
  await expect(standupRow).toBeVisible();

  // Edit the prompt in place.
  await standupRow.getByRole('button', { name: 'Edit prompt' }).click();
  await expect(library.getByRole('heading', { name: 'Edit prompt' })).toBeVisible();
  await library.getByPlaceholder('e.g. Code review').fill('Weekly Standup');
  await library
    .getByPlaceholder(/Write the prompt/)
    .fill('Summarize weekly milestones and risks for {{team}}.');
  await library.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(library.locator('.ax-prompt-row').filter({ hasText: 'Daily Standup' })).toHaveCount(
    0,
  );
  const editedRow = library.locator('.ax-prompt-row').filter({ hasText: 'Weekly Standup' });
  await expect(editedRow).toHaveCount(1);
  await expect(editedRow).toContainText('Summarize weekly milestones and risks for {{team}}.');

  // Delete the prompt and restore it through the undo toast.
  await editedRow.getByRole('button', { name: 'Delete' }).click();
  await expect(editedRow).toHaveCount(0);

  const toast = page.locator('#anexo-overlay-host .ax-toast');
  await expect(toast).toBeVisible();
  await expect(toast.locator('.ax-toast__message')).toHaveText('Deleted prompt “Weekly Standup”.');
  await toast.locator('.ax-toast__action').click();

  await expect(toast.locator('.ax-toast__message')).toHaveText('Restored.');
  await expect(editedRow).toHaveCount(1);
  await expect(editedRow).toContainText('Summarize weekly milestones and risks for {{team}}.');

  // Export prompts to anexo-prompts.json.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    library.locator('.ax-prompt-library__tools').getByRole('button', { name: 'Export' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('anexo-prompts.json');
  const promptsPath = await saveDownload(download, 'library');
  const exportedPrompts = JSON.parse(await readFile(promptsPath, 'utf8')) as {
    version: number;
    exportedAt: string;
    prompts: { label: string; content: string }[];
  };
  expect(exportedPrompts.version).toBe(1);
  expect(exportedPrompts.prompts).toEqual(
    expect.arrayContaining([
      {
        label: 'Weekly Standup',
        content: 'Summarize weekly milestones and risks for {{team}}.',
      },
      {
        label: 'Backup Prompt',
        content: 'Summarize {{topic}} with clear action items.',
      },
    ]),
  );

  // Delete all existing prompts so JSON import must recreate them from scratch.
  while ((await library.locator('.ax-prompt-row').count()) > 0) {
    await library.locator('.ax-prompt-row').first().getByRole('button', { name: 'Delete' }).click();
  }
  await expect(library.locator('.ax-prompt-row')).toHaveCount(0);

  // Import the exported anexo-prompts.json and verify prompts are recreated.
  const promptFileInput = library.locator('input[type="file"]');
  await promptFileInput.setInputFiles(promptsPath);
  await expect(library.locator('.ax-error')).toHaveCount(0);
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Weekly Standup' }),
  ).toBeVisible();
  await expect(
    library.locator('.ax-prompt-row').filter({ hasText: 'Backup Prompt' }),
  ).toBeVisible();

  await page.close();
});

test('requires two-step confirmation and clears db, API key, and conversation cache from Command Center', async () => {
  // Seed conversation cache and confirm folders, prompts, API key, and cache are all present.
  await seedConversationCache(isolated.context, {
    'conv-reset-cc': {
      id: 'conv-reset-cc',
      title: 'Cached chat before Command Center reset',
      lastSeen: Date.now(),
      account: 'default',
    },
  });

  const beforeDb = await readAnexoDb();
  expect(Object.keys(beforeDb.folders).length).toBeGreaterThan(0);
  expect(Object.keys(beforeDb.prompts).length).toBeGreaterThan(0);
  expect(await hasStoredApiKey(isolated.context)).toEqual({ device: true, session: false });
  const beforeCache = await readLocalStorage(isolated.context, 'anexo:gemini-conversation-cache');
  expect('anexo:gemini-conversation-cache' in beforeCache).toBe(true);

  const page = await newGeminiPage(isolated.context, { preserveCache: true });
  await openCommandCenter(page);
  const commandCenter = page.locator('#anexo-overlay-host .ax-command');
  const actions = commandCenter.locator('.ax-settings-actions');

  // First click only toggles confirmation without deleting anything.
  await actions.getByRole('button', { name: 'Clear all data' }).click();
  await expect(actions.getByRole('button', { name: 'Confirm' })).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Cancel' })).toBeVisible();

  const afterFirstClickDb = await readAnexoDb();
  expect(Object.keys(afterFirstClickDb.folders).length).toBeGreaterThan(0);
  expect(Object.keys(afterFirstClickDb.prompts).length).toBeGreaterThan(0);
  expect(await hasStoredApiKey(isolated.context)).toEqual({ device: true, session: false });
  const afterFirstClickCache = await readLocalStorage(
    isolated.context,
    'anexo:gemini-conversation-cache',
  );
  expect('anexo:gemini-conversation-cache' in afterFirstClickCache).toBe(true);

  // Cancel exits confirmation mode without clearing data.
  await actions.getByRole('button', { name: 'Cancel' }).click();
  await expect(actions.getByRole('button', { name: 'Clear all data' })).toBeVisible();
  expect(Object.keys((await readAnexoDb()).folders).length).toBeGreaterThan(0);

  // Second step: click Clear all data, then Confirm to wipe workspace, API key, and cache.
  await actions.getByRole('button', { name: 'Clear all data' }).click();
  await actions.getByRole('button', { name: 'Confirm' }).click();
  await expect(actions.getByRole('button', { name: 'Clear all data' })).toBeVisible();

  await expect
    .poll(async () => {
      const db = await readAnexoDb();
      const cache = await readLocalStorage(isolated.context, 'anexo:gemini-conversation-cache');
      const keyState = await hasStoredApiKey(isolated.context);
      return {
        folders: Object.keys(db.folders).length,
        prompts: Object.keys(db.prompts).length,
        aiEnabled: db.settings.ai.enabled,
        keyHint: db.settings.ai.keyHint,
        hasCacheKey: 'anexo:gemini-conversation-cache' in cache,
        keyState,
      };
    })
    .toEqual({
      folders: 0,
      prompts: 0,
      aiEnabled: false,
      keyHint: null,
      hasCacheKey: false,
      keyState: { device: false, session: false },
    });

  await page.close();
});

test('requires two-step confirmation and clears db, API key, and conversation cache from options.html', async () => {
  // Repopulate workspace state: folder, API key, and conversation cache.
  const page = await newGeminiPage(isolated.context);
  await expect(page.locator('#anexo-sidebar-host .ax-conv-row__link')).toHaveCount(3, {
    timeout: 20_000,
  });
  await createFolder(page, 'Options Reset Folder');
  await page.close();

  const options = await openOptionsPage();
  await configureAiProvider(options, {
    model: 'gpt-before-options-reset',
    apiKey: 'sk-options-reset-9876',
  });
  await expect(options.getByText(/•••• 9876/)).toBeVisible();

  await seedConversationCache(isolated.context, {
    'conv-reset-options': {
      id: 'conv-reset-options',
      title: 'Cached chat before options reset',
      lastSeen: Date.now(),
      account: 'default',
    },
  });

  const dataSection = options.locator('#ax-options-data');

  // First click only toggles confirmation without clearing storage.
  await dataSection.getByRole('button', { name: 'Clear all data' }).click();
  await expect(dataSection.getByRole('button', { name: 'Confirm' })).toBeVisible();
  await expect(dataSection.getByRole('button', { name: 'Cancel' })).toBeVisible();

  expect(Object.keys((await readAnexoDb()).folders).length).toBeGreaterThan(0);
  expect(await hasStoredApiKey(isolated.context)).toEqual({ device: true, session: false });
  const cacheBeforeConfirm = await readLocalStorage(
    isolated.context,
    'anexo:gemini-conversation-cache',
  );
  expect('anexo:gemini-conversation-cache' in cacheBeforeConfirm).toBe(true);

  // Confirm clears anexo:db, API keys, and anexo:gemini-conversation-cache.
  await dataSection.getByRole('button', { name: 'Confirm' }).click();
  await expect(dataSection.getByRole('button', { name: 'Clear all data' })).toBeVisible();
  await expect(options.getByRole('button', { name: 'Clear key' })).toHaveCount(0);

  await expect
    .poll(async () => {
      const db = await readAnexoDb();
      const cache = await readLocalStorage(isolated.context, 'anexo:gemini-conversation-cache');
      const keyState = await hasStoredApiKey(isolated.context);
      return {
        folders: Object.keys(db.folders).length,
        prompts: Object.keys(db.prompts).length,
        aiEnabled: db.settings.ai.enabled,
        keyHint: db.settings.ai.keyHint,
        hasCacheKey: 'anexo:gemini-conversation-cache' in cache,
        keyState,
      };
    })
    .toEqual({
      folders: 0,
      prompts: 0,
      aiEnabled: false,
      keyHint: null,
      hasCacheKey: false,
      keyState: { device: false, session: false },
    });

  await options.close();
});
