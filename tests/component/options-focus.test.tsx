import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyCommand, type DbCommand } from '@/data/commands';
import { createDefaultDb } from '@/data/defaults';
import type { AnexoDb } from '@/data/schema';
import { t } from '@/i18n';

const mocks = vi.hoisted(() => ({
  db: null as AnexoDb | null,
  storedKey: 'sk-test-secret-key' as string | null,
  clearApiKey: vi.fn(async () => {
    mocks.storedKey = null;
  }),
  getApiKey: vi.fn(async () => mocks.storedKey),
  saveApiKey: vi.fn(async (key: string) => {
    mocks.storedKey = key;
  }),
  dispatchDbCommand: vi.fn(async (command: DbCommand) => {
    const current = mocks.db!;
    const next = applyCommand(current, command);
    mocks.db = next;
    return next;
  }),
  fetchDbSnapshot: vi.fn(async () => mocks.db!),
  watchDb: vi.fn(() => () => {}),
  reconcileHostPermissions: vi.fn(async () => {}),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      getManifest: () => ({ version: '0.5.0' }),
    },
    permissions: {
      request: vi.fn(async () => true),
    },
  },
}));

vi.mock('@/data/repository', () => ({
  dispatchDbCommand: mocks.dispatchDbCommand,
  fetchDbSnapshot: mocks.fetchDbSnapshot,
  watchDb: mocks.watchDb,
}));

vi.mock('@/platform/secrets', () => ({
  apiKeyHint: (key: string) => `...${key.slice(-4)}`,
  clearApiKey: mocks.clearApiKey,
  getApiKey: mocks.getApiKey,
  saveApiKey: mocks.saveApiKey,
}));

vi.mock('@/platform/permissions', () => ({
  reconcileHostPermissions: mocks.reconcileHostPermissions,
}));

vi.mock('@/platform/messaging', () => ({
  request: vi.fn(async () => ({ latencyMs: 42 })),
}));

vi.mock('@/ui/page-theme', () => ({
  applyPageTheme: vi.fn(),
  watchPageTheme: vi.fn(() => () => {}),
}));

import { Options } from '@/entrypoints/options/main';

beforeEach(() => {
  const db = createDefaultDb(1000);
  db.settings.ai.enabled = true;
  db.settings.ai.keyHint = '...key';
  mocks.db = db;
  mocks.storedKey = 'sk-test-secret-key';
  mocks.clearApiKey.mockClear();
  mocks.getApiKey.mockClear();
  mocks.saveApiKey.mockClear();
  mocks.dispatchDbCommand.mockClear();
  mocks.fetchDbSnapshot.mockClear();
  mocks.watchDb.mockClear();
  mocks.reconcileHostPermissions.mockClear();
});

describe('Options focus restoration and reset confirmation keyboard handling', () => {
  it('does not steal focus on initial mount', async () => {
    const externalButton = document.createElement('button');
    externalButton.textContent = 'External';
    document.body.append(externalButton);
    externalButton.focus();

    render(<Options />);

    await screen.findByRole('button', { name: t('options.clearKey') });
    expect(document.activeElement).toBe(externalButton);

    externalButton.remove();
  });

  it('moves focus to Cancel when opening reset confirmation and restores focus to Reset all data on Cancel', async () => {
    render(<Options />);

    await screen.findByRole('button', { name: t('options.clearKey') });

    const resetButton = screen.getByRole('button', { name: t('settings.resetData') });
    act(() => {
      resetButton.focus();
    });
    fireEvent.click(resetButton);

    const cancelButton = screen.getByRole('button', { name: t('common.cancel') });
    expect(document.activeElement).toBe(cancelButton);

    fireEvent.click(cancelButton);

    const restoredResetButton = screen.getByRole('button', { name: t('settings.resetData') });
    expect(document.activeElement).toBe(restoredResetButton);
  });

  it('cancels reset confirmation on Escape (ignoring IME isComposing) and returns focus to Reset all data', async () => {
    render(<Options />);

    await screen.findByRole('button', { name: t('options.clearKey') });

    fireEvent.click(screen.getByRole('button', { name: t('settings.resetData') }));
    const cancelButton = screen.getByRole('button', { name: t('common.cancel') });
    expect(document.activeElement).toBe(cancelButton);

    // IME composing Escape must be ignored
    act(() => {
      cancelButton.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        }),
      );
    });
    expect(screen.getByRole('button', { name: t('common.cancel') })).toBeInTheDocument();
    expect(document.activeElement).toBe(cancelButton);

    // Normal Escape cancels confirmation and restores focus to Reset all data
    fireEvent.keyDown(cancelButton, { key: 'Escape' });

    const restoredResetButton = screen.getByRole('button', { name: t('settings.resetData') });
    expect(screen.queryByRole('button', { name: t('common.cancel') })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(restoredResetButton);
  });

  it('moves focus to the API key input after Clear key succeeds', async () => {
    render(<Options />);

    const clearKeyButton = await screen.findByRole('button', { name: t('options.clearKey') });
    const apiKeyInput = screen.getByPlaceholderText(t('options.apiKeyStored')) as HTMLInputElement;

    act(() => {
      clearKeyButton.focus();
    });
    fireEvent.click(clearKeyButton);

    await waitFor(() => {
      expect(mocks.clearApiKey).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: t('options.clearKey') })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(apiKeyInput);
    });
  });
});
