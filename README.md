# Anexo for Gemini

A local-first, open-source Gemini companion for Chrome and Chromium browsers. Organize Gemini
conversations into folders, keep bookmarks and notes, navigate long threads with a minimap, jump
between chats in a session board, export the open conversation, and bring your own AI provider. No
Anexo account, subscription, or telemetry.

> Anexo for Gemini is the Gemini port of [Anexo (for ChatGPT)](https://github.com/duzui300/Anexo).
> It is an independent project and is not affiliated with Google or Gemini.

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [What Gemini supports](#what-gemini-supports)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Privacy and permissions](#privacy-and-permissions)
- [Install](#install)
- [Development](#development)
- [Documentation](#documentation)
- [Troubleshooting](#troubleshooting)
- [License](#license)

## Screenshots

### Conversation organizer

The floating session organizer launcher sits below Gemini's top bar and opens the organizer drawer
on the right. Folders, search, and the current conversation live here; Gemini's own sidebar stays
untouched.

![Anexo conversation organizer on gemini.google.com](docs/images/gemini-organizer.png)

### Right rail

The floating rail keeps the minimap, bookmarks, notes, Side Chat, and follow-ups beside the
transcript. Tabs stay docked vertically while closed and expand into a horizontal bar when open.

![Anexo minimap in the right rail on gemini.google.com](docs/images/gemini-rail.png)

### Session board

The full-screen Sessions board groups conversations by time, filters by folder, notes, or
bookmarks, searches loaded chats, and moves one or many chats by drag or bulk action.

![Anexo Sessions board on gemini.google.com](docs/images/gemini-board.png)

### Command Center

Workspace settings, prompt library, privacy, BYOK, and the Gemini adapter diagnostics live in one
two-column ledger.

![Anexo Command Center with the Gemini adapter diagnostics](docs/images/gemini-command-center.png)

## Features

- **Conversation organizer** — nested folders with a twelve-color Google Material palette,
  drag-to-nest and sibling ordering, search over the Gemini chats already loaded in the sidebar
  plus local folder paths, note text and anchors, and bookmark previews, local recency time
  buckets, infinite scroll, multi-select, and bulk moves.
- **Session board** — a full-screen workspace with a flat folder rail, notes/bookmark filters,
  time-grouped cards, folder pills, drag-and-drop moves, title search, and a collapsible BYOK
  **AI Organize** copilot for batch folder categorization with one-click undo.
- **Quick switch** — `Ctrl/Cmd+Shift+K` opens a keyboard palette for chats, folders, prompts, and
  commands.
- **Command Center** — workspace, conversation tools, appearance, privacy, AI provider, prompt
  library, data import/export/reset, keyboard shortcuts, and live Gemini adapter diagnostics.
- **Right rail** — minimap with search and jump-to-message, bookmarks and notes with local text
  filters, notes anchored to messages and selections, Side Chat grounded in the rendered
  conversation, follow-up suggestions (local heuristic or BYOK AI), and an export menu for the
  open chat.
- **Selection actions** — selecting text in a Gemini reply offers Note, Save prompt, and Copy.
- **Prompt library** — local prompts, `{{variable}}` / `{{variable:default}}` fill-in fields,
  local prompt packs, a `//` composer trigger that also works mid-draft, JSON import/export,
  click-to-insert, and optional BYOK prompt polishing.
- **Exports** — Markdown, self-contained HTML, and print-to-PDF for the conversation currently
  open in Gemini, with an optional notes and bookmarks appendix. Export from the sidebar row
  menu, the right rail header, or Quick Switch.
- **BYOK AI** — any OpenAI-compatible endpoint, with presets for OpenAI, Anthropic, OpenRouter,
  Groq, Ollama, and LM Studio. Reasoning effort, thinking budget, temperature, output limit,
  streaming, and connection testing are available. The API key stays in extension-only storage.
- **Local-first data** — folders, bookmarks, notes, prompts, and settings live in
  `chrome.storage.local` on your device. There is no Anexo server, account system, analytics, or
  remote configuration.

## What Gemini supports

Anexo reads Gemini's rendered page. It does not call Gemini's internal API.

- **History and search** cover the conversation rows Gemini has rendered in its sidebar, the open
  conversation, and Anexo's per-account local cache. Search indexes titles along with local folder
  paths, note text and anchors, and bookmark previews; time buckets reflect local seen or
  annotation activity. When Gemini loads its sidebar collapsed, Anexo briefly expands it to read
  the rows, restores the collapsed state, and keeps the titles in local extension storage so known
  history survives reloads and browser restarts. Reaching the bottom of the organizer or session
  board asks Gemini's own history list for another batch of older chats. Signed-out pages render
  no history, so only the open chat is indexed.
- **Native rename, star, archive, and delete are not available**, so those controls are not shown.
  Folder assignments, bookmarks, and notes are Anexo-local.
- **Export and detailed message reads cover the open conversation only.** Markdown, HTML, and
  print-to-PDF append the open conversation's notes and bookmarks when present. Both classic
  Angular and Gemini's newer Island UI (`declared-route-island-page`) transcript layouts are
  supported. Off-screen chats would require navigating Gemini.
- **Message timestamps are not available** in Gemini's DOM, so the timestamp feature is omitted.
- **Projects/Gems** are not mirrored.
- The page adapter is unofficial and may break when Gemini changes its DOM.

## Keyboard shortcuts

| Action           | Shortcut                                         |
| ---------------- | ------------------------------------------------ |
| Quick switch     | `Ctrl/Cmd+Shift+K`                               |
| Command Center   | `Ctrl/Cmd+Shift+Comma`                           |
| Prompt optimizer | `Ctrl/Cmd+Shift+E` while writing in the composer |
| Prompt palette   | Type `//` in the composer                        |

On macOS, use `Command` in place of `Ctrl`.

## Privacy and permissions

Workspace data lives in `chrome.storage.local` on your device. AI provider keys live in
extension-origin IndexedDB, or in `chrome.storage.session` when you choose session-only storage.
Anexo has no server, analytics, or telemetry.

Anexo requests only the `storage` permission, host access to `https://gemini.google.com/*`, and
optional host access to the AI provider you configure. It does not request `identity`, `cookies`,
`tabs`, `webRequest`, `notifications`, or `unlimitedStorage`.

AI requests go directly from the extension background to the provider you configure. Content
scripts never see API keys. See [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

## Install

### From source

```bash
npm install
npm run build
```

Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, choose **Load
unpacked**, and select `.output/chrome-mv3`. Reload any open Gemini tabs after installing or
updating the extension.

For development, `npm run dev` starts WXT in watch mode; load `.output/chrome-mv3-dev`. Run
`npm run icons` only after changing `public/logo.svg`.

### Build a release zip

```bash
npm run zip
```

The archive is written to `.output/anexo-for-gemini-<version>-chrome.zip`.

## Development

```bash
npm run typecheck
npm run lint
npm run test
npm run check        # format check + typecheck + lint + coverage + build + forbidden-string scan
npm run format:check
```

Run the deterministic browser suite against the Gemini fixture:

```bash
E2E=1 npm run build
npm run test:e2e
```

The fixture lives in `tests/fixtures/gemini/page.html`; Playwright serves it for
`https://gemini.google.com/**`, and the mock OpenAI server covers BYOK flows.

Run the real-site smoke test with a headed Chromium window. It loads the production build, drives
`gemini.google.com` anonymously, and writes screenshots under `reference-local/live-gemini/`:

```bash
npm run build
npm run test:live
```

Anonymous Gemini has a prompt quota, so the live test may need a retry after a pause.

## Documentation

- [Architecture](docs/architecture.md) — injected surfaces, shadow DOM, stores, and data flow.
- [Gemini adapter](docs/gemini-adapter.md) — selectors, navigation, capabilities, and limits.
- [Data model](docs/data-model.md) — schema, migrations, commands, and backups.
- [BYOK](docs/byok.md) — provider configuration, key storage, streaming, and permissions.
- [UI spec](docs/ui-spec.md) — design tokens, layout, and interaction rules.
- [Testing](docs/testing.md) — unit, fixture E2E, and real-site coverage.
- [Feature parity](docs/parity.md) — what ships and what is intentionally left out.

## Troubleshooting

- **The organizer or rail is missing.** Reload the Gemini tab after installing or updating. Check
  that the surface is enabled in the popup or Command Center.
- **History is short or empty.** Anexo can only list chats Gemini has rendered in its sidebar or
  that it has cached from an earlier visit. Signed-out sessions have no saved history; the open
  conversation is still indexed. If the native sidebar is collapsed, Anexo expands it briefly
  behind the organizer and restores it.
- **Export is missing on a row.** Export is offered only for the conversation currently open, via
  that row's menu, the open right rail header, or Quick Switch (`Ctrl/Cmd+Shift+K`). Open the chat
  first, then reload the Gemini tab if the rebuilt extension still shows the old UI.
- **AI requests fail.** Open Options, grant host access to the provider, and use Test connection.
  Local providers such as Ollama and LM Studio do not require an API key.
- **The page adapter breaks.** Gemini changes its DOM regularly. Open Command Center > About and
  check the capability badges before filing an issue.
- **Resetting data.** Export a backup from Options first. Reset removes folders, bookmarks, notes,
  prompts, settings, and the stored API key.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
