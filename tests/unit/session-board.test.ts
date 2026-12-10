import { describe, expect, it } from 'vitest';
import type { Folder } from '../../src/data/schema';
import {
  countByConversationId,
  formatRelativeTimestamp,
  listFolderPaths,
} from '../../src/domain/session-board';

function makeFolder(id: string, patch: Partial<Folder> = {}): Folder {
  return {
    id,
    name: id,
    color: '#8b9d77',
    parentId: null,
    order: 100,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

describe('listFolderPaths', () => {
  it('builds full paths in depth-first order', () => {
    const rows = listFolderPaths({
      work: makeFolder('work', { name: 'Work', order: 100 }),
      projects: makeFolder('projects', { name: 'Projects', parentId: 'work', order: 100 }),
      anexo: makeFolder('anexo', { name: 'Anexo', parentId: 'projects', order: 100 }),
      personal: makeFolder('personal', { name: 'Personal', order: 200 }),
    });

    expect(rows.map((row) => row.folder.id)).toEqual(['work', 'projects', 'anexo', 'personal']);
    expect(rows.map((row) => row.depth)).toEqual([0, 1, 2, 0]);
    expect(rows.map((row) => row.parentPath)).toEqual(['', 'Work', 'Work / Projects', '']);
    expect(rows.map((row) => row.fullPath)).toEqual([
      'Work',
      'Work / Projects',
      'Work / Projects / Anexo',
      'Personal',
    ]);
  });

  it('keeps orphans at the root with their own name as the path', () => {
    const rows = listFolderPaths({
      orphan: makeFolder('orphan', { name: 'Orphan', parentId: 'missing' }),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.depth).toBe(0);
    expect(rows[0]?.parentPath).toBe('');
    expect(rows[0]?.fullPath).toBe('Orphan');
  });

  it('walks parent chains without looping on cycles', () => {
    const folders: Record<string, Folder> = {
      a: makeFolder('a', { name: 'A', parentId: 'b', order: 100 }),
      b: makeFolder('b', { name: 'B', parentId: 'a', order: 100 }),
      self: makeFolder('self', { name: 'Self', parentId: 'self', order: 50 }),
    };

    const rows = listFolderPaths(folders);
    expect(rows).toHaveLength(3);

    const self = rows.find((row) => row.folder.id === 'self');
    expect(self?.parentPath).toBe('');
    expect(self?.fullPath).toBe('Self');

    const a = rows.find((row) => row.folder.id === 'a');
    expect(a?.fullPath).toBe('B / A');
    const b = rows.find((row) => row.folder.id === 'b');
    expect(b?.fullPath).toBe('A / B');
  });
});

describe('countByConversationId', () => {
  it('counts records per conversation', () => {
    const counts = countByConversationId({
      one: { conversationId: 'conv-1' },
      two: { conversationId: 'conv-1' },
      three: { conversationId: 'conv-2' },
    });

    expect(counts.get('conv-1')).toBe(2);
    expect(counts.get('conv-2')).toBe(1);
    expect(counts.get('conv-3')).toBeUndefined();
    expect(counts.size).toBe(2);
  });

  it('returns an empty map for no records', () => {
    expect(countByConversationId({}).size).toBe(0);
  });
});

describe('formatRelativeTimestamp', () => {
  const now = new Date('2026-10-24T15:30:00.000Z').getTime();

  it('returns null for a missing timestamp', () => {
    expect(formatRelativeTimestamp(null, 'en-US', now)).toBeNull();
  });

  it('uses relative units below a week', () => {
    expect(formatRelativeTimestamp(now - 30_000, 'en-US', now)).toBe('now');
    expect(formatRelativeTimestamp(now - 5 * 60_000, 'en-US', now)).toBe('5 minutes ago');
    expect(formatRelativeTimestamp(now - 3 * 3_600_000, 'en-US', now)).toBe('3 hours ago');
    expect(formatRelativeTimestamp(now - 3 * 86_400_000, 'en-US', now)).toBe('3 days ago');
  });

  it('switches to a short date after a week', () => {
    expect(formatRelativeTimestamp(now - 7 * 86_400_000, 'en-US', now)).toBe('Oct 17');
    expect(
      formatRelativeTimestamp(new Date('2025-03-04T12:00:00.000Z').getTime(), 'en-US', now),
    ).toBe('Mar 4, 2025');
  });

  it('treats future timestamps as now', () => {
    expect(formatRelativeTimestamp(now + 60_000, 'en-US', now)).toBe('now');
  });

  it('handles auto/invalid locales and non-finite timestamps safely', () => {
    expect(formatRelativeTimestamp(Number.NaN, 'en-US', now)).toBeNull();
    expect(formatRelativeTimestamp(now - 120_000, 'auto', now)).toBeTruthy();
    expect(formatRelativeTimestamp(now - 120_000, 'not_a_locale!!!', now)).toBeTruthy();
  });
});
