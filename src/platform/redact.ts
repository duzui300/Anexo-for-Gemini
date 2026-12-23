export const REDACTED = '[REDACTED]';

// Linear-time patterns without nested quantifiers to avoid catastrophic backtracking on untrusted error bodies.
const AUTH_HEADER_DOUBLE_QUOTED_RE = /\b(authorization["']?[ \t]*[:=][ \t]*)"[^"\r\n]*"/gi;
const AUTH_HEADER_SINGLE_QUOTED_RE = /\b(authorization["']?[ \t]*[:=][ \t]*)'[^'\r\n]*'/gi;
const AUTH_HEADER_UNQUOTED_RE =
  /\b(authorization[ \t]*[:=][ \t]*)(?:(?:Bearer|Basic|Token)[ \t]+)?(?:\[REDACTED\]|[^\s,;'"}\]]+)/gi;
const BEARER_TOKEN_RE = /\b(Bearer[ \t]+)(?:\[REDACTED\]|[^\s,;'"}\]]+)/gi;
const PROVIDER_KEY_PREFIX_RE = /\b(?:sk-ant-|sk-|AIza|gsk_|xai-)[A-Za-z0-9_-]{4,}/g;

function collectSecretCandidates(secrets?: readonly (string | null | undefined)[]): string[] {
  if (!secrets || secrets.length === 0) return [];
  const unique = new Set<string>();
  for (const secret of secrets) {
    if (!secret || !secret.trim()) continue;
    unique.add(secret);
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      unique.add(encoded);
    }
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

/**
 * Scrubs exact active secrets (raw and URL-encoded), Authorization header values,
 * Bearer tokens, and common AI provider key prefixes from untrusted text.
 */
export function redactSecrets(
  text: string,
  secrets?: readonly (string | null | undefined)[],
): string {
  if (!text) return text;

  let result = text;

  for (const candidate of collectSecretCandidates(secrets)) {
    result = result.replaceAll(candidate, REDACTED);
  }

  result = result.replace(AUTH_HEADER_DOUBLE_QUOTED_RE, `$1"${REDACTED}"`);
  result = result.replace(AUTH_HEADER_SINGLE_QUOTED_RE, `$1'${REDACTED}'`);
  result = result.replace(AUTH_HEADER_UNQUOTED_RE, `$1${REDACTED}`);
  result = result.replace(BEARER_TOKEN_RE, `$1${REDACTED}`);
  result = result.replace(PROVIDER_KEY_PREFIX_RE, REDACTED);

  return result;
}
