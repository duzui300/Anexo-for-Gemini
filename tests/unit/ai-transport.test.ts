import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClientMessage, AiSemanticRequest, AiServerMessage } from '@/ai/types';

interface FakePort {
  name: string;
  posted: AiClientMessage[];
  postMessage: ReturnType<typeof vi.fn<(message: AiClientMessage) => void>>;
  disconnect: ReturnType<typeof vi.fn<() => void>>;
  onMessage: { addListener: (fn: (message: AiServerMessage) => void) => void };
  onDisconnect: { addListener: (fn: () => void) => void };
  emitMessage: (message: AiServerMessage) => void;
  emitDisconnect: () => void;
}

const runtime = vi.hoisted(() => ({
  connect: vi.fn(),
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      connect: runtime.connect,
    },
  },
}));

import { startAiRequest, type AiStreamHandlers } from '@/ai/transport';

function createFakePort(name = 'anexo-ai'): FakePort {
  const messageListeners: Array<(message: AiServerMessage) => void> = [];
  const disconnectListeners: Array<() => void> = [];
  const posted: AiClientMessage[] = [];

  const postMessage = vi.fn((message: AiClientMessage) => {
    posted.push(message);
  });
  const disconnect = vi.fn();

  return {
    name,
    posted,
    postMessage,
    disconnect,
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

function createHandlers(): AiStreamHandlers & {
  onDelta: ReturnType<typeof vi.fn<(text: string) => void>>;
  onDone: ReturnType<typeof vi.fn<(text: string) => void>>;
  onError: ReturnType<typeof vi.fn<(code: string, message: string) => void>>;
} {
  return {
    onDelta: vi.fn(),
    onDone: vi.fn(),
    onError: vi.fn(),
  };
}

function getStartMessage(port: FakePort): AiClientMessage {
  const message = port.posted[0];
  expect(message).toBeDefined();
  if (!message) {
    throw new Error('Expected start message to be posted');
  }
  return message;
}

const SAMPLE_REQUEST: AiSemanticRequest = {
  kind: 'followups',
  context: 'User: Summarize this thread',
};

describe('startAiRequest', () => {
  let port: FakePort;

  beforeEach(() => {
    port = createFakePort();
    runtime.connect.mockReset();
    runtime.connect.mockReturnValue(port);
  });

  it('connects to anexo-ai, posts start with requestId, streams deltas, and settles once on done', () => {
    const handlers = createHandlers();

    startAiRequest(SAMPLE_REQUEST, handlers);

    expect(runtime.connect).toHaveBeenCalledWith({ name: 'anexo-ai' });
    expect(port.posted).toHaveLength(1);
    const startMsg = getStartMessage(port);
    expect(startMsg).toMatchObject({
      type: 'start',
      request: SAMPLE_REQUEST,
    });
    expect(typeof startMsg.requestId).toBe('string');
    expect(startMsg.requestId.length).toBeGreaterThan(0);

    const { requestId } = startMsg;

    port.emitMessage({ type: 'delta', requestId, text: 'Hello ' });
    port.emitMessage({ type: 'delta', requestId, text: 'world' });
    expect(handlers.onDelta).toHaveBeenNthCalledWith(1, 'Hello ');
    expect(handlers.onDelta).toHaveBeenNthCalledWith(2, 'world');

    port.emitMessage({ type: 'done', requestId, text: 'Hello world!' });
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onDone).toHaveBeenCalledWith('Hello world!');
    expect(port.disconnect).toHaveBeenCalledTimes(1);

    // Subsequent messages and disconnects after settlement are ignored.
    port.emitMessage({ type: 'delta', requestId, text: 'ignored' });
    port.emitMessage({ type: 'done', requestId, text: 'ignored' });
    port.emitMessage({ type: 'error', requestId, code: 'provider', message: 'ignored' });
    port.emitDisconnect();

    expect(handlers.onDelta).toHaveBeenCalledTimes(2);
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('settles once on error message, disconnects, and ignores later events', () => {
    const handlers = createHandlers();

    startAiRequest(SAMPLE_REQUEST, handlers);
    const { requestId } = getStartMessage(port);

    port.emitMessage({
      type: 'error',
      requestId,
      code: 'rate_limit',
      message: 'Too many requests',
    });

    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onError).toHaveBeenCalledWith('rate_limit', 'Too many requests');
    expect(port.disconnect).toHaveBeenCalledTimes(1);

    port.emitMessage({ type: 'delta', requestId, text: 'late' });
    port.emitMessage({ type: 'done', requestId, text: 'late' });
    port.emitMessage({ type: 'error', requestId, code: 'other', message: 'late' });
    port.emitDisconnect();

    expect(handlers.onDelta).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('ignores messages with mismatched requestId or unknown message types', () => {
    const handlers = createHandlers();

    startAiRequest(SAMPLE_REQUEST, handlers);
    const { requestId } = getStartMessage(port);

    port.emitMessage({ type: 'delta', requestId: 'other-id', text: 'wrong' });
    port.emitMessage({ type: 'done', requestId: 'other-id', text: 'wrong' });
    port.emitMessage({ type: 'error', requestId: 'other-id', code: 'bad', message: 'wrong' });
    port.emitMessage({ type: 'unknown', requestId } as unknown as AiServerMessage);

    expect(handlers.onDelta).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(port.disconnect).not.toHaveBeenCalled();

    // Stream is still active for the real requestId.
    port.emitMessage({ type: 'done', requestId, text: 'Final answer' });
    expect(handlers.onDone).toHaveBeenCalledWith('Final answer');
  });

  it('reports a network error once on unexpected disconnect', () => {
    const handlers = createHandlers();

    startAiRequest(SAMPLE_REQUEST, handlers);
    const { requestId } = getStartMessage(port);

    port.emitDisconnect();

    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onError).toHaveBeenCalledWith(
      'network',
      'The AI connection closed unexpectedly.',
    );

    // Subsequent messages or duplicate disconnects are ignored.
    port.emitMessage({ type: 'delta', requestId, text: 'late' });
    port.emitDisconnect();

    expect(handlers.onDelta).not.toHaveBeenCalled();
    expect(handlers.onError).toHaveBeenCalledTimes(1);
  });

  it('reports a network error with Error.message when postMessage throws an Error', () => {
    const handlers = createHandlers();
    port.postMessage.mockImplementationOnce(() => {
      throw new Error('Port closed before send');
    });

    startAiRequest(SAMPLE_REQUEST, handlers);

    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onError).toHaveBeenCalledWith('network', 'Port closed before send');
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('reports a network error with fallback message when postMessage throws a non-Error', () => {
    const handlers = createHandlers();
    port.postMessage.mockImplementationOnce(() => {
      throw 'port-unavailable';
    });

    startAiRequest(SAMPLE_REQUEST, handlers);

    expect(handlers.onError).toHaveBeenCalledTimes(1);
    expect(handlers.onError).toHaveBeenCalledWith(
      'network',
      'Could not reach the Anexo background.',
    );
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not settle twice if stream settles before postMessage throws', () => {
    const handlers = createHandlers();
    port.postMessage.mockImplementationOnce((message) => {
      port.emitMessage({ type: 'done', requestId: message.requestId, text: 'sync-done' });
      throw new Error('Late postMessage failure');
    });

    startAiRequest(SAMPLE_REQUEST, handlers);

    expect(handlers.onDone).toHaveBeenCalledTimes(1);
    expect(handlers.onDone).toHaveBeenCalledWith('sync-done');
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('swallows port.disconnect() throws inside finish()', () => {
    const handlers = createHandlers();
    port.disconnect.mockImplementation(() => {
      throw new Error('Already disconnected');
    });

    startAiRequest(SAMPLE_REQUEST, handlers);
    const { requestId } = getStartMessage(port);

    expect(() => {
      port.emitMessage({ type: 'done', requestId, text: 'Completed' });
    }).not.toThrow();

    expect(handlers.onDone).toHaveBeenCalledWith('Completed');
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it('cancels an active stream, posts cancel, disconnects, and ignores later events', () => {
    const handlers = createHandlers();

    const handle = startAiRequest(SAMPLE_REQUEST, handlers);
    const { requestId } = getStartMessage(port);

    handle.cancel();

    expect(port.posted).toHaveLength(2);
    expect(port.posted[1]).toEqual({ type: 'cancel', requestId });
    expect(port.disconnect).toHaveBeenCalledTimes(1);

    // Repeated cancel calls are no-ops.
    handle.cancel();
    expect(port.posted).toHaveLength(2);
    expect(port.disconnect).toHaveBeenCalledTimes(1);

    // Later messages and disconnects are ignored after cancel.
    port.emitMessage({ type: 'delta', requestId, text: 'ignored' });
    port.emitMessage({ type: 'done', requestId, text: 'ignored' });
    port.emitDisconnect();

    expect(handlers.onDelta).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
    expect(handlers.onError).not.toHaveBeenCalled();
  });

  it('handles postMessage and disconnect throws safely inside cancel()', () => {
    const handlers = createHandlers();

    const handle = startAiRequest(SAMPLE_REQUEST, handlers);

    port.postMessage.mockImplementation(() => {
      throw new Error('Cannot post cancel');
    });
    port.disconnect.mockImplementation(() => {
      throw new Error('Cannot disconnect');
    });

    expect(() => {
      handle.cancel();
    }).not.toThrow();

    expect(handlers.onError).not.toHaveBeenCalled();
  });
});
