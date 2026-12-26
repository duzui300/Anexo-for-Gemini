import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { AiClientMessage, AiServerMessage } from '@/ai/types';

interface FakePort {
  posted: AiClientMessage[];
  postMessage: ReturnType<typeof vi.fn<(message: AiClientMessage) => void>>;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
  onMessage: { addListener: (fn: (message: AiServerMessage) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  emitMessage: (message: AiServerMessage) => void;
  emitDisconnect: () => void;
}

function createFakePort(): FakePort {
  const messageListeners: Array<(message: AiServerMessage) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const posted: AiClientMessage[] = [];

  return {
    posted,
    postMessage: vi.fn((message: AiClientMessage) => {
      posted.push(message);
    }),
    disconnect: vi.fn(),
    onMessage: {
      addListener(fn) {
        messageListeners.push(fn);
      },
    },
    onDisconnect: {
      addListener(fn) {
        disconnectListeners.push(fn);
      },
    },
    emitMessage(message) {
      for (const listener of messageListeners) {
        listener(message);
      }
    },
    emitDisconnect() {
      for (const listener of disconnectListeners) {
        listener();
      }
    },
  };
}

function getRequestId(port: FakePort): string {
  const message = port.posted[0];
  expect(message).toBeDefined();
  if (!message) {
    throw new Error('Expected start message to be posted');
  }
  return message.requestId;
}

const runtime = vi.hoisted(() => ({
  connect: vi.fn(),
}));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { connect: runtime.connect } },
}));

import { useAiStream } from '../../src/ai/use-ai-stream';

describe('useAiStream', () => {
  beforeEach(() => {
    runtime.connect.mockReset();
  });

  it('reports a network error instead of sticking in streaming when the port cannot open', () => {
    runtime.connect.mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error?.code).toBe('network');
    expect(result.current.error?.message).toContain('Extension context invalidated');
  });

  it('uses the fallback network message when browser.runtime.connect throws a non-Error', () => {
    runtime.connect.mockImplementation(() => {
      throw 'context-gone';
    });

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toEqual({
      code: 'network',
      message: 'Could not reach the Anexo background.',
    });
  });

  it('streams deltas via concatenation and replaces text with final text on done', () => {
    const port = createFakePort();
    runtime.connect.mockReturnValue(port);

    const { result } = renderHook(() => useAiStream());
    expect(result.current.status).toBe('idle');
    expect(result.current.text).toBe('');
    expect(result.current.error).toBeNull();

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    expect(result.current.status).toBe('streaming');
    const requestId = getRequestId(port);

    act(() => {
      port.emitMessage({ type: 'delta', requestId, text: 'Hello ' });
      port.emitMessage({ type: 'delta', requestId, text: 'world' });
    });

    expect(result.current.status).toBe('streaming');
    expect(result.current.text).toBe('Hello world');

    act(() => {
      port.emitMessage({ type: 'done', requestId, text: 'Final cleaned response' });
    });

    expect(result.current.status).toBe('done');
    expect(result.current.text).toBe('Final cleaned response');
    expect(result.current.error).toBeNull();
  });

  it('updates error state and status on stream error', () => {
    const port = createFakePort();
    runtime.connect.mockReturnValue(port);

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    const requestId = getRequestId(port);

    act(() => {
      port.emitMessage({
        type: 'error',
        requestId,
        code: 'auth',
        message: 'Invalid API key',
      });
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toEqual({ code: 'auth', message: 'Invalid API key' });
  });

  it('cancels an active stream back to idle and clears text', () => {
    const port = createFakePort();
    runtime.connect.mockReturnValue(port);

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    const requestId = getRequestId(port);

    act(() => {
      port.emitMessage({ type: 'delta', requestId, text: 'Partial output' });
    });
    expect(result.current.text).toBe('Partial output');

    act(() => {
      result.current.cancel();
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.text).toBe('');
    expect(port.posted[1]).toEqual({ type: 'cancel', requestId });
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps status unchanged while clearing text when cancel is called in done or error state', () => {
    const donePort = createFakePort();
    const errorPort = createFakePort();
    runtime.connect.mockReturnValueOnce(donePort).mockReturnValueOnce(errorPort);

    const { result } = renderHook(() => useAiStream());

    // Done state
    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });
    act(() => {
      donePort.emitMessage({
        type: 'done',
        requestId: getRequestId(donePort),
        text: 'Completed text',
      });
    });
    expect(result.current.status).toBe('done');
    expect(result.current.text).toBe('Completed text');

    act(() => {
      result.current.cancel();
    });
    expect(result.current.status).toBe('done');
    expect(result.current.text).toBe('');

    // Error state (with partial text accumulated before error)
    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });
    const errorRequestId = getRequestId(errorPort);
    act(() => {
      errorPort.emitMessage({ type: 'delta', requestId: errorRequestId, text: 'Partial' });
      errorPort.emitMessage({
        type: 'error',
        requestId: errorRequestId,
        code: 'provider',
        message: 'Upstream failure',
      });
    });
    expect(result.current.status).toBe('error');
    expect(result.current.text).toBe('Partial');

    act(() => {
      result.current.cancel();
    });
    expect(result.current.status).toBe('error');
    expect(result.current.text).toBe('');
    expect(result.current.error).toEqual({ code: 'provider', message: 'Upstream failure' });
  });

  it('resets active or settled state back to idle with empty text and null error', () => {
    const port = createFakePort();
    runtime.connect.mockReturnValue(port);

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });
    const requestId = getRequestId(port);

    act(() => {
      port.emitMessage({ type: 'delta', requestId, text: 'Draft' });
      port.emitMessage({
        type: 'error',
        requestId,
        code: 'network',
        message: 'Dropped',
      });
    });

    act(() => {
      result.current.reset();
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.text).toBe('');
    expect(result.current.error).toBeNull();
  });

  it('cancels the previous stream when start() is called during an active stream', () => {
    const firstPort = createFakePort();
    const secondPort = createFakePort();
    runtime.connect.mockReturnValueOnce(firstPort).mockReturnValueOnce(secondPort);

    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'First' });
    });
    const firstId = getRequestId(firstPort);

    act(() => {
      firstPort.emitMessage({ type: 'delta', requestId: firstId, text: 'Old chunk' });
    });
    expect(result.current.text).toBe('Old chunk');

    act(() => {
      result.current.start({ kind: 'followups', context: 'Second' });
    });

    expect(firstPort.posted[1]).toEqual({ type: 'cancel', requestId: firstId });
    expect(firstPort.disconnect).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('streaming');
    expect(result.current.text).toBe('');

    const secondId = getRequestId(secondPort);
    act(() => {
      secondPort.emitMessage({ type: 'delta', requestId: secondId, text: 'New chunk' });
      secondPort.emitMessage({ type: 'done', requestId: secondId, text: 'New final' });
    });

    expect(result.current.status).toBe('done');
    expect(result.current.text).toBe('New final');
  });

  it('cancels an active stream on unmount', () => {
    const port = createFakePort();
    runtime.connect.mockReturnValue(port);

    const { result, unmount } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });
    const requestId = getRequestId(port);

    unmount();

    expect(port.posted[1]).toEqual({ type: 'cancel', requestId });
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });
});
