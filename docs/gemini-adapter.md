# Gemini adapter

All Gemini-specific knowledge lives in `src/gemini/`. The adapter reads the rendered page; it does
not call Gemini's internal RPC endpoints. Everything here is unofficial and may break when Gemini
changes.

## DOM selectors

| Purpose           | Selector / rule                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Visible root      | the page itself; the adapter scopes history to `bard-sidenav`                                                                                                                 |
| Conversation ID   | pathname `/app/<id>`, `/u/<n>/app/<id>`, `/b/<n>/app/<id>`, `/gem/<gemId>/<id>`, or `/share/<id>`; `/app` and `/app/` are new chats                                           |
| Account key       | pathname `/u/<n>` or `/b/<n>`; every other path belongs to the `default` account                                                                                              |
| Composer          | `rich-textarea .ql-editor[contenteditable="true"][role="textbox"]`                                                                                                            |
| Send / stop       | `button[aria-label="Send message"]`, `button[aria-label="Stop response"]`                                                                                                     |
| Message nodes     | classic `<user-query>` / `<model-response>` and Island UI `[data-test-id="user-query"]` / `[data-test-id="model-response"]` (plus `data-testid` variants)                     |
| Turn container    | `.conversation-container[id]` (classic) or individual `<section>` turn nodes inside `<declared-route-island-page>` (Island UI)                                                |
| User text         | `.query-text-line` (classic) or `[data-testid="user-prompt-content"]` (Island UI); `.screen-reader-user-query-label` ("You said …") is always stripped                        |
| Assistant content | `message-content .markdown` (classic) or Island `model-response` with `[data-testid="spark-thinking-steps"]`, `[data-testid="chat-response-action-bar"]`, and chrome stripped |
| Message ID        | `<containerId>:user` / `<containerId>:assistant`, `data-message-id` / `data-turn-id` / `data-ve-uid`, or deterministic positional `turn-<index>:user \| assistant` fallback   |
| Code turns        | structural `hasCode` check (`pre, code, code-block`) on each message node so minimap code filtering works on rendered DOM text                                                |
| History list      | `.conversation` or `[data-test-id="conversation"]` rows inside `bard-sidenav`; id from `jslog` (`c_<id>`) or `data-conversation-id`, anchors as fallback                      |
| Native actions    | none exposed by this adapter                                                                                                                                                  |

`probeCapabilities()` reports `sidebar`, `composer`, `messageIds`, `streaming`, and
`assistantContent`, plus diagnostic counters `historyRows`, `historyItems`, `messageNodes`, and
`sidebarState`. It always reports `timestamps: false`, `toolbar: false`, `historyApi: false`,
and `nativeMutations: false`. `hasNativeConversationActions()` returns `false`; the UI must not
render star, rename, archive, or delete controls.

## History and detail

- `listConversationPage` reads the unique conversation rows Gemini has rendered in its sidebar, in
  DOM order, and prepends the open conversation when it is not listed. Current rows are
  `div.conversation` buttons or `gem-nav-list-item[data-test-id="conversation"]` with the id in
  `jslog` or `data-conversation-id`; older builds and Gem conversations still expose an
  `a[href*="/app/"]` or `a[href*="/gem/"]` link, which the adapter also accepts. The title comes
  from `.conversation-title`, `.title-text`, or the row's `aria-label`, then the first user query,
  then `document.title`.
- Gemini sometimes loads with its sidebar collapsed to a 52px rail, which removes every history row
  from the DOM. When no rows are readable, the adapter clicks the rail's `aria-expanded="false"`
  header toggle, waits up to five seconds for the rows, reads them, and clicks the close control so
  the user's collapsed state is restored. Rows stay mounted after the collapse.
- Titles the adapter has seen are kept in `browser.storage.local` under
  `anexo:gemini-conversation-cache` (500 entries per account, titles only, debounced writes). Each
  entry records the account that owns it (`default`, `u/<n>`, or `b/<n>`). The organizer merges live
  rows with the cache from every account, so conversations from all signed-in accounts appear
  together and links use the owning account prefix when it is known. Blank titles from a collapsed
  re-render never replace cached titles. Rows written before account tracking stay untagged and are
  never pruned by an account-scoped pass. Until such a row is seen live in its account's sidebar, a
  link to it falls back to the account that is currently open.
- Gemini renders roughly twenty older conversations each time its native history list reaches the
  bottom. When the organizer requests a page past the current snapshot, the adapter scrolls that
  list, waits for the batch, and restores the collapsed rail after a quiet moment. Pages continue
  until Gemini has no more rows; the cache makes the full list instant on later visits. When a
  complete list proves rows were deleted, the adapter prunes only that account's cached rows and
  reports those ids to the lifecycle; folder assignments and cached conversations from other
  accounts are not reconciled. Index invalidations are suppressed while an index surface is open so
  paging is not reset.
- `searchConversationPage` filters scraped and cached titles from every account; it cannot search
  message content or chats never rendered while Anexo was loaded. Search copy says "loaded".
- `getConversation` returns a detail only when the requested id is the conversation currently in
  the URL. It reads every rendered `user-query` and `model-response`; off-screen ids return `null`.
- `patchConversation` and `deleteConversation` are no-ops. Gemini exposes no supported mutation
  endpoint from the page, and the UI no longer offers those actions.
- `checkBackend` reports whether `bard-sidenav` is present.

Because the index is DOM-backed, React Query uses `staleTime: 0` and refetches whenever the
organizer or board re-enables its query. A cached empty page must not hide a new conversation.

## Export

Markdown, HTML, and print-to-PDF export use the same current-conversation detail (with an optional
notes and bookmarks appendix) and route through the isolated extension-origin `export-runner.html`
page. Export is offered only for the open conversation (from the sidebar row menu, right rail
header, or Quick Switch). Bulk ZIP export was removed because it would require navigating every
selected chat.

## Composer and context

- `getComposer` targets the Quill editor inside `rich-textarea`; `setComposerText` uses
  `execCommand('insertText')` with a textContent fallback and dispatches `input`.
- `getConversationContext` reads the rendered turns for Side Chat, follow-ups, and the optimizer.
  User text never includes the screen-reader label.
- Selection actions resolve the host with `closest(MESSAGE_SELECTOR)` (covering both classic and
  Island UI turn nodes) and the message id helpers above.

## Navigation and theme

- The page is an Angular SPA (with Island UI routes mounted under `<declared-route-island-page>`).
  `popstate` plus a bounded URL poll cover navigation. Conversation links keep the owning account's
  `/u/<n>` or `/b/<n>` prefix; new-chat links keep the account that is open.
- Gemini toggles `dark-theme` on `<body>`, not `<html>`. The theme resolver checks both and observes
  body class changes.

## Jump

`src/app/rail/jump.ts` matches message ids (including positional `turn-<index>:user|assistant` ids
on Island UI) back to the message element, scrolls `infinite-scroller.chat-history` (classic) or
walks ancestors from rendered message nodes to the nearest vertically scrollable container (Island
UI), and flashes the target with Google blue (`#0b57d0` in light, `#a8c7fa` in dark). Text matching
remains as a fallback when Gemini re-renders a turn without its container id.

## Known limits

- Signed-out Gemini renders no history, so only the open conversation is indexed.
- Sidebar virtualization means only loaded history is searchable.
- Message timestamps are not present in the DOM.
- Gemini's page can change without notice; the capability badges in Command Center > About are the
  first diagnostic.
