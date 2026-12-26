import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { applyCommand, type DbCommand } from '@/data/commands';
import type { DeepPartial, Settings } from '@/data/schema';
import type { ConversationPage } from '@/gemini/conversations';
import { getLocale, setLocale, t } from '@/i18n';
import { useDbStore } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import {
  makePrompt,
  mountComposerFixture,
  resetDomFixtures,
  resetOverlayStores,
  seedOverlayDb,
} from './helpers';

const mocks = vi.hoisted(() => ({
  getManifest: vi.fn((): { version: string } => ({ version: '1.4.2' })),
  checkBackend: vi.fn(async (): Promise<{ ok: boolean; plan: string | null }> => ({
    ok: true,
    plan: null,
  })),
  resetHistoryReveal: vi.fn(),
  listConversationPage: vi.fn(async (): Promise<ConversationPage> => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 40,
    cursor: null,
  })),
  getConversationId: vi.fn((): string | null => 'conv-123'),
  probeCapabilities: vi.fn((): Record<string, boolean | string | number> => ({
    sidebar: true,
    composer: false,
    turns: 3,
  })),
  downloadText: vi.fn(),
  exportFileName: vi.fn(() => 'anexo-backup-2026.json'),
  request: vi.fn(async (_message?: unknown) => true),
  getLocalBytesInUse: vi.fn(async (): Promise<number> => 512),
  updateSettings: vi.fn(async (_patch: DeepPartial<Settings>) => {}),
  dispatchAndCommit: vi.fn(async (command: DbCommand) => {
    const next = applyCommand(useDbStore.getState().db, command);
    useDbStore.setState({ db: next });
    return next;
  }),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      getManifest: () => mocks.getManifest(),
    },
  },
}));

vi.mock('@/gemini/conversations', () => {
  class GeminiApiError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = 'GeminiApiError';
      this.status = status;
    }
  }
  return {
    GeminiApiError,
    checkBackend: () => mocks.checkBackend(),
    resetHistoryReveal: () => mocks.resetHistoryReveal(),
    listConversationPage: () => mocks.listConversationPage(),
    searchConversationPage: vi.fn(async (): Promise<ConversationPage> => ({
      items: [],
      total: 0,
      offset: 0,
      limit: 0,
      cursor: null,
    })),
    getConversation: vi.fn(async () => null),
    deleteConversation: vi.fn(async () => {}),
    patchConversation: vi.fn(async () => {}),
  };
});

vi.mock('@/gemini/selectors', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getConversationId: () => mocks.getConversationId(),
    probeCapabilities: () => mocks.probeCapabilities(),
  };
});

vi.mock('@/data/import-export', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    downloadText: (filename: string, text: string) => mocks.downloadText(filename, text),
    exportFileName: () => mocks.exportFileName(),
  };
});

vi.mock('@/platform/messaging', () => ({
  request: (message: unknown) => mocks.request(message),
}));

vi.mock('@/platform/storage', () => ({
  getLocalBytesInUse: () => mocks.getLocalBytesInUse(),
}));

vi.mock('@/stores/actions', () => ({
  updateSettings: (patch: DeepPartial<Settings>) => mocks.updateSettings(patch),
  dispatchAndCommit: (command: DbCommand) => mocks.dispatchAndCommit(command),
  resetData: vi.fn(async () => {}),
}));

import { GeminiApiError } from '@/gemini/conversations';
import { CommandCenter } from '@/features/command-center/CommandCenter';

function renderCommandCenter(onClose = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: 0, retry: false } },
  });
  const result = render(
    <QueryClientProvider client={client}>
      <CommandCenter onClose={onClose} />
    </QueryClientProvider>,
  );
  return { ...result, onClose, client };
}

beforeEach(() => {
  setLocale('en');
  seedOverlayDb();
  useUiStore.setState({ commandCenterSection: 'general' });

  mocks.getManifest.mockReset().mockReturnValue({ version: '1.4.2' });
  mocks.checkBackend.mockReset().mockResolvedValue({ ok: true, plan: null });
  mocks.resetHistoryReveal.mockReset();
  mocks.listConversationPage.mockReset().mockResolvedValue({
    items: [],
    total: 0,
    offset: 0,
    limit: 40,
    cursor: null,
  });
  mocks.getConversationId.mockReset().mockReturnValue('conv-123');
  mocks.probeCapabilities.mockReset().mockReturnValue({
    sidebar: true,
    composer: false,
    turns: 3,
  });
  mocks.downloadText.mockReset();
  mocks.exportFileName.mockReset().mockReturnValue('anexo-backup-2026.json');
  mocks.request.mockReset().mockResolvedValue(true);
  mocks.getLocalBytesInUse.mockReset().mockResolvedValue(512);
  mocks.updateSettings.mockReset().mockImplementation(async (patch: DeepPartial<Settings>) => {
    const next = applyCommand(useDbStore.getState().db, { kind: 'settings/patch', patch });
    useDbStore.setState({ db: next });
  });
  mocks.dispatchAndCommit.mockReset().mockImplementation(async (command: DbCommand) => {
    const next = applyCommand(useDbStore.getState().db, command);
    useDbStore.setState({ db: next });
    return next;
  });
});

afterEach(() => {
  setLocale('en');
  resetDomFixtures();
  resetOverlayStores();
  history.replaceState({}, '', '/');
});

describe('CommandCenter navigation, dismissal, formatting, and version', () => {
  it('closes on backdrop click and close button, but ignores clicks inside the dialog', async () => {
    const { container, onClose } = renderCommandCenter();

    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    const dialog = screen.getByRole('dialog', { name: t('settings.title') });
    fireEvent.mouseDown(dialog);
    expect(onClose).not.toHaveBeenCalled();

    const backdrop = container.querySelector('.ax-backdrop') as HTMLElement;
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: t('common.close') }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('switches navigation tabs via clicks and syncs with commandCenterSection store changes', async () => {
    renderCommandCenter();
    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    const nav = screen.getByRole('navigation', { name: t('settings.title') });
    const generalTab = within(nav).getByRole('button', { name: t('settings.general') });
    const libraryTab = within(nav).getByRole('button', { name: t('settings.library') });
    const aboutTab = within(nav).getByRole('button', { name: t('settings.about') });

    expect(generalTab).toHaveAttribute('data-active', 'true');
    expect(screen.getByText(t('settings.groupWorkspace'))).toBeInTheDocument();

    fireEvent.click(libraryTab);
    expect(libraryTab).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('tablist', { name: t('prompts.title') })).toBeInTheDocument();

    fireEvent.click(aboutTab);
    expect(aboutTab).toHaveAttribute('data-active', 'true');
    expect(screen.getByText(t('settings.aboutTitle'))).toBeInTheDocument();
    expect(mocks.probeCapabilities).toHaveBeenCalled();

    act(() => {
      useUiStore.setState({ commandCenterSection: 'library' });
    });
    expect(libraryTab).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('tablist', { name: t('prompts.title') })).toBeInTheDocument();
  });

  it('formats storage usage for null, bytes, kilobytes, and megabytes', async () => {
    let resolveBytes!: (value: number) => void;
    mocks.getLocalBytesInUse.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          resolveBytes = resolve;
        }),
    );

    const { unmount } = renderCommandCenter();
    expect(screen.getByText('—')).toBeInTheDocument();

    await act(async () => {
      resolveBytes(420);
    });
    expect(screen.getByText('420 B')).toBeInTheDocument();
    unmount();

    mocks.getLocalBytesInUse.mockResolvedValueOnce(1536);
    const kbView = renderCommandCenter();
    await waitFor(() => expect(screen.getByText('1.5 KB')).toBeInTheDocument());
    kbView.unmount();

    mocks.getLocalBytesInUse.mockResolvedValueOnce(2 * 1024 * 1024 + 512 * 1024);
    const mbView = renderCommandCenter();
    await waitFor(() => expect(screen.getByText('2.5 MB')).toBeInTheDocument());
    mbView.unmount();

    mocks.getLocalBytesInUse.mockRejectedValueOnce(new Error('storage unavailable'));
    renderCommandCenter();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('displays manifest version and falls back to 0.0.0 when getManifest throws', async () => {
    useUiStore.setState({ commandCenterSection: 'about' });
    const { unmount } = renderCommandCenter();

    await waitFor(() => expect(screen.getAllByText('1.4.2')).toHaveLength(2));
    unmount();

    mocks.getManifest.mockImplementation(() => {
      throw new Error('runtime unavailable');
    });
    renderCommandCenter();
    await waitFor(() => expect(screen.getAllByText('0.0.0')).toHaveLength(2));
  });
});

describe('CommandCenter settings controls and error handling', () => {
  it('updates all workspace, appearance, and tools settings controls', async () => {
    seedOverlayDb((db) => {
      db.settings.ai.enabled = true;
    });

    renderCommandCenter();
    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    expect(screen.getByText(t('settings.aiReady'))).toBeInTheDocument();

    const toggleCases: {
      labelKey: Parameters<typeof t>[0];
      feature: keyof Settings['features'];
    }[] = [
      { labelKey: 'settings.sidebar', feature: 'sidebar' },
      { labelKey: 'settings.rightRail', feature: 'rightRail' },
      { labelKey: 'settings.minimap', feature: 'minimap' },
      { labelKey: 'settings.selectionActions', feature: 'selectionActions' },
      { labelKey: 'settings.bookmarks', feature: 'bookmarks' },
      { labelKey: 'settings.notes', feature: 'notes' },
      { labelKey: 'settings.promptLibrary', feature: 'promptLibrary' },
      { labelKey: 'settings.export', feature: 'export' },
      { labelKey: 'settings.bulk', feature: 'bulk' },
      { labelKey: 'settings.promptOptimizer', feature: 'promptOptimizer' },
    ];

    for (const { labelKey, feature } of toggleCases) {
      const toggle = screen.getByRole('switch', { name: t(labelKey) });
      const initial = useDbStore.getState().db.settings.features[feature] as boolean;
      expect(toggle).toHaveAttribute('aria-checked', String(initial));

      fireEvent.click(toggle);

      await waitFor(() =>
        expect(mocks.updateSettings).toHaveBeenCalledWith({
          features: { [feature]: !initial },
        }),
      );
      expect(useDbStore.getState().db.settings.features[feature]).toBe(!initial);
    }

    // Theme segmented control
    const themeGroup = screen.getByRole('group', { name: t('settings.theme') });
    fireEvent.click(within(themeGroup).getByRole('button', { name: t('settings.themeDark') }));
    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({ theme: 'dark' }));
    expect(useDbStore.getState().db.settings.theme).toBe('dark');

    fireEvent.click(within(themeGroup).getByRole('button', { name: t('settings.themeLight') }));
    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({ theme: 'light' }));

    // Follow-up mode select
    const followUpsSelect = screen.getByRole('combobox', { name: t('settings.followUps') });
    fireEvent.change(followUpsSelect, { target: { value: 'ai' } });
    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({ features: { followUps: 'ai' } }),
    );
    expect(useDbStore.getState().db.settings.features.followUps).toBe('ai');

    // Language select updates locale via setLocale and persists setting
    const languageSelect = screen.getByRole('combobox', { name: t('settings.language') });
    fireEvent.change(languageSelect, { target: { value: 'zh-CN' } });
    await waitFor(() => expect(mocks.updateSettings).toHaveBeenCalledWith({ locale: 'zh-CN' }));
    expect(getLocale()).toBe('zh-CN');
    expect(useDbStore.getState().db.settings.locale).toBe('zh-CN');
  });

  it('shows AI not-configured badge by default and surfaces/clears updateSettings errors', async () => {
    renderCommandCenter();
    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    expect(screen.getByText(t('settings.aiNotConfigured'))).toBeInTheDocument();

    mocks.updateSettings.mockRejectedValueOnce(new Error('Quota exceeded'));
    fireEvent.click(screen.getByRole('switch', { name: t('settings.sidebar') }));
    await waitFor(() => expect(screen.getByText('Quota exceeded')).toBeInTheDocument());

    mocks.updateSettings.mockRejectedValueOnce('string failure');
    fireEvent.click(screen.getByRole('switch', { name: t('settings.notes') }));
    await waitFor(() => expect(screen.getByText('string failure')).toBeInTheDocument());

    mocks.updateSettings.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('switch', { name: t('settings.export') }));
    await waitFor(() => expect(screen.queryByText('string failure')).toBeNull());
  });
});

describe('CommandCenter export, options handoff, composer insert, and About diagnostics', () => {
  it('exports the serialized database JSON on Export click', async () => {
    seedOverlayDb((db) => {
      db.prompts.p1 = makePrompt({ id: 'p1', label: 'Saved', content: 'Hello world' });
    });

    renderCommandCenter();
    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: t('settings.exportData') }));

    await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    expect(mocks.downloadText).not.toHaveBeenCalled();
    const message = mocks.request.mock.calls[0]?.[0] as {
      type: string;
      payload: { filename: string; content: string; mime: string };
    };
    expect(message.type).toBe('export:download');
    expect(message.payload.filename).toBe('anexo-backup-2026.json');
    expect(message.payload.mime).toBe('application/json');
    const parsed = JSON.parse(message.payload.content) as {
      app: string;
      db: { prompts: Record<string, { label: string }> };
    };
    expect(parsed.app).toBe('anexo');
    expect(parsed.db.prompts.p1?.label).toBe('Saved');

    mocks.request.mockRejectedValueOnce(new Error('Export handoff failed'));
    fireEvent.click(screen.getByRole('button', { name: t('settings.exportData') }));
    await waitFor(() => expect(screen.getByText('Export handoff failed')).toBeInTheDocument());
  });

  it('sends ui:openOptions from AI settings, Import Data, and Reset Data buttons and reports failures', async () => {
    renderCommandCenter();
    await waitFor(() => expect(screen.getByText('512 B')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: t('settings.openOptions') }));
    fireEvent.click(screen.getByRole('button', { name: t('settings.importData') }));
    fireEvent.click(screen.getByRole('button', { name: t('settings.resetData') }));

    expect(mocks.request).toHaveBeenCalledTimes(3);
    expect(mocks.request).toHaveBeenNthCalledWith(1, { type: 'ui:openOptions' });
    expect(mocks.request).toHaveBeenNthCalledWith(2, { type: 'ui:openOptions' });
    expect(mocks.request).toHaveBeenNthCalledWith(3, { type: 'ui:openOptions' });

    mocks.request.mockRejectedValueOnce(new Error('Cannot open options'));
    fireEvent.click(screen.getByRole('button', { name: t('settings.importData') }));
    await waitFor(() => expect(screen.getByText('Cannot open options')).toBeInTheDocument());

    mocks.request.mockRejectedValueOnce('plain open error');
    fireEvent.click(screen.getByRole('button', { name: t('settings.resetData') }));
    await waitFor(() => expect(screen.getByText('plain open error')).toBeInTheDocument());
  });

  it('closes CommandCenter when a prompt is inserted from the Prompt Library section', async () => {
    mountComposerFixture();
    seedOverlayDb((db) => {
      db.prompts.quick = makePrompt({ id: 'quick', label: 'Quick', content: 'Insert me' });
    });
    useUiStore.setState({ commandCenterSection: 'library' });

    const { onClose } = renderCommandCenter();
    await waitFor(() => expect(screen.getByText('Quick')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: t('prompts.insert') }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders conversation id, capabilities, and handles all checkConnection outcomes', async () => {
    useUiStore.setState({ commandCenterSection: 'about' });
    renderCommandCenter();

    await waitFor(() => expect(screen.getByText('conv-123')).toBeInTheDocument());
    expect(screen.getByText('sidebar: ✓')).toBeInTheDocument();
    expect(screen.getByText('composer: —')).toBeInTheDocument();
    expect(screen.getByText('turns: 3')).toBeInTheDocument();
    expect(screen.getByText(t('settings.unknown'))).toBeInTheDocument();

    const checkBtn = screen.getByRole('button', { name: t('settings.checkConnection') });

    // Pending -> ok without plan
    let resolvePending!: (value: { ok: boolean; plan: string | null }) => void;
    mocks.checkBackend.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
    );
    fireEvent.click(checkBtn);
    expect(screen.getByText(t('settings.checking'))).toBeInTheDocument();

    await act(async () => {
      resolvePending({ ok: true, plan: null });
    });
    expect(screen.getByText('ok')).toBeInTheDocument();

    // ok with plan
    mocks.checkBackend.mockResolvedValueOnce({ ok: true, plan: 'Gemini Advanced' });
    fireEvent.click(checkBtn);
    await waitFor(() => expect(screen.getByText('ok · Gemini Advanced')).toBeInTheDocument());

    // ok: false
    mocks.checkBackend.mockResolvedValueOnce({ ok: false, plan: null });
    fireEvent.click(checkBtn);
    await waitFor(() => expect(screen.getByText('error')).toBeInTheDocument());

    // 401 unauthorized
    mocks.checkBackend.mockRejectedValueOnce(new GeminiApiError(401, 'Unauthorized'));
    fireEvent.click(checkBtn);
    await waitFor(() => expect(screen.getByText(t('settings.unauthorized'))).toBeInTheDocument());

    // Generic error (and non-401 GeminiApiError)
    mocks.checkBackend.mockRejectedValueOnce(new GeminiApiError(500, 'Server error'));
    fireEvent.click(checkBtn);
    await waitFor(() =>
      expect(screen.getByText(t('settings.connectionError'))).toBeInTheDocument(),
    );

    mocks.checkBackend.mockRejectedValueOnce(new Error('Network down'));
    fireEvent.click(checkBtn);
    await waitFor(() =>
      expect(screen.getByText(t('settings.connectionError'))).toBeInTheDocument(),
    );
  });

  it('renders dash when conversationId is null', async () => {
    mocks.getConversationId.mockReturnValue(null);
    useUiStore.setState({ commandCenterSection: 'about' });
    renderCommandCenter();

    await waitFor(() => expect(screen.getByText(t('settings.adapterTitle'))).toBeInTheDocument());
    const convTerm = screen.getByText(t('settings.conversationId'));
    expect(convTerm.nextElementSibling?.textContent).toBe('—');
  });
});
