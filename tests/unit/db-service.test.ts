import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const store: Record<string, unknown> = {};
  const local = {
    get: vi.fn(async (key?: string | string[] | null) => {
      if (key === null || key === undefined) return structuredClone(store);
      if (typeof key === 'string') {
        return key in store ? { [key]: structuredClone(store[key]) } : {};
      }
      const result: Record<string, unknown> = {};
      for (const item of key) {
        if (item in store) result[item] = structuredClone(store[item]);
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) store[key] = structuredClone(value);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }),
  };
  return {
    store,
    local,
    clearApiKey: vi.fn(async () => {}),
  };
});

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: mocks.local,
      session: { remove: vi.fn(async () => {}) },
    },
  },
}));

vi.mock('../../src/platform/secrets', () => ({
  clearApiKey: mocks.clearApiKey,
}));

vi.mock('../../src/platform/logger', () => ({
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { dispatchCommand, resetDbCache } from '../../src/data/db-service';
import { createDefaultDb } from '../../src/data/defaults';

describe('db-service', () => {
  beforeEach(() => {
    for (const key of Object.keys(mocks.store)) delete mocks.store[key];
    resetDbCache();
    mocks.clearApiKey.mockClear();
  });

  it('clears the persisted conversation cache when db/reset succeeds', async () => {
    mocks.store['anexo:db'] = createDefaultDb(1000);
    mocks.store['anexo:gemini-conversation-cache'] = {
      ghost: { id: 'ghost', title: 'Deleted chat', lastSeen: 1000 },
    };

    await dispatchCommand({ kind: 'db/reset' });

    expect(mocks.store['anexo:gemini-conversation-cache']).toBeUndefined();
    expect(mocks.clearApiKey).toHaveBeenCalledTimes(1);
  });
});
