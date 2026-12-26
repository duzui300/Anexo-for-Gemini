import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';
import { describe, expect, it } from 'vitest';
import { BACKUP_PREFIX, DB_KEY, MAX_BACKUPS } from '@/data/keys';
import { CACHE_KEY, MAX_CACHED_PER_ACCOUNT } from '@/gemini/conversation-cache';

const PRIVACY_DOC_PATH = resolve(cwd(), 'PRIVACY.md');

describe('PRIVACY.md storage inventory', () => {
  const privacyDoc = readFileSync(PRIVACY_DOC_PATH, 'utf8');
  const normalizedPrivacyDoc = privacyDoc.replace(/\s+/g, ' ');

  it('documents all active chrome.storage.local key families', () => {
    expect(privacyDoc).toContain(DB_KEY);
    expect(privacyDoc).toContain(CACHE_KEY);
    expect(privacyDoc).toContain(BACKUP_PREFIX);
  });

  it('documents retention limits for the conversation cache and recovery backups', () => {
    expect(privacyDoc).toMatch(new RegExp(`\\b${MAX_CACHED_PER_ACCOUNT}\\b`));
    expect(privacyDoc).toMatch(new RegExp(`\\b${MAX_BACKUPS}\\b`));
  });

  it('does not contain the removed chrome.storage cache-denial claim', () => {
    expect(normalizedPrivacyDoc.toLowerCase()).not.toContain(
      'not written to additional `chrome.storage` cache keys',
    );
  });
});
