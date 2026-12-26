# Architecture

## Overview

Anexo for Gemini is a Manifest V3 extension built with WXT, React, and TypeScript. It injects three
long-lived React surfaces into Gemini pages — the organizer drawer, the right rail, and the
overlay — each isolated in a shadow root. All user data is local; AI is optional and proxied
through the background worker. The adapter reads Gemini's rendered DOM only; there is no site API
client and no auth bridge.

## Entrypoints

| Entrypoint                 | Purpose                                                                         |
| -------------------------- | ------------------------------------------------------------------------------- |
| `background.ts`            | Database single writer, AI transport, export jobs, tab state, commands, welcome |
| `gemini.content/index.tsx` | Content bootstrap: lifecycle, SPA watchers, theme sync, surface mounting        |
| `export-runner`            | Isolated extension-origin page for content-script downloads and Print-to-PDF    |
| `popup`                    | Quick feature toggles, Command Center shortcut, AI status                       |
| `welcome`                  | Three-step onboarding                                                           |
| `options`                  | AI provider settings and the only API-key input                                 |
| `lab`                      | Internal UI gallery, stripped from production builds by `wxt.config.ts`         |

The content script matches `https://gemini.google.com/*` at `document_start` in the top frame
only. The E2E build only pre-grants the local mock provider origin; Playwright serves the fixture
at the Gemini origin.

## Module boundaries

```
src/app/       Injected surfaces (sidebar, right rail, overlay), lifecycle, jump, note highlights
src/gemini/    Gemini selectors, navigation, composer, page context, DOM-backed conversation adapter
src/data/      Schema, defaults, migrations, commands, background writer, repository
src/domain/    Pure logic: folder tree, buckets, message refs, session board, exports
src/ai/        Provider config, SSE, errors, budgets, secrets, prompt builders
src/stores/    Zustand stores for the database, side chat, and UI state
src/features/  Vertical feature UI and orchestration
src/ui/        Tokens, primitives, icons, z-index
src/platform/  Typed wrappers for runtime, storage, permissions, logging
src/i18n/      Typed catalogs (en, zh-CN)
```

Dependency rule: `features -> stores/domain -> data/platform`, and only `src/gemini` may know
Gemini selectors or DOM structure. `src/domain` is pure and must not import Chrome APIs or React.

## Surfaces

1. **Organizer drawer** — a fixed right-hand drawer with a spark launcher. The launcher anchors
   below Gemini's top bar (below the Share control when one is rendered, fixed offset otherwise).
   The drawer never mounts inside `bard-sidenav`, so Gemini's native history stays visible. It is
   hidden with `display:none` when closed but stays mounted so pending folder work survives; its
   conversation queries are disabled while closed.
2. **Right rail** — a floating fixed tray with a whisker tab strip. Tabs derive from feature
   settings, so turning off the minimap, bookmarks, notes, or follow-ups removes the tab.
3. **Overlay** — dialogs, the session board, quick switch, the Command Center, the prompt palette,
   the optimizer, and selection actions. It owns the shared `QueryClientProvider`.

Selection actions are rendered in the overlay and read the page selection plus the nearest
`user-query` or `model-response` when invoked. Anexo does not decorate Gemini turns: timestamps are
not available in the DOM and no per-message custom elements are injected.

Each surface host gets an `--ax-*` token set and `data-ax-theme`. Dialogs and menus always render
in the overlay root; React portals never cross shadow boundaries. The three shadow roots adopt one
shared constructed `CSSStyleSheet` instead of parsing three copies of the stylesheet.

## Gemini adapter

- The conversation id comes from the pathname `/app/<id>`, `/u/<n>/app/<id>`, `/b/<n>/app/<id>`,
  `/gem/<gemId>/<id>`, or `/share/<id>`; `/app` and `/app/` are new chats.
- History is scraped from unique conversation rows (`jslog` / `data-conversation-id`, with
  `/app/<id>` and `/gem/...` anchors as fallback) inside `bard-sidenav`, merged with the open
  conversation and Anexo's per-account local cache (`anexo:gemini-conversation-cache`). Search
  filters those loaded titles plus local folder paths, note text/anchors, and bookmark previews; it
  cannot reach unrendered Gemini message bodies.
- `getConversation` returns a detail only for the conversation currently in the URL. Export,
  Side Chat context, follow-ups, and the minimap use that detail or the rendered turns.
- `patchConversation` and `deleteConversation` are no-ops. `hasNativeConversationActions()` always
  returns `false`, and the UI must not render star, rename, archive, or delete controls. Folder
  assignments, bookmarks, and notes are Anexo-local.
- `probeCapabilities()` reports `timestamps`, `toolbar`, `historyApi`, and `nativeMutations` as
  false. Command Center > About shows the live capability badges.

## Messaging

Typed runtime messages and ports:

- `db:snapshot`, `db:command` — content reads and semantic mutations; background is the sole writer.
- `anexo-ai` port — content sends semantic AI requests (`optimizer`, `sideChat`, `followups`,
  `sessionAgent`) and cancel messages; background streams `delta`, `done`, and `error` events.
- `export:download`, `export:print`, `export:claim` — isolated extension-origin export job handoff
  between content scripts, background, and `export-runner.html`.
- `tabSession:*` — ephemeral per-tab pending folder assignment and pending message jump state in
  `chrome.storage.session`.
- `ai:test`, `ui:openCommandCenter`, `ui:openOptions` — connection checks and cross-context
  navigation.

The background validates the sender tab/origin (`https://gemini.google.com/*` or an extension page)
and payload shape for every message class. There is no `externally_connectable`. Content never
receives the API key.

## Lifecycle

- Content script runs at `document_start` in the top frame only.
- URL changes are detected with `popstate`, WXT's `wxt:locationchange` when available, and a bounded
  300 ms URL poll for pushState navigations.
- The database watcher is registered before the initial snapshot request, and an older snapshot is
  ignored, so a write during boot cannot be overwritten.
- Theme observers watch the document root and the body class list, because Gemini toggles
  `dark-theme` on `<body>`; a `prefers-color-scheme` listener covers the system theme. There is no
  turn-decoration observer.
- On navigation, conversation-scoped services reset and in-flight requests abort. Side Chat clears
  its thread when the conversation id changes. When the `/u/<n>` or `/b/<n>` account changes, the
  lifecycle resets its sidebar diff baselines and invalidates account-scoped index queries before
  reconciling anything, so one account's history is never treated as deletions in the other.
- Surfaces follow their feature settings; disabling the organizer or right rail hides its host.
- On extension invalidation or `pagehide`, listeners and observers are released and the hosts are
  removed.
