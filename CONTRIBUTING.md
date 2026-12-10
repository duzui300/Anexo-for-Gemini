# Contributing

## Setup

```bash
npm install
npm run icons
npm run dev
```

Load `.output/chrome-mv3-dev` as an unpacked extension in Chrome or Edge.

## Before opening a pull request

```bash
npm run check
```

This runs typecheck, ESLint, unit tests, a production build, and a forbidden-string scan. Add or
update tests for behavior changes. Keep the bundle small: no UI kits, AI SDKs, or remote code.

## Architecture rules

- `src/gemini/` is the only place that knows Gemini DOM selectors, page navigation, or the
  DOM-backed conversation adapter.
- `src/data/` owns the database schema, migrations, and the background single-writer queue.
- `src/domain/` is pure logic and must not touch the DOM or Chrome APIs.
- `src/features/` uses services and stores; it must not read raw selectors or page structure.
- `src/ai/` has no Chrome API calls directly; adapters are injected.
- Content scripts never receive the AI API key.

## Gemini selector changes

Gemini changes its DOM regularly. When a surface breaks:

1. Add or update the selector/fallback in `src/gemini/selectors.ts`, and adjust the DOM-backed
   history/detail rules in `src/gemini/conversations.ts` if needed.
2. Update `tests/fixtures/gemini/page.html` to match the rendered shape.
3. Add an e2e assertion for the surface.
4. Keep the capability probe honest: if a capability is missing, hide or omit the surface or action
   instead of throwing. Native rename, star, archive, and delete are not available through this
   adapter and must stay gated off.

## Commit style

Conventional commits are appreciated (`feat:`, `fix:`, `docs:`, `test:`, `chore:`). Keep PRs
focused. Do not add telemetry, remote configuration, or account systems.
