# Data model

## Storage keys

| Key                               | Contents                                                                  |
| --------------------------------- | ------------------------------------------------------------------------- |
| `anexo:db`                        | Single user database document (`chrome.storage.local`)                    |
| `anexo:gemini-conversation-cache` | Per-account conversation title cache, up to 500/account (`storage.local`) |
| `anexo:backup:<timestamp>`        | Raw documents preserved before recovery, import, or reset (max 3)         |
| `anexo:tabState:<tabId>`          | Ephemeral per-tab pending folder/jump state (`chrome.storage.session`)    |
| `anexo:sessionKey`                | Session-only AI key when the user chooses that storage mode               |
| `anexo-secrets` (IndexedDB)       | AI keys stored by the extension origin, not `chrome.storage`              |

No user data or secrets in `chrome.storage.sync`.

## Database document

```ts
type AnexoDb = {
  schemaVersion: number;
  revision: number;
  updatedAt: number;
  folders: Record<FolderId, Folder>;
  conversationFolders: Record<ConversationId, FolderId>;
  bookmarks: Record<BookmarkId, Bookmark>;
  notes: Record<NoteId, Note>;
  prompts: Record<PromptId, Prompt>;
  installedPacks: Record<PackId, InstalledPack>;
  settings: Settings;
  flags: LocalFlags;
};
```

- `Folder`: `{ id, name, color, parentId, order, createdAt, updatedAt }`
- `Bookmark`: `{ id, conversationId, messageId?, messageIndex, role, preview, conversationTitle?, createdAt }`
- `Note`: `{ id, conversationId, messageId?, messageIndex, role, anchorText?, text, conversationTitle?, createdAt, updatedAt, orphaned? }`
- `Prompt`: `{ id, label, content, source, sourceMessageId?, createdAt, updatedAt }`
- `InstalledPack`: `{ id, name, slug, version, installedAt }`

Conversation ids are Gemini path ids (`/app/<id>`, `/gem/<gemId>/<id>`, or `/share/<id>`). Message
ids are `<containerId>:user` or `<containerId>:assistant` when Gemini renders a turn container, with
`data-message-id` / `data-turn-id` / `data-ve-uid`, the rendered `message-content` element id, or
deterministic positional `turn-<index>:user|assistant` as fallbacks.

There are no tier, plan, quota, or usage-counter fields anywhere.

## Folder tree

- Orders are spaced by 100; insertion uses midpoints and rebalances siblings when exhausted.
- A folder cannot move into itself or a descendant.
- Deleting a folder is recursive; its conversations move to the chosen target or to the virtual
  Unfiled root.
- Collapsed state is UI state stored in settings, not on folder records.
- The UI exposes a virtual Unfiled root; no default folder is auto-created.

## Concurrency

- Background owns a serialized command queue and is the only writer of `anexo:db`.
- Content sends semantic commands (`folder/rename`, `bookmark/add`, ...), not whole documents.
- Background applies the command, increments `revision`, persists, and broadcasts.
- Content updates optimistically and reconciles against the new snapshot.
- Text edits commit on blur/save; navigation flushes pending edits.

## Migrations and recovery

- Pure migration map keyed by `schemaVersion`.
- Strict validation for our own DB; import parsing is tolerant of older Anexo export shapes and
  database-shaped documents.
- Unreadable payloads are preserved in `anexo:backup:<timestamp>` (max 3) before defaults are used.
- Import requires an Anexo export marker or a database-shaped document with a numeric schema version. It replaces the whole document, and the previous document is copied to a backup key first. Merge import is not implemented.

## Caches

Conversation details and minimap rows load through React Query, which keeps an in-memory cache
with a five-minute garbage-collection window. Index and search query keys include the Gemini
account (`default`, `u/<n>`, or `b/<n>`), so one account never renders another account's cached
pages while a fetch is in flight.

The adapter also keeps seen conversation titles in `browser.storage.local` under
`anexo:gemini-conversation-cache`. Entries are keyed by conversation id, tagged with the owning
account, and capped at 500 per account so an active account cannot evict another account's
history. Rows written before account tracking are untagged; they are shown with the merged history
and survive account-scoped pruning. Until an untagged row is seen live in its account's sidebar, a
link to it falls back to the currently open account. Folder assignments remain global records keyed
by conversation id: when Gemini proves a complete history, only that account's stale ids are
unfiled, so switching accounts preserves assignments from the other account. Snapshot and outline
caches described in earlier drafts were never implemented.

When storage is full: prune caches, warn with a specific message, offer export/cleanup. The
extension does not request `unlimitedStorage`.
