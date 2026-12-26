# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-26

### Added

- Extension-origin `export-runner.html` handles content-script Markdown and HTML downloads plus
  Print-to-PDF, using single-use, time-limited job tokens in session storage with sender checks,
  payload validation, DOMPurify sanitization, URL token scrubbing, and automatic runner-tab
  cleanup.
- Background tab session state (`anexo:tabState:<tabId>` in `chrome.storage.session`) keeps pending
  folder assignments and message jumps with TTLs, scoped to the active Gemini account and cleared
  on consumption, expiry, or tab close.
- Session Copilot previews staged plans before applying and keeps receipt and toast Undo durable
  across actions; Prompt Library and Options controls support WAI-ARIA tablist navigation and focus
  restoration.
- Injected surfaces now use closed Shadow DOM roots with an internal registry, and expired or
  invalid pending tab state is pruned by the background service worker.
- Expanded unit, component, and Playwright E2E coverage for keyboard navigation, prompt workflows,
  note highlights, search and rail filters, annotated exports, export isolation, and live-smoke
  parity, with higher Vitest per-path coverage floors.

### Changed

- Content-script interactive listeners, menus, dialogs, selection actions, focus traps, and
  Optimizer auto-run now require browser-trusted (`isTrusted`) events; Optimizer auto-run only
  happens when opened from a trusted user action.
- Hardened database and import/export boundaries: collection limits, import size caps, command
  patch allowlists, `db/replace` restricted to extension pages, and export HTML keeps its CSP meta
  tag.
- Hardened AI transport with bounded response reads, linearized SSE decoding, no-referrer
  requests, stricter prompt escaping and variable regexes, and updated DOMPurify to 3.5.x.
- Improved conversation cache and adapter behavior: multi-tab cache sync via storage events and
  delta flushes, a 500-entry cache cap per account, local `lastActiveAt` activity timestamps
  decoupled from freshness, cursor repair on removals, account-prefixed route preservation, and
  canonical `u/0` primary accounts.
- Prompt variable inputs use multiline textareas, and composer `//` trigger insertion plus range
  matching now handle block-aware DOM offsets across multiline drafts.
- Cleaned up dead storage keys, store exports, i18n entries, and unused dependencies
  (`@floating-ui/dom`, `msw`); added an explicit `@types/node` devDependency, critical audit gate
  in release CI, and updated privacy, security, architecture, data-model, and testing docs.

### Fixed

- Centralized focus-layer stack coordination across overlay, sidebar, and rail surfaces; fixed
  Copilot Escape layering, focus restoration after unmounting controls, and collapsed rail
  pagination timeout loops.
- Fixed anchor and positional jump verification, scroller-overflow requirements, block-aware DOM
  range matching, and reveal abort and filter-header race conditions.
- Fixed conversation reveal and reconciliation edge cases, pending folder scoping by account,
  immutable cache freshness, and E2E timing races around the Copilot undo shortcut.

## [0.5.0] - 2026-12-23

### Added

- Print-to-PDF export alongside Markdown and HTML, with an optional Notes and Bookmarks appendix,
  print-friendly CSS, and export actions in the conversation row menu, right rail header, and Quick
  Switch for the open conversation.
- Local metadata search across folder paths, note text and anchors, and bookmark previews with
  match-source hints; organizer and session board time buckets based on local seen and annotation
  activity; Notes and Bookmarks rail filters across Current and All scopes.
- Prompt library variables (`{{variable}}` and `{{variable:default}}`) with a fill-in modal, local
  prompt packs, and mid-draft `//` trigger insertion.
- Keyboard and ARIA support for the folder tree and its move menu, a right rail tablist with
  minimap focus sync, a shared focus-layer manager for stacked dialogs, a reusable menu keyboard
  hook, and precise anchor jumps with CSS Custom Highlight support.

### Changed

- Markdown rendering now uses a strict DOMPurify tag and attribute allowlist and accepts only
  absolute HTTP(S) links.
- Database schema validates record keys and collapsed folder ids, `organization/restore` repairs
  folder integrity, and `batch/apply` enforces nesting-depth and command-count limits.
- AI background port validates payloads with Zod, enforces per-port and global concurrency caps
  and a sliding-window rate limit, and returns static guidance for authentication errors.
- BYOK optional host permissions are reconciled after AI settings changes and data resets, keeping
  only the active provider origin while preserving required manifest hosts.
- `db/reset` skips the pre-reset backup, purges stored backups, and is allowed only from extension
  pages; sender trust requires `sender.url` and top-frame Gemini senders; Command Center's
  clear-data button routes to Options.
- `scan:forbidden` enforces strict MV3 manifest allowlists and fails closed; `npm run zip` builds
  and scans before packaging, and the release workflow runs the scan before publishing.
- API key deletion and backend cleanup errors are propagated, session storage access is restricted
  to trusted contexts on startup, and stale key state is cleared during storage migrations.

### Fixed

- Sidebar paging and cache reconciliation handle removal detection, Island UI attributes, literal
  turn ids, account switches, and stalled paging timeouts without dropping folder assignments.
- Shared secret redaction scrubs active keys, Authorization and Bearer tokens, and provider key
  prefixes from AI errors and logs before truncation.

## [0.4.0] - 2026-12-15

### Added

- Multi-account support: conversation titles, sidebar reconciliation, and index/search query caches are scoped to the active Gemini account (`/u/<n>` or `/b/<n>`). Conversations from every signed-in account stay listed together, keep their folder assignments, and open in the account that owns them.

### Fixed

- Prompt and context budgets keep the newest conversation, optimizer, side-chat, and Session Copilot turns when input is clipped instead of dropping the newest messages.
- The Gemini adapter recognizes Island UI message ids and positional turns, metadata attributes on wrappers, `/b/<n>` account prefixes, and disjoint one-item account switches; SSE handling treats content types case-insensitively and keeps reading trailing usage chunks after `finish_reason`.
- Sidebar history paging no longer treats a slow scroll batch as complete history, so a timeout cannot prune cached conversations or folder assignments for the active account.
- Resetting data clears the persisted conversation cache; the background guard rejects AI settings patches nested in `batch/apply`; Command Center refreshes the index while the organizer is closed; Notes no longer reopens a composer target from another conversation; lifecycle teardown is idempotent.
- Session Copilot receipt Undo removes its toast undo entry, command and prompt palettes ignore Enter used to commit IME text, and the AI stream reports a synchronous port failure instead of sticking in `streaming`.

## [0.3.7] - 2026-12-12

### Fixed

- Conversations deleted in Gemini's native sidebar are now detected and pruned from both the local
  conversation cache (`anexo:gemini-conversation-cache`) and folder assignments
  (`db.conversationFolders`), keeping folder badge counts accurate across Session Management and
  Session Board.
- Prevented delayed cache flushes from resurrecting forgotten conversation IDs from
  `chrome.storage.local`, and added complete-history reconciliation once native history paging
  exhausts so previously deleted ghost entries are cleaned up automatically.
- Prevented Session Board from flashing the empty-folder state while `isFetchingNextPage` is still
  loading older conversation pages.

## [0.3.6] - 2026-12-11

### Added

- Anexo for Gemini: an independent, MIT-licensed companion for `gemini.google.com`, not affiliated
  with Google. The extension injects three shadow-DOM surfaces — the organizer drawer, right rail,
  and overlay — and ships the popup, welcome, and options pages.
- A DOM-backed Gemini adapter: `/app/<id>` conversation ids, the `rich-textarea` Quill composer,
  `user-query`/`model-response` turns, `bard-sidenav` history anchors, current-conversation detail
  and export, and live capability diagnostics in Command Center > About.
- Google Material redesign: Google Sans stack, Google blue, a twelve-color Google Material folder
  palette, light and dark tokens, pill controls, Material elevation, a redesigned annex-folder +
  Gemini spark extension icon (`public/logo.svg` and `AnexoMark`), and a dedicated squircle session
  organizer floating launcher (`SessionLauncherMark`).
- Gemini Island UI (`<declared-route-island-page>`) transcript support: unified selectors for
  `section[data-test-id="user-query"]` / `[data-test-id="model-response"]`, prompt/response text
  extraction that strips thinking steps and action bars, deterministic positional turn IDs, and
  ancestor scroll-container resolution for minimap jumps.
- Session Board AI Copilot (V1): collapsible BYOK assistant inside the Session Board that organizes
  loaded conversations into Anexo-local folders via `<agent_actions>`, applies changes atomically
  through `batch/apply`, and supports one-click undo (`organization/restore`) from both the chat
  receipt and toast.
- A deterministic Gemini fixture and `npm run test:live` smoke test against the real anonymous
  Gemini page.

### Changed

- Organizer and session board search cover the chats Gemini has rendered in its sidebar plus the
  open conversation, and say "loaded"; search matches titles only, not message content or
  off-screen chats.
- Markdown and HTML export are offered only for the conversation currently open in Gemini.
- The session board scopes to All chats and Unfiled folders; bulk actions move chats only.
- Folder assignments, bookmarks, and notes remain Anexo-local; Gemini's own conversation list is
  never modified.
- Host access is `https://gemini.google.com/*`, plus optional host access to the configured AI
  provider.
- Raised default BYOK `maxOutputTokens` from `900` to `4096` and increased per-prompt output caps
  (Side Chat and Session Copilot `4096`, Optimizer `2048`, Follow-ups `1024`).

### Removed

- Native rename, star, archive, and delete actions, along with the mutation calls and auth bridge
  that supported them. The DOM adapter is read-only and gates these controls off.
- Inline per-turn timestamps, because Gemini's DOM does not expose them.
- Bulk ZIP export and bulk archive/delete/star actions.
- Projects/Gems mirroring.

### Fixed

- Chat history now reads Gemini's current sidebar rows (`div.conversation` /
  `[data-test-id="conversation"]`) and their `jslog` ids instead of anchors only, so signed-in
  conversations appear when Gemini renders each row as a button.
- The organizer index invalidates when a rendered row is added, removed, or renamed, so a lazily
  filled sidebar no longer leaves the list empty.
- Chat history no longer disappears when Gemini loads its sidebar collapsed to a 52px rail. The
  adapter expands the rail just long enough to read the rows, caches their titles locally, and
  restores the collapsed state; known history survives reloads and browser restarts.
- The organizer and session board load older conversations by scrolling Gemini's own history list
  in 20-row batches as the user reaches the bottom. The collapsed rail is restored after paging,
  and a paged list is not reset while it is open.
- Command Center > About now reports the Gemini sidebar state, rendered history-row count,
  rendered message-node count, and extension version, and offers a Re-read history action that
  awaits query refetches before re-probing capabilities.
- The collapsed rail's rows keep their ids in `data-conversation-id` even when `jslog` is empty,
  and blank titles from a collapsed re-render no longer overwrite cached titles.
- The minimap falls back to all message roles for chats without text prompts (such as Deep Research
  and attachment-only threads), detects code turns structurally via DOM `pre, code, code-block`
  nodes (`hasCode`) instead of raw Markdown fences, and works on Gemini's Island UI as well as
  `/b/<n>/app/<id>` and `/share/<id>` URLs.
- Hardened state and DOM lifecycles: portaled the conversation row menu into `.ax-root` so Dark
  Mode tokens apply, cleared the local conversation cache with a monotonic epoch guard on
  `resetData()`, prevented `loadOlderHistory()` scroll self-invalidation, flushed deferred index
  invalidations when surfaces close, guarded infinite-scroll `loadMore` against unmounted or stale
  query races, guarded `storage.onChanged` and `runtime.onMessage` teardown on extension reload,
  and expanded transcript observation to include `characterData` and total text length.
- Prompt palette (`//`) and composer insertion now blur any active Shadow DOM overlay input,
  synchronously dispatch `selectionchange` after selecting the composer contents, and emit a single
  `document.execCommand('insertText')` (with direct DOM fallback only when unavailable) so Gemini's
  async editor cleanly replaces `//` without duplicating text.

Historical entries below describe the original ChatGPT build
([Anexo](https://github.com/duzui300/Anexo)) and are kept as provenance for the codebase this port
started from.

## [0.3.3] - 2026-12-10

### Added

- Session board: a full-screen Sessions workspace with server-backed search, flat full-path folder
  scopes, notes/bookmarks filters, time-grouped cards, drag-to-file, and bulk selection. Open it
  from the organizer header or quick switch.
- Each session card now has a folder move menu. Click the folder pill or the hover move control,
  filter the folder list, and choose a destination without entering select mode.
- The folder palette now has twelve colors. Four new cool hues, teal, indigo, plum, and rose, sit
  beside the existing earth tones, and the board carries folder color through card stripes, folder
  pills, and rail markers.
- Quick switch palette on `Ctrl/Cmd+Shift+K` for chats, folders, prompts, and commands.
- Organizer search now queries ChatGPT across all conversations, with a local title fallback.
- Inline per-turn timestamps, controlled by the existing timestamps setting in the popup and
  Command Center.
- Text selection toolbar with Note, Save prompt, and Copy actions.
- Feature settings now gate their surfaces: the minimap, bookmarks, notes, and follow-up tabs hide
  when disabled, and export actions disappear when export is off.

### Changed

- The organizer search placeholder now says "Search all conversations".
- The extension updates the document language when the locale changes.
- The right rail falls back to the first enabled tool when the saved tab is disabled.
- The README now documents the session board, keyboard shortcuts, permissions, release workflow,
  testing flow, and project docs.

### Removed

- The native tools grouping and replace-native-history settings. Neither had an implementation.

### Fixed

- Import rejects arbitrary JSON instead of replacing the database with defaults, and the previous
  database is copied to a backup key before an import or reset.
- A database write during boot can no longer be overwritten by an older snapshot.
- Closing a conversation row menu with Escape no longer also closes the organizer.
- Side Chat clears its thread when the conversation changes, so history no longer crosses chats.
- The options page watches the database, so Export cannot capture a stale snapshot.
- A closed organizer no longer refetches the full conversation index on every navigation or open.
- Inline timestamp decoration no longer uses the custom element registry, which can be null in the
  content-script context.
- Folder drag-over only updates state when the drop position changes.
- Message jump candidates are deduplicated in linear time.
- The background reads the database once during initialization.
- The three extension shadow roots share one parsed stylesheet.
- Minimap and bookmark/note jumps now resolve `data-message-id` and `data-message-uuid` to the
  visible user bubble or message content, so the outline lands on the right node.
- The right rail no longer fetches conversation detail while it is closed.
- A pending folder assignment is consumed even when the target chat already has a folder, so it
  cannot attach to a later new chat.
- A newer jump cancels an older in-flight jump, and repeated flashes restore the original outline
  styles.
- Side Chat and follow-up requests are cancelled and discarded when the conversation changes; Enter
  during IME composition no longer submits a question.
- AI requests abort a duplicate request id, cancel abandoned SSE readers, preserve CRLF delimiters
  split across chunks, and report pre-aborted requests and timeouts correctly.
- The prompt optimizer extracts a fully fenced `<enhanced>` block without stripping trailing code
  fences from prose.
- Local AI providers can be tested without an API key, and connection tests run even while AI is
  disabled.
- Export file names are sanitized, HTML newlines render as `<br>` without escaping the tag, and
  duplicate names in a bulk ZIP are disambiguated.
- Dialog focus restore traverses shadow roots, Escape closes the session board move menu without
  closing the board, and focus returns to the control that opened a dialog.
- The injected surfaces clean up on WXT invalidation and `pagehide`, recover from a failed boot, and
  remove stale hosts before mounting.
- The options page and popup replace their theme watchers instead of stacking them; resetting the
  options form clears the key fields and test state.
- The session board move menu remounts when the target chat changes and closes when its
  shadow-root region scrolls.
- Minimap bookmark and note actions hide when their feature is off, and the rail stays open when a
  selection action is clicked.
- The popup and options page update their language and theme from the latest database snapshot
  rather than a stale render.

### Security

- Database reads reject arrays and invalid schema versions, and every write is validated against
  the full schema.
- A database created by a newer schema version is preserved instead of being backed up and replaced.
- Deep merge ignores `__proto__`, `constructor`, and `prototype` keys.
- The stored API key is cleared only after a database reset has been written successfully.
- Markdown output strips media tags and inline styles, and external links use
  `noopener noreferrer`.
- Export file names are sanitized and bulk ZIP entry names are de-duplicated.

## [0.3.2] - 2026-10-29

### Added

- The new-folder form now includes an eight-color palette, so a folder's icon color can be chosen
  when it is created instead of always starting with the default bark tone. Subfolders start with
  their parent's color.

## [0.3.1] - 2026-10-25

### Added

- The right rail now closes when you click anywhere outside it with the primary button; clicks
  inside the rail (including its tabs, panel, and footer) keep it open.
- Folder drag-and-drop now supports sibling reordering with before/after insertion indicators,
  in addition to nesting and dropping to the top level.
- Bulk export selected conversations to a ZIP containing Markdown and self-contained HTML files
  plus a README. Individual Markdown/HTML export remains available from each row.

### Changed

- The minimap, bookmark, and note jumps now resolve messages by ChatGPT's message ids on the
  rendered turn, progressively loading older history when needed. A backend message index no longer
  maps onto a DOM turn index, so prompt/answer pairs and partially loaded conversations cannot
  shift the target. When ChatGPT merges consecutive assistant messages into one rendered response,
  a unique text match scrolls to the exact segment and outlines its block.

- The conversation organizer now lives in a floating right-hand drawer. A leaf button sits below
  ChatGPT's Share control; it opens the full organizer, which closes on an outside click or Escape.
  The drawer stays below the right rail's z-index and shifts left while the rail is open. ChatGPT's
  native sidebar and history stay visible. The right rail and its animation are unchanged.
- The composer's Polish prompt chip now appears only while the composer contains text.
- New prompts in the Command Center can be polished with the configured AI provider before saving;
  the rewritten draft lands back in the editor for review. Setup errors link to the AI options.
- Removed the now-obsolete "Replace native history list" setting row; the native list is always
  kept.
- Shortened the popup's quick-access labels and the minimap's prompt-view label so they fit at the
  default widths without wrapping or truncating.

- Redesigned the injected sidebar, right rail, overlay, Command Center, optimizer, prompt palette,
  side chat, and popup/welcome/options/lab pages in a restrained natural-organic style: warm cream
  paper, stone brown ink, sage interaction states, serif headings, organic radii, paper grain, and
  soft 320–480 ms transitions. Class names and behavior are unchanged.
- Restructured the layouts around a "field desk": the sidebar now has a search/new-folder toolbar,
  pinned folder views, a bounded collapsible folder shelf, an independently scrolling conversation
  pane with a sticky head, and a floating conversation menu; the right rail is a floating
  auto-height tool tray with a horizontal tab bar when open and a vertical dock when closed.
- The Command Center now uses horizontal top-level pills and a two-column settings ledger instead
  of a 228 px left nav and Display/Features/Privacy tabs. Options gained a masthead and sticky side
  index, welcome became a split field-guide spread, the popup uses a 2×2 quick-access grid, and the
  prompt palette docks above the composer.
- Removed the composer prompt chip; the palette now opens only from `//`. The bottom-right Anexo
  power button and its popover are gone, the right rail sits at the bottom edge, and the popup's
  minimap switch became a Command Center button. The popup is a full-bleed sheet without the outer
  frame. Removed the minimap and sidebar footer hints.
- Redrew the Anexo mark, logo, and extension icons as a two-tone leaf seal. Folder colors now use a
  warm palette with a display-time mapping for legacy values; jump highlights and stars are warm.

### Removed

- The "Phase 1" badge and its unused copy are gone from the sidebar.

### Fixed

- Starting a new chat from inside a folder now files that chat in the folder. ChatGPT briefly uses
  a temporary `local-chatgpt:<uuid>` URL before the first message; that id is no longer treated as
  a real conversation, so the pending folder survives until the actual conversation id appears.
  Pending assignments also survive DB updates and stale route state on the page they started from.
- Deleting a conversation now calls ChatGPT's real
  `DELETE /backend-api/conversation/id/:id` endpoint instead of a non-existent shorter path, so the
  chat disappears from ChatGPT itself, not only from Anexo. Folder assignments, bookmarks, and
  notes for that chat are removed locally as well.
- Delete no longer immediately refetches the conversation list, which could briefly re-add a chat
  while ChatGPT's list endpoint caught up.
- Dark-mode shadow surfaces were missing the base token block (radii, fonts, texture), which made
  panels and buttons render with square corners and fallback fonts. Base tokens now apply to
  `:root`, `:host`, and `.ax-root`, so dark mode matches the light layout.
- Primary and danger button labels inside shadow roots inherited the body text color instead of
  their variant color; text now stays readable on filled buttons.
- The ChatGPT sidebar can overflow the viewport when the Anexo panel and the native tool rows are
  both tall. The native nav is now scrollable and the Anexo panel body has a visible scrollbar, so
  the mouse wheel reaches everything below the panel.
- The right rail panel now fills its pinned container. Long minimap ("All"), bookmarks, and notes
  lists scroll inside the panel instead of stretching the whole rail past the viewport.

## [0.3.0] - 2026-10-24

### Fixed

- ChatGPT history sync. The backend list/detail endpoints silently return empty pages without the
  bearer token from `/api/auth/session`; Anexo now fetches and caches that token in content-script
  memory (never storage), sends it with backend calls, and refreshes it once on 401.
- Side Chat, the optimizer, and follow-ups now read context from the backend conversation detail,
  which works with the current ChatGPT DOM (no `data-message-author-role` on messages) and
  includes virtualized turns. DOM extraction remains the fallback for unsaved chats.

### Added

- Working minimap sourced from the conversation detail: search, prompts/all/code filters, message
  outline, jump-to-message, and per-message bookmark/note actions.
- Working bookmarks panel (current/all, jump, delete) and notes panel (add, edit, delete, jump,
  anchors), backed by the local database.
- Prompt library in the Command Center: create/edit/delete, search, insert into the composer,
  JSON import/export, plus a `//` and Ctrl/Cmd+Shift+P prompt palette and a composer chip.
- Conversation export to Markdown and self-contained HTML from the sidebar row menu.
- Bulk selection in the sidebar (star/unstar, archive, delete, move) gated by the Bulk feature.
- Drag-and-drop folder nesting and a top-level drop zone.
- E2E coverage for the minimap, bookmarks, notes, prompt library/palette, Markdown download, bulk
  selection, bearer-token auth, and the fixture conversation detail.

### Known gaps

- PDF export is not implemented yet; Markdown and HTML are.

## [0.2.0] - 2026-10-24

### Added

- BYOK AI provider settings for any OpenAI-compatible endpoint: base URL, model, utility model,
  reasoning effort (including `max`), thinking budget, temperature, output limit, streaming, and
  device/session key storage.
- Background-only AI transport with host permissions requested from the options page, an
  extension-origin IndexedDB secret store, SSE streaming, per-task timeouts, and abort support.
  API keys never enter ChatGPT pages, content scripts, or `chrome.storage.local`.
- Prompt optimizer: composer chip, `Ctrl/Cmd+Shift+E`, streaming compare dialog, regenerate, and
  "Use prompt" insertion.
- Side Chat in the right rail: streamed answers grounded in the current conversation, starters,
  stop, retry, clear, and Markdown rendering.
- AI follow-up suggestions with an opt-in provider mode, a local heuristic fallback, an in-session
  cache, and click-to-insert.
- Conversation organizer: nested folders with colors, rename, delete, subfolders, Unfiled and All
  chats views, local search and star filters, time buckets, infinite scroll, row actions, and a
  collapsible sidebar.
- Real-site ChatGPT composer support for the current ProseMirror editor in addition to legacy
  `#prompt-textarea`.
- Connection testing and provider error mapping for 401, 403, 404, 429, context overflow, and
  server failures.
- E2E coverage for BYOK streaming, request payload settings, key isolation, follow-ups, error
  mapping, abort, and the local mock provider; unit tests for prompts, follow-up heuristics, errors,
  SSE, and provider URL handling.

### Changed

- Command Center, popup, and power menu display the configured AI model or a not-configured state.
- Follow-ups, Side Chat, and the optimizer use their own timeouts (60s/180s); utility requests can
  use a separate utility model.

## [0.0.2] - 2026-10-24

### Added

- Reasoning effort and thinking budget fields in the AI provider settings.

### Fixed

- Mount the sidebar in the current ChatGPT layout (`#ds-sidebar`), with fallbacks for legacy
  `#history`, localized history navs, and generic sidebars. The sidebar is no longer appended to
  the bottom of the page when the old selector is missing.
- Render the right rail and power button immediately instead of waiting for the ChatGPT sidebar.
- Keep injected surfaces above host-page stacking contexts by raising their z-index.
- Re-anchor the sidebar on SPA navigation and on a faster retry interval.

## [0.0.1] - 2026-10-24

### Added

- WXT + React + TypeScript project foundation with strict TypeScript, ESLint, Prettier, Vitest,
  Playwright, and GitHub Actions.
- Anexo design tokens, brand assets, popup, welcome, options, and UI lab.
- Three injected surfaces (sidebar, right rail, overlay) with shadow DOM isolation, theme sync,
  and cleanup.
- Background single-writer database with Zod validation, migrations, corrupt-payload backups,
  and serialized semantic commands.
- Working Control Center with display, feature, privacy, library, and about sections; local data
  export/import/reset; and live ChatGPT adapter diagnostics.
- ChatGPT adapter spike: selectors, capability probes, navigation lifecycle, observers, a
  credentials-based backend client, and tolerant normalizers for conversations and projects.
- Mock ChatGPT and mock OpenAI-compatible servers for local development and e2e tests.
- Local-only UI reference capture harness for the original packed extension (gitignored).
- Unit tests for commands, migrations, deep merge, selectors, text utilities, and conversation
  normalization; Playwright smoke tests for surfaces, settings persistence, adapter diagnostics,
  and extension pages.
- Initial scaffold.
