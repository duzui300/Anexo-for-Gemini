# Privacy

Anexo for Gemini is local-first. It has no backend service, no account system, no analytics, and no
advertising. It is an independent project, not affiliated with Google.

## What Anexo stores

Anexo stores local data on your device in `chrome.storage.local` across three active key families:

- `anexo:db` — workspace data, including:
  - folders and conversation-to-folder mappings
  - message bookmarks (a short preview, not the full message)
  - notes and their anchor text
  - prompts
  - settings and UI state
- `anexo:gemini-conversation-cache` — a local conversation title cache storing up to 500 entries per
  account (`id`, `title`, `lastSeen`, and optional `lastActiveAt` local activity timestamp,
  `account`, `routeKind`, and `gemId` fields), including chats that you never organized or
  annotated. Full message bodies and minimap rows remain in an in-memory React Query cache only.
- `anexo:backup:<timestamp>` — up to 3 full database snapshots saved automatically before import
  replacement or corrupted-storage recovery.

Anexo also uses `chrome.storage.session` for ephemeral in-session state:

- `anexo:tabState:<tabId>` — temporary per-tab state for pending folder assignments (10-minute TTL)
  and pending message jumps (2-minute TTL), cleared when consumed, expired, or when the tab closes.
- Session-only AI provider keys (if you choose session-only mode instead of extension-origin
  IndexedDB), as described below.

You can export or delete this data at any time from Anexo settings. Resetting local data with
**Clear all data** in Settings (which dispatches `db/reset`) resets `anexo:db` and clears all
`anexo:backup:*` snapshots, `anexo:gemini-conversation-cache`, and stored API keys.

## Network requests

Anexo itself contacts only your optional AI provider. It also runs on Gemini pages:

1. **Gemini** (`https://gemini.google.com/*`) — the content script reads the page Gemini has
   rendered to list the conversation links in Gemini's sidebar, read the open conversation, and
   export it. Anexo makes no direct requests to Gemini's servers and does not use a Gemini account
   token. This DOM adapter is unofficial and can break when Gemini changes its page.
2. **Your AI provider** (optional) — only when you configure BYOK and invoke an AI feature.
   Requests go from the extension background directly to the base URL you configure. Anexo does
   not proxy, log, or retain prompts on any server.

No requests are made to Anexo-owned servers. There is no telemetry, crash reporting, remote
configuration, or A/B testing.

## API keys

Your AI API key is stored in extension-origin IndexedDB (or session storage if you choose
session-only mode). It is never written to `chrome.storage.local`, never exposed to content
scripts, and never inserted into Gemini pages. See [SECURITY.md](SECURITY.md).

## Permissions

- `storage` — required to save your workspace data (folders, bookmarks, notes, prompts, and
  settings), the local conversation title cache, and local recovery backups.
- Host access to `https://gemini.google.com/*` — required to inject the UI and read the rendered
  conversation.
- Optional host access to your AI provider — requested only when you configure BYOK.

Anexo does not request `identity`, `cookies`, `tabs`, `webRequest`, `notifications`, or
`unlimitedStorage`.

## Contact

Open an issue in the project repository for privacy questions.
