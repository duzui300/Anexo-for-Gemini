# Security

## Threat model

Anexo runs in two trust zones:

- **Content script** — isolated from page JavaScript by Chrome, but sharing the DOM. It reads the
  rendered Gemini conversation and injects the Anexo surfaces. It does not call Gemini's internal
  API and does not hold a Gemini access token.
- **Extension background/options** — holds the AI provider configuration and API key. Content
  scripts cannot read extension-origin IndexedDB and are never sent the key.

The AI key is stored in extension-origin IndexedDB by default, or in `chrome.storage.session` with
`TRUSTED_CONTEXTS` access in session-only mode. It is never written to `chrome.storage.local`,
never injected into Gemini pages, and never included in logs or error messages.

This protects against page JavaScript and accidental exposure through content scripts. It does not
protect against a compromised browser profile, malicious local software, or a malicious extension
with broad permissions. A passphrase-encrypted vault is a possible future enhancement, not a
replacement for OS account security.

## AI requests

- Requests are constructed and sent by the background service worker.
- Content scripts send semantic requests only (`optimizer`, `sideChat`, `followups`, `sessionAgent`);
  they cannot choose the base URL, model, headers, or key.
- Base URLs must be HTTPS, except `localhost`/`127.0.0.1`.
- Redirects to a different origin are rejected.
- Response bodies are streamed to the requesting tab and not persisted.
- Prompt text is never logged. A local debug buffer, if enabled, records metadata only.

## Gemini integration

Anexo's adapter is DOM-backed and read-only. It reads conversation rows and anchors from
`bard-sidenav` and message nodes from the rendered transcript. It does not use Gemini's internal RPC
endpoints, does not store a Gemini token, and does not offer native rename, star, archive, or
delete. Conversation detail and export cover only the conversation currently open. Content-script
downloads and print-to-PDF exports route through an isolated extension-origin `export-runner.html`
page so no `<a download>`, `<iframe>`, or `blob:` URLs are created in the Gemini host DOM. The
selectors are unofficial and may change without notice; Command Center > About reports the current
capability badges.

Anexo requests host access to `https://gemini.google.com/*` and optional host access only to the AI
provider you configure.

## Dependency audits

`npm audit --omit=dev` reports zero advisories across all production dependencies.

In the development toolchain, `wxt` (`0.21.5`, declared as `^0.21.4`) and `@wxt-dev/module-react` transitively pull in `linkedom` -> `htmlparser2@10.1.0` -> nested `domutils@3.2.2`, which is affected by upstream-blocked high advisories (`GHSA-42h4-gpjh-8xhf`, `GHSA-67qx-9g9r-35qr`, `fixAvailable: false`). These packages are dev-only and are not bundled into the extension. CI enforces `npm audit --omit=dev --audit-level=high` for production dependencies and `npm audit --audit-level=critical` across the full dependency tree to block critical dev-toolchain regressions until upstream publishes a non-breaking fix.

## Reporting a vulnerability

Please open a private security advisory in the project repository, or email the maintainers if a
private channel is listed. Include reproduction steps and the affected version. Do not include real
API keys or private conversation content.
