import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDb } from '@/data/defaults';
import { useDbStore } from '@/stores/db-store';
import { useToastStore } from '@/stores/toast-store';
import type { ConversationDetail } from '@/types/conversation';

const mocks = vi.hoisted(() => ({
  getConversation: vi.fn<(id: string) => Promise<ConversationDetail | null>>(),
  getConversationId: vi.fn<() => string | null>(),
  request: vi.fn<(message: unknown) => Promise<unknown>>(async () => true),
}));

vi.mock('@/gemini/conversations', () => ({
  getConversation: mocks.getConversation,
}));

vi.mock('@/gemini/selectors', () => ({
  getConversationId: mocks.getConversationId,
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

import { exportOpenConversation } from '@/features/export/open-chat-export';
import { PrintBlockedError, printHtmlDocument } from '@/features/export/print-html';

const sampleDetail: ConversationDetail = {
  id: 'conv-1',
  title: 'Print test chat',
  createTime: null,
  updateTime: null,
  messages: [
    { id: 'm1', role: 'user', text: 'Summarize our plan', createTime: null },
    { id: 'm2', role: 'assistant', text: 'Here is the summary.', createTime: null },
  ],
};

beforeEach(() => {
  vi.useFakeTimers();
  const db = createDefaultDb(1000);
  db.settings.features.export = true;
  db.notes.n1 = {
    id: 'n1',
    conversationId: 'conv-1',
    messageId: 'm2',
    messageIndex: 1,
    role: 'assistant',
    anchorText: 'Here is the summary.',
    text: 'Keep this key point.',
    conversationTitle: 'Print test chat',
    createdAt: 100,
    updatedAt: 100,
    orphaned: false,
  };
  db.bookmarks.b1 = {
    id: 'b1',
    conversationId: 'conv-1',
    messageId: 'm1',
    messageIndex: 0,
    role: 'user',
    preview: 'Summarize our plan',
    conversationTitle: 'Print test chat',
    createdAt: 90,
  };
  useDbStore.setState({ db, hydrated: true, error: null });
  useToastStore.setState({ toast: null, undoStack: [] });
  mocks.getConversation.mockReset();
  mocks.getConversation.mockResolvedValue(sampleDetail);
  mocks.getConversationId.mockReset();
  mocks.getConversationId.mockReturnValue('conv-1');
  mocks.request.mockReset();
  mocks.request.mockResolvedValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('printHtmlDocument', () => {
  it('renders HTML into a hidden iframe, calls print(), and cleans up after printing', async () => {
    const printSpy = vi.fn();
    let sandboxAtAppend: string | null = null;
    const originalAppend = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, 'appendChild').mockImplementation((node) => {
      if (node instanceof HTMLIFrameElement) {
        sandboxAtAppend = node.getAttribute('sandbox');
      }
      const appended = originalAppend(node);
      if (node instanceof HTMLIFrameElement && node.contentWindow) {
        Object.defineProperty(node.contentWindow, 'print', {
          value: printSpy,
          configurable: true,
        });
      }
      return appended;
    });

    await printHtmlDocument('<!doctype html><html><body><h1>Hello</h1></body></html>', {
      cleanupDelayMs: 500,
    });

    expect(printSpy).toHaveBeenCalledTimes(1);
    const iframe = document.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe?.getAttribute('aria-hidden')).toBe('true');
    expect(sandboxAtAppend).toBe('allow-same-origin allow-modals');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-same-origin allow-modals');
    expect(iframe?.getAttribute('sandbox')).not.toContain('allow-scripts');

    vi.advanceTimersByTime(500);
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('cleans up immediately and throws PrintBlockedError when print() throws', async () => {
    const originalAppend = document.body.appendChild.bind(document.body);
    vi.spyOn(document.body, 'appendChild').mockImplementation((node) => {
      const appended = originalAppend(node);
      if (node instanceof HTMLIFrameElement && node.contentWindow) {
        Object.defineProperty(node.contentWindow, 'print', {
          value: () => {
            throw new Error('Blocked by browser');
          },
          configurable: true,
        });
      }
      return appended;
    });

    await expect(
      printHtmlDocument('<!doctype html><html><body>Hi</body></html>'),
    ).rejects.toBeInstanceOf(PrintBlockedError);
    expect(document.querySelector('iframe')).toBeNull();
  });
});

describe('exportOpenConversation', () => {
  it('does nothing when settings.features.export is false', async () => {
    const db = useDbStore.getState().db;
    useDbStore.setState({
      db: {
        ...db,
        settings: { ...db.settings, features: { ...db.settings.features, export: false } },
      },
    });

    const result = await exportOpenConversation({ format: 'md' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('disabled');
    expect(mocks.getConversation).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('returns an error and shows a toast when no conversation is open', async () => {
    mocks.getConversationId.mockReturnValue(null);
    const result = await exportOpenConversation({ format: 'md' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no_conversation');
    expect(useToastStore.getState().toast?.tone).toBe('error');
  });

  it('downloads annotated Markdown and HTML with matching notes and bookmarks', async () => {
    const mdResult = await exportOpenConversation({ format: 'md' });
    expect(mdResult.ok).toBe(true);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const mdMsg = mocks.request.mock.calls[0]![0] as {
      type: string;
      payload: { filename: string; content: string; mime: string };
    };
    expect(mdMsg.type).toBe('export:download');
    expect(mdMsg.payload.filename).toMatch(/\.md$/);
    expect(mdMsg.payload.mime).toBe('text/markdown;charset=utf-8');
    expect(mdMsg.payload.content).toContain('Keep this key point.');
    expect(mdMsg.payload.content).toContain('Summarize our plan');

    const htmlResult = await exportOpenConversation({ format: 'html' });
    expect(htmlResult.ok).toBe(true);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    const htmlMsg = mocks.request.mock.calls[1]![0] as {
      type: string;
      payload: { filename: string; content: string; mime: string };
    };
    expect(htmlMsg.type).toBe('export:download');
    expect(htmlMsg.payload.filename).toMatch(/\.html$/);
    expect(htmlMsg.payload.mime).toBe('text/html;charset=utf-8');
    expect(htmlMsg.payload.content).toContain('@media print');
    expect(htmlMsg.payload.content).toContain('Keep this key point.');
  });

  it('surfaces a print_blocked toast when PDF printing handoff fails', async () => {
    mocks.request.mockRejectedValueOnce(new Error('Blocked'));

    const result = await exportOpenConversation({ format: 'pdf' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('print_blocked');
    expect(useToastStore.getState().toast?.tone).toBe('error');
    expect(useToastStore.getState().toast?.message).toContain('print dialog');
  });
});
