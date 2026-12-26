import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  BookOpen,
  Bookmark,
  CornerDownLeft,
  Download,
  Folder,
  FolderTree,
  KeyRound,
  LayoutGrid,
  Lightbulb,
  Link2,
  Map as MapIcon,
  MessageSquare,
  PanelRight,
  Plus,
  Printer,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  type LucideIcon,
} from 'lucide-react';
import { exportOpenConversation } from '@/features/export/open-chat-export';
import { requestPromptInsert } from '@/features/prompts/insert-prompt';
import { buildConversationUrl, buildConversationUrlForAccount } from '@/gemini/navigation';
import { parseConversationRoute } from '@/gemini/selectors';
import { useCurrentConversationId } from '@/gemini/use-current-conversation';
import type { UiSettings } from '@/data/schema';
import { mergeConversationSummaries } from '@/domain/conversation-list';
import {
  buildConversationSearchIndex,
  searchConversationsWithIndex,
} from '@/domain/conversation-search';
import { rankByQuery } from '@/domain/command-search';
import { buildFolderTree, flattenFolderTree } from '@/domain/folder-tree';
import {
  conversationItems,
  useConversationIndex,
  useConversationSearch,
} from '@/features/conversations/hooks';
import { useDebouncedValue } from '@/features/conversations/use-debounced-value';
import { t, type MessageKey } from '@/i18n';
import { request } from '@/platform/messaging';
import { updateSettings } from '@/stores/actions';
import { useDbStore, useSettings } from '@/stores/db-store';
import { showToast } from '@/stores/toast-store';
import { useUiStore } from '@/stores/ui-store';
import { isTrustedUserEvent } from '@/ui/trusted-events';
import { useDialogFocus } from '@/ui/use-dialog-focus';
import { MATCH_SOURCE_KEYS } from '../sidebar/ConversationSection';

type PaletteGroupKey = 'action' | 'conversation' | 'folder' | 'prompt';

interface PaletteEntry {
  id: string;
  group: PaletteGroupKey;
  label: string;
  hint?: string;
  icon: LucideIcon;
  run: () => boolean | void;
}

interface PaletteGroup {
  key: PaletteGroupKey;
  title: string;
  items: PaletteEntry[];
}

const GROUP_TITLES: Record<PaletteGroupKey, MessageKey> = {
  action: 'palette.actions',
  conversation: 'palette.chats',
  folder: 'palette.folders',
  prompt: 'palette.prompts',
};

export function CommandPalette() {
  const close = useUiStore((state) => state.closePalette);
  const openCommandCenter = useUiStore((state) => state.openCommandCenter);
  const openBoard = useUiStore((state) => state.openBoard);
  const requestOrganizer = useUiStore((state) => state.requestOrganizer);
  const settings = useSettings();
  const db = useDbStore((state) => state.db);
  const currentConversationId = useCurrentConversationId();
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 200);
  const [active, setActive] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const index = useConversationIndex(true);
  const indexItems = useMemo(() => conversationItems(index.data), [index.data]);
  const serverSearch = useConversationSearch(debouncedQuery.length >= 2 ? debouncedQuery : '');
  const serverItems = useMemo(() => conversationItems(serverSearch.data), [serverSearch.data]);

  const focusLayer = useDialogFocus(dialogRef, close, inputRef);

  useEffect(() => {
    setActive(0);
  }, [debouncedQuery, query]);

  const actions = useMemo(() => {
    const list: PaletteEntry[] = [];
    const push = (entry: Omit<PaletteEntry, 'group'>) => list.push({ ...entry, group: 'action' });
    const pushRailActions = () => {
      if (!settings.features.rightRail) return;
      const rail = (id: string, label: string, icon: LucideIcon, tab: UiSettings['railTab']) => {
        push({
          id,
          label,
          icon,
          run: () => {
            void updateSettings({ ui: { railTab: tab, railOpen: true } }).catch(() => {});
          },
        });
      };
      if (settings.features.minimap) rail('action-minimap', t('rail.minimap'), MapIcon, 'minimap');
      rail('action-side-chat', t('rail.sideChat'), MessageSquare, 'sideChat');
      if (settings.features.followUps !== 'off') {
        rail('action-followups', t('rail.followups'), Lightbulb, 'followups');
      }
      if (settings.features.notes) rail('action-notes', t('rail.notes'), StickyNote, 'notes');
      if (settings.features.bookmarks) {
        rail('action-bookmarks', t('rail.bookmarks'), Bookmark, 'bookmarks');
      }
      push({
        id: 'action-toggle-rail',
        label: t('palette.toggleRail'),
        icon: PanelRight,
        run: () => {
          void updateSettings({ ui: { railOpen: !settings.ui.railOpen } }).catch(() => {});
        },
      });
    };

    if (currentConversationId) {
      pushRailActions();
      push({
        id: 'action-copy-link',
        label: t('palette.copyLink'),
        icon: Link2,
        run: () => {
          const activeRoute = parseConversationRoute(location.pathname);
          const route = activeRoute?.id === currentConversationId ? activeRoute : undefined;
          void navigator.clipboard
            .writeText(
              new URL(
                buildConversationUrl(currentConversationId, location.pathname, route),
                location.origin,
              ).href,
            )
            .then(() =>
              showToast({ message: t('toast.linkCopied'), tone: 'success', durationMs: 2200 }),
            )
            .catch(() => {});
        },
      });
      if (settings.features.export) {
        push({
          id: 'action-export-md',
          label: t('palette.exportMarkdown'),
          icon: Download,
          run: () => {
            void exportOpenConversation({
              conversationId: currentConversationId,
              format: 'md',
            });
          },
        });
        push({
          id: 'action-export-html',
          label: t('palette.exportHtml'),
          icon: Download,
          run: () => {
            void exportOpenConversation({
              conversationId: currentConversationId,
              format: 'html',
            });
          },
        });
        push({
          id: 'action-export-pdf',
          label: t('palette.exportPdf'),
          icon: Printer,
          run: () => {
            void exportOpenConversation({
              conversationId: currentConversationId,
              format: 'pdf',
            });
          },
        });
      }
    }

    if (settings.features.sidebar) {
      push({
        id: 'action-organizer',
        label: t('palette.openOrganizer'),
        icon: FolderTree,
        run: () => {
          focusLayer.handoffToNextLayer();
          requestOrganizer('all');
        },
      });
      push({
        id: 'action-board',
        label: t('sidebar.openBoard'),
        icon: LayoutGrid,
        run: () => {
          focusLayer.handoffToNextLayer();
          openBoard();
        },
      });
    }
    push({
      id: 'action-new-chat',
      label: t('palette.newChat'),
      icon: Plus,
      run: () => window.location.assign(buildConversationUrl()),
    });
    push({
      id: 'action-command-center',
      label: t('settings.title'),
      icon: Settings,
      run: () => {
        focusLayer.handoffToNextLayer();
        openCommandCenter();
      },
    });
    if (settings.features.promptLibrary) {
      push({
        id: 'action-library',
        label: t('settings.library'),
        icon: BookOpen,
        run: () => {
          focusLayer.handoffToNextLayer();
          openCommandCenter('library');
        },
      });
    }
    push({
      id: 'action-options',
      label: t('palette.openSettings'),
      icon: KeyRound,
      run: () => {
        void request({ type: 'ui:openOptions' }).catch(() => {});
      },
    });

    if (!currentConversationId) {
      pushRailActions();
    }

    return list;
  }, [
    currentConversationId,
    focusLayer,
    openBoard,
    openCommandCenter,
    requestOrganizer,
    settings.features.bookmarks,
    settings.features.export,
    settings.features.followUps,
    settings.features.minimap,
    settings.features.notes,
    settings.features.promptLibrary,
    settings.features.rightRail,
    settings.features.sidebar,
    settings.ui.railOpen,
  ]);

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

  const chatEntries = useMemo(() => {
    const immediate = query.trim();
    const pending = immediate !== debouncedQuery;
    const needle = (pending ? immediate : debouncedQuery).toLowerCase();
    const hits = needle
      ? searchConversationsWithIndex(
          pending ? indexItems : mergeConversationSummaries(serverItems, indexItems),
          needle,
          searchIndex,
        )
      : indexItems.slice(0, 6).map((conversation) => ({
          conversation,
          source: 'title' as const,
        }));
    return hits.map<PaletteEntry>(({ conversation, source }) => ({
      id: `chat:${conversation.id}`,
      group: 'conversation',
      label: conversation.title,
      hint: source !== 'title' ? t(MATCH_SOURCE_KEYS[source]) : undefined,
      icon: MessageSquare,
      run: () => {
        if (conversation.id === currentConversationId) return;
        window.location.assign(
          buildConversationUrlForAccount(conversation.id, conversation.account, {
            routeKind: conversation.routeKind,
            gemId: conversation.gizmoId,
          }),
        );
      },
    }));
  }, [currentConversationId, debouncedQuery, indexItems, query, searchIndex, serverItems]);

  const folderEntries = useMemo(() => {
    if (!settings.features.sidebar) return [];
    const flattened = flattenFolderTree(buildFolderTree(db.folders), new Set());
    const names = new Map(Object.values(db.folders).map((folder) => [folder.id, folder.name]));
    const pathFor = (id: string): string => {
      const parts: string[] = [];
      const seen = new Set<string>([id]);
      let current = db.folders[id];
      while (current) {
        const parentId = current.parentId;
        if (!parentId || seen.has(parentId)) break;
        const parentName = names.get(parentId);
        if (!parentName) break;
        parts.unshift(parentName);
        seen.add(parentId);
        current = db.folders[parentId];
      }
      return parts.join(' / ');
    };

    const entries: PaletteEntry[] = [
      {
        id: 'folder:all',
        group: 'folder',
        label: t('sidebar.allChats'),
        icon: Folder,
        run: () => {
          focusLayer.handoffToNextLayer();
          requestOrganizer('all');
        },
      },
      {
        id: 'folder:unfiled',
        group: 'folder',
        label: t('sidebar.unfiled'),
        icon: Folder,
        run: () => {
          focusLayer.handoffToNextLayer();
          requestOrganizer('unfiled');
        },
      },
    ];
    for (const { folder, depth } of flattened) {
      entries.push({
        id: `folder:${folder.id}`,
        group: 'folder',
        label: folder.name,
        hint: depth > 0 ? pathFor(folder.id) : undefined,
        icon: Folder,
        run: () => {
          focusLayer.handoffToNextLayer();
          requestOrganizer(folder.id);
        },
      });
    }
    return entries;
  }, [db.folders, focusLayer, requestOrganizer, settings.features.sidebar]);

  const promptEntries = useMemo(() => {
    if (!settings.features.promptLibrary) return [];
    return Object.values(db.prompts).map<PaletteEntry>((prompt) => ({
      id: `prompt:${prompt.id}`,
      group: 'prompt',
      label: prompt.label,
      hint: prompt.content.replace(/\s+/g, ' ').slice(0, 90),
      icon: Sparkles,
      run: () => {
        const result = requestPromptInsert(prompt);
        if (result === 'inserted') {
          focusLayer.skipNextRestore();
          return;
        }
        if (result === 'modal') {
          focusLayer.handoffToNextLayer();
          return;
        }
        setNotice(t('palette.noComposer'));
        return false;
      },
    }));
  }, [db.prompts, focusLayer, settings.features.promptLibrary]);

  const groups = useMemo(() => {
    const byGroup: PaletteGroup[] = [
      {
        key: 'action',
        title: t(GROUP_TITLES.action),
        items: rankByQuery(actions, query),
      },
      {
        key: 'conversation',
        title: t(GROUP_TITLES.conversation),
        items: chatEntries.slice(0, debouncedQuery ? 8 : 6),
      },
      {
        key: 'folder',
        title: t(GROUP_TITLES.folder),
        items: rankByQuery(folderEntries, query).slice(0, 8),
      },
      {
        key: 'prompt',
        title: t(GROUP_TITLES.prompt),
        items: rankByQuery(promptEntries, query).slice(0, debouncedQuery ? 8 : 4),
      },
    ];
    return byGroup.filter((group) => group.items.length > 0);
  }, [actions, chatEntries, debouncedQuery, folderEntries, promptEntries, query]);

  const entries = useMemo(() => groups.flatMap((group) => group.items), [groups]);

  useEffect(() => {
    if (active >= entries.length) setActive(Math.max(0, entries.length - 1));
  }, [active, entries.length]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-palette-index="${active}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    setNotice(null);
    const keepOpen = entry.run() === false;
    if (!keepOpen) close();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((current) => Math.min(Math.max(0, entries.length - 1), current + 1));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActive(Math.max(0, entries.length - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(entries[active]);
    }
  };

  let flatIndex = 0;

  return (
    <div
      className="ax-backdrop ax-palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className="ax-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('palette.title')}
      >
        <div className="ax-palette__search">
          <Search size={17} />
          <input
            ref={inputRef}
            className="ax-input"
            role="combobox"
            aria-expanded="true"
            aria-controls="ax-palette-list"
            aria-autocomplete="list"
            aria-activedescendant={
              entries[active] ? `ax-palette-item-${entries[active]!.id}` : undefined
            }
            value={query}
            placeholder={t('palette.placeholder')}
            aria-label={t('palette.placeholder')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {serverSearch.isFetching && debouncedQuery ? (
            <span className="ax-palette__status">{t('palette.searching')}</span>
          ) : null}
        </div>

        <div ref={listRef} id="ax-palette-list" className="ax-palette__list" role="listbox">
          {groups.length === 0 ? <div className="ax-empty">{t('palette.empty')}</div> : null}
          {groups.map((group) => (
            <div
              key={group.key}
              className="ax-palette__group"
              role="group"
              aria-label={group.title}
            >
              <div className="ax-palette__group-title">{group.title}</div>
              {group.items.map((entry) => {
                const index = flatIndex;
                flatIndex += 1;
                const Icon = entry.icon;
                const selected = index === active;
                return (
                  <button
                    key={entry.id}
                    id={`ax-palette-item-${entry.id}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={selected}
                    data-palette-index={index}
                    data-active={selected}
                    className="ax-palette__item"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(entry)}
                  >
                    <span className="ax-palette__icon">
                      <Icon size={15} />
                    </span>
                    <span className="ax-palette__text">
                      <span className="ax-palette__label">{entry.label}</span>
                      {entry.hint ? <span className="ax-palette__hint">{entry.hint}</span> : null}
                    </span>
                    {selected ? (
                      <span className="ax-palette__enter">
                        <CornerDownLeft size={13} />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        <div className="ax-palette__footer">
          <span>{notice ?? t('palette.hint')}</span>
        </div>
      </div>
    </div>
  );
}

export function CommandPaletteShortcut() {
  const openPalette = useUiStore((state) => state.openPalette);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!isTrustedUserEvent(event)) return;
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      openPalette();
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openPalette]);

  return null;
}
