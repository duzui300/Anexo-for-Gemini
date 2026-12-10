import { describe, expect, it } from 'vitest';
import { fuzzyScore, rankByQuery } from '@/domain/command-search';

describe('fuzzyScore', () => {
  it('returns a null score when the query is not a subsequence', () => {
    expect(fuzzyScore('Designing a bookmark system', 'zzz')).toBeNull();
  });

  it('ranks a prefix match above a later substring match', () => {
    const prefix = fuzzyScore('Chrome MV3 service worker notes', 'chrome');
    const later = fuzzyScore('Notes on Chrome MV3', 'chrome');

    expect(prefix).not.toBeNull();
    expect(later).not.toBeNull();
    expect(prefix!).toBeGreaterThan(later!);
  });

  it('accepts scattered subsequence matches', () => {
    expect(fuzzyScore('Chrome MV3 service worker notes', 'cmv3')).not.toBeNull();
  });

  it('returns zero for an empty query', () => {
    expect(fuzzyScore('anything', '  ')).toBe(0);
  });
});

describe('rankByQuery', () => {
  it('filters and orders rows while preserving input order for ties', () => {
    const rows = [
      { label: 'Open Control Center' },
      { label: 'Open prompt library' },
      { label: 'Copy current conversation link' },
      { label: 'Archive chats' },
      { label: 'Open conversation organizer' },
    ];

    expect(rankByQuery(rows, 'open').map((row) => row.label)).toEqual([
      'Open Control Center',
      'Open prompt library',
      'Open conversation organizer',
      'Copy current conversation link',
    ]);
  });

  it('matches hints as well as labels', () => {
    const rows = [
      { label: 'Writing', hint: 'QA Folder' },
      { label: 'Research', hint: 'Archive' },
    ];

    expect(rankByQuery(rows, 'qa folder')).toEqual([{ label: 'Writing', hint: 'QA Folder' }]);
  });

  it('returns the original list for an empty query', () => {
    const rows = [{ label: 'b' }, { label: 'a' }];
    expect(rankByQuery(rows, '')).toBe(rows);
  });
});
