import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnexoDb } from '../../src/data/schema';
import { createDefaultDb } from '../../src/data/defaults';

const mocks = vi.hoisted(() => ({
  fetchSnapshot: vi.fn(),
  watchDb: vi.fn(),
  unsubscribeDb: vi.fn(),
  surfaces: [] as {
    name: string;
    destroy: ReturnType<typeof vi.fn>;
  }[],
}));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { onMessage: { addListener: vi.fn(), removeListener: vi.fn() } } },
}));

vi.mock('../../src/data/repository', () => ({
  fetchDbSnapshot: mocks.fetchSnapshot,
  watchDb: mocks.watchDb,
}));

vi.mock('../../src/app/surface-host', () => ({
  createSurface: (name: string) => {
    const surface = {
      name,
      host: document.createElement('div'),
      shadow: {},
      root: document.createElement('div'),
      reactRoot: { render: vi.fn() },
      destroy: vi.fn(),
    };
    mocks.surfaces.push({ name, destroy: surface.destroy });
    return surface;
  },
  applyTheme: vi.fn(),
}));

vi.mock('../../src/app/overlay/App', () => ({ OverlayApp: () => null }));
vi.mock('../../src/app/rail/App', () => ({ RailApp: () => null }));
vi.mock('../../src/app/sidebar/App', () => ({ SidebarApp: () => null }));
vi.mock('../../src/app/theme', () => ({
  resolveTheme: () => 'light',
  observeTheme: vi.fn(() => vi.fn()),
}));

import { boot } from '../../src/app/lifecycle';
import { conversationQueryClient } from '../../src/features/conversations/query-client';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('boot teardown', () => {
  beforeEach(() => {
    mocks.surfaces.length = 0;
    mocks.fetchSnapshot.mockReset();
    mocks.watchDb.mockReset();
    mocks.unsubscribeDb.mockReset();
    mocks.watchDb.mockReturnValue(mocks.unsubscribeDb);
    vi.restoreAllMocks();
  });

  it('tears surfaces and subscriptions down once when invalidation arrives during hydration', async () => {
    const snapshot = deferred<AnexoDb>();
    mocks.fetchSnapshot.mockReturnValue(snapshot.promise);
    const clear = vi.spyOn(conversationQueryClient, 'clear');

    let invalidate: (() => void) | undefined;
    const booting = boot({
      onInvalidated: (callback) => {
        invalidate = callback;
      },
    });
    await vi.waitFor(() => expect(mocks.fetchSnapshot).toHaveBeenCalledTimes(1));

    invalidate!();
    snapshot.resolve(createDefaultDb(1000));
    await booting;

    expect(mocks.surfaces).toHaveLength(3);
    for (const surface of mocks.surfaces) {
      expect(surface.destroy).toHaveBeenCalledTimes(1);
    }
    expect(mocks.unsubscribeDb).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(1);
  });
});
