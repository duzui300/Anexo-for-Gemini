# Privacy

Anexo for Gemini is local-first. It has no backend service, no account system, no analytics, and no
advertising. It is an independent project, not affiliated with Google.

## What Anexo stores

Workspace data is stored on your device with `chrome.storage.local`:

- folders and conversation-to-folder mappings
- message bookmarks (a short preview, not the full message)
- notes and their anchor text
- prompts
- settings and UI state

Conversation details and minimap rows pass through an in-memory React Query cache; they are not
written to additional `chrome.storage` cache keys.

AI provider keys are stored separately in extension-origin IndexedDB or `chrome.storage.session`, as
described below.

You can export or delete this data at any time from Anexo settings.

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

- `storage` — required to save your folders, bookmarks, notes, prompts, and settings.
- Host access to `https://gemini.google.com/*` — required to inject the UI and read the rendered
  conversation.
- Optional host access to your AI provider — requested only when you configure BYOK.

Anexo does not request `identity`, `cookies`, `tabs`, `webRequest`, `notifications`, or
`unlimitedStorage`.

## Contact

Open an issue in the project repository for privacy questions.
