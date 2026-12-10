# Anexo

A local-first, open-source ChatGPT companion for Chrome and Chromium browsers. Organize
conversations into folders, keep bookmarks and notes, navigate long threads with a minimap, move
between chats with a full-screen Sessions board, export your work, and bring your own AI provider.
No Anexo account, subscription, or telemetry.

> Anexo is an independent project. It is not affiliated with OpenAI or any other provider.

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Privacy and permissions](#privacy-and-permissions)
- [Install](#install)
- [Development](#development)
- [Documentation](#documentation)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)
- [License](#license)

## Screenshots

### Conversation organizer

A leaf button sits below ChatGPT's Share control and opens the organizer as a floating drawer. The
drawer closes on an outside click or Escape, and ChatGPT's own sidebar stays untouched.

![Anexo conversation organizer in light mode](docs/images/organizer-light.png)

### Session board

The full-screen Sessions workspace opens from the organizer header or quick switch. A flat folder
rail shows full paths and chat counts, cards are grouped by Today, Yesterday, Previous 7 days, and
Previous 30 days, and every card carries a folder pill for a direct move. Filter by Starred,
Unfiled, Has notes, or Has bookmarks, search every chat, and select cards for bulk actions.

![Anexo Sessions board with a folder rail, filters, and time-grouped conversation cards](docs/images/session-board-light.png)

### Right rail

A floating tool tray keeps the minimap, bookmarks, notes, Side Chat, and follow-ups within reach. It
keeps its vertical dock when closed and expands into a horizontal tab bar when open.

![Anexo minimap in the floating right rail, dark mode](docs/images/right-rail-dark.png)

### Command Center

Workspace, conversation tools, appearance, privacy, AI provider, prompt library, data, shortcuts,
and adapter diagnostics live in one two-column ledger.

<table>
  <tr>
    <td width="50%"><img src="docs/images/command-center-light.png" alt="Anexo Command Center in light mode"></td>
    <td width="50%"><img src="docs/images/command-center-dark.png" alt="Anexo Command Center in dark mode"></td>
  </tr>
  <tr>
    <td align="center">Light</td>
    <td align="center">Dark</td>
  </tr>
</table>

### Popup

Quick access to the organizer, right rail, and timestamps, plus AI status and the Command Center.

<p align="center">
  <img src="docs/images/popup-light.png" width="340" alt="Anexo popup">
</p>

## Features

- **Conversation organizer** — nested folders with a twelve-color palette chosen at creation,
  drag-to-nest and sibling reordering, search across all ChatGPT conversations with a local
  fallback, star filters, time buckets, infinite scroll, bulk selection, and Markdown/HTML/ZIP
  export.
- **Session board** — open a full-screen workspace for long histories from the organizer header or
  quick switch. Filter by flat folder full paths, starred chats, notes, or bookmarks; scan
  time-grouped cards with folder color pills and accents; then file one chat from its folder pill
  or move several by dragging them onto the folder rail or using the sticky bulk bar.
- **Quick switch** — `Ctrl/Cmd+Shift+K` opens a keyboard palette for chats, folders, prompts,
  and commands. It searches the full ChatGPT history, not only the rows already on screen.
- **Command Center** — workspace, conversation tools, appearance, privacy, AI provider, prompt
  library, data import/export/reset, keyboard shortcuts, and live ChatGPT adapter diagnostics in
  one place.
- **Real ChatGPT actions** — deleting a conversation in Anexo deletes it from ChatGPT, then clears
  its local folder assignment, bookmarks, and notes. A new chat started from a folder is filed there
  as soon as ChatGPT assigns the real conversation id.
- **Right rail** — minimap with search and jump-to-message, bookmarks, anchored notes, Side Chat
  grounded in the current conversation, and follow-up suggestions (local heuristic or BYOK AI).
  Each tool hides when its setting is off.
- **Inline timestamps** — a muted time label on every rendered turn, with the full date in its
  tooltip. The timestamps setting in the popup and Command Center turns them off.
- **Selection actions** — selecting text in a reply offers Note, Save prompt, and Copy. Notes keep
  the selected passage as the anchor; prompts open in the library with the passage prefilled.
- **Prompt library** — local prompts, a `//` composer trigger, JSON import/export, and
  click-to-insert. New prompts can be polished by the configured AI provider before saving, and the
  composer's polish chip appears only while you are writing.
- **Exports** — Markdown and self-contained HTML for any conversation, plus a bulk ZIP with both
  formats for selected conversations.
- **BYOK AI** — any OpenAI-compatible endpoint, with presets for OpenAI, Anthropic, OpenRouter,
  Groq, Ollama, and LM Studio. Reasoning effort, thinking budget, temperature, output limit,
  streaming, and connection testing are available. The API key stays in extension-only storage.
- **ChatGPT history** — uses your existing ChatGPT session. The short-lived bearer token is kept in
  content-script memory and never written to storage or exposed to the page.
- **Local-first data** — workspace data lives in `chrome.storage.local` on your device. Anexo has
  no server, account system, analytics, or remote configuration.

Known gaps: PDF export, inline bookmark decorations on each turn, CSS Highlight API note anchoring,
and native ChatGPT tool grouping. See [docs/parity.md](docs/parity.md).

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

ChatGPT requests use your existing ChatGPT session. AI requests go directly from the extension
background to the provider you configure. Content scripts never see API keys. See
[PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

Anexo requests only the `storage` permission, host access to ChatGPT, and optional host access to
the AI provider you configure. It does not request `identity`, `cookies`, `tabs`, `webRequest`,
`notifications`, or `unlimitedStorage`.

## Install

### From a release

1. Download the latest `anexo-<version>-chrome.zip` from
   [Releases](https://github.com/duzui300/Anexo/releases/latest).
2. Unzip it.
3. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, and choose
   **Load unpacked** for the unzipped folder.
4. Reload any open ChatGPT tabs. The content script injects on page load.

Updating an unpacked install means replacing the folder contents, then reloading the extension and
the ChatGPT tabs.

### From source

```bash
npm install
npm run dev
```

Open `chrome://extensions`, enable Developer mode, and load `.output/chrome-mv3-dev`.

For a production build, run `npm run build` and load `.output/chrome-mv3`. Run `npm run icons` only
after changing `public/logo.svg`.

### Build a release zip

```bash
npm run zip
```

The archive is written to `.output/anexo-<version>-chrome.zip`. Pushing a `v*` tag runs the release
workflow, which builds the zip, writes `SHA256SUMS.txt`, and attaches both to the GitHub release.

## Development

```bash
npm run typecheck
npm run lint
npm run test
npm run check        # typecheck + lint + unit tests + build + forbidden-string scan
npm run format:check
```

Run the browser suite against an E2E build. Playwright starts the mock ChatGPT and OpenAI servers
itself.

```bash
E2E=1 npm run build
npm run test:e2e
```

The E2E build pre-grants the local mock provider origin so Chrome's optional-permission dialog does
not block automation. Production builds request that host permission on demand from the options
page. Use `npm run mock:openai` only when you want a standalone mock provider on port 11435 for
manual testing.

Unit tests live in `tests/unit`; the Playwright suite lives in `tests/e2e`. See
[docs/testing.md](docs/testing.md).

## Documentation

- [Architecture](docs/architecture.md) — the three injected surfaces, shadow DOM, stores, and data
  flow.
- [ChatGPT adapter](docs/chatgpt-adapter.md) — selectors, navigation, session handling, and backend
  endpoints.
- [Data model](docs/data-model.md) — schema, migrations, commands, and backups.
- [BYOK](docs/byok.md) — provider configuration, key storage, streaming, and permissions.
- [UI spec](docs/ui-spec.md) — design tokens, layout, and interaction rules.
- [Testing](docs/testing.md) — unit and end-to-end coverage.
- [Feature parity](docs/parity.md) — what ships and what is intentionally left out.

## Troubleshooting

- **The organizer or rail is missing.** Reload the ChatGPT tab after installing or updating. Check
  that the surface is enabled in the popup or Command Center.
- **AI requests fail.** Open Options, grant host access to the provider, and use Test connection.
  Local providers such as Ollama and LM Studio do not require an API key.
- **History or jumps look wrong.** ChatGPT changes its internal DOM and web API regularly. Run the
  adapter diagnostics in Command Center > About and open an issue with the failing capability.
- **Resetting data.** Export a backup from Options first. Reset removes folders, bookmarks, notes,
  prompts, settings, and the stored API key.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup,
architecture rules, selector-change guidance, and the pre-PR check. Report vulnerabilities through
the process in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
