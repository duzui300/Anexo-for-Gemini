import { normalizeDb } from './migrations';
import type { AnexoDb } from './schema';

export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;

const utf8Encoder = new TextEncoder();

export function serializeDb(db: AnexoDb): string {
  return JSON.stringify(
    {
      app: 'anexo',
      exportedAt: new Date().toISOString(),
      schemaVersion: db.schemaVersion,
      db,
    },
    null,
    2,
  );
}

export function parseDbFile(text: string): AnexoDb {
  if (text.length > MAX_IMPORT_BYTES || utf8Encoder.encode(text).byteLength > MAX_IMPORT_BYTES) {
    throw new Error(
      `The selected file exceeds the ${MAX_IMPORT_BYTES / (1024 * 1024)} MB import limit`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The selected file is not valid JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('The selected file is not an Anexo backup');
  }

  const record = parsed as Record<string, unknown>;
  const wrapped = record.app === 'anexo';
  const candidate = wrapped ? record.db : parsed;
  const candidateRecord =
    candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)
      ? (candidate as Record<string, unknown>)
      : null;
  const looksLikeDb =
    candidateRecord !== null &&
    typeof candidateRecord.schemaVersion === 'number' &&
    ['folders', 'conversationFolders', 'bookmarks', 'notes', 'prompts', 'settings', 'flags'].some(
      (key) => key in candidateRecord,
    );

  if (!looksLikeDb) throw new Error('The selected file is not an Anexo backup');

  const db = normalizeDb(candidate);
  if (!db) throw new Error('The selected file contains no Anexo data');
  return db;
}

export function exportFileName(prefix = 'anexo-backup'): string {
  const date = new Date().toISOString().slice(0, 10);
  return `${prefix}-${date}.json`;
}

export function downloadBlob(filename: string, data: string | Uint8Array, mime: string): void {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  downloadBlob(filename, text, mime);
}
