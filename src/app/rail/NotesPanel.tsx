import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { cachedConversationRoute } from '@/gemini/conversation-cache';
import { buildConversationUrlForAccount } from '@/gemini/navigation';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import { useConversationDetail } from '@/features/conversations/hooks';
import { newId } from '@/domain/id';
import { getLocale, t } from '@/i18n';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore } from '@/stores/db-store';
import { showUndoToast } from '@/stores/toast-store';
import { useUiStore, type NoteTarget } from '@/stores/ui-store';
import { jumpToMessage } from './jump';

const PENDING_JUMP = 'anexo:pendingJump';

interface PendingJump {
  conversationId: string;
  messageId?: string | null;
  messageIndex: number;
  preview: string;
  role?: string | null;
  passageAnchor?: boolean;
}

function preview(text: string, length = 160): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, length);
}

function dateLabel(value: number): string {
  try {
    return new Date(value).toLocaleString(getLocale());
  } catch {
    return '';
  }
}

export function NotesPanel() {
  const conversationId = useCurrentConversationId();
  const detail = useConversationDetail(conversationId);
  const db = useDbStore((state) => state.db);
  const storedNoteTarget = useUiStore((state) => state.noteTarget);
  const noteTarget =
    storedNoteTarget && storedNoteTarget.conversationId === conversationId
      ? storedNoteTarget
      : null;
  const closeNoteTarget = useUiStore((state) => state.closeNoteTarget);
  const [scope, setScope] = useState<'current' | 'all'>('current');
  const [query, setQuery] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const messages = useMemo(
    () =>
      (detail.data?.messages ?? []).filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      ),
    [detail.data],
  );

  const target: NoteTarget | null = useMemo(() => {
    if (noteTarget) {
      return {
        ...noteTarget,
        conversationTitle: noteTarget.conversationTitle?.slice(0, 300) ?? null,
        anchorText: noteTarget.anchorText?.slice(0, 2_000) ?? null,
      };
    }
    if (!conversationId || messages.length === 0) return null;
    const index = messages.length - 1;
    const message = messages[index]!;
    return {
      conversationId,
      conversationTitle: detail.data?.title ? detail.data.title.slice(0, 300) : null,
      messageId: message.id || null,
      messageIndex: index,
      role: message.role === 'user' ? 'user' : 'assistant',
      anchorText: message.text.slice(0, 2_000),
    };
  }, [noteTarget, conversationId, messages, detail.data]);

  useEffect(() => {
    setDraft('');
    setEditingId(null);
    setEditText('');
    setError(null);
    setComposerOpen(Boolean(noteTarget));
  }, [conversationId, noteTarget]);

  const totalNotes = Object.keys(db.notes).length;
  const scopedNotes = useMemo(
    () =>
      Object.values(db.notes)
        .filter((note) => scope === 'all' || note.conversationId === conversationId)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [db.notes, scope, conversationId],
  );
  const needle = query.trim().toLowerCase();
  const notes = useMemo(() => {
    if (!needle) return scopedNotes;
    return scopedNotes.filter(
      (note) =>
        note.text.toLowerCase().includes(needle) ||
        (note.anchorText ?? '').toLowerCase().includes(needle) ||
        (note.conversationTitle ?? '').toLowerCase().includes(needle),
    );
  }, [needle, scopedNotes]);

  const showComposer =
    Boolean(target) && (composerOpen || Boolean(noteTarget) || scopedNotes.length === 0);

  const save = async () => {
    const text = draft.trim().slice(0, 20_000);
    if (!text || !target) return;
    try {
      setError(null);
      await dispatchAndCommit({
        kind: 'note/add',
        note: {
          id: newId('note'),
          conversationId: target.conversationId,
          messageId: target.messageId,
          messageIndex: target.messageIndex,
          role: target.role,
          anchorText: target.anchorText,
          text,
          conversationTitle: target.conversationTitle,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          orphaned: false,
        },
      });
      setDraft('');
      setComposerOpen(false);
      closeNoteTarget();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  };

  const saveEdit = async (id: string) => {
    const text = editText.trim().slice(0, 20_000);
    if (!text) return;
    try {
      setError(null);
      await dispatchAndCommit({ kind: 'note/update', id, patch: { text } });
      setEditingId(null);
      setEditText('');
    } catch (editError) {
      setError(editError instanceof Error ? editError.message : String(editError));
    }
  };

  const remove = async (id: string) => {
    const removed = db.notes[id];
    if (!removed) return;
    try {
      setError(null);
      await dispatchAndCommit({ kind: 'note/remove', id });
      showUndoToast(t('toast.noteDeleted'), () =>
        dispatchAndCommit({ kind: 'note/add', note: removed }).then(() => {}),
      );
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : String(removeError));
    }
  };

  const onDraftKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void save();
    } else if (event.key === 'Escape' && (composerOpen || noteTarget)) {
      event.preventDefault();
      setComposerOpen(false);
      closeNoteTarget();
    }
  };

  const onEditKeyDown = (id: string, event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void saveEdit(id);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setEditingId(null);
      setEditText('');
    }
  };

  const open = async (noteId: string) => {
    const note = db.notes[noteId];
    if (!note) return;
    const anchor = note.anchorText ?? '';
    const passageAnchor = anchor.trim().length > 0;
    if (note.conversationId === conversationId) {
      await jumpToMessage({
        messageId: note.messageId,
        index: note.messageIndex,
        total: messages.length || note.messageIndex + 1,
        preview: anchor,
        role: note.role,
        ...(passageAnchor ? { passageAnchor: true } : {}),
      });
      return;
    }
    sessionStorage.setItem(
      PENDING_JUMP,
      JSON.stringify({
        conversationId: note.conversationId,
        messageId: note.messageId,
        messageIndex: note.messageIndex,
        preview: anchor,
        role: note.role,
        ...(passageAnchor ? { passageAnchor: true } : {}),
      } satisfies PendingJump),
    );
    const cachedRoute = await cachedConversationRoute(note.conversationId);
    window.location.assign(
      buildConversationUrlForAccount(note.conversationId, cachedRoute?.account, cachedRoute),
    );
  };

  return (
    <div className="ax-notes">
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
            className="ax-input ax-rail__search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('rail.notesFilter')}
            aria-label={t('rail.notesFilter')}
          />
          {query ? (
            <button
              type="button"
              className="ax-icon-btn ax-rail__search-clear"
              aria-label={t('rail.clearFilter')}
              title={t('rail.clearFilter')}
              onClick={() => setQuery('')}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
      </div>

      {error ? <div className="ax-error">{error}</div> : null}

      {target ? (
        showComposer ? (
          <div className="ax-note-editor">
            <div className="ax-note-editor__anchor">
              <span>{t('rail.noteOnMessage', { index: String(target.messageIndex + 1) })}</span>
              <span>{preview(target.anchorText ?? '', 120)}</span>
            </div>
            <textarea
              className="ax-input ax-note-editor__input"
              rows={3}
              maxLength={20_000}
              value={draft}
              autoFocus={composerOpen || Boolean(noteTarget)}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={onDraftKeyDown}
              placeholder={t('rail.notesPlaceholder')}
              aria-label={t('rail.notesPlaceholder')}
            />
            <div className="ax-inline">
              <button
                type="button"
                className="ax-btn ax-btn--primary"
                disabled={!draft.trim()}
                onClick={() => void save()}
              >
                {t('rail.addNote')}
              </button>
              {noteTarget || (composerOpen && scopedNotes.length > 0) ? (
                <button
                  type="button"
                  className="ax-btn"
                  onClick={() => {
                    setComposerOpen(false);
                    closeNoteTarget();
                  }}
                >
                  {t('common.cancel')}
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="ax-btn ax-notes__compose-trigger"
            onClick={() => setComposerOpen(true)}
          >
            <Plus size={13} />
            {t('rail.addNote')}
          </button>
        )
      ) : (
        <div className="ax-empty">{t('rail.notesNoTarget')}</div>
      )}

      {notes.length === 0 ? (
        needle ? (
          <div className="ax-empty-state ax-empty-state--compact">
            <span>{t('rail.notesNoMatch')}</span>
            <button type="button" className="ax-btn" onClick={() => setQuery('')}>
              {t('rail.clearFilter')}
            </button>
          </div>
        ) : (
          <div className="ax-empty-state ax-empty-state--compact">
            <span>{scope === 'all' ? t('rail.notesAllEmpty') : t('rail.notesEmpty')}</span>
            {scope === 'current' && totalNotes > 0 ? (
              <button type="button" className="ax-btn" onClick={() => setScope('all')}>
                {t('rail.viewAllNotes', { count: totalNotes })}
              </button>
            ) : null}
          </div>
        )
      ) : null}

      <div className="ax-outline">
        {notes.map((note) => (
          <div key={note.id} className="ax-note-row">
            {editingId === note.id ? (
              <>
                <textarea
                  className="ax-input ax-note-editor__input"
                  rows={3}
                  maxLength={20_000}
                  value={editText}
                  autoFocus
                  onChange={(event) => setEditText(event.target.value)}
                  onKeyDown={(event) => onEditKeyDown(note.id, event)}
                  aria-label={t('rail.notesPlaceholder')}
                />
                <div className="ax-inline">
                  <button
                    type="button"
                    className="ax-btn ax-btn--primary"
                    disabled={!editText.trim()}
                    onClick={() => void saveEdit(note.id)}
                  >
                    {t('common.save')}
                  </button>
                  <button
                    type="button"
                    className="ax-btn"
                    onClick={() => {
                      setEditingId(null);
                      setEditText('');
                    }}
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ax-outline-row__main ax-outline-row__main--stacked"
                  onClick={() => void open(note.id)}
                >
                  <span className="ax-outline-row__text">{preview(note.text, 240)}</span>
                  <span className="ax-outline-row__meta">
                    {note.conversationTitle || t('rail.untitled')} · #{note.messageIndex + 1} ·{' '}
                    {dateLabel(note.updatedAt)}
                  </span>
                  {note.anchorText ? (
                    <span className="ax-note-row__anchor">{preview(note.anchorText, 90)}</span>
                  ) : null}
                </button>
                <div className="ax-outline-row__actions">
                  <button
                    type="button"
                    className="ax-icon-btn"
                    title={t('rail.editNote')}
                    aria-label={t('rail.editNote')}
                    onClick={() => {
                      setEditingId(note.id);
                      setEditText(note.text);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="ax-icon-btn"
                    title={t('common.delete')}
                    aria-label={t('common.delete')}
                    onClick={() => void remove(note.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
