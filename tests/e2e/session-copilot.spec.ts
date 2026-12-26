import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  MOCK_PROVIDER,
  ensureByokProvider,
  lastMockRequest,
  launchIsolatedExtensionContext,
  newGeminiPage,
  openSidebar,
  type IsolatedExtensionContext,
} from './helpers';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-copilot');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

async function openBoardWithCopilot(page: Page) {
  const sidebar = page.locator('#anexo-sidebar-host');
  await expect(sidebar.locator('.ax-conv-row__link')).toHaveCount(3, { timeout: 20_000 });
  await sidebar.getByRole('button', { name: 'Open session board' }).click();

  const board = page.locator('#anexo-overlay-host .ax-board');
  await expect(board).toBeVisible();
  await expect(board.locator('.ax-board-card')).toHaveCount(3);

  await board.locator('.ax-board__copilot-toggle').click();
  const copilot = board.locator('.ax-board__copilot');
  await expect(copilot).toBeVisible();
  return { board, copilot };
}

test('stages Copilot plan preview, supports Discard without mutating folders', async () => {
  test.slow();

  // Verify /v1/models exposes mock-copilot alongside the existing mock models.
  const modelsResponse = await fetch(`${MOCK_PROVIDER}/v1/models`);
  expect(modelsResponse.ok).toBe(true);
  const modelsBody = (await modelsResponse.json()) as { data: Array<{ id: string }> };
  const modelIds = modelsBody.data.map((entry) => entry.id);
  expect(modelIds).toContain('mock-copilot');
  expect(modelIds).toContain('mock-ok');
  expect(modelIds).toContain('mock-optimizer');
  expect(modelIds).toContain('mock-followups');

  await ensureByokProvider(context, { model: 'mock-copilot' });

  const page = await newGeminiPage(context);
  const { board, copilot } = await openBoardWithCopilot(page);

  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');

  const input = copilot.locator('.ax-copilot__input');
  await input.fill('Organize my engineering chats into a folder');
  await copilot.locator('.ax-copilot__send').click();

  // Verify the assistant summary renders cleanly without leaking raw <agent_actions> tags.
  const assistantBubble = copilot.locator('.ax-copilot__bubble--assistant').last();
  await expect(assistantBubble).toContainText(
    'Organized your engineering chats into a dedicated folder.',
    { timeout: 20_000 },
  );
  await expect(assistantBubble).not.toContainText('<agent_actions>');

  const req = await lastMockRequest();
  expect(req).toMatchObject({
    model: 'mock-copilot',
    stream: true,
    hasAuth: true,
  });

  // Preview card is staged and zero mutations have occurred yet.
  const planCard = copilot.locator('.ax-copilot__plan[data-status="pending"]').last();
  await expect(planCard).toBeVisible();
  await expect(planCard.locator('.ax-copilot__plan-summary')).toHaveText(
    'Created 1 folders · Moved 2 chats',
  );
  await expect(planCard.locator('.ax-copilot__plan-list')).toContainText(
    'Create folder “Copilot Engineering” (2 chats)',
  );

  const copilotFolder = board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Copilot Engineering' });
  await expect(copilotFolder).toHaveCount(0);
  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');

  await page.screenshot({ path: test.info().outputPath('session-copilot-preview.png') });

  // Discard leaves folders and conversations untouched.
  await planCard.locator('.ax-copilot__plan-discard').click();
  await expect(copilot.locator('.ax-copilot__plan[data-status="discarded"]')).toBeVisible();
  await expect(copilotFolder).toHaveCount(0);
  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');

  await page.close();
});

test('applies staged Copilot plan on Apply and clears undo toast on receipt Undo', async () => {
  test.slow();
  await ensureByokProvider(context, { model: 'mock-copilot' });

  const page = await newGeminiPage(context);
  const { board, copilot } = await openBoardWithCopilot(page);

  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');

  await copilot.locator('.ax-copilot__input').fill('Organize my engineering chats into a folder');
  await copilot.locator('.ax-copilot__send').click();

  const planCard = copilot.locator('.ax-copilot__plan[data-status="pending"]').last();
  await expect(planCard).toBeVisible({ timeout: 20_000 });

  // Apply the staged plan.
  await planCard.locator('.ax-copilot__plan-apply').click();

  // Verify folder creation and conversation moves applied via batch/apply.
  const copilotFolder = board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Copilot Engineering' });
  await expect(copilotFolder).toBeVisible();
  await expect(copilotFolder.locator('.ax-row-badge')).toHaveText('2');
  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 1 unfiled');

  const conv1Card = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Designing a local-first bookmark system' });
  const conv2Card = board
    .locator('.ax-board-card')
    .filter({ hasText: 'Chrome MV3 service worker notes' });
  const conv3Card = board.locator('.ax-board-card').filter({ hasText: 'Hidden note-taking chat' });

  await expect(conv1Card.locator('.ax-board-card__folder')).toContainText('Copilot Engineering');
  await expect(conv2Card.locator('.ax-board-card__folder')).toContainText('Copilot Engineering');
  await expect(conv3Card.locator('.ax-board-card__folder')).toContainText('Unfiled');

  // Verify Copilot receipt and undo toast are both present.
  const receipt = copilot.locator('.ax-copilot__receipt').last();
  await expect(receipt).toBeVisible();
  await expect(receipt).toHaveAttribute('data-undone', 'false');
  await expect(receipt.locator('.ax-copilot__receipt-text')).toHaveText(
    'Created 1 folders · Moved 2 chats',
  );
  await expect(receipt.locator('.ax-copilot__undo')).toBeVisible();

  const toast = page.locator('#anexo-overlay-host .ax-toast');
  await expect(toast).toBeVisible();
  await expect(toast.locator('.ax-toast__message')).toHaveText('Created 1 folders · Moved 2 chats');
  await expect(toast.locator('.ax-toast__action')).toBeVisible();

  await page.screenshot({ path: test.info().outputPath('session-copilot-applied.png') });

  // Click Undo on the Copilot receipt and verify prior state is restored and the undo toast entry is cleared.
  await receipt.locator('.ax-copilot__undo').click();

  await expect(copilotFolder).toHaveCount(0);
  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');
  await expect(conv1Card.locator('.ax-board-card__folder')).toContainText('Unfiled');
  await expect(conv2Card.locator('.ax-board-card__folder')).toContainText('Unfiled');

  await expect(receipt).toHaveAttribute('data-undone', 'true');
  await expect(receipt.locator('.ax-copilot__receipt-text')).toHaveText('Restored.');
  await expect(receipt.locator('.ax-copilot__undo')).toHaveCount(0);

  // The undo toast must be replaced by the non-undo "Restored." confirmation without an Undo button.
  await expect(toast.locator('.ax-toast__message')).toHaveText('Restored.');
  await expect(toast.locator('.ax-toast__action')).toHaveCount(0);

  // Dismiss the "Restored." toast and verify Ctrl+Z does not re-trigger a stale undo entry (v0.4.0 regression check).
  await toast.locator('.ax-toast__close').click();
  await expect(toast).toHaveCount(0);
  await page.bringToFront();
  await board.locator('#ax-board-title').click();
  await page.evaluate(() => {
    type ObservedUndoKey = { key: string; ctrlKey: boolean; defaultPrevented: boolean };
    const win = window as Window & {
      __anexoObservedUndoKey?: ObservedUndoKey | null;
      __anexoUndoKeyCleanup?: () => void;
    };
    win.__anexoUndoKeyCleanup?.();
    win.__anexoObservedUndoKey = null;
    const handler = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'z' || !event.ctrlKey) return;
      win.__anexoObservedUndoKey = {
        key: event.key.toLowerCase(),
        ctrlKey: event.ctrlKey,
        defaultPrevented: event.defaultPrevented,
      };
      window.removeEventListener('keydown', handler);
    };
    win.__anexoUndoKeyCleanup = () => {
      window.removeEventListener('keydown', handler);
      delete win.__anexoUndoKeyCleanup;
    };
    window.addEventListener('keydown', handler);
  });
  try {
    await page.keyboard.press('Control+z');
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const win = window as Window & {
              __anexoObservedUndoKey?: {
                key: string;
                ctrlKey: boolean;
                defaultPrevented: boolean;
              } | null;
            };
            return win.__anexoObservedUndoKey ?? null;
          }),
        { timeout: 5_000 },
      )
      .toEqual({ key: 'z', ctrlKey: true, defaultPrevented: false });
  } finally {
    await page.evaluate(() => {
      const win = window as Window & {
        __anexoObservedUndoKey?: unknown;
        __anexoUndoKeyCleanup?: () => void;
      };
      win.__anexoUndoKeyCleanup?.();
      delete win.__anexoObservedUndoKey;
    });
  }
  await expect(toast).toHaveCount(0);
  await expect(copilotFolder).toHaveCount(0);

  await page.close();
});

test('restores organization state and marks Copilot receipt undone on toast Undo', async () => {
  test.slow();
  await ensureByokProvider(context, { model: 'mock-copilot' });

  const page = await newGeminiPage(context);
  const { board, copilot } = await openBoardWithCopilot(page);

  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');

  await copilot
    .locator('.ax-copilot__input')
    .fill('Group technical chats into Copilot Engineering');
  await copilot.locator('.ax-copilot__send').click();

  const planCard = copilot.locator('.ax-copilot__plan[data-status="pending"]').last();
  await expect(planCard).toBeVisible({ timeout: 20_000 });
  await planCard.locator('.ax-copilot__plan-apply').click();

  const copilotFolder = board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Copilot Engineering' });
  await expect(copilotFolder).toBeVisible({ timeout: 20_000 });
  await expect(copilotFolder.locator('.ax-row-badge')).toHaveText('2');

  const receipt = copilot.locator('.ax-copilot__receipt').last();
  await expect(receipt).toBeVisible();
  await expect(receipt).toHaveAttribute('data-undone', 'false');

  const toast = page.locator('#anexo-overlay-host .ax-toast');
  const toastUndo = toast.locator('.ax-toast__action');
  await expect(toastUndo).toBeVisible();

  // Click Undo on the toast and verify state is restored and the Copilot receipt is marked undone.
  await toastUndo.click();

  await expect(copilotFolder).toHaveCount(0);
  await expect(copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');
  await expect(
    board
      .locator('.ax-board-card')
      .filter({ hasText: 'Designing a local-first bookmark system' })
      .locator('.ax-board-card__folder'),
  ).toContainText('Unfiled');
  await expect(
    board
      .locator('.ax-board-card')
      .filter({ hasText: 'Chrome MV3 service worker notes' })
      .locator('.ax-board-card__folder'),
  ).toContainText('Unfiled');

  await expect(receipt).toHaveAttribute('data-undone', 'true');
  await expect(receipt.locator('.ax-copilot__receipt-text')).toHaveText('Restored.');
  await expect(receipt.locator('.ax-copilot__undo')).toHaveCount(0);

  await expect(toast.locator('.ax-toast__message')).toHaveText('Restored.');
  await expect(toast.locator('.ax-toast__action')).toHaveCount(0);

  await page.close();
});

test('persists durable undo across page reload and clears it after restoring', async () => {
  test.slow();
  await ensureByokProvider(context, { model: 'mock-copilot' });

  const page = await newGeminiPage(context);
  const { board, copilot } = await openBoardWithCopilot(page);

  await copilot.locator('.ax-copilot__input').fill('Organize my chats');
  await copilot.locator('.ax-copilot__send').click();

  const planCard = copilot.locator('.ax-copilot__plan[data-status="pending"]').last();
  await expect(planCard).toBeVisible({ timeout: 20_000 });
  await planCard.locator('.ax-copilot__plan-apply').click();

  const copilotFolder = board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Copilot Engineering' });
  await expect(copilotFolder).toBeVisible({ timeout: 20_000 });

  // Reload the Gemini tab completely, then reopen Sidebar, Session Board, and Session Copilot.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openSidebar(page);
  const reopened = await openBoardWithCopilot(page);

  const reopenedFolder = reopened.board
    .locator('.ax-board-rail__folder')
    .filter({ hasText: 'Copilot Engineering' });
  await expect(reopenedFolder).toBeVisible();
  await expect(reopened.copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 1 unfiled');

  const durableBanner = reopened.copilot.locator('.ax-copilot__durable-undo');
  await expect(durableBanner).toBeVisible();
  await expect(durableBanner).toContainText('Created 1 folders · Moved 2 chats');

  await page.screenshot({ path: test.info().outputPath('session-copilot-durable-undo.png') });

  // Undo from the durable banner restores the prior layout and clears the banner.
  await durableBanner.locator('.ax-copilot__durable-undo-btn').click();

  await expect(reopenedFolder).toHaveCount(0);
  await expect(reopened.copilot.locator('.ax-copilot__meta')).toContainText('3 loaded · 3 unfiled');
  await expect(durableBanner).toHaveCount(0);

  // Reload again to confirm the durable undo entry stayed cleared in browser.storage.local.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await openSidebar(page);
  const afterClear = await openBoardWithCopilot(page);
  await expect(afterClear.copilot.locator('.ax-copilot__durable-undo')).toHaveCount(0);
  await expect(afterClear.copilot.locator('.ax-copilot__meta')).toContainText(
    '3 loaded · 3 unfiled',
  );

  await page.close();
});
