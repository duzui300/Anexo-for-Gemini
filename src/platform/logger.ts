import { redactSecrets } from './redact';

const PREFIX = '[Anexo]';
const MAX_CAUSE_DEPTH = 3;

function sanitizeLogArg(arg: unknown, depth = 0): unknown {
  if (typeof arg === 'string') {
    return redactSecrets(arg);
  }
  if (arg instanceof Error) {
    const cause =
      depth < MAX_CAUSE_DEPTH && 'cause' in arg && arg.cause !== undefined
        ? sanitizeLogArg(arg.cause, depth + 1)
        : undefined;
    const sanitized =
      cause !== undefined
        ? new Error(redactSecrets(arg.message), { cause })
        : new Error(redactSecrets(arg.message));
    sanitized.name = arg.name;
    if (arg.stack) {
      sanitized.stack = redactSecrets(arg.stack);
    }
    return sanitized;
  }
  return arg;
}

function sanitizeArgs(args: unknown[]): unknown[] {
  return args.map((arg) => sanitizeLogArg(arg));
}

/**
 * Metadata-only logging. Never log prompt text, conversation content, API keys, or
 * Authorization headers. Debug logs are stripped from production builds.
 */
export const log = {
  debug(...args: unknown[]): void {
    if (import.meta.env.DEV) console.debug(PREFIX, ...sanitizeArgs(args));
  },
  info(...args: unknown[]): void {
    console.info(PREFIX, ...sanitizeArgs(args));
  },
  warn(...args: unknown[]): void {
    console.warn(PREFIX, ...sanitizeArgs(args));
  },
  error(...args: unknown[]): void {
    console.error(PREFIX, ...sanitizeArgs(args));
  },
};
