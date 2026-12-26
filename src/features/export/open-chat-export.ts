import {
  conversationFileName,
  conversationToHtml,
  conversationToMarkdown,
} from '@/domain/export-conversation';
import { getConversation } from '@/gemini/conversations';
import { getConversationId } from '@/gemini/selectors';
import { t } from '@/i18n';
import { request } from '@/platform/messaging';
import { useDbStore } from '@/stores/db-store';
import { showToast } from '@/stores/toast-store';
import { PrintBlockedError } from './print-html';

export type ExportFormat = 'md' | 'html' | 'pdf';

export interface ExportOpenConversationOptions {
  conversationId?: string | null;
  format: ExportFormat;
  includeAnnotations?: boolean;
  notifyToast?: boolean;
}

export type ExportOpenConversationResult =
  | { ok: true; format: ExportFormat; filename?: string }
  | {
      ok: false;
      reason: 'disabled' | 'no_conversation' | 'load_failed' | 'print_blocked' | 'failed';
      message: string;
    };

export async function exportOpenConversation(
  options: ExportOpenConversationOptions,
): Promise<ExportOpenConversationResult> {
  const { format, includeAnnotations = true, notifyToast = true } = options;
  const db = useDbStore.getState().db;

  if (!db.settings.features.export) {
    return { ok: false, reason: 'disabled', message: t('sidebar.exportFailed') };
  }

  const targetId = options.conversationId ?? getConversationId();
  if (!targetId) {
    const message = t('export.noConversation');
    if (notifyToast) showToast({ message, tone: 'error', durationMs: 3600 });
    return { ok: false, reason: 'no_conversation', message };
  }

  let detail;
  try {
    detail = await getConversation(targetId);
  } catch {
    const message = t('sidebar.exportFailed');
    if (notifyToast) showToast({ message, tone: 'error', durationMs: 3600 });
    return { ok: false, reason: 'load_failed', message };
  }

  if (!detail) {
    const message = t('sidebar.exportFailed');
    if (notifyToast) showToast({ message, tone: 'error', durationMs: 3600 });
    return { ok: false, reason: 'load_failed', message };
  }

  const notes = Object.values(db.notes).filter((note) => note.conversationId === detail.id);
  const bookmarks = Object.values(db.bookmarks).filter(
    (bookmark) => bookmark.conversationId === detail.id,
  );
  const exportOptions = { notes, bookmarks, includeAnnotations };

  try {
    if (format === 'md') {
      const filename = conversationFileName(detail, 'md');
      const markdown = conversationToMarkdown(detail, exportOptions);
      await request({
        type: 'export:download',
        payload: {
          filename,
          content: markdown,
          mime: 'text/markdown;charset=utf-8',
        },
      });
      if (notifyToast) {
        showToast({ message: t('export.markdownSuccess'), tone: 'success', durationMs: 2200 });
      }
      return { ok: true, format: 'md', filename };
    }

    if (format === 'html') {
      const filename = conversationFileName(detail, 'html');
      const html = conversationToHtml(detail, exportOptions);
      await request({
        type: 'export:download',
        payload: {
          filename,
          content: html,
          mime: 'text/html;charset=utf-8',
        },
      });
      if (notifyToast) {
        showToast({ message: t('export.htmlSuccess'), tone: 'success', durationMs: 2200 });
      }
      return { ok: true, format: 'html', filename };
    }

    const html = conversationToHtml(detail, exportOptions);
    try {
      await request({
        type: 'export:print',
        payload: {
          html,
          title: detail.title || undefined,
        },
      });
    } catch (printError) {
      throw new PrintBlockedError(
        printError instanceof Error ? printError.message : String(printError),
      );
    }
    return { ok: true, format: 'pdf' };
  } catch (error) {
    if (error instanceof PrintBlockedError) {
      const message = t('export.printBlocked');
      if (notifyToast) showToast({ message, tone: 'error', durationMs: 4200 });
      return { ok: false, reason: 'print_blocked', message };
    }
    const message = t('sidebar.exportFailed');
    if (notifyToast) showToast({ message, tone: 'error', durationMs: 3600 });
    return { ok: false, reason: 'failed', message };
  }
}
