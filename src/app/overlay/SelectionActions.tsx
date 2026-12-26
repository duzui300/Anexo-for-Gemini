import { useEffect, useRef, useState } from 'react';
import { Copy, Sparkles, StickyNote } from 'lucide-react';
import {
  getMessageId,
  getMessageNodes,
  getMessageRole,
  MESSAGE_SELECTOR,
} from '@/gemini/selectors';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { MessageRole } from '@/data/schema';
import { useConversationDetail } from '@/features/conversations/hooks';
import { t } from '@/i18n';
import { updateSettings } from '@/stores/actions';
import { useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { isTrustedUserEvent } from '@/ui/trusted-events';

interface SelectionSnapshot {
  text: string;
  top: number;
  left: number;
  messageId: string | null;
  messageIndex: number;
  role: MessageRole;
}

function elementFor(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function roleFrom(value: string | null): MessageRole {
  return value === 'user' || value === 'assistant' || value === 'system' || value === 'tool'
    ? value
    : 'unknown';
}

function messageHost(element: Element): HTMLElement | null {
  const direct = element.closest<HTMLElement>(MESSAGE_SELECTOR);
  if (direct) return direct;

  const container = element.closest<HTMLElement>('.conversation-container');
  if (!container) return null;

  const messages = getMessageNodes(container);
  return messages.find((node) => node.contains(element)) ?? null;
}

/**
 * A small toolbar for a text selection inside a Gemini message. The selection
 * is captured on pointer or keyboard release and the coordinates are frozen so
 * clicking a button cannot lose the anchor text.
 */
export function SelectionActions() {
  const settings = useSettings();
  const enabled = settings.features.selectionActions;
  const conversationId = useCurrentConversationId();
  const detail = useConversationDetail(enabled ? conversationId : null);
  const openNoteTarget = useUiStore((state) => state.openNoteTarget);
  const openPromptDraft = useUiStore((state) => state.openPromptDraft);
  const modalOpen = useUiStore(
    (state) =>
      state.commandCenterOpen ||
      state.boardOpen ||
      state.paletteOpen ||
      state.optimizerOpen ||
      state.promptPaletteOpen,
  );
  const [snapshot, setSnapshot] = useState<SelectionSnapshot | null>(null);
  const detailRef = useRef(detail.data);
  detailRef.current = detail.data;

  useEffect(() => {
    if (!enabled || modalOpen) {
      setSnapshot(null);
      return;
    }

    let timer = 0;
    const update = () => {
      timer = 0;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        setSnapshot(null);
        return;
      }

      const text = selection.toString().trim();
      if (text.length < 2 || !conversationId) {
        setSnapshot(null);
        return;
      }

      const range = selection.getRangeAt(0);
      const element = elementFor(range.commonAncestorContainer);
      if (!element) {
        setSnapshot(null);
        return;
      }

      const host = messageHost(element);
      if (!host) {
        setSnapshot(null);
        return;
      }

      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSnapshot(null);
        return;
      }

      const messageId = getMessageId(host);
      const messages = (detailRef.current?.messages ?? []).filter(
        (message) => message.role === 'user' || message.role === 'assistant',
      );
      const found = messageId ? messages.findIndex((message) => message.id === messageId) : -1;
      const domIndex = found >= 0 ? found : getMessageNodes().indexOf(host);
      const messageIndex = domIndex >= 0 ? domIndex : 0;
      const maxLeft = Math.max(90, window.innerWidth - 90);
      const top =
        rect.top < 54 ? Math.min(window.innerHeight - 44, rect.bottom + 8) : rect.top - 46;

      setSnapshot({
        text,
        top: Math.max(8, top),
        left: Math.min(Math.max(rect.left + rect.width / 2, 90), maxLeft),
        messageId,
        messageIndex,
        role: roleFrom(getMessageRole(host)),
      });
    };

    const schedule = () => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(update, 120);
    };
    const scheduleOnTrustedEvent = (event: Event) => {
      if (!isTrustedUserEvent(event)) return;
      schedule();
    };
    const hide = () => setSnapshot(null);

    document.addEventListener('selectionchange', schedule);
    document.addEventListener('pointerup', scheduleOnTrustedEvent, true);
    document.addEventListener('keyup', scheduleOnTrustedEvent, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);

    return () => {
      if (timer) window.clearTimeout(timer);
      document.removeEventListener('selectionchange', schedule);
      document.removeEventListener('pointerup', scheduleOnTrustedEvent, true);
      document.removeEventListener('keyup', scheduleOnTrustedEvent, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [conversationId, enabled, modalOpen]);

  useEffect(() => {
    if (!snapshot) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.key !== 'Escape') return;
      // Dismiss only the toolbar. Without this the organizer behind it would
      // also close on the same Escape.
      event.preventDefault();
      event.stopPropagation();
      window.getSelection()?.removeAllRanges();
      setSnapshot(null);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [snapshot]);

  if (!enabled || !snapshot) return null;

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges();
    setSnapshot(null);
  };

  const addNote = () => {
    if (!conversationId) return;
    openNoteTarget({
      conversationId,
      conversationTitle: detail.data?.title ?? null,
      messageId: snapshot.messageId,
      messageIndex: snapshot.messageIndex,
      role: snapshot.role,
      anchorText: snapshot.text.slice(0, 2_000),
    });
    void updateSettings({ ui: { railTab: 'notes', railOpen: true } }).catch(() => {});
    clearSelection();
  };

  const savePrompt = () => {
    const label =
      snapshot.text.replace(/\s+/g, ' ').trim().slice(0, 60) || t('selection.promptLabel');
    openPromptDraft({ label, content: snapshot.text });
    clearSelection();
  };

  const copy = () => {
    void navigator.clipboard.writeText(snapshot.text).catch(() => {});
    clearSelection();
  };

  return (
    <div
      className="ax-selection-actions"
      style={{ top: snapshot.top, left: snapshot.left }}
      role="toolbar"
      aria-label={t('selection.title')}
      onMouseDown={(event) => event.preventDefault()}
    >
      {settings.features.rightRail && settings.features.notes ? (
        <button type="button" onClick={addNote}>
          <StickyNote size={13} />
          {t('selection.note')}
        </button>
      ) : null}
      {settings.features.promptLibrary ? (
        <button type="button" onClick={savePrompt}>
          <Sparkles size={13} />
          {t('selection.prompt')}
        </button>
      ) : null}
      <button type="button" onClick={copy}>
        <Copy size={13} />
        {t('selection.copy')}
      </button>
    </div>
  );
}
