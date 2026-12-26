import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock('@/platform/messaging', () => ({
  request: mocks.request,
}));

import {
  clearPendingFolderForNewChat,
  rememberFolderForNewChat,
  takePendingFolderAssignment,
} from '../../src/app/sidebar/pending-folder';

describe('pending folder assignment client', () => {
  beforeEach(() => {
    mocks.request.mockReset();
    window.history.replaceState({}, '', '/app');
  });

  it('sends deduplicated and bounded knownIds with active account via tabSession:setPendingFolder', async () => {
    mocks.request.mockResolvedValueOnce(true);
    window.history.replaceState({}, '', '/u/2/app/conv-0');

    const ids = Array.from({ length: 2_050 }, (_, index) => `conv-${index}`);
    ids.unshift('conv-0');
    await rememberFolderForNewChat('folder-a', ids, 'conv-0');

    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [message] = mocks.request.mock.calls[0]!;
    expect(message.type).toBe('tabSession:setPendingFolder');
    expect(message.payload.folderId).toBe('folder-a');
    expect(message.payload.fromId).toBe('conv-0');
    expect(message.payload.account).toBe('u/2');
    expect(message.payload.knownIds).toHaveLength(2_000);
    expect(message.payload.knownIds[0]).toBe('conv-0');
  });

  it('supports explicit account overrides for rememberFolderForNewChat and takePendingFolderAssignment', async () => {
    mocks.request.mockResolvedValueOnce(true).mockResolvedValueOnce('folder-a');

    await rememberFolderForNewChat('folder-a', ['conv-0'], 'conv-0', 'b/1');
    expect(await takePendingFolderAssignment('new-conversation', 'b/1')).toBe('folder-a');

    expect(mocks.request).toHaveBeenNthCalledWith(1, {
      type: 'tabSession:setPendingFolder',
      payload: {
        folderId: 'folder-a',
        knownIds: ['conv-0'],
        fromId: 'conv-0',
        account: 'b/1',
      },
    });
    expect(mocks.request).toHaveBeenNthCalledWith(2, {
      type: 'tabSession:takePendingFolder',
      conversationId: 'new-conversation',
      account: 'b/1',
    });
  });

  it('clears pending folder via tabSession:clearPendingFolder', async () => {
    mocks.request.mockResolvedValueOnce(true);

    await clearPendingFolderForNewChat();

    expect(mocks.request).toHaveBeenCalledWith({ type: 'tabSession:clearPendingFolder' });
  });

  it('consumes pending folder with current account via tabSession:takePendingFolder', async () => {
    mocks.request.mockResolvedValueOnce('folder-a').mockResolvedValueOnce(null);

    expect(await takePendingFolderAssignment('new-conversation')).toBe('folder-a');
    expect(await takePendingFolderAssignment('another-conversation')).toBeNull();
    expect(mocks.request).toHaveBeenNthCalledWith(1, {
      type: 'tabSession:takePendingFolder',
      conversationId: 'new-conversation',
      account: 'u/0',
    });
  });

  it('swallows runtime messaging errors gracefully', async () => {
    mocks.request.mockRejectedValue(new Error('Background unavailable'));

    await expect(rememberFolderForNewChat('folder-a', ['c1'], null)).resolves.toBeUndefined();
    await expect(clearPendingFolderForNewChat()).resolves.toBeUndefined();
    await expect(takePendingFolderAssignment('new-conversation')).resolves.toBeNull();
  });
});
