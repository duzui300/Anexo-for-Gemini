import { browser } from 'wxt/browser';
import { permissionPattern } from '@/ai/config';
import type { AiSettings } from '@/data/schema';
import { log } from './logger';

const DEFAULT_REQUIRED_HOST_PERMISSIONS = ['https://gemini.google.com/*'] as const;

export function getRequiredHostPermissions(): Set<string> {
  const required = new Set<string>(DEFAULT_REQUIRED_HOST_PERMISSIONS);
  try {
    const manifest = browser.runtime?.getManifest?.();
    if (Array.isArray(manifest?.host_permissions)) {
      for (const origin of manifest.host_permissions) {
        if (typeof origin === 'string' && origin.length > 0) {
          required.add(origin);
        }
      }
    }
  } catch (error) {
    log.warn('Failed to read manifest host_permissions; falling back to defaults', error);
  }
  return required;
}

export function expectedAiPermissionOrigin(
  ai: Pick<AiSettings, 'enabled' | 'baseUrl'>,
): string | null {
  if (!ai.enabled) return null;
  try {
    return permissionPattern(ai.baseUrl);
  } catch {
    return null;
  }
}

/**
 * Reconciles granted optional host permissions so at most the single active AI
 * provider origin remains granted, while never revoking required manifest hosts.
 * Errors and unavailable APIs are logged and treated as non-fatal.
 */
export async function reconcileHostPermissions(
  ai: Pick<AiSettings, 'enabled' | 'baseUrl'>,
): Promise<string[]> {
  const permissionsApi = browser.permissions;
  if (
    typeof permissionsApi?.getAll !== 'function' ||
    typeof permissionsApi?.remove !== 'function'
  ) {
    log.warn('Host permissions API is unavailable; skipping host permission reconciliation');
    return [];
  }

  try {
    const granted = await permissionsApi.getAll();
    const grantedOrigins = Array.isArray(granted?.origins) ? granted.origins : [];
    const requiredOrigins = getRequiredHostPermissions();
    const expectedOrigin = expectedAiPermissionOrigin(ai);

    const staleOrigins = [
      ...new Set(
        grantedOrigins.filter(
          (origin) =>
            typeof origin === 'string' &&
            origin.length > 0 &&
            !requiredOrigins.has(origin) &&
            origin !== expectedOrigin,
        ),
      ),
    ];

    if (staleOrigins.length === 0) return [];

    const removed = await permissionsApi.remove({ origins: staleOrigins });
    if (removed === false) {
      log.warn('Browser declined to revoke stale optional host permissions', staleOrigins);
      return [];
    }

    return staleOrigins;
  } catch (error) {
    log.error('Failed to reconcile optional host permissions', error);
    return [];
  }
}
