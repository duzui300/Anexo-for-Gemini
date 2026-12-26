# Testing

## Commands

```bash
npm run typecheck
npm run lint
npm run test
npm run test:coverage
E2E=1 npm run build   # test extension with fixture origins
npm run test:e2e
npm run build         # production build for the live smoke
npm run test:live
npm run mock:openai   # http://127.0.0.1:11435/v1
npm run scan:forbidden
npm run check         # format check + typecheck + lint + coverage + build + forbidden-string scan
npm run format:check
```

## Unit tests (Vitest)

Vitest runs in jsdom with Testing Library matchers installed; the current suites cover pure logic
and DOM parsing:

- folder tree: cycle validation, ordering, rebalance, recursive delete, Unfiled behavior
- folder colors and legacy-palette mapping
- session board paths, assignment counts, and relative time formatting
- time bucket boundaries in local timezone
- Gemini selectors: `/app/<id>` ids, composer and send/stop buttons, message roles and ids, sidebar
  mount, capability probe
- Gemini conversations: sidebar scraping, title fallback, current-only detail, no-op mutations
- conversation list merge and pending folder assignment
- command search scoring and ranking
- text utilities: whitespace normalization, hashing, clipping, byte estimates
- AI provider URL normalization, error mapping, prompt builders, SSE frames, and follow-up parsing
- export builders for Markdown, HTML, and the ZIP utility
- schema validation, migrations, deep merge, import parsing
- database commands
- focus-layer manager: layer stacking, Shadow DOM focus return, inert/hidden/tabindex=-1 filtering,
  organizer drawer focus handoffs, and composer focus preservation

## End-to-end tests (Playwright)

Build a test extension with `E2E=1 npm run build`; the E2E build pre-grants the local mock provider
origin so the optional-permission prompt stays out of automated runs. Then run `npm run test:e2e`.

The deterministic fixture is `tests/fixtures/gemini/page.html`, served for
`https://gemini.google.com/**`. It parses `/app/<id>`, `/u/<n>/app/<id>`, `/b/<n>/app/<id>`,
`/gem/<gemId>/<id>`, and `/share/<id>` routes using the same path rules as
`src/gemini/selectors.ts`. By default it models the classic Angular Gemini shape: a `bard-sidenav`
with history rows (plus one anchor-shaped row), a `chat-window` with `.conversation-container`
turns built from `user-query` and `model-response`, a hidden `screen-reader-user-query-label`, a
`rich-textarea` Quill composer, and a Send button. It contains sample chats, one of which stays
hidden on empty `/app` routes. Query parameters control fixture variants:

- `?theme=dark`: enables Gemini's `dark-theme` body mode.
- `?collapsed=1` and `?toggle=1`: starts `bard-sidenav` collapsed and optionally mounts expand/close
  toggle buttons.
- `?lazy=1`: renders 30 initial history rows and appends 20-row batches on sidebar scroll up to 120.
- `?lazy=stall`: renders 30 initial history rows with a loading indicator and stops appending rows
  on scroll to exercise the 2,500ms paging timeout path.
- `?ui=island`: renders Island UI markup (`declared-route-island-page`, `[data-testid="user-query"]`,
  `[data-testid="user-prompt-content"]`, `[data-testid="model-response"]`, code blocks, action bars,
  and a non-Quill `contenteditable="true"` composer).
- `?testid=hyphen`: uses hyphenated `data-test-id` attributes instead of `data-testid` on Island UI
  nodes.
- `?clean=1`: starts the fixture with a clean default state without extra variant chrome.

It deliberately does not model native rename, star, archive, delete, timestamps, or a live Gemini
backend.

Scenarios cover the three surfaces, organizer folders and assignment, loaded-chat search, feature
toggles, quick switch, the session board, selection actions, the prompt palette, minimap,
bookmarks and notes, current-conversation export, extension pages, and BYOK configuration and
streaming through the mock OpenAI server.

`scripts/mock-openai-server.mjs` provides SSE responses with `mock-ok`, `mock-optimizer`,
`mock-followups`, `mock-copilot`, `mock-401`, `mock-429`, `mock-slow`, and `mock-abort`.

## Live smoke

```bash
npm run build
npm run test:live
```

`scripts/live-gemini-smoke.mjs` loads the production build in a headed Chromium profile and drives
`gemini.google.com` anonymously. It checks that the surfaces inject, creates a local folder, sends
one real prompt, confirms the open conversation is indexed, builds and jumps from the minimap,
opens the selection toolbar and `//` palette, opens the session board, exports the open
conversation as Markdown, and applies the dark theme. Screenshots are written under
`reference-local/live-gemini/`.

Anonymous Gemini has a prompt quota; the test can fail to receive a real reply and may need a
retry after a pause. It is a smoke test, not a substitute for the fixture suite.

## Mock provider

```bash
npm run mock:openai
```

Configure in Anexo options:

- Base URL: `http://127.0.0.1:11435/v1`
- API key: `test-key`
- Model: `mock-ok` (or `mock-optimizer`, `mock-followups`)

## Manual QA

Fresh Chrome profile; load `.output/chrome-mv3` unpacked. Check:

- signed-out Gemini; new chat, existing chat, SPA navigation, streaming replies
- light/dark/system; 80/100/125% zoom; 1280/1440/1920 widths
- long conversation with code, headings, images, math, links, regeneration
- every surface and setting; organizer folders, moves, board filters, bulk moves
- current-conversation export only; export in an editor/browser/print dialog
- AI: valid/invalid key, wrong base URL, denied permission, 401, 429, timeout, abort
- keyboard-only traversal, focus return, Escape, reduced motion
- multi-tab storage sync, corrupt storage recovery, disable/re-enable cleanup
- network audit: only `https://gemini.google.com/*` and the configured provider; no key in DOM,
  storage, or console
