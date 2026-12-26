import { describe, expect, it, vi } from 'vitest';

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      id: 'ext-id',
      getURL: (path: string = '') => `chrome-extension://ext-id/${path.replace(/^\/+/, '')}`,
      onMessage: { addListener: vi.fn() },
      sendMessage: vi.fn(),
    },
  },
}));

import { isRuntimeRequest, isTrustedSender } from '../../src/platform/messaging';

describe('isTrustedSender', () => {
  it('accepts top-frame Gemini content-script senders', () => {
    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'https://gemini.google.com/app/conv-1',
        frameId: 0,
        tab: { id: 42, url: 'https://gemini.google.com/app/conv-1' },
      }),
    ).toBe(true);
  });

  it('accepts extension-page senders with or without tab or frameId', () => {
    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'chrome-extension://ext-id/options.html',
      }),
    ).toBe(true);

    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'chrome-extension://ext-id/welcome.html',
        frameId: 0,
        tab: { url: 'chrome-extension://ext-id/welcome.html' },
      }),
    ).toBe(true);
  });

  it('rejects senders missing sender.url even when sender.tab.url is trusted', () => {
    expect(
      isTrustedSender({
        id: 'ext-id',
        frameId: 0,
        tab: { url: 'https://gemini.google.com/app/conv-1' },
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        id: 'ext-id',
        tab: { url: 'chrome-extension://ext-id/options.html' },
      }),
    ).toBe(false);
  });

  it('rejects Gemini senders with non-zero or missing frameId', () => {
    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'https://gemini.google.com/app/conv-1',
        frameId: 1,
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'https://gemini.google.com/app/conv-1',
      }),
    ).toBe(false);
  });

  it('rejects senders with wrong or missing runtime id', () => {
    expect(
      isTrustedSender({
        id: 'other-ext-id',
        url: 'https://gemini.google.com/app/conv-1',
        frameId: 0,
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        url: 'chrome-extension://ext-id/options.html',
      }),
    ).toBe(false);
  });

  it('rejects wrong extension IDs in sender.url and untrusted origins', () => {
    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'chrome-extension://other-ext-id/options.html',
        frameId: 0,
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'chrome-extension://ext-id-spoof/options.html',
        frameId: 0,
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'https://gemini.google.com.evil.example/app',
        frameId: 0,
      }),
    ).toBe(false);

    expect(
      isTrustedSender({
        id: 'ext-id',
        url: 'https://example.com/',
        frameId: 0,
      }),
    ).toBe(false);
  });
});

describe('isRuntimeRequest', () => {
  it('accepts all tabSession request types and rejects unknown types', () => {
    const types = [
      'tabSession:setPendingFolder',
      'tabSession:peekPendingFolder',
      'tabSession:takePendingFolder',
      'tabSession:clearPendingFolder',
      'tabSession:setPendingJump',
      'tabSession:peekPendingJump',
      'tabSession:takePendingJump',
      'tabSession:clearPendingJump',
    ];
    for (const type of types) {
      expect(isRuntimeRequest({ type })).toBe(true);
    }
    expect(isRuntimeRequest({ type: 'tabSession:unknown' })).toBe(false);
    expect(isRuntimeRequest(null)).toBe(false);
  });
});
