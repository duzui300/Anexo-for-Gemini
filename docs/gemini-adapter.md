# Gemini adapter

All Gemini-specific knowledge lives in `src/gemini/`. The adapter reads the rendered page; it does
not call Gemini's internal RPC endpoints. Everything here is unofficial and may break when Gemini
changes.

## DOM selectors

| Purpose           | Selector / rule                                                                                                      |
| ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Visible root      | the page itself; the adapter scopes history to `bard-sidenav`                                                        |
| Conversation ID   | pathname `/app/<id>`; `/app` and `/app/` are new chats; `/app/<id>/extra` is ignored                                 |
| Composer          | `rich-textarea .ql-editor[contenteditable="true"][role="textbox"]`                                                   |
| Send / stop       | `button[aria-label="Send message"]`, `button[aria-label="Stop response"]`                                            |
| Message nodes     | `<user-query>` and `<model-response>`                                                                                |
| Turn container    | `.conversation-container[id]`; the user query and model response share one container                                 |
| User text         | `.query-text-line` paragraphs; the `.screen-reader-user-query-label` ("You said …") is always stripped               |
| Assistant content | `message-content .markdown`; the content id is `message-content-id-r_<containerId>`                                  |
| Message ID        | `<containerId>:user` / `<containerId>:assistant`; an orphan assistant falls back to its `message-content` element id |
| History list      | unique `a[href^="/app/"]` anchors inside `bard-sidenav`                                                              |
| Native actions    | none exposed by this adapter                                                                                         |

`probeCapabilities()` reports `sidebar`, `composer`, `messageIds`, `streaming`, and
`assistantContent`. It always reports `timestamps: false`, `toolbar: false`, `historyApi: false`,
and `nativeMutations: false`. `hasNativeConversationActions()` returns `false`; the UI must not
render star, rename, archive, or delete controls.

## History and detail

- `listConversationPage` scrapes the unique conversation anchors Gemini has rendered in its
  sidebar, in DOM order, and prepends the open conversation when it is not listed. The title comes
  from the sidebar, then the first user query, then `document.title`.
- `searchConversationPage` filters those scraped titles; it cannot search message content or
  off-screen chats. Search copy says "loaded".
- `getConversation` returns a detail only when the requested id is the conversation currently in
  the URL. It reads every rendered `user-query` and `model-response`; off-screen ids return `null`.
- `patchConversation` and `deleteConversation` are no-ops. Gemini exposes no supported mutation
  endpoint from the page, and the UI no longer offers those actions.
- `checkBackend` reports whether `bard-sidenav` is present.

Because the index is DOM-backed, React Query uses `staleTime: 0` and refetches whenever the
organizer or board re-enables its query. A cached empty page must not hide a new conversation.

## Export

Markdown and HTML export use the same current-conversation detail. The row menu offers export only
for the open conversation. Bulk ZIP export was removed because it would require navigating every
selected chat.

## Composer and context

- `getComposer` targets the Quill editor inside `rich-textarea`; `setComposerText` uses
  `execCommand('insertText')` with a textContent fallback and dispatches `input`.
- `getConversationContext` reads the rendered turns for Side Chat, follow-ups, and the optimizer.
  User text never includes the screen-reader label.
- Selection actions resolve the host with `closest('user-query, model-response')` and the message id
  helpers above.

## Navigation and theme

- The page is an Angular SPA. `popstate` plus a bounded URL poll cover navigation.
- Gemini toggles `dark-theme` on `<body>`, not `<html>`. The theme resolver checks both and observes
  body class changes.

## Jump

`src/app/rail/jump.ts` matches `<containerId>:user|assistant` back to the message element, scrolls
the `infinite-scroller.chat-history` (scoped to the chat window), and flashes the target with
Google blue `#0b57d0`. Text matching remains as a fallback when Gemini re-renders a turn without its
container id.

## Known limits

- Signed-out Gemini renders no history, so only the open conversation is indexed.
- Sidebar virtualization means only loaded history is searchable.
- Message timestamps are not present in the DOM.
- Gemini's page can change without notice; the capability badges in Command Center > About are the
  first diagnostic.
