import { browser } from 'wxt/browser';
import { z } from 'zod';
import { restrictSessionSecretAccess } from '@/platform/secrets';
import type { ExportDownloadPayload, ExportJob, ExportPrintPayload } from '@/types/messages';

export const EXPORT_JOB_PREFIX = 'anexo:exportJob:';
export const EXPORT_JOB_TTL_MS = 60_000;
export const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
const MAX_CLOCK_SKEW_MS = 60_000;

const utf8Encoder = new TextEncoder();

const MIME_REGEX = /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:\s*;\s*charset=[a-z0-9_-]+)?$/i;
const TOKEN_REGEX = /^[a-f0-9]{16,128}$/i;

export const ExportDownloadPayloadSchema = z.object({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine((value) => !/[\\/\0]/.test(value), 'Invalid export filename'),
  content: z
    .string()
    .refine(
      (value) =>
        value.length <= MAX_EXPORT_BYTES &&
        utf8Encoder.encode(value).byteLength <= MAX_EXPORT_BYTES,
      'Export payload exceeds size limit',
    ),
  mime: z.string().trim().min(1).max(128).regex(MIME_REGEX, 'Invalid export MIME type'),
});

export const ExportPrintPayloadSchema = z.object({
  html: z
    .string()
    .min(1)
    .refine(
      (value) =>
        value.length <= MAX_EXPORT_BYTES &&
        utf8Encoder.encode(value).byteLength <= MAX_EXPORT_BYTES,
      'Print payload exceeds size limit',
    ),
  title: z.string().max(256).optional(),
});

export const ExportTokenSchema = z.string().regex(TOKEN_REGEX, 'Invalid export token');

const ExportJobSchema = z.discriminatedUnion('kind', [
  ExportDownloadPayloadSchema.extend({ kind: z.literal('download') }),
  ExportPrintPayloadSchema.extend({ kind: z.literal('print') }),
]);

const StoredExportJobRecordSchema = z.object({
  job: ExportJobSchema,
  createdAt: z.number().finite(),
  expiresAt: z.number().finite(),
});

type StoredExportJobRecord = z.infer<typeof StoredExportJobRecordSchema>;

const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const claimingTokens = new Set<string>();

function storageKey(token: string): string {
  return `${EXPORT_JOB_PREFIX}${token}`;
}

function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isRecordExpired(record: StoredExportJobRecord, now: number): boolean {
  return now > record.expiresAt || now < record.createdAt - MAX_CLOCK_SKEW_MS;
}

function clearExpiryTimer(token: string): void {
  const timer = expiryTimers.get(token);
  if (timer !== undefined) {
    clearTimeout(timer);
    expiryTimers.delete(token);
  }
}

function scheduleExpiry(token: string, ttlMs: number): void {
  clearExpiryTimer(token);
  const timer = setTimeout(() => {
    expiryTimers.delete(token);
    void browser.storage.session.remove(storageKey(token)).catch(() => {});
  }, ttlMs);
  expiryTimers.set(token, timer);
}

export async function pruneExpiredExportJobs(now = Date.now()): Promise<number> {
  let all: Record<string, unknown>;
  try {
    all = (await browser.storage.session.get(null)) ?? {};
  } catch {
    return 0;
  }

  const expiredKeys: string[] = [];
  for (const [key, value] of Object.entries(all)) {
    if (!key.startsWith(EXPORT_JOB_PREFIX)) continue;
    const parsed = StoredExportJobRecordSchema.safeParse(value);
    if (!parsed.success || isRecordExpired(parsed.data, now)) {
      expiredKeys.push(key);
      clearExpiryTimer(key.slice(EXPORT_JOB_PREFIX.length));
    }
  }

  for (const key of expiredKeys) {
    await browser.storage.session.remove(key).catch(() => {});
  }
  return expiredKeys.length;
}

export async function createDownloadExportJob(
  payload: unknown,
  options: { now?: number; ttlMs?: number } = {},
): Promise<{ token: string; job: ExportJob }> {
  const parsed: ExportDownloadPayload = ExportDownloadPayloadSchema.parse(payload);
  return storeExportJob({ kind: 'download', ...parsed }, options);
}

export async function createPrintExportJob(
  payload: unknown,
  options: { now?: number; ttlMs?: number } = {},
): Promise<{ token: string; job: ExportJob }> {
  const parsed: ExportPrintPayload = ExportPrintPayloadSchema.parse(payload);
  const job: ExportJob =
    parsed.title !== undefined
      ? { kind: 'print', html: parsed.html, title: parsed.title }
      : { kind: 'print', html: parsed.html };
  return storeExportJob(job, options);
}

async function storeExportJob(
  job: ExportJob,
  options: { now?: number; ttlMs?: number } = {},
): Promise<{ token: string; job: ExportJob }> {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? EXPORT_JOB_TTL_MS;

  await restrictSessionSecretAccess();
  await pruneExpiredExportJobs(now);

  const token = generateToken();
  const record: StoredExportJobRecord = {
    job,
    createdAt: now,
    expiresAt: now + ttlMs,
  };

  await browser.storage.session.set({ [storageKey(token)]: record });
  scheduleExpiry(token, ttlMs);

  return { token, job };
}

export async function removeExportJob(token: string): Promise<void> {
  clearExpiryTimer(token);
  await browser.storage.session.remove(storageKey(token));
}

export async function claimExportJob(token: unknown, now = Date.now()): Promise<ExportJob | null> {
  const parsedToken = ExportTokenSchema.safeParse(token);
  if (!parsedToken.success) return null;

  const validToken = parsedToken.data;
  if (claimingTokens.has(validToken)) return null;
  claimingTokens.add(validToken);

  try {
    const key = storageKey(validToken);
    clearExpiryTimer(validToken);

    const result = (await browser.storage.session.get(key)) ?? {};
    const raw = result[key];

    await browser.storage.session.remove(key);
    void pruneExpiredExportJobs(now).catch(() => {});

    if (raw === undefined || raw === null) return null;

    const parsed = StoredExportJobRecordSchema.safeParse(raw);
    if (!parsed.success || isRecordExpired(parsed.data, now)) {
      return null;
    }

    return parsed.data.job;
  } finally {
    claimingTokens.delete(validToken);
  }
}

export function resetExportJobTimersForTests(): void {
  for (const timer of expiryTimers.values()) {
    clearTimeout(timer);
  }
  expiryTimers.clear();
  claimingTokens.clear();
}
