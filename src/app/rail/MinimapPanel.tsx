import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Bookmark, BookmarkCheck, Code2, StickyNote } from 'lucide-react';
import type { ConversationMessage } from '@/types/conversation';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import { useConversationDetail } from '@/features/conversations/hooks';
import { newId } from '@/domain/id';
import { t } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { jumpToMessage } from './jump';
import { hasPromptMessages, resolveMinimapDepth } from './minimap-depth';

const MINIMAP_LIST_ID = 'ax-minimap-list';

function minimapOptionId(pos: number): string {
  return `ax-minimap-option-${pos}`;
}

function preview(text: string, length = 140): string {
  return text
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, length);
}

function roleOf(message: ConversationMessage): 'user' | 'assistant' {
  return message.role === 'user' ? 'user' : 'assistant';
}

export function MinimapPanel() {
  const conversationId = useCurrentConversationId();
  const detail = useConversationDetail(conversationId);
  const settings = useSettings();
  const db = useDbStore((state) => state.db);
  const openNoteTarget = useUiStore((state) => state.openNoteTarget);
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQuery('');
    setError(null);
    setFocusedIndex(0);
  }, [conversationId]);

  const messages = useMemo(
    () =>
      (detail.data?.messages ?? []).filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      ),
    [detail.data],
  );
  const previews = useMemo(
    () =>
      messages.map((message) => ({
        short: preview(message.text),
        title: preview(message.text, 300),
      })),
    [messages],
  );
  const title = detail.data?.title ?? null;
  const depth = resolveMinimapDepth(settings.ui.minimapDepth, messages);
  const hasPrompts = hasPromptMessages(messages);

  const bookmarksByKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const bookmark of Object.values(db.bookmarks)) {
      if (bookmark.conversationId !== conversationId) continue;
      map.set(bookmark.messageId ?? `index:${bookmark.messageIndex}`, bookmark.id);
    }
    return map;
  }, [db.bookmarks, conversationId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return messages
      .map((message, index) => ({ message, index }))
      .filter(({ message, index }) => {
        if (depth === 'prompts' && message.role !== 'user') return false;
        if (
          settings.ui.minimapCodeOnly &&
          !(message.hasCode || /```|\bcode\b/i.test(message.text))
        ) {
          return false;
        }
        if (!needle) return true;
        return `${index + 1} ${message.text}`.toLowerCase().includes(needle);
      });
  }, [messages, query, depth, settings.ui.minimapCodeOnly]);

  const bookmarkKey = (message: ConversationMessage, index: number): string =>
    message.id || `index:${index}`;

  const toggleBookmark = async (message: ConversationMessage, index: number) => {
    if (!conversationId) return;
    const key = bookmarkKey(message, index);
    const existing = bookmarksByKey.get(key) ?? bookmarksByKey.get(`index:${index}`);
    try {
      setError(null);
      if (existing) {
        await dispatchAndCommit({ kind: 'bookmark/remove', id: existing });
        return;
      }
      await dispatchAndCommit({
        kind: 'bookmark/add',
        bookmark: {
          id: newId('bookmark'),
          conversationId,
          messageId: message.id || null,
          messageIndex: index,
          role: roleOf(message),
          preview: message.text.slice(0, 500),
          conversationTitle: title ? title.slice(0, 300) : null,
          createdAt: Date.now(),
        },
      });
    } catch (bookmarkError) {
      setError(bookmarkError instanceof Error ? bookmarkError.message : String(bookmarkError));
    }
  };

  const addNote = (message: ConversationMessage, index: number) => {
    if (!conversationId) return;
    openNoteTarget({
      conversationId,
      conversationTitle: title,
      messageId: message.id || null,
      messageIndex: index,
      role: roleOf(message),
      anchorText: message.text.slice(0, 2_000),
    });
    void updateSettings({ ui: { railTab: 'notes', railOpen: true } }).catch(() => {});
  };

  useEffect(() => {
    setFocusedIndex((current) => {
      if (filtered.length === 0) return 0;
      return Math.min(current, filtered.length - 1);
    });
  }, [filtered.length]);

  const hasActiveFilters =
    query.trim().length > 0 || depth !== 'all' || settings.ui.minimapCodeOnly;

  const clearFilters = () => {
    setQuery('');
    void updateSettings({ ui: { minimapDepth: 'all', minimapCodeOnly: false } }).catch(() => {});
  };

  const safeFocusedIndex = filtered.length === 0 ? 0 : Math.min(focusedIndex, filtered.length - 1);

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (filtered.length === 0) return;
    const isInput = event.target instanceof HTMLInputElement;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const isInList =
      target !== null && listRef.current !== null && listRef.current.contains(target);
    const hasModifier = event.altKey || event.ctrlKey || event.metaKey;

    if (event.key === 'ArrowDown' || (!isInput && !hasModifier && event.key === 'j')) {
      event.preventDefault();
      const next = Math.min(filtered.length - 1, safeFocusedIndex + 1);
      setFocusedIndex(next);
      const row = listRef.current?.querySelector<HTMLElement>(`[data-minimap-pos="${next}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      if (isInList) {
        row?.querySelector<HTMLButtonElement>('.ax-outline-row__main')?.focus();
      }
      return;
    }
    if (event.key === 'ArrowUp' || (!isInput && !hasModifier && event.key === 'k')) {
      event.preventDefault();
      const next = Math.max(0, safeFocusedIndex - 1);
      setFocusedIndex(next);
      const row = listRef.current?.querySelector<HTMLElement>(`[data-minimap-pos="${next}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      if (isInList) {
        row?.querySelector<HTMLButtonElement>('.ax-outline-row__main')?.focus();
      }
      return;
    }
    if (event.key === 'Enter') {
      if (event.nativeEvent.isComposing) return;
      if (!isInput && event.target !== event.currentTarget) return;
      const item = filtered[safeFocusedIndex];
      if (!item) return;
      event.preventDefault();
      void jumpToMessage({
        messageId: item.message.id,
        index: item.index,
        total: messages.length,
        preview: item.message.text,
        role: roleOf(item.message),
      });
      return;
    }
    if (
      !isInput &&
      !hasModifier &&
      event.key.toLowerCase() === 'b' &&
      settings.features.bookmarks
    ) {
      const item = filtered[safeFocusedIndex];
      if (!item) return;
      event.preventDefault();
      void toggleBookmark(item.message, item.index);
    }
  };

  if (!conversationId) {
    return <div className="ax-empty">{t('rail.minimapEmpty')}</div>;
  }

  return (
    <div className="ax-minimap" tabIndex={-1} onKeyDown={onPanelKeyDown}>
      <div className="ax-inline ax-rail__toolbar">
        <input
          className="ax-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('rail.filter')}
          aria-label={t('rail.filter')}
          aria-controls={MINIMAP_LIST_ID}
          aria-activedescendant={
            filtered[safeFocusedIndex] ? minimapOptionId(safeFocusedIndex) : undefined
          }
        />
      </div>

      <div className="ax-inline ax-rail__toolbar">
        <button
          type="button"
          className="ax-subtab"
          data-active={depth === 'prompts'}
          disabled={!hasPrompts}
          title={hasPrompts ? undefined : t('rail.noPrompts')}
          onClick={() => void updateSettings({ ui: { minimapDepth: 'prompts' } })}
        >
          {t('rail.viewPrompts')}
        </button>
        <button
          type="button"
          className="ax-subtab"
          data-active={depth === 'all'}
          onClick={() => void updateSettings({ ui: { minimapDepth: 'all' } })}
        >
          {t('rail.all')}
        </button>
        <button
          type="button"
          className="ax-subtab"
          data-active={settings.ui.minimapCodeOnly}
          onClick={() =>
            void updateSettings({ ui: { minimapCodeOnly: !settings.ui.minimapCodeOnly } })
          }
        >
          <Code2 size={12} />
          {t('rail.code')}
        </button>
      </div>

      {detail.isLoading ? (
        <div className="ax-skeleton-list" aria-label={t('rail.minimapLoading')}>
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="ax-skeleton-row" />
          ))}
        </div>
      ) : null}
      {detail.error ? (
        <div className="ax-error ax-inline">
          <span>{detail.error instanceof Error ? detail.error.message : String(detail.error)}</span>
          <button type="button" className="ax-btn" onClick={() => void detail.refetch()}>
            {t('sidebar.retry')}
          </button>
        </div>
      ) : null}
      {error ? <div className="ax-error">{error}</div> : null}

      {!detail.isLoading && !detail.error && filtered.length === 0 ? (
        <div className="ax-empty-state ax-empty-state--compact">
          <span>{t('rail.minimapHint')}</span>
          {hasActiveFilters ? (
            <button type="button" className="ax-btn" onClick={clearFilters}>
              {t('rail.clearFilters')}
            </button>
          ) : null}
        </div>
      ) : null}

      <div ref={listRef} id={MINIMAP_LIST_ID} className="ax-outline">
        {filtered.map(({ message, index }, pos) => {
          const key = bookmarkKey(message, index);
          const bookmarked = bookmarksByKey.has(key) || bookmarksByKey.has(`index:${index}`);
          const role = roleOf(message);
          return (
            <div
              key={`${message.id || index}`}
              id={minimapOptionId(pos)}
              className="ax-outline-row"
              data-role={role}
              data-minimap-pos={pos}
              data-focused={pos === safeFocusedIndex}
              onMouseEnter={() => setFocusedIndex(pos)}
            >
              <button
                type="button"
                className="ax-outline-row__main"
                title={previews[index]?.title ?? ''}
                onFocus={() => setFocusedIndex(pos)}
                onClick={() =>
                  void jumpToMessage({
                    messageId: message.id,
                    index,
                    total: messages.length,
                    preview: message.text,
                    role,
                  })
                }
              >
                <span className="ax-outline-row__index">{index + 1}</span>
                <span className="ax-outline-row__text">{previews[index]?.short ?? ''}</span>
              </button>
              {settings.features.bookmarks || settings.features.notes ? (
                <div className="ax-outline-row__actions">
                  {settings.features.bookmarks ? (
                    <button
                      type="button"
                      className="ax-icon-btn"
                      title={bookmarked ? t('rail.removeBookmark') : t('rail.addBookmark')}
                      aria-label={bookmarked ? t('rail.removeBookmark') : t('rail.addBookmark')}
                      onFocus={() => setFocusedIndex(pos)}
                      onClick={() => void toggleBookmark(message, index)}
                    >
                      {bookmarked ? <BookmarkCheck size={13} /> : <Bookmark size={13} />}
                    </button>
                  ) : null}
                  {settings.features.notes ? (
                    <button
                      type="button"
                      className="ax-icon-btn"
                      title={t('rail.addNote')}
                      aria-label={t('rail.addNote')}
                      onFocus={() => setFocusedIndex(pos)}
                      onClick={() => addNote(message, index)}
                    >
                      <StickyNote size={13} />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {filtered.length > 0 ? (
        <div className="ax-rail__hint">
          <kbd className="ax-kbd">↑↓</kbd>
          <span>{t('rail.minimapKeys')}</span>
        </div>
      ) : null}
    </div>
  );
}
