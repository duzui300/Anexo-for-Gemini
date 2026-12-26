import { useEffect, useMemo, useRef, useState } from 'react';
import { Map as MapIcon, Search, Trash2, X } from 'lucide-react';
import { cachedConversationRoute } from '@/gemini/conversation-cache';
import { buildConversationUrlForAccount } from '@/gemini/navigation';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import { useConversationDetail } from '@/features/conversations/hooks';
import { getLocale, t } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showUndoToast } from '@/stores/toast-store';
import { isValidReturnTarget } from '@/ui/use-dialog-focus';
import { jumpToMessage } from './jump';
import { setPendingJump } from './pending-jump';

type BookmarksFocusTarget = { kind: 'filter' } | { kind: 'bookmarkRow'; id: string | null };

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
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const bookmarkRowButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendingFocusRef = useRef<BookmarksFocusTarget | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);

  const requestFocus = (nextTarget: BookmarksFocusTarget) => {
    pendingFocusRef.current = nextTarget;
    setFocusSeq((current) => current + 1);
  };

  useEffect(() => {
    if (focusSeq === 0) return;
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;

    const candidates: Array<HTMLElement | null> =
      pending.kind === 'filter'
        ? [filterInputRef.current]
        : [
            pending.id ? (bookmarkRowButtonRefs.current[pending.id] ?? null) : null,
            filterInputRef.current,
          ];

    const destination = candidates.find(isValidReturnTarget);
    if (destination) {
      destination.focus();
    }
  }, [focusSeq]);

  const totalBookmarks = Object.keys(db.bookmarks).length;
  const scopedBookmarks = useMemo(() => {
    return Object.values(db.bookmarks)
      .filter((bookmark) => scope === 'all' || bookmark.conversationId === conversationId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [db.bookmarks, scope, conversationId]);
  const needle = query.trim().toLowerCase();
  const bookmarks = useMemo(() => {
    if (!needle) return scopedBookmarks;
    return scopedBookmarks.filter(
      (bookmark) =>
        bookmark.preview.toLowerCase().includes(needle) ||
        (bookmark.conversationTitle ?? '').toLowerCase().includes(needle),
    );
  }, [needle, scopedBookmarks]);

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
    await setPendingJump({
      conversationId: bookmark.conversationId,
      messageId: bookmark.messageId,
      messageIndex: bookmark.messageIndex,
      preview: bookmark.preview.slice(0, 2_000),
      role: bookmark.role,
    });
    const cachedRoute = await cachedConversationRoute(bookmark.conversationId);
    window.location.assign(
      buildConversationUrlForAccount(bookmark.conversationId, cachedRoute?.account, cachedRoute),
    );
  };

  const clearQuery = () => {
    setQuery('');
    requestFocus({ kind: 'filter' });
  };

  const remove = async (id: string) => {
    const removed = db.bookmarks[id];
    if (!removed) return;
    const index = bookmarks.findIndex((bookmark) => bookmark.id === id);
    const nextId =
      index >= 0 ? (bookmarks[index + 1]?.id ?? bookmarks[index - 1]?.id ?? null) : null;
    try {
      setError(null);
      await dispatchAndCommit({ kind: 'bookmark/remove', id });
      requestFocus({ kind: 'bookmarkRow', id: nextId });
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

      <div className="ax-inline ax-rail__toolbar">
        <div className="ax-rail__search-wrap">
          <Search className="ax-rail__search-icon" size={14} />
          <input
            ref={filterInputRef}
            className="ax-input ax-rail__search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('rail.bookmarksFilter')}
            aria-label={t('rail.bookmarksFilter')}
          />
          {query ? (
            <button
              type="button"
              className="ax-icon-btn ax-rail__search-clear"
              aria-label={t('rail.clearFilter')}
              title={t('rail.clearFilter')}
              onClick={clearQuery}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
      </div>

      {error ? <div className="ax-error">{error}</div> : null}

      {bookmarks.length === 0 ? (
        needle ? (
          <div className="ax-empty-state ax-empty-state--compact">
            <span>{t('rail.bookmarksNoMatch')}</span>
            <button type="button" className="ax-btn" onClick={clearQuery}>
              {t('rail.clearFilter')}
            </button>
          </div>
        ) : (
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
                  onClick={() =>
                    void updateSettings({ ui: { railTab: 'minimap', railOpen: true } })
                  }
                >
                  <MapIcon size={13} />
                  {t('rail.openMinimap')}
                </button>
              ) : null}
            </div>
          </div>
        )
      ) : null}

      <div className="ax-outline">
        {bookmarks.map((bookmark) => (
          <div key={bookmark.id} className="ax-outline-row" data-role={bookmark.role}>
            <button
              ref={(node) => {
                if (node) bookmarkRowButtonRefs.current[bookmark.id] = node;
                else delete bookmarkRowButtonRefs.current[bookmark.id];
              }}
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
