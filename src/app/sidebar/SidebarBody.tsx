import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { FolderPlus, Search, X } from 'lucide-react';
import { mergeConversationSummaries } from '@/domain/conversation-list';
import {
  applyLocalActivityTimestamps,
  buildConversationSearchIndex,
  searchConversationsWithIndex,
  type ConversationMatchSource,
} from '@/domain/conversation-search';
import { newId } from '@/domain/id';
import { FOLDER_COLORS, folderColor } from '@/domain/folder-colors';
import { folderDescendantIds, nextFolderOrder } from '@/domain/folder-tree';
import { t, type MessageKey } from '@/i18n';
import { dispatchAndCommit, updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { useUiStore } from '@/stores/ui-store';
import { getDeepActiveElement, isValidReturnTarget } from '@/ui/use-dialog-focus';
import {
  conversationItems,
  useConversationIndex,
  useConversationSearch,
} from '@/features/conversations/hooks';
import { useDebouncedValue } from '@/features/conversations/use-debounced-value';
import { ConversationSection } from './ConversationSection';
import { FolderSection, type FolderFocusRequest, type FolderSelection } from './FolderSection';

const COLOR_NAME_KEYS: Record<(typeof FOLDER_COLORS)[number], MessageKey> = {
  '#1a73e8': 'sidebar.colorBlue',
  '#d93025': 'sidebar.colorRed',
  '#f9ab00': 'sidebar.colorYellow',
  '#188038': 'sidebar.colorGreen',
  '#9334e6': 'sidebar.colorPurple',
  '#007b83': 'sidebar.colorTeal',
  '#e8710a': 'sidebar.colorOrange',
  '#d01884': 'sidebar.colorPink',
  '#3f51b5': 'sidebar.colorIndigo',
  '#7cb342': 'sidebar.colorLime',
  '#00acc1': 'sidebar.colorCyan',
  '#795548': 'sidebar.colorBrown',
};

export function SidebarBody({ open }: { open: boolean }) {
  const db = useDbStore((state) => state.db);
  const settings = useSettings();
  const organizerRequest = useUiStore((state) => state.organizerRequest);
  const [search, setSearch] = useState('');
  const query = useDebouncedValue(search.trim(), 220);
  const [selected, setSelected] = useState<FolderSelection>('all');
  const [folderForm, setFolderForm] = useState<{ parentId: string | null } | null>(null);
  const [folderName, setFolderName] = useState('');
  const [folderColorDraft, setFolderColorDraft] = useState<string>(FOLDER_COLORS[0]);
  const [creating, setCreating] = useState(false);
  const [focusFolderRequest, setFocusFolderRequest] = useState<FolderFocusRequest | null>(null);
  const focusSeqRef = useRef(0);
  const folderFormOpenerRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const index = useConversationIndex(open);
  const rawItems = useMemo(() => conversationItems(index.data), [index.data]);
  const searchIndex = useMemo(
    () =>
      buildConversationSearchIndex({
        folders: db.folders,
        conversationFolders: db.conversationFolders,
        notes: db.notes,
        bookmarks: db.bookmarks,
      }),
    [db.folders, db.conversationFolders, db.notes, db.bookmarks],
  );
  const items = useMemo(
    () => applyLocalActivityTimestamps(rawItems, searchIndex),
    [rawItems, searchIndex],
  );
  const total = index.data?.pages.at(-1)?.total ?? null;
  const serverSearch = useConversationSearch(open ? query : '');
  const searchItems = useMemo(() => conversationItems(serverSearch.data), [serverSearch.data]);
  const searchResult = useMemo(() => {
    if (!query) {
      return { items, matchSources: new Map<string, ConversationMatchSource>() };
    }
    const combined = applyLocalActivityTimestamps(
      mergeConversationSummaries(searchItems, items),
      searchIndex,
    );
    const hits = searchConversationsWithIndex(combined, query, searchIndex);
    const matchSources = new Map<string, ConversationMatchSource>();
    for (const hit of hits) {
      matchSources.set(hit.conversation.id, hit.source);
    }
    return { items: hits.map((hit) => hit.conversation), matchSources };
  }, [items, query, searchIndex, searchItems]);
  const sourceItems = searchResult.items;
  const knownConversationIds = useMemo(() => items.map((item) => item.id), [items]);

  useEffect(() => {
    if (selected === 'all' || selected === 'unfiled') return;
    if (!db.folders[selected]) setSelected('all');
  }, [db.folders, selected]);

  useEffect(() => {
    if (organizerRequest) setSelected(organizerRequest.folderId);
  }, [organizerRequest]);

  const selectedSet = useMemo(() => {
    if (selected === 'all' || selected === 'unfiled') return null;
    return folderDescendantIds(db.folders, selected);
  }, [db.folders, selected]);

  const filtered = useMemo(() => {
    return sourceItems.filter((conversation) => {
      if (selected === 'all') return true;
      const assigned = db.conversationFolders[conversation.id] ?? null;
      if (selected === 'unfiled') return assigned === null;
      return assigned !== null && selectedSet?.has(assigned) === true;
    });
  }, [sourceItems, selected, selectedSet, db.conversationFolders]);

  const unfiledCount = useMemo(
    () => items.filter((item) => !db.conversationFolders[item.id]).length,
    [items, db.conversationFolders],
  );

  const openFolderForm = (parentId: string | null, opener?: HTMLElement | null) => {
    folderFormOpenerRef.current = opener ?? getDeepActiveElement();
    setFolderForm({ parentId });
    setFolderName('');
    const inherited =
      parentId && db.folders[parentId] ? folderColor(db.folders[parentId].color) : FOLDER_COLORS[0];
    setFolderColorDraft(
      (FOLDER_COLORS as readonly string[]).includes(inherited) ? inherited : FOLDER_COLORS[0],
    );
  };

  const closeFolderForm = (restoreFocus: boolean) => {
    setFolderForm(null);
    setFolderName('');
    const opener = folderFormOpenerRef.current;
    folderFormOpenerRef.current = null;
    if (restoreFocus && isValidReturnTarget(opener)) {
      opener.focus();
    }
  };

  const createFolder = async () => {
    const form = folderForm;
    const name = folderName.trim();
    if (!form || !name || creating) return;

    const parentId = form.parentId && db.folders[form.parentId] ? form.parentId : null;
    const now = Date.now();
    const folder = {
      id: newId('folder'),
      name,
      color: folderColorDraft,
      parentId,
      order: nextFolderOrder(db.folders, parentId),
      createdAt: now,
      updatedAt: now,
    };

    setCreating(true);
    try {
      await dispatchAndCommit({ kind: 'folder/create', folder });
      if (parentId && settings.ui.collapsedFolderIds.includes(parentId)) {
        const nextCollapsed = settings.ui.collapsedFolderIds.filter((id) => id !== parentId);
        await updateSettings({ ui: { collapsedFolderIds: nextCollapsed } }).catch(() => {});
      }
      setSelected(folder.id);
      closeFolderForm(false);
      focusSeqRef.current += 1;
      setFocusFolderRequest({ id: folder.id, seq: focusSeqRef.current });
    } finally {
      setCreating(false);
    }
  };

  const parentName = folderForm?.parentId ? db.folders[folderForm.parentId]?.name : null;
  const searchTotal = serverSearch.data?.pages[0]?.total ?? null;
  const viewTotal =
    selected !== 'all'
      ? filtered.length
      : query
        ? Math.max(searchTotal ?? 0, filtered.length)
        : (total ?? filtered.length);
  const loading = query ? serverSearch.isPending : index.isPending;
  const error = query ? serverSearch.error : index.error;
  const hasNextPage = query ? serverSearch.hasNextPage : index.hasNextPage;
  const isFetchingNextPage = query ? serverSearch.isFetchingNextPage : index.isFetchingNextPage;
  const loadingMoreRef = useRef(false);
  const pendingMoreRef = useRef(false);
  const mountedRef = useRef(true);
  const queryVersionRef = useRef(0);
  useEffect(() => {
    queryVersionRef.current += 1;
    pendingMoreRef.current = false;
  }, [query]);
  useEffect(
    () => () => {
      mountedRef.current = false;
      pendingMoreRef.current = false;
    },
    [],
  );
  const loadMore = () => {
    if (!hasNextPage) return;
    if (loadingMoreRef.current) {
      pendingMoreRef.current = true;
      return;
    }
    loadingMoreRef.current = true;
    const version = queryVersionRef.current;
    const pending = query ? serverSearch.fetchNextPage() : index.fetchNextPage();
    void pending.finally(() => {
      loadingMoreRef.current = false;
      if (pendingMoreRef.current && mountedRef.current && version === queryVersionRef.current) {
        pendingMoreRef.current = false;
        queueMicrotask(() => loadMoreRef.current());
      } else {
        pendingMoreRef.current = false;
      }
    });
  };
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  const retry = () => {
    if (query) void serverSearch.refetch();
    else void index.refetch();
  };

  return (
    <>
      <div className="ax-sidebar__toolbar">
        <div className="ax-sidebar__search-wrap">
          <Search className="ax-sidebar__search-icon" size={14} />
          <input
            ref={searchInputRef}
            className="ax-input ax-sidebar__search"
            value={search}
            placeholder={t('sidebar.search')}
            aria-label={t('sidebar.search')}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search ? (
            <button
              type="button"
              className="ax-icon-btn ax-sidebar__search-clear"
              aria-label={t('common.cancel')}
              onClick={() => {
                setSearch('');
                if (isValidReturnTarget(searchInputRef.current)) {
                  searchInputRef.current.focus();
                }
              }}
            >
              <X size={13} />
            </button>
          ) : null}
        </div>
        <button
          type="button"
          className="ax-icon-btn ax-sidebar__new"
          title={t('sidebar.newFolder')}
          aria-label={t('sidebar.newFolder')}
          onClick={(event) => openFolderForm(null, event.currentTarget)}
        >
          <FolderPlus size={15} />
        </button>
      </div>

      {folderForm ? (
        <form
          className="ax-folder-form"
          onSubmit={(event) => {
            event.preventDefault();
            void createFolder();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              if (event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              closeFolderForm(true);
            }
          }}
        >
          <div className="ax-folder-form__label">
            {parentName ? t('sidebar.subfolderIn', { name: parentName }) : t('sidebar.rootFolder')}
          </div>
          <input
            className="ax-input"
            value={folderName}
            autoFocus
            maxLength={120}
            aria-label={t('sidebar.folderName')}
            placeholder={t('sidebar.folderName')}
            onChange={(event) => setFolderName(event.target.value)}
          />
          <div className="ax-folder-form__colors">
            <span className="ax-folder-form__label">{t('sidebar.folderColor')}</span>
            <div className="ax-folder-swatches" role="group" aria-label={t('sidebar.folderColor')}>
              {FOLDER_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="ax-folder-swatch"
                  style={{ '--swatch': color } as CSSProperties}
                  data-selected={folderColorDraft === color}
                  aria-pressed={folderColorDraft === color}
                  aria-label={t(COLOR_NAME_KEYS[color])}
                  title={t(COLOR_NAME_KEYS[color])}
                  onClick={() => setFolderColorDraft(color)}
                />
              ))}
            </div>
          </div>
          <div className="ax-inline">
            <button
              type="submit"
              className="ax-btn ax-btn--primary"
              disabled={!folderName.trim() || creating}
            >
              {t('common.save')}
            </button>
            <button type="button" className="ax-btn" onClick={() => closeFolderForm(true)}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      ) : null}

      <div className="ax-sidebar__scroll">
        <FolderSection
          selected={selected}
          onSelect={setSelected}
          onNewFolder={(opener) => openFolderForm(null, opener)}
          onNewSubfolder={openFolderForm}
          unfiledCount={unfiledCount}
          allCount={total}
          focusRequest={focusFolderRequest}
        />

        <ConversationSection
          items={filtered}
          total={viewTotal}
          loading={loading}
          error={error}
          hasNextPage={hasNextPage}
          isFetchingNextPage={isFetchingNextPage}
          onLoadMore={loadMore}
          onRetry={retry}
          searchQuery={query}
          matchSources={query ? searchResult.matchSources : undefined}
          selected={selected}
          knownConversationIds={knownConversationIds}
          folders={db.folders}
          assignments={db.conversationFolders}
          bulkEnabled={settings.features.bulk}
          exportEnabled={settings.features.export}
        />
      </div>
    </>
  );
}
