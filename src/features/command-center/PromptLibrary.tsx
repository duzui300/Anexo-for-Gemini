import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Download, Package, Pencil, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { extractEnhanced } from '@/ai/prompts/optimizer';
import { useAiStream } from '@/ai/use-ai-stream';
import type { DbCommand } from '@/data/commands';
import type { Prompt } from '@/data/schema';
import { newId } from '@/domain/id';
import {
  BUILTIN_PROMPT_PACKS,
  buildInstallPackBatch,
  buildRemovePackBatch,
  packSource,
  parsePackIdFromSource,
  parsePromptImport,
  type PromptPackManifest,
} from '@/domain/prompt-packs';
import { requestPromptInsert } from '@/features/prompts/insert-prompt';
import { t } from '@/i18n';
import { request } from '@/platform/messaging';
import { dispatchAndCommit } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showToast, showUndoToast } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';

type LibraryTab = 'prompts' | 'packs';

const LIBRARY_TABS: readonly LibraryTab[] = ['prompts', 'packs'];

function tabElementId(tab: LibraryTab): string {
  return `ax-prompt-library-tab-${tab}`;
}

function panelElementId(tab: LibraryTab): string {
  return `ax-prompt-library-panel-${tab}`;
}

type PendingFocus =
  { kind: 'label'; scroll: boolean } | { kind: 'after-remove'; targetId: string | null };

function preview(text: string, length = 180): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, length);
}

function needsAiSettings(code: string | undefined): boolean {
  return code === 'not_configured' || code === 'host_permission_required';
}

export function PromptLibrary({ onPromptInserted }: { onPromptInserted?: () => void } = {}) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const [tab, setTab] = useState<LibraryTab>('prompts');
  const [label, setLabel] = useState('');
  const [content, setContent] = useState('');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [insertedId, setInsertedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aiNotice, setAiNotice] = useState<string | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Record<LibraryTab, HTMLButtonElement | null>>({
    prompts: null,
    packs: null,
  });
  const labelInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowActionRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const promptDraft = useUiStore((state) => state.promptDraft);
  const closePromptDraft = useUiStore((state) => state.closePromptDraft);
  const {
    text: aiText,
    status: aiStatus,
    error: aiError,
    start: startAi,
    cancel: cancelAi,
    reset: resetAi,
  } = useAiStream();
  const optimizing = aiStatus === 'streaming';

  useEffect(() => {
    if (aiStatus !== 'done') return;
    const next = extractEnhanced(aiText);
    if (next) {
      setContent(next);
      setAiNotice(t('prompts.aiOptimized'));
    } else {
      setError(t('prompts.aiEmpty'));
    }
    resetAi();
  }, [aiStatus, aiText, resetAi]);

  useEffect(() => {
    if (!promptDraft) return;
    setTab('prompts');
    setLabel(promptDraft.label);
    setContent(promptDraft.content);
    setEditingId(null);
    setError(null);
    closePromptDraft();
  }, [closePromptDraft, promptDraft]);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || tab !== 'prompts') return;
    pendingFocusRef.current = null;
    if (pending.kind === 'label') {
      const input = labelInputRef.current;
      if (input) {
        input.focus();
        if (pending.scroll) {
          input.scrollIntoView?.({ block: 'nearest' });
        }
      }
      return;
    }
    const targetButton = pending.targetId ? rowActionRefs.current.get(pending.targetId) : undefined;
    if (targetButton && targetButton.isConnected) {
      targetButton.focus();
    } else {
      searchInputRef.current?.focus();
    }
  }, [focusTick, tab]);

  const scheduleFocus = (pending: PendingFocus) => {
    pendingFocusRef.current = pending;
    setFocusTick((tick) => tick + 1);
  };

  const optimize = () => {
    const draft = content.trim();
    if (!draft || optimizing) return;
    setError(null);
    setAiNotice(null);
    if (!settings.ai.enabled) {
      setAiNotice(t('prompts.aiNeedsSetup'));
      return;
    }
    startAi({ kind: 'optimizer', input: draft, context: [] });
  };

  const prompts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return Object.values(db.prompts)
      .filter(
        (prompt) =>
          !needle ||
          prompt.label.toLowerCase().includes(needle) ||
          prompt.content.toLowerCase().includes(needle),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [db.prompts, query]);

  const installedPacks = useMemo(
    () => Object.values(db.installedPacks).sort((a, b) => b.installedAt - a.installedAt),
    [db.installedPacks],
  );

  const packPromptCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const prompt of Object.values(db.prompts)) {
      const packId = parsePackIdFromSource(prompt.source);
      if (!packId) continue;
      counts.set(packId, (counts.get(packId) ?? 0) + 1);
    }
    return counts;
  }, [db.prompts]);

  const editingPrompt = editingId ? db.prompts[editingId] : undefined;
  const editingPackPrompt = Boolean(editingPrompt && parsePackIdFromSource(editingPrompt.source));

  const resetForm = () => {
    cancelAi();
    setAiNotice(null);
    setLabel('');
    setContent('');
    setEditingId(null);
  };

  const cancelEdit = () => {
    resetForm();
    scheduleFocus({ kind: 'label', scroll: false });
  };

  const save = async () => {
    const nextLabel = label.trim().slice(0, 128);
    const nextContent = content.trim().slice(0, 20_000);
    if (!nextLabel || !nextContent) return;

    try {
      setError(null);
      if (editingId) {
        const existing = db.prompts[editingId];
        await dispatchAndCommit({
          kind: 'prompt/update',
          id: editingId,
          patch: {
            label: nextLabel,
            content: nextContent,
            ...(existing && parsePackIdFromSource(existing.source) ? { source: 'manual' } : {}),
          },
        });
      } else {
        await dispatchAndCommit({
          kind: 'prompt/add',
          prompt: {
            id: newId('prompt'),
            label: nextLabel,
            content: nextContent,
            source: 'manual',
            sourceMessageId: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        });
      }
      resetForm();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    }
  };

  const edit = (prompt: Prompt) => {
    cancelAi();
    setAiNotice(null);
    setTab('prompts');
    setEditingId(prompt.id);
    setLabel(prompt.label);
    setContent(prompt.content);
    scheduleFocus({ kind: 'label', scroll: true });
  };

  const remove = async (id: string) => {
    const removed = db.prompts[id];
    if (!removed) return;
    const currentIndex = prompts.findIndex((prompt) => prompt.id === id);
    const fallbackId =
      currentIndex >= 0
        ? (prompts[currentIndex + 1]?.id ?? prompts[currentIndex - 1]?.id ?? null)
        : null;
    try {
      setError(null);
      await dispatchAndCommit({ kind: 'prompt/remove', id });
      if (editingId === id) resetForm();
      scheduleFocus({ kind: 'after-remove', targetId: fallbackId });
      showUndoToast(t('toast.promptDeleted', { name: removed.label }), () =>
        dispatchAndCommit({ kind: 'prompt/add', prompt: removed }).then(() => {}),
      );
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : String(removeError));
    }
  };

  const insert = (prompt: Prompt) => {
    setError(null);
    const result = requestPromptInsert(prompt, {
      onInserted: () => {
        showToast({ message: t('prompts.inserted'), tone: 'success', durationMs: 2200 });
        if (onPromptInserted) {
          onPromptInserted();
          return;
        }
        setInsertedId(prompt.id);
        window.setTimeout(() => setInsertedId(null), 1_800);
      },
    });
    if (result === 'no-composer') {
      setError(t('palette.noComposer'));
    }
  };

  const installPack = async (manifest: PromptPackManifest) => {
    try {
      setError(null);
      const batch = buildInstallPackBatch(manifest, db);
      await dispatchAndCommit(batch);
    } catch (installError) {
      setError(installError instanceof Error ? installError.message : String(installError));
    }
  };

  const removePack = async (packId: string) => {
    const removal = buildRemovePackBatch(packId, db);
    if (!removal) return;
    try {
      setError(null);
      await dispatchAndCommit(removal.removeCommand);
      if (editingId && removal.removedPrompts.some((prompt) => prompt.id === editingId)) {
        resetForm();
      }
      showUndoToast(t('toast.packRemoved', { name: removal.pack.name }), () =>
        dispatchAndCommit(removal.restoreCommand).then(() => {}),
      );
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : String(removeError));
    }
  };

  const exportPrompts = async () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      prompts: Object.values(db.prompts).map((prompt) => ({
        label: prompt.label,
        content: prompt.content,
      })),
    };
    try {
      setError(null);
      await request({
        type: 'export:download',
        payload: {
          filename: 'anexo-prompts.json',
          content: JSON.stringify(payload, null, 2),
          mime: 'application/json',
        },
      });
    } catch (exportError) {
      const message = exportError instanceof Error ? exportError.message : String(exportError);
      setError(message);
      showToast({ message, tone: 'error', durationMs: 3600 });
    }
  };

  const onImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      setError(null);
      const parsed = parsePromptImport(await file.text());

      if (parsed.kind === 'pack') {
        await dispatchAndCommit(buildInstallPackBatch(parsed.pack, db));
        setTab('packs');
        return;
      }

      const now = Date.now();
      const commands: DbCommand[] = parsed.prompts.map((item, index) => ({
        kind: 'prompt/add',
        prompt: {
          id: newId('prompt'),
          label: item.label,
          content: item.content,
          source: 'import',
          sourceMessageId: null,
          createdAt: now + index,
          updatedAt: now + index,
        },
      }));

      if (commands.length === 1) {
        await dispatchAndCommit(commands[0]!);
      } else if (commands.length > 1) {
        await dispatchAndCommit({ kind: 'batch/apply', commands });
      }
    } catch (importError) {
      setError(
        importError instanceof Error && importError.message
          ? importError.message
          : t('prompts.importFailed'),
      );
    } finally {
      event.target.value = '';
    }
  };

  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }

    const targetTab =
      event.target instanceof HTMLElement
        ? (event.target.closest<HTMLElement>('[role="tab"]')?.dataset.tabId as
            LibraryTab | undefined)
        : undefined;
    const currentIndex = LIBRARY_TABS.indexOf(targetTab ?? tab);
    const startIndex = currentIndex >= 0 ? currentIndex : 0;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') {
      nextIndex = (startIndex + 1) % LIBRARY_TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (startIndex - 1 + LIBRARY_TABS.length) % LIBRARY_TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = LIBRARY_TABS.length - 1;
    }

    if (nextIndex === null) return;
    const nextTab = LIBRARY_TABS[nextIndex];
    if (!nextTab) return;
    event.preventDefault();
    setTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  };

  return (
    <div className="ax-prompt-library">
      {!settings.features.promptLibrary ? (
        <div className="ax-empty">{t('prompts.disabled')}</div>
      ) : null}

      <div
        className="ax-prompt-tabs"
        role="tablist"
        aria-orientation="horizontal"
        aria-label={t('prompts.title')}
        onKeyDown={onTabListKeyDown}
      >
        <button
          ref={(node) => {
            tabRefs.current.prompts = node;
          }}
          id={tabElementId('prompts')}
          type="button"
          role="tab"
          tabIndex={tab === 'prompts' ? 0 : -1}
          aria-selected={tab === 'prompts'}
          aria-controls={panelElementId('prompts')}
          data-tab-id="prompts"
          className="ax-prompt-tab"
          data-active={tab === 'prompts'}
          onClick={() => setTab('prompts')}
        >
          {t('prompts.tabPrompts')}
        </button>
        <button
          ref={(node) => {
            tabRefs.current.packs = node;
          }}
          id={tabElementId('packs')}
          type="button"
          role="tab"
          tabIndex={tab === 'packs' ? 0 : -1}
          aria-selected={tab === 'packs'}
          aria-controls={panelElementId('packs')}
          data-tab-id="packs"
          className="ax-prompt-tab"
          data-active={tab === 'packs'}
          onClick={() => setTab('packs')}
        >
          <Package size={13} />
          {t('prompts.tabPacks')}
          {installedPacks.length > 0 ? (
            <span className="ax-prompt-tab__count">{installedPacks.length}</span>
          ) : null}
        </button>
      </div>

      <input
        ref={importRef}
        type="file"
        accept="application/json"
        tabIndex={-1}
        className="ax-visually-hidden"
        onChange={(event) => void onImport(event)}
      />

      {error ? <div className="ax-error">{error}</div> : null}
      {aiError ? (
        <div className="ax-error">
          <span>{aiError.message}</span>
          {needsAiSettings(aiError.code) ? (
            <button
              type="button"
              className="ax-btn"
              onClick={() => void request({ type: 'ui:openOptions' }).catch(() => {})}
            >
              {t('optimizer.openSettings')}
            </button>
          ) : null}
        </div>
      ) : null}
      {aiNotice ? (
        <div className="ax-note ax-inline">
          <span>{aiNotice}</span>
          {!settings.ai.enabled ? (
            <button
              type="button"
              className="ax-btn"
              onClick={() => void request({ type: 'ui:openOptions' }).catch(() => {})}
            >
              {t('optimizer.openSettings')}
            </button>
          ) : null}
        </div>
      ) : null}

      {tab === 'prompts' ? (
        <div
          id={panelElementId('prompts')}
          role="tabpanel"
          aria-labelledby={tabElementId('prompts')}
          className="ax-stack"
        >
          <div className="ax-card">
            <h3 className="ax-inline">
              {editingId ? <Pencil size={15} /> : <Plus size={15} />}
              {editingId ? t('prompts.edit') : t('prompts.new')}
            </h3>
            <div className="ax-stack">
              {editingPackPrompt ? (
                <div className="ax-note">{t('prompts.packEditDetachHint')}</div>
              ) : null}
              <label className="ax-field">
                <span>{t('prompts.label')}</span>
                <input
                  ref={labelInputRef}
                  className="ax-input"
                  value={label}
                  maxLength={128}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder={t('prompts.labelPlaceholder')}
                />
              </label>
              <label className="ax-field">
                <span>{t('prompts.content')}</span>
                <textarea
                  className="ax-input"
                  rows={4}
                  value={content}
                  maxLength={20_000}
                  readOnly={optimizing}
                  onChange={(event) => {
                    setContent(event.target.value);
                    setAiNotice(null);
                  }}
                  placeholder={t('prompts.contentPlaceholder')}
                />
              </label>
              <div className="ax-inline">
                <button
                  type="button"
                  className="ax-btn ax-btn--primary"
                  disabled={!label.trim() || !content.trim() || optimizing}
                  onClick={() => void save()}
                >
                  {editingId ? t('common.save') : t('prompts.add')}
                </button>
                {settings.features.promptOptimizer ? (
                  <button
                    type="button"
                    className="ax-btn"
                    disabled={!content.trim() || optimizing}
                    onClick={optimize}
                  >
                    <Sparkles size={13} />
                    {optimizing ? t('prompts.aiOptimizing') : t('prompts.aiOptimize')}
                  </button>
                ) : null}
                {editingId ? (
                  <button type="button" className="ax-btn" onClick={cancelEdit}>
                    {t('common.cancel')}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          <div className="ax-inline ax-prompt-library__tools">
            <input
              ref={searchInputRef}
              className="ax-input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t('prompts.search')}
              aria-label={t('prompts.search')}
            />
            <button type="button" className="ax-btn" onClick={() => void exportPrompts()}>
              <Download size={13} />
              {t('prompts.export')}
            </button>
            <button type="button" className="ax-btn" onClick={() => importRef.current?.click()}>
              <Upload size={13} />
              {t('prompts.import')}
            </button>
          </div>

          <p className="ax-prompt-library__hint">{t('prompts.paletteHint')}</p>

          {prompts.length === 0 ? <div className="ax-empty">{t('prompts.noResults')}</div> : null}

          <div className="ax-prompt-list">
            {prompts.map((prompt) => {
              const packId = parsePackIdFromSource(prompt.source);
              const packName = packId ? (db.installedPacks[packId]?.name ?? packId) : null;
              return (
                <div key={prompt.id} className="ax-prompt-row">
                  <div className="ax-prompt-row__main">
                    <div className="ax-prompt-row__title">
                      <strong>{prompt.label}</strong>
                      {packName ? (
                        <span className="ax-prompt-badge">
                          {t('prompts.packBadge', { name: packName })}
                        </span>
                      ) : null}
                    </div>
                    <span>{preview(prompt.content)}</span>
                  </div>
                  <div className="ax-inline ax-prompt-row__actions">
                    <button
                      ref={(node) => {
                        if (node) {
                          rowActionRefs.current.set(prompt.id, node);
                        } else {
                          rowActionRefs.current.delete(prompt.id);
                        }
                      }}
                      type="button"
                      className="ax-btn ax-btn--primary"
                      onClick={() => insert(prompt)}
                    >
                      {insertedId === prompt.id ? t('prompts.inserted') : t('prompts.insert')}
                    </button>
                    <button
                      type="button"
                      className="ax-icon-btn"
                      title={t('prompts.edit')}
                      aria-label={t('prompts.edit')}
                      onClick={() => edit(prompt)}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="ax-icon-btn"
                      title={t('common.delete')}
                      aria-label={t('common.delete')}
                      onClick={() => void remove(prompt.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          id={panelElementId('packs')}
          role="tabpanel"
          aria-labelledby={tabElementId('packs')}
          className="ax-stack"
        >
          <div className="ax-inline ax-prompt-library__tools">
            <h3 className="ax-inline" style={{ margin: 0 }}>
              <Package size={15} />
              {t('prompts.packsInstalled')}
            </h3>
            <span className="ax-spacer" />
            <button type="button" className="ax-btn" onClick={() => importRef.current?.click()}>
              <Upload size={13} />
              {t('prompts.packImport')}
            </button>
          </div>

          {installedPacks.length === 0 ? (
            <div className="ax-empty">{t('prompts.packsEmpty')}</div>
          ) : (
            <div className="ax-prompt-list">
              {installedPacks.map((pack) => {
                const count = packPromptCounts.get(pack.id) ?? 0;
                return (
                  <div key={pack.id} className="ax-pack-card">
                    <div className="ax-pack-card__main">
                      <div className="ax-pack-card__title">
                        <strong>{pack.name}</strong>
                        <span className="ax-prompt-badge">
                          {t('prompts.packVersion', { version: pack.version })}
                        </span>
                      </div>
                      <span className="ax-pack-card__meta">
                        {t('prompts.packPromptsCount', { count })}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="ax-btn"
                      onClick={() => void removePack(pack.id)}
                    >
                      <Trash2 size={13} />
                      {t('prompts.packRemove')}
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="ax-card">
            <h3 className="ax-inline">{t('prompts.packsStarter')}</h3>
            <div className="ax-prompt-list">
              {BUILTIN_PROMPT_PACKS.map((starter) => {
                const installed = db.installedPacks[starter.id];
                const hasUnmodified = Object.values(db.prompts).some(
                  (prompt) => prompt.source === packSource(starter.id),
                );
                const alreadyInstalled = Boolean(
                  installed && installed.version === starter.version && hasUnmodified,
                );
                return (
                  <div key={starter.id} className="ax-pack-card">
                    <div className="ax-pack-card__main">
                      <div className="ax-pack-card__title">
                        <strong>{starter.name}</strong>
                        <span className="ax-prompt-badge">
                          {t('prompts.packVersion', { version: starter.version })}
                        </span>
                      </div>
                      {starter.description ? (
                        <span className="ax-pack-card__meta">{starter.description}</span>
                      ) : null}
                      <span className="ax-pack-card__meta">
                        {t('prompts.packPromptsCount', { count: starter.prompts.length })}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={alreadyInstalled ? 'ax-btn' : 'ax-btn ax-btn--primary'}
                      disabled={alreadyInstalled}
                      onClick={() => void installPack(starter)}
                    >
                      {alreadyInstalled ? t('prompts.packInstalled') : t('prompts.packInstall')}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
