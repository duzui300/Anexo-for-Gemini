import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ConversationPage } from '../../src/gemini/conversations';

const mocks = vi.hoisted(() => ({
  listConversationPage: vi.fn(async (): Promise<ConversationPage> => ({
    items: [],
    total: 0,
    offset: 0,
    limit: 40,
    cursor: null,
  })),
  resetHistoryReveal: vi.fn(),
  probeCapabilities: vi.fn(() => ({ sidebar: true })),
  getConversationId: vi.fn(() => 'conv-1'),
  request: vi.fn(async () => true),
  getLocalBytesInUse: vi.fn(async () => 0),
  updateSettings: vi.fn(async () => {}),
  resetData: vi.fn(async () => {}),
  dispatchAndCommit: vi.fn(async () => ({})),
}));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { getManifest: () => ({ version: '0.0.0-test' }) } },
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
    checkBackend: vi.fn(async () => ({ ok: true, plan: null })),
    resetHistoryReveal: mocks.resetHistoryReveal,
    listConversationPage: mocks.listConversationPage,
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

vi.mock('@/gemini/selectors', () => ({
  getConversationId: mocks.getConversationId,
  probeCapabilities: mocks.probeCapabilities,
}));

vi.mock('@/data/repository', () => ({
  dispatchDbCommand: vi.fn(async () => ({})),
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

vi.mock('@/platform/storage', () => ({
  getLocalBytesInUse: mocks.getLocalBytesInUse,
}));

vi.mock('@/stores/actions', () => ({
  resetData: mocks.resetData,
  updateSettings: mocks.updateSettings,
  dispatchAndCommit: mocks.dispatchAndCommit,
}));

import { CommandCenter } from '../../src/features/command-center/CommandCenter';
import { useConversationIndex } from '../../src/features/conversations/hooks';
import { conversationKeys } from '../../src/features/conversations/query-keys';
import { t } from '../../src/i18n';
import { useUiStore } from '../../src/stores/ui-store';

function ClosedOrganizerIndex() {
  useConversationIndex(false);
  return null;
}

afterEach(() => {
  cleanup();
  history.replaceState({}, '', '/');
});

describe('CommandCenter refreshHistory', () => {
  it('refetches the conversation index even when the organizer query is disabled', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 0, retry: false } },
    });
    useUiStore.setState({ commandCenterSection: 'about' });

    render(
      <QueryClientProvider client={client}>
        <ClosedOrganizerIndex />
        <CommandCenter onClose={() => {}} />
      </QueryClientProvider>,
    );

    expect(mocks.listConversationPage).not.toHaveBeenCalled();

    fireEvent.click(screenButton(t('settings.refreshHistory')));

    await waitFor(() => expect(mocks.listConversationPage).toHaveBeenCalledTimes(1));
    expect(mocks.resetHistoryReveal).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(conversationKeys.indexFor('default'))).toEqual({
      pages: [{ items: [], total: 0, offset: 0, limit: 40, cursor: null }],
      pageParams: [null],
    });
  });

  it('refreshes the account that is open now', async () => {
    history.replaceState({}, '', '/u/2/app/current');
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 0, retry: false } },
    });
    useUiStore.setState({ commandCenterSection: 'about' });

    render(
      <QueryClientProvider client={client}>
        <ClosedOrganizerIndex />
        <CommandCenter onClose={() => {}} />
      </QueryClientProvider>,
    );

    fireEvent.click(screenButton(t('settings.refreshHistory')));

    await waitFor(() => expect(mocks.listConversationPage).toHaveBeenCalledTimes(1));
    expect(client.getQueryData(conversationKeys.indexFor('u/2'))).toEqual({
      pages: [{ items: [], total: 0, offset: 0, limit: 40, cursor: null }],
      pageParams: [null],
    });
  });
});

function screenButton(name: string): HTMLElement {
  const button = Array.from(document.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === name,
  );
  if (!button) throw new Error(`Button not found: ${name}`);
  return button;
}
