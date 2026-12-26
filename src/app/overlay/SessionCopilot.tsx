import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowUp, Check, RotateCcw, Sparkles, Square, Undo2, X } from 'lucide-react';
import type { SessionAgentSnapshot } from '@/ai/types';
import { useAiStream } from '@/ai/use-ai-stream';
import type { Folder } from '@/data/schema';
import {
  compileSessionAgentActions,
  extractSessionAgentResponse,
  stripStreamingAgentTags,
  type CompiledSessionAgentPlan,
  type CompiledSessionAgentPreviewItem,
  type SessionAgentAction,
} from '@/domain/session-agent-actions';
import { t } from '@/i18n';
import { request } from '@/platform/messaging';
import { STORAGE_PREFIX, getLocal, removeLocal, setLocal } from '@/platform/storage';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showToast, showUndoToast, useToastStore } from '@/stores/toast-store';
import type { ConversationSummary } from '@/types/conversation';
import { Markdown } from '@/ui/Markdown';
import { isValidReturnTarget } from '@/ui/use-dialog-focus';

export function getCopilotUndoStorageKey(): string {
  return `${STORAGE_PREFIX}copilot-last-undo`;
}

interface CopilotUndoSnapshot {
  folders: Record<string, Folder>;
  conversationFolders: Record<string, string>;
}

interface DurableCopilotUndo extends CopilotUndoSnapshot {
  summary: string;
  savedAt: number;
}

interface CopilotPendingPlan {
  actions: SessionAgentAction[];
  plan: CompiledSessionAgentPlan;
  summary: string;
  status: 'pending' | 'applied' | 'discarded';
}

interface CopilotReceipt {
  summary: string;
  undoSnapshot?: CopilotUndoSnapshot;
  undone?: boolean;
  undoToastId?: number;
}

interface CopilotMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  pendingPlan?: CopilotPendingPlan;
  receipt?: CopilotReceipt;
}

interface LastCopilotRequest {
  instruction: string;
  snapshot: SessionAgentSnapshot;
  history: { role: 'user' | 'assistant'; content: string }[];
}

export interface SessionCopilotProps {
  conversations: ConversationSummary[];
  noteCounts: Map<string, number>;
  bookmarkCounts: Map<string, number>;
  activeConversationId: string | null;
  onClose: () => void;
}

const STARTERS = [
  'copilot.starterOrganize',
  'copilot.starterCleanup',
  'copilot.starterCoding',
] as const;

let nextMessageId = 1;
let latestCopilotUndoToastId: number | null = null;
const durableUndoListeners = new Set<(value: DurableCopilotUndo | null) => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidDurableUndo(value: unknown): value is DurableCopilotUndo {
  if (!isRecord(value)) return false;
  return (
    typeof value.summary === 'string' &&
    typeof value.savedAt === 'number' &&
    Number.isFinite(value.savedAt) &&
    isRecord(value.folders) &&
    isRecord(value.conversationFolders)
  );
}

function notifyDurableUndo(value: DurableCopilotUndo | null): void {
  for (const listener of durableUndoListeners) {
    listener(value);
  }
}

async function loadDurableUndo(): Promise<DurableCopilotUndo | null> {
  try {
    const stored = await getLocal<unknown>(getCopilotUndoStorageKey());
    return isValidDurableUndo(stored) ? stored : null;
  } catch {
    return null;
  }
}

async function saveDurableUndo(value: DurableCopilotUndo): Promise<void> {
  try {
    await setLocal(getCopilotUndoStorageKey(), value);
  } catch {
    // Best-effort persistence; in-memory undo still works.
  }
}

async function clearDurableUndo(): Promise<void> {
  notifyDurableUndo(null);
  try {
    await removeLocal(getCopilotUndoStorageKey());
  } catch {
    // Best-effort cleanup.
  }
}

function formatPlanSummary(plan: CompiledSessionAgentPlan): string {
  const parts: string[] = [];
  if (plan.foldersCreated > 0) {
    parts.push(t('copilot.receiptCreated', { count: plan.foldersCreated }));
  }
  if (plan.foldersUpdated > 0) {
    parts.push(t('copilot.receiptUpdated', { count: plan.foldersUpdated }));
  }
  if (plan.foldersDeleted > 0) {
    parts.push(t('copilot.receiptDeleted', { count: plan.foldersDeleted }));
  }
  if (plan.conversationsMoved > 0) {
    parts.push(t('copilot.receiptMoved', { count: plan.conversationsMoved }));
  }
  if (plan.conversationsUnfiled > 0) {
    parts.push(t('copilot.receiptUnfiled', { count: plan.conversationsUnfiled }));
  }
  return parts.join(' · ');
}

function formatPreviewItem(item: CompiledSessionAgentPreviewItem): string {
  switch (item.kind) {
    case 'create_folder':
      if (item.parentName && item.conversationCount > 0) {
        return t('copilot.previewCreateFolderInWithChats', {
          name: item.folderName,
          parent: item.parentName,
          count: item.conversationCount,
        });
      }
      if (item.parentName) {
        return t('copilot.previewCreateFolderIn', {
          name: item.folderName,
          parent: item.parentName,
        });
      }
      if (item.conversationCount > 0) {
        return t('copilot.previewCreateFolderWithChats', {
          name: item.folderName,
          count: item.conversationCount,
        });
      }
      return t('copilot.previewCreateFolder', { name: item.folderName });

    case 'rename_folder':
      return t('copilot.previewRenameFolder', { from: item.fromName, to: item.toName });

    case 'recolor_folder':
      return t('copilot.previewRecolorFolder', { name: item.folderName });

    case 'move_folder':
      return item.parentName
        ? t('copilot.previewMoveFolder', { name: item.folderName, parent: item.parentName })
        : t('copilot.previewMoveFolderRoot', { name: item.folderName });

    case 'delete_folder':
      if (item.descendantFolderCount > 0) {
        if (item.affectedConversationCount > 0 && item.reassignToName) {
          return t('copilot.previewDeleteFolderCascadeReassign', {
            name: item.folderName,
            descendants: item.descendantFolderCount,
            chats: item.affectedConversationCount,
            target: item.reassignToName,
          });
        }
        if (item.affectedConversationCount > 0) {
          return t('copilot.previewDeleteFolderCascadeUnfile', {
            name: item.folderName,
            descendants: item.descendantFolderCount,
            chats: item.affectedConversationCount,
          });
        }
        return t('copilot.previewDeleteFolderCascade', {
          name: item.folderName,
          descendants: item.descendantFolderCount,
        });
      }
      if (item.affectedConversationCount > 0 && item.reassignToName) {
        return t('copilot.previewDeleteFolderReassign', {
          name: item.folderName,
          chats: item.affectedConversationCount,
          target: item.reassignToName,
        });
      }
      if (item.affectedConversationCount > 0) {
        return t('copilot.previewDeleteFolderUnfile', {
          name: item.folderName,
          chats: item.affectedConversationCount,
        });
      }
      return t('copilot.previewDeleteFolder', { name: item.folderName });

    case 'move_conversations':
      return t('copilot.previewMoveConversations', {
        count: item.conversationCount,
        folder: item.folderName,
      });

    case 'unfile_conversations':
      return t('copilot.previewUnfileConversations', { count: item.conversationCount });

    default: {
      const _exhaustive: never = item;
      return String(_exhaustive);
    }
  }
}

export function SessionCopilot({
  conversations,
  noteCounts,
  bookmarkCounts,
  activeConversationId,
  onClose,
}: SessionCopilotProps) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const enabled = settings.ai.enabled;
  const stream = useAiStream();

  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [input, setInput] = useState('');
  const [applying, setApplying] = useState(false);
  const [persistedUndo, setPersistedUndo] = useState<DurableCopilotUndo | null>(null);

  const pendingRef = useRef(false);
  const lastRequestRef = useRef<LastCopilotRequest | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);
  const setupButtonRef = useRef<HTMLButtonElement>(null);
  const initialEnabledRef = useRef(enabled);
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;

  useEffect(() => {
    const target = initialEnabledRef.current ? composerInputRef.current : setupButtonRef.current;
    if (isValidReturnTarget(target)) {
      target.focus();
    }
  }, []);

  const unfiledCount = useMemo(
    () =>
      conversations.reduce(
        (count, conv) => (db.conversationFolders[conv.id] ? count : count + 1),
        0,
      ),
    [conversations, db.conversationFolders],
  );

  useEffect(() => {
    let cancelled = false;
    const listener = (next: DurableCopilotUndo | null) => {
      if (!cancelled) setPersistedUndo(next);
    };
    durableUndoListeners.add(listener);

    void loadDurableUndo().then((stored) => {
      if (!cancelled && stored) {
        setPersistedUndo(stored);
      }
    });

    return () => {
      cancelled = true;
      durableUndoListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, stream.text]);

  useEffect(() => {
    if (stream.status !== 'done' || !pendingRef.current) return;
    pendingRef.current = false;

    const extracted = extractSessionAgentResponse(stream.text);
    const liveDb = useDbStore.getState().db;
    const knownIds = new Set(conversationsRef.current.map((conv) => conv.id));
    const plan =
      extracted.actions.length > 0
        ? compileSessionAgentActions(extracted.actions, liveDb, knownIds)
        : null;

    if (plan && plan.commands.length > 0) {
      const summary = formatPlanSummary(plan);
      const messageId = nextMessageId++;
      setMessages((prev) => [
        ...prev,
        {
          id: messageId,
          role: 'assistant',
          content: extracted.cleanAnswer || summary,
          pendingPlan: {
            actions: extracted.actions,
            plan,
            summary,
            status: 'pending',
          },
        },
      ]);
      return;
    }

    const content = extracted.cleanAnswer || stream.text.trim();
    if (content) {
      setMessages((prev) => [...prev, { id: nextMessageId++, role: 'assistant', content }]);
    }
  }, [stream.status, stream.text]);

  const buildSnapshot = (): SessionAgentSnapshot => {
    const liveDb = useDbStore.getState().db;
    return {
      folders: Object.values(liveDb.folders).map((folder) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId,
        color: folder.color,
      })),
      conversations: conversations.map((conv) => ({
        id: conv.id,
        title: conv.title,
        folderId: liveDb.conversationFolders[conv.id] ?? null,
        noteCount: noteCounts.get(conv.id) ?? 0,
        bookmarkCount: bookmarkCounts.get(conv.id) ?? 0,
      })),
      activeConversationId,
      totalLoaded: conversations.length,
    };
  };

  const start = (req: LastCopilotRequest) => {
    lastRequestRef.current = req;
    pendingRef.current = true;
    stream.start({
      kind: 'sessionAgent',
      instruction: req.instruction,
      snapshot: req.snapshot,
      history: req.history,
    });
  };

  const send = (value = input) => {
    const text = value.trim();
    if (!text || applying || stream.status === 'streaming') return;
    const history = messages.slice(-6).map(({ role, content }) => ({ role, content }));
    const snapshot = buildSnapshot();

    setInput('');
    stream.reset();
    setMessages((prev) => [...prev, { id: nextMessageId++, role: 'user', content: text }]);
    start({ instruction: text, snapshot, history });
  };

  const handleApplyPlan = async (messageId: number, actions: readonly SessionAgentAction[]) => {
    if (applying) return;

    const liveDb = useDbStore.getState().db;
    const knownIds = new Set(conversationsRef.current.map((conv) => conv.id));
    const freshPlan = compileSessionAgentActions(actions, liveDb, knownIds);

    if (freshPlan.commands.length === 0) {
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId && msg.pendingPlan
            ? { ...msg, pendingPlan: { ...msg.pendingPlan, status: 'discarded' } }
            : msg,
        ),
      );
      showToast({ message: t('copilot.planNoChanges'), tone: 'default', durationMs: 3200 });
      return;
    }

    const undoSnapshot: CopilotUndoSnapshot = {
      folders: structuredClone(liveDb.folders),
      conversationFolders: structuredClone(liveDb.conversationFolders),
    };
    const summary = formatPlanSummary(freshPlan);

    setApplying(true);
    try {
      await dispatchAndCommit({ kind: 'batch/apply', commands: freshPlan.commands });
      await saveDurableUndo({
        summary,
        savedAt: Date.now(),
        folders: undoSnapshot.folders,
        conversationFolders: undoSnapshot.conversationFolders,
      });
      setPersistedUndo(null);

      const toastId = showUndoToast(summary, async () => {
        await dispatchAndCommit({
          kind: 'organization/restore',
          folders: undoSnapshot.folders,
          conversationFolders: undoSnapshot.conversationFolders,
        });
        if (latestCopilotUndoToastId === toastId) {
          latestCopilotUndoToastId = null;
        }
        await clearDurableUndo();
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === messageId && msg.receipt
              ? { ...msg, receipt: { ...msg.receipt, undone: true } }
              : msg,
          ),
        );
      });
      latestCopilotUndoToastId = toastId;

      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId && msg.pendingPlan
            ? {
                ...msg,
                pendingPlan: {
                  ...msg.pendingPlan,
                  plan: freshPlan,
                  summary,
                  status: 'applied',
                },
                receipt: { summary, undoSnapshot, undoToastId: toastId },
              }
            : msg,
        ),
      );
    } catch {
      showToast({ message: t('copilot.applyFailed'), tone: 'error' });
    } finally {
      setApplying(false);
    }
  };

  const handleDiscardPlan = (messageId: number) => {
    if (applying) return;
    setMessages((prev) =>
      prev.map((msg) =>
        msg.id === messageId && msg.pendingPlan
          ? { ...msg, pendingPlan: { ...msg.pendingPlan, status: 'discarded' } }
          : msg,
      ),
    );
  };

  const handleUndo = async (
    messageId: number,
    undoSnapshot: CopilotUndoSnapshot,
    undoToastId?: number,
  ) => {
    try {
      await dispatchAndCommit({
        kind: 'organization/restore',
        folders: undoSnapshot.folders,
        conversationFolders: undoSnapshot.conversationFolders,
      });
      if (undoToastId !== undefined) {
        useToastStore.getState().takeUndo(undoToastId);
        if (latestCopilotUndoToastId === undoToastId) {
          latestCopilotUndoToastId = null;
        }
      }
      await clearDurableUndo();
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id === messageId && msg.receipt
            ? { ...msg, receipt: { ...msg.receipt, undone: true } }
            : msg,
        ),
      );
      showToast({ message: t('toast.restored'), tone: 'success', durationMs: 2200 });
    } catch {
      showToast({ message: t('toast.undoFailed'), tone: 'error', durationMs: 3600 });
    }
  };

  const handleDurableUndo = async () => {
    if (!persistedUndo || applying) return;
    try {
      await dispatchAndCommit({
        kind: 'organization/restore',
        folders: persistedUndo.folders,
        conversationFolders: persistedUndo.conversationFolders,
      });
      if (latestCopilotUndoToastId !== null) {
        useToastStore.getState().takeUndo(latestCopilotUndoToastId);
        latestCopilotUndoToastId = null;
      }
      await clearDurableUndo();
      setMessages((prev) =>
        prev.map((msg) =>
          msg.receipt && !msg.receipt.undone
            ? { ...msg, receipt: { ...msg.receipt, undone: true } }
            : msg,
        ),
      );
      showToast({ message: t('toast.restored'), tone: 'success', durationMs: 2200 });
    } catch {
      showToast({ message: t('toast.undoFailed'), tone: 'error', durationMs: 3600 });
    }
  };

  const clearThread = () => {
    stream.cancel();
    stream.reset();
    pendingRef.current = false;
    lastRequestRef.current = null;
    setMessages([]);
    void loadDurableUndo().then((stored) => {
      if (stored) setPersistedUndo(stored);
    });
  };

  const stop = () => {
    const partial = stripStreamingAgentTags(stream.text);
    stream.cancel();
    pendingRef.current = false;
    if (partial) {
      setMessages((prev) => [
        ...prev,
        { id: nextMessageId++, role: 'assistant', content: partial },
      ]);
    }
  };

  const retry = () => {
    const last = lastRequestRef.current;
    if (last) start(last);
  };

  const visibleStreamText =
    stream.status === 'streaming' ? stripStreamingAgentTags(stream.text) : '';

  return (
    <aside className="ax-board__copilot" aria-label={t('copilot.title')}>
      <div className="ax-copilot__header">
        <div className="ax-copilot__title-wrap">
          <Sparkles size={15} className="ax-copilot__icon" />
          <span className="ax-copilot__title">{t('copilot.title')}</span>
        </div>
        <div className="ax-copilot__actions">
          {messages.length > 0 ? (
            <button
              type="button"
              className="ax-copilot__clear"
              onClick={clearThread}
              title={t('sidechat.clear')}
            >
              {t('sidechat.clear')}
            </button>
          ) : null}
          <button
            type="button"
            className="ax-icon-btn"
            aria-label={t('common.close')}
            title={t('common.close')}
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="ax-copilot__meta">
        <span>
          {t('copilot.scopeMeta', { total: conversations.length, unfiled: unfiledCount })}
        </span>
      </div>

      {persistedUndo ? (
        <div className="ax-copilot__durable-undo">
          <div className="ax-copilot__durable-undo-body">
            <span className="ax-copilot__durable-undo-title">{t('copilot.durableUndoTitle')}</span>
            <span className="ax-copilot__durable-undo-summary">{persistedUndo.summary}</span>
          </div>
          <button
            type="button"
            className="ax-copilot__undo ax-copilot__durable-undo-btn"
            disabled={applying}
            onClick={() => void handleDurableUndo()}
          >
            <Undo2 size={12} />
            <span>{t('toast.undo')}</span>
          </button>
        </div>
      ) : null}

      {!enabled ? (
        <div className="ax-copilot__setup">
          <p className="ax-empty">{t('copilot.configure')}</p>
          <button
            ref={setupButtonRef}
            type="button"
            className="ax-btn"
            onClick={() => void request({ type: 'ui:openOptions' }).catch(() => {})}
          >
            {t('sidechat.openSettings')}
          </button>
        </div>
      ) : (
        <>
          <div className="ax-copilot__messages">
            {messages.length === 0 && stream.status !== 'streaming' ? (
              <div className="ax-copilot__empty">
                <p className="ax-copilot__intro">{t('copilot.empty')}</p>
                <div className="ax-copilot__starters">
                  {STARTERS.map((key) => {
                    const promptText = t(key);
                    return (
                      <button
                        key={key}
                        type="button"
                        className="ax-copilot__starter"
                        disabled={conversations.length === 0}
                        onClick={() => send(promptText)}
                      >
                        {promptText}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {messages.map((message) => (
              <div key={message.id} className="ax-copilot__turn" data-role={message.role}>
                {message.role === 'user' ? (
                  <div className="ax-copilot__bubble ax-copilot__bubble--user">
                    {message.content}
                  </div>
                ) : (
                  <div className="ax-copilot__bubble ax-copilot__bubble--assistant">
                    <Markdown text={message.content} />
                    {message.pendingPlan && message.pendingPlan.status === 'pending' ? (
                      <div
                        className="ax-copilot__plan"
                        data-status="pending"
                        data-destructive={message.pendingPlan.plan.hasDestructiveActions}
                      >
                        <div className="ax-copilot__plan-header">
                          <span className="ax-copilot__plan-label">{t('copilot.planPending')}</span>
                          <span className="ax-copilot__plan-summary">
                            {message.pendingPlan.summary}
                          </span>
                        </div>
                        {message.pendingPlan.plan.previewItems.length > 0 ? (
                          <ul className="ax-copilot__plan-list">
                            {message.pendingPlan.plan.previewItems.map((item, idx) => (
                              <li key={idx}>{formatPreviewItem(item)}</li>
                            ))}
                          </ul>
                        ) : null}
                        {message.pendingPlan.plan.hasDestructiveActions ? (
                          <div className="ax-copilot__plan-warning" role="alert">
                            <AlertTriangle size={13} className="ax-copilot__plan-warning-icon" />
                            <span>
                              {message.pendingPlan.plan.foldersDeleted > 0
                                ? t('copilot.planWarningDelete')
                                : t('copilot.planWarningUnfile')}
                            </span>
                          </div>
                        ) : null}
                        <div className="ax-copilot__plan-actions">
                          <button
                            type="button"
                            className="ax-copilot__plan-apply"
                            disabled={applying}
                            onClick={() =>
                              void handleApplyPlan(message.id, message.pendingPlan!.actions)
                            }
                          >
                            <Check size={12} />
                            <span>{t('copilot.planApply')}</span>
                          </button>
                          <button
                            type="button"
                            className="ax-copilot__plan-discard"
                            disabled={applying}
                            onClick={() => handleDiscardPlan(message.id)}
                          >
                            <X size={12} />
                            <span>{t('copilot.planDiscard')}</span>
                          </button>
                        </div>
                      </div>
                    ) : null}
                    {message.pendingPlan && message.pendingPlan.status === 'discarded' ? (
                      <div className="ax-copilot__plan" data-status="discarded">
                        {t('copilot.planDiscarded')}
                      </div>
                    ) : null}
                    {message.receipt ? (
                      <div
                        className="ax-copilot__receipt"
                        data-undone={Boolean(message.receipt.undone)}
                      >
                        <Check size={13} className="ax-copilot__receipt-icon" />
                        <span className="ax-copilot__receipt-text">
                          {message.receipt.undone ? t('toast.restored') : message.receipt.summary}
                        </span>
                        {message.receipt.undoSnapshot && !message.receipt.undone ? (
                          <button
                            type="button"
                            className="ax-copilot__undo"
                            onClick={() =>
                              void handleUndo(
                                message.id,
                                message.receipt!.undoSnapshot!,
                                message.receipt!.undoToastId,
                              )
                            }
                          >
                            <Undo2 size={12} />
                            <span>{t('toast.undo')}</span>
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
            ))}

            {stream.status === 'streaming' || applying ? (
              <div className="ax-copilot__turn" data-role="assistant">
                <div className="ax-copilot__bubble ax-copilot__bubble--assistant">
                  {visibleStreamText ? (
                    <Markdown text={visibleStreamText} />
                  ) : (
                    <span className="ax-copilot__thinking">
                      {applying ? t('copilot.applying') : t('copilot.thinking')}
                    </span>
                  )}
                </div>
              </div>
            ) : null}

            {stream.status === 'error' ? (
              <div className="ax-copilot__error">
                <span>{stream.error?.message ?? t('copilot.applyFailed')}</span>
                <button type="button" className="ax-copilot__retry" onClick={retry}>
                  <RotateCcw size={12} />
                  <span>{t('sidechat.retry')}</span>
                </button>
              </div>
            ) : null}

            <div ref={endRef} />
          </div>

          <div className="ax-copilot__composer">
            <textarea
              ref={composerInputRef}
              className="ax-input ax-copilot__input"
              rows={2}
              value={input}
              placeholder={t('copilot.placeholder')}
              aria-label={t('copilot.placeholder')}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            {stream.status === 'streaming' ? (
              <button
                type="button"
                className="ax-icon-btn ax-copilot__send"
                aria-label={t('sidechat.stop')}
                title={t('sidechat.stop')}
                onClick={stop}
              >
                <Square size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="ax-icon-btn ax-copilot__send"
                aria-label={t('sidechat.send')}
                title={t('sidechat.send')}
                disabled={!input.trim() || applying}
                onClick={() => send()}
              >
                <ArrowUp size={15} />
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
