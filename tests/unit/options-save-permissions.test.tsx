import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDb } from '@/data/defaults';
import { MAX_IMPORT_BYTES } from '@/data/import-export';
import type { AnexoDb } from '@/data/schema';

const mocks = vi.hoisted(() => {
  const grantedOrigins = new Set<string>(['https://gemini.google.com/*']);

  const permissions = {
    request: vi.fn(async ({ origins = [] }: { origins?: string[] }) => {
      for (const origin of origins) grantedOrigins.add(origin);
      return true;
    }),
    getAll: vi.fn(async () => ({ origins: [...grantedOrigins] })),
    remove: vi.fn(async ({ origins = [] }: { origins?: string[] }) => {
      for (const origin of origins) grantedOrigins.delete(origin);
      return true;
    }),
  };

  const runtime = {
    getManifest: vi.fn(() => ({
      version: '0.5.0',
      host_permissions: ['https://gemini.google.com/*'],
    })),
  };

  return {
    grantedOrigins,
    permissions,
    runtime,
    fetchDbSnapshot: vi.fn<() => Promise<AnexoDb>>(),
    dispatchDbCommand: vi.fn(),
    watchDb: vi.fn(() => () => {}),
    getApiKey: vi.fn<() => Promise<string | null>>(async () => null),
    saveApiKey: vi.fn(async () => {}),
    clearApiKey: vi.fn(async () => {}),
    request: vi.fn(),
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock('wxt/browser', () => ({
  browser: {
    permissions: mocks.permissions,
    runtime: mocks.runtime,
  },
}));

vi.mock('@/data/repository', () => ({
  fetchDbSnapshot: mocks.fetchDbSnapshot,
  dispatchDbCommand: mocks.dispatchDbCommand,
  watchDb: mocks.watchDb,
}));

vi.mock('@/platform/secrets', () => ({
  apiKeyHint: (key: string) => `...${key.slice(-4)}`,
  getApiKey: mocks.getApiKey,
  saveApiKey: mocks.saveApiKey,
  clearApiKey: mocks.clearApiKey,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

vi.mock('@/platform/logger', () => ({
  log: mocks.log,
}));

import { Options } from '@/entrypoints/options/main';

describe('Options save failure host permission reconciliation', () => {
  beforeEach(() => {
    mocks.grantedOrigins.clear();
    mocks.grantedOrigins.add('https://gemini.google.com/*');
    mocks.permissions.request.mockClear();
    mocks.permissions.getAll.mockClear();
    mocks.permissions.remove.mockClear();
    mocks.fetchDbSnapshot.mockReset();
    mocks.dispatchDbCommand.mockReset();
    mocks.watchDb.mockClear();
    mocks.getApiKey.mockReset();
    mocks.getApiKey.mockResolvedValue(null);
    mocks.saveApiKey.mockReset();
    mocks.saveApiKey.mockResolvedValue(undefined);
    mocks.clearApiKey.mockReset();
    mocks.request.mockReset();
    mocks.log.warn.mockClear();
    mocks.log.error.mockClear();
  });

  it('revokes newly granted origin and preserves last persisted AI origin when dispatchDbCommand throws', async () => {
    const persistedDb = createDefaultDb(1000);
    persistedDb.settings.ai.enabled = true;
    persistedDb.settings.ai.preset = 'openai';
    persistedDb.settings.ai.baseUrl = 'https://api.openai.com/v1';
    persistedDb.settings.ai.model = 'gpt-5';
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.fetchDbSnapshot.mockResolvedValue(persistedDb);
    mocks.getApiKey.mockResolvedValue('sk-existing-1234');
    mocks.dispatchDbCommand.mockRejectedValue(new Error('DB write failed'));

    const user = userEvent.setup();
    render(<Options />);

    const presetSelect = await screen.findByLabelText(/preset/i);
    await user.selectOptions(presetSelect, 'anthropic');

    await user.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('DB write failed')).toBeInTheDocument();
    await waitFor(() => {
      expect(mocks.permissions.remove).toHaveBeenCalledWith({
        origins: ['https://api.anthropic.com/*'],
      });
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'https://api.openai.com/*',
    ]);
  });

  it('revokes newly granted origin when saveApiKey throws while AI was previously disabled', async () => {
    const persistedDb = createDefaultDb(1000);
    persistedDb.settings.ai.enabled = false;
    persistedDb.settings.ai.preset = 'openai';
    persistedDb.settings.ai.baseUrl = 'https://api.openai.com/v1';
    persistedDb.settings.ai.model = 'gpt-5';
    mocks.fetchDbSnapshot.mockResolvedValue(persistedDb);
    mocks.saveApiKey.mockRejectedValue(new Error('Key storage unavailable'));

    const user = userEvent.setup();
    render(<Options />);

    const keyInput = await screen.findByLabelText(/api key/i);
    await user.type(keyInput, 'sk-new-secret-key');

    await user.click(screen.getByRole('button', { name: /^save$/i }));

    expect(await screen.findByText('Key storage unavailable')).toBeInTheDocument();
    await waitFor(() => {
      expect(mocks.permissions.remove).toHaveBeenCalledWith({
        origins: ['https://api.openai.com/*'],
      });
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
  });

  it('revokes newly granted origin and skips ai:test when save fails during connection test', async () => {
    const persistedDb = createDefaultDb(1000);
    persistedDb.settings.ai.enabled = false;
    persistedDb.settings.ai.preset = 'ollama';
    persistedDb.settings.ai.baseUrl = 'http://localhost:11434/v1';
    persistedDb.settings.ai.model = 'llama3';
    mocks.fetchDbSnapshot.mockResolvedValue(persistedDb);
    mocks.dispatchDbCommand.mockRejectedValue(new Error('Background unavailable'));

    const user = userEvent.setup();
    render(<Options />);

    await screen.findByLabelText(/base url/i);
    await user.click(screen.getByRole('button', { name: /test connection/i }));

    expect(await screen.findByText('Background unavailable')).toBeInTheDocument();
    await waitFor(() => {
      expect(mocks.permissions.remove).toHaveBeenCalledWith({
        origins: ['http://localhost/*'],
      });
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('rejects oversized backup files before calling file.text()', async () => {
    mocks.fetchDbSnapshot.mockResolvedValue(createDefaultDb(1000));
    const { container } = render(<Options />);
    await screen.findByLabelText(/preset/i);

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();

    const oversizedFile = new File(['{}'], 'huge.json', { type: 'application/json' });
    Object.defineProperty(oversizedFile, 'size', { value: MAX_IMPORT_BYTES + 1 });
    const textSpy = vi.spyOn(oversizedFile, 'text');

    fireEvent.change(fileInput, { target: { files: [oversizedFile] } });

    expect(await screen.findByText(/import limit/i)).toBeInTheDocument();
    expect(textSpy).not.toHaveBeenCalled();
    expect(mocks.dispatchDbCommand).not.toHaveBeenCalled();
  });
});
