import { useMemo, useState } from 'react';
import { Map as MapIcon, Trash2 } from 'lucide-react';
import { cachedConversationRoute } from '@/gemini/conversation-cache';
import { buildConversationUrlForAccount } from '@/gemini/navigation';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import { useConversationDetail } from '@/features/conversations/hooks';
import { getLocale, t } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showUndoToast } from '@/stores/toast-store';
import { jumpToMessage } from './jump';

const PENDING_JUMP = 'anexo:pendingJump';

interface PendingJump {
  conversationId: string;
  messageId?: string | null;
  messageIndex: number;
  preview: string;
  role?: string | null;
}

function dateLabel(value: number): string {
  try {
    return new Date(value).toLocaleString(getLocale());
  } catch {
    return '';
  }
}

function preview(text: string, length = 180): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, length);
}

export function BookmarksPanel() {
  const conversationId = useCurrentConversationId();
  const detail = useConversationDetail(conversationId);
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [error, setError] = useState<string | null>(null);

  const totalBookmarks = Object.keys(db.bookmarks).length;
  const bookmarks = useMemo(() => {
    return Object.values(db.bookmarks)
      .filter((bookmark) => scope === 'all' || bookmark.conversationId === conversationId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [db.bookmarks, scope, conversationId]);

  const visibleCount = useMemo(
    () =>
      (detail.data?.messages ?? []).filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      ).length,
    [detail.data],
  );

  const open = async (bookmarkId: string) => {
    const bookmark = db.bookmarks[bookmarkId];
    if (!bookmark) return;
    if (bookmark.conversationId === conversationId) {
      await jumpToMessage({
        messageId: bookmark.messageId,
        index: bookmark.messageIndex,
        total: visibleCount || bookmark.messageIndex + 1,
        preview: bookmark.preview,
        role: bookmark.role,
      });
      return;
    }
    sessionStorage.setItem(
      PENDING_JUMP,
      JSON.stringify({
        conversationId: bookmark.conversationId,
        messageId: bookmark.messageId,
        messageIndex: bookmark.messageIndex,
        preview: bookmark.preview,
        role: bookmark.role,
      } satisfies PendingJump),
    );
    const cachedRoute = await cachedConversationRoute(bookmark.conversationId);
    window.location.assign(
      buildConversationUrlForAccount(bookmark.conversationId, cachedRoute?.account, cachedRoute),
    );
  };

  const remove = async (id: string) => {
    const removed = db.bookmarks[id];
    if (!removed) return;
    try {
      setError(null);
      await dispatchAndCommit({ kind: 'bookmark/remove', id });
      showUndoToast(t('toast.bookmarkDeleted'), () =>
        dispatchAndCommit({ kind: 'bookmark/add', bookmark: removed }).then(() => {}),
      );
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : String(removeError));
    }
  };

  return (
    <div className="ax-bookmarks">
      <div className="ax-inline ax-rail__toolbar">
        <button
          type="button"
          className="ax-subtab"
          data-active={scope === 'current'}
          onClick={() => setScope('current')}
        >
          {t('rail.currentChat')}
        </button>
        <button
          type="button"
          className="ax-subtab"
          data-active={scope === 'all'}
          onClick={() => setScope('all')}
        >
          {t('rail.all')}
        </button>
      </div>

      {error ? <div className="ax-error">{error}</div> : null}

      {bookmarks.length === 0 ? (
        <div className="ax-empty-state">
          <strong>
            {scope === 'all' ? t('rail.bookmarksAllEmpty') : t('rail.bookmarksEmpty')}
          </strong>
          <span>{t('rail.bookmarksHow')}</span>
          <div className="ax-inline">
            {scope === 'current' && totalBookmarks > 0 ? (
              <button type="button" className="ax-btn" onClick={() => setScope('all')}>
                {t('rail.viewAllBookmarks', { count: totalBookmarks })}
              </button>
            ) : null}
            {conversationId && settings.features.minimap ? (
              <button
                type="button"
                className="ax-btn ax-btn--primary"
                onClick={() => void updateSettings({ ui: { railTab: 'minimap', railOpen: true } })}
              >
                <MapIcon size={13} />
                {t('rail.openMinimap')}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="ax-outline">
        {bookmarks.map((bookmark) => (
          <div key={bookmark.id} className="ax-outline-row" data-role={bookmark.role}>
            <button
              type="button"
              className="ax-outline-row__main ax-outline-row__main--stacked"
              onClick={() => void open(bookmark.id)}
            >
              <span className="ax-outline-row__text">{preview(bookmark.preview)}</span>
              <span className="ax-outline-row__meta">
                {bookmark.conversationTitle || t('rail.untitled')} · {dateLabel(bookmark.createdAt)}
              </span>
            </button>
            <div className="ax-outline-row__actions">
              <button
                type="button"
                className="ax-icon-btn"
                title={t('common.delete')}
                aria-label={t('common.delete')}
                onClick={() => void remove(bookmark.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
