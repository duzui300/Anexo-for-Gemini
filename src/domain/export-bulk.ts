import { strToU8, zipSync } from 'fflate';
import type { ConversationDetail } from '@/types/conversation';
import {
  conversationFileName,
  conversationToHtml,
  conversationToMarkdown,
} from './export-conversation';

export interface BulkExportResult {
  bytes: Uint8Array;
  conversations: number;
  files: number;
}

function uniqueEntryName(usedLower: Set<string>, fileName: string): string {
  const lower = fileName.toLowerCase();
  if (!usedLower.has(lower)) {
    usedLower.add(lower);
    return fileName;
  }
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  let suffix = 2;
  while (usedLower.has(`${stem}-${suffix}${ext}`.toLowerCase())) suffix += 1;
  const candidate = `${stem}-${suffix}${ext}`;
  usedLower.add(candidate.toLowerCase());
  return candidate;
}

/** Builds a ZIP with Markdown and HTML files for each conversation. */
export function buildConversationZip(
  details: readonly ConversationDetail[],
  generatedAt = new Date(),
): BulkExportResult {
  const entries: Record<string, Uint8Array> = {};
  const usedLower = new Set<string>(['readme.txt']);

  for (const detail of details) {
    const markdownName = uniqueEntryName(usedLower, conversationFileName(detail, 'md'));
    const htmlName = uniqueEntryName(usedLower, conversationFileName(detail, 'html'));
    entries[markdownName] = strToU8(conversationToMarkdown(detail));
    entries[htmlName] = strToU8(conversationToHtml(detail));
  }

  entries['README.txt'] = strToU8(
    [
      `Anexo for Gemini conversation export`,
      `Generated: ${generatedAt.toISOString()}`,
      `Conversations: ${details.length}`,
      '',
      'Each conversation includes a Markdown transcript and a self-contained HTML file.',
      'Anexo is an independent, MIT-licensed project and is not affiliated with Google.',
      '',
    ].join('\n'),
  );

  return {
    bytes: zipSync(entries, { level: 6 }),
    conversations: details.length,
    files: Object.keys(entries).length,
  };
}
