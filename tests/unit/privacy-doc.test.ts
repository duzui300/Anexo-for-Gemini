import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cwd } from 'node:process';
import { describe, expect, it } from 'vitest';
import { BACKUP_PREFIX, DB_KEY, MAX_BACKUPS, TAB_SESSION_STATE_PREFIX } from '@/data/keys';
import { CACHE_KEY, MAX_CACHED_PER_ACCOUNT } from '@/gemini/conversation-cache';
import { PENDING_FOLDER_TTL_MS, PENDING_JUMP_TTL_MS } from '@/platform/tab-session-state';

const PRIVACY_DOC_PATH = resolve(cwd(), 'PRIVACY.md');

describe('PRIVACY.md storage inventory', () => {
  const privacyDoc = readFileSync(PRIVACY_DOC_PATH, 'utf8');
  const normalizedPrivacyDoc = privacyDoc.replace(/\s+/g, ' ');

  it('documents all active chrome.storage.local and chrome.storage.session key families', () => {
    expect(privacyDoc).toContain(DB_KEY);
    expect(privacyDoc).toContain(CACHE_KEY);
    expect(privacyDoc).toContain(BACKUP_PREFIX);
    expect(privacyDoc).toContain(TAB_SESSION_STATE_PREFIX);
  });

  it('documents persisted conversation cache fields including lastActiveAt', () => {
    for (const field of [
      'id',
      'title',
      'lastSeen',
      'lastActiveAt',
      'account',
      'routeKind',
      'gemId',
    ]) {
      expect(privacyDoc).toContain(`\`${field}\``);
    }
  });

  it('documents retention limits for the conversation cache, recovery backups, and tab session state', () => {
    expect(privacyDoc).toMatch(new RegExp(`\\b${MAX_CACHED_PER_ACCOUNT}\\b`));
    expect(privacyDoc).toMatch(new RegExp(`\\b${MAX_BACKUPS}\\b`));
    expect(privacyDoc).toMatch(new RegExp(`\\b${PENDING_FOLDER_TTL_MS / 60_000}-minute\\b`));
    expect(privacyDoc).toMatch(new RegExp(`\\b${PENDING_JUMP_TTL_MS / 60_000}-minute\\b`));
  });

  it('does not contain the removed chrome.storage cache-denial claim', () => {
    expect(normalizedPrivacyDoc.toLowerCase()).not.toContain(
      'not written to additional `chrome.storage` cache keys',
    );
  });
});
