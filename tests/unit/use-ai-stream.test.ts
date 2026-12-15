import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const runtime = vi.hoisted(() => ({
  connect: vi.fn(() => {
    throw new Error('Extension context invalidated.');
  }),
}));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { connect: runtime.connect } },
}));

import { useAiStream } from '../../src/ai/use-ai-stream';

describe('useAiStream', () => {
  it('reports a network error instead of sticking in streaming when the port cannot open', () => {
    const { result } = renderHook(() => useAiStream());

    act(() => {
      result.current.start({ kind: 'followups', context: 'User: hi' });
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error?.code).toBe('network');
    expect(result.current.error?.message).toContain('Extension context invalidated');
  });
});
