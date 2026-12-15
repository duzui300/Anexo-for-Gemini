import { beforeEach, describe, expect, it } from 'vitest';
import { createDefaultDb } from '../../src/data/defaults';
import { useDbStore } from '../../src/stores/db-store';

describe('useDbStore.setDb', () => {
  beforeEach(() => {
    useDbStore.setState({
      db: createDefaultDb(1000),
      hydrated: false,
      error: null,
    });
  });

  it('accepts the initial snapshot while hydrating', () => {
    const initial = createDefaultDb(1000);
    useDbStore.getState().setDb(initial);
    expect(useDbStore.getState().hydrated).toBe(true);
    expect(useDbStore.getState().db).toBe(initial);
  });

  it('ignores an older snapshot even when its revision is zero', () => {
    const current = { ...createDefaultDb(2000), revision: 3 };
    useDbStore.getState().setDb(current);

    const stale = createDefaultDb(3000);
    useDbStore.getState().setDb(stale);

    expect(useDbStore.getState().db.revision).toBe(3);
    expect(useDbStore.getState().db.updatedAt).toBe(2000);
  });

  it('accepts a newer revision', () => {
    useDbStore.getState().setDb({ ...createDefaultDb(1000), revision: 2 });
    const next = { ...createDefaultDb(2000), revision: 4 };
    useDbStore.getState().setDb(next);
    expect(useDbStore.getState().db).toEqual(next);
  });
});
