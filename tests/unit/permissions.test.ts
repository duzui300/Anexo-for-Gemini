import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const grantedOrigins = new Set<string>(['https://gemini.google.com/*']);
  let manifestHostPermissions: string[] = ['https://gemini.google.com/*'];

  const permissions = {
    getAll: vi.fn(async () => ({ origins: [...grantedOrigins] })),
    remove: vi.fn(async ({ origins = [] }: { origins?: string[] }) => {
      for (const origin of origins) grantedOrigins.delete(origin);
      return true;
    }),
  };

  const runtime = {
    getManifest: vi.fn(() => ({
      host_permissions: [...manifestHostPermissions],
    })),
  };

  const browser: {
    permissions?: Partial<typeof permissions>;
    runtime?: Partial<typeof runtime>;
  } = {
    permissions,
    runtime,
  };

  return {
    grantedOrigins,
    setManifestHostPermissions(next: string[]) {
      manifestHostPermissions = next;
    },
    permissions,
    runtime,
    browser,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

vi.mock('wxt/browser', () => ({
  browser: mocks.browser,
}));

vi.mock('../../src/platform/logger', () => ({
  log: mocks.log,
}));

import {
  expectedAiPermissionOrigin,
  getRequiredHostPermissions,
  reconcileHostPermissions,
} from '../../src/platform/permissions';

describe('host permission reconciliation', () => {
  beforeEach(() => {
    mocks.grantedOrigins.clear();
    mocks.grantedOrigins.add('https://gemini.google.com/*');
    mocks.setManifestHostPermissions(['https://gemini.google.com/*']);
    mocks.browser.permissions = mocks.permissions;
    mocks.browser.runtime = mocks.runtime;
    mocks.permissions.getAll.mockClear();
    mocks.permissions.getAll.mockImplementation(async () => ({
      origins: [...mocks.grantedOrigins],
    }));
    mocks.permissions.remove.mockClear();
    mocks.permissions.remove.mockImplementation(
      async ({ origins = [] }: { origins?: string[] }) => {
        for (const origin of origins) mocks.grantedOrigins.delete(origin);
        return true;
      },
    );
    mocks.runtime.getManifest.mockClear();
    mocks.log.warn.mockClear();
    mocks.log.error.mockClear();
  });

  it('computes expectedAiPermissionOrigin only when AI is enabled with a valid baseUrl', () => {
    expect(
      expectedAiPermissionOrigin({ enabled: true, baseUrl: 'https://api.openai.com/v1' }),
    ).toBe('https://api.openai.com/*');
    expect(
      expectedAiPermissionOrigin({ enabled: true, baseUrl: 'http://localhost:11434/v1' }),
    ).toBe('http://localhost/*');
    expect(
      expectedAiPermissionOrigin({ enabled: false, baseUrl: 'https://api.openai.com/v1' }),
    ).toBeNull();
    expect(expectedAiPermissionOrigin({ enabled: true, baseUrl: '' })).toBeNull();
    expect(expectedAiPermissionOrigin({ enabled: true, baseUrl: 'http://example.com/v1' })).toBe(
      null,
    );
  });

  it('revokes stale remote origins on remote-to-remote provider switch', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('https://api.anthropic.com/*');

    const revoked = await reconcileHostPermissions({
      enabled: true,
      baseUrl: 'https://api.anthropic.com/v1',
    });

    expect(revoked).toEqual(['https://api.openai.com/*']);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'https://api.anthropic.com/*',
    ]);
  });

  it('revokes localhost origin when switching from local provider to remote provider', async () => {
    mocks.grantedOrigins.add('http://localhost/*');
    mocks.grantedOrigins.add('https://api.openai.com/*');

    const revoked = await reconcileHostPermissions({
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
    });

    expect(revoked).toEqual(['http://localhost/*']);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['http://localhost/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'https://api.openai.com/*',
    ]);
  });

  it('revokes remote origin when switching from remote provider to localhost provider', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('http://localhost/*');

    const revoked = await reconcileHostPermissions({
      enabled: true,
      baseUrl: 'http://localhost:11434/v1',
    });

    expect(revoked).toEqual(['https://api.openai.com/*']);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'http://localhost/*',
    ]);
  });

  it('revokes all optional origins when AI is disabled while preserving required Gemini origin', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.grantedOrigins.add('http://localhost/*');

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: 'https://api.openai.com/v1',
    });

    expect(revoked).toEqual(['https://api.openai.com/*', 'http://localhost/*']);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.openai.com/*', 'http://localhost/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual(['https://gemini.google.com/*']);
  });

  it('never removes required manifest host_permissions including E2E hosts', async () => {
    mocks.setManifestHostPermissions(['https://gemini.google.com/*', 'http://127.0.0.1/*']);
    mocks.grantedOrigins.add('http://127.0.0.1/*');
    mocks.grantedOrigins.add('https://api.groq.com/*');

    expect([...getRequiredHostPermissions()]).toEqual([
      'https://gemini.google.com/*',
      'http://127.0.0.1/*',
    ]);

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: '',
    });

    expect(revoked).toEqual(['https://api.groq.com/*']);
    expect(mocks.permissions.remove).toHaveBeenCalledWith({
      origins: ['https://api.groq.com/*'],
    });
    expect([...mocks.grantedOrigins]).toEqual([
      'https://gemini.google.com/*',
      'http://127.0.0.1/*',
    ]);
  });

  it('does not call browser.permissions.remove when no stale origins exist', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');

    const revoked = await reconcileHostPermissions({
      enabled: true,
      baseUrl: 'https://api.openai.com/v1',
    });

    expect(revoked).toEqual([]);
    expect(mocks.permissions.remove).not.toHaveBeenCalled();
  });

  it('handles missing browser.permissions APIs gracefully without throwing', async () => {
    mocks.browser.permissions = undefined;

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: '',
    });

    expect(revoked).toEqual([]);
    expect(mocks.log.warn).toHaveBeenCalled();
  });

  it('logs and returns empty array when browser.permissions.getAll throws', async () => {
    mocks.permissions.getAll.mockRejectedValueOnce(new Error('getAll failed'));

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: '',
    });

    expect(revoked).toEqual([]);
    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to reconcile optional host permissions',
      expect.any(Error),
    );
  });

  it('logs and returns empty array when browser.permissions.remove throws', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.permissions.remove.mockRejectedValueOnce(new Error('remove failed'));

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: '',
    });

    expect(revoked).toEqual([]);
    expect(mocks.log.error).toHaveBeenCalledWith(
      'Failed to reconcile optional host permissions',
      expect.any(Error),
    );
  });

  it('logs a warning when browser.permissions.remove returns false', async () => {
    mocks.grantedOrigins.add('https://api.openai.com/*');
    mocks.permissions.remove.mockResolvedValueOnce(false);

    const revoked = await reconcileHostPermissions({
      enabled: false,
      baseUrl: '',
    });

    expect(revoked).toEqual([]);
    expect(mocks.log.warn).toHaveBeenCalledWith(
      'Browser declined to revoke stale optional host permissions',
      ['https://api.openai.com/*'],
    );
  });
});
