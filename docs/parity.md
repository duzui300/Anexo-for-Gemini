# Feature parity

Anexo for Gemini is an independent, MIT-licensed Gemini web companion. The table describes what the
current build ships, what the DOM adapter limits, and which account, billing, and promotional
surfaces are intentionally absent.

| Feature                                                                 | Status  | Notes                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Nested folders, twelve-color Material palette, drag-drop, sibling order | Ships   | Virtual Unfiled root; no folder limit                                                                                                                                                                                    |
| Organizer search, time buckets, infinite scroll                         | Partial | Searches titles plus local folder paths, note text/anchors, and bookmark previews with match-source hints; groups chats into local seen/annotation recency buckets; unrendered Gemini message bodies remain out of scope |
| Organizer views: All chats, Unfiled, folder scopes                      | Ships   | Folder scopes include descendant folders                                                                                                                                                                                 |
| Conversation row menu: move, copy link, export open chat                | Partial | Markdown and HTML only, and only for the conversation currently open; no rename, star, archive, delete, or details                                                                                                       |
| Multi-select and bulk move                                              | Ships   | Bulk actions move chats only; no bulk archive, delete, star, or export                                                                                                                                                   |
| Session board: folder rail, notes/bookmark filters, time cards, moves   | Ships   | No Starred scope; no archive, delete, or star actions                                                                                                                                                                    |
| Message bookmarks and notes                                             | Ships   | Notes store anchor text, jump to the matched passage, and paint inline CSS Highlights when supported                                                                                                                     |
| Right rail: minimap, bookmarks, notes                                   | Ships   | Tabs hide when their feature setting is off; Notes and Bookmarks include local text filters across Current and All scopes; no inbox                                                                                      |
| Minimap outline/search/prompt/code filters/jump                         | Ships   | Reads the rendered conversation detail; no separate cache                                                                                                                                                                |
| Side Chat grounded in the rendered conversation                         | Ships   | BYOK required; no rating backend                                                                                                                                                                                         |
| Prompt library, `//` palette, click-to-insert, JSON import/export       | Ships   | Supports `{{variable}}` / `{{variable:default}}` fill modal, mid-draft `//` insertion, and local prompt packs                                                                                                            |
| Quick switch (`Ctrl/Cmd+Shift+K`)                                       | Ships   | Searches chats (titles and local folder, note, and bookmark metadata), folders, prompts, and commands from one keyboard palette                                                                                          |
| Exports: Markdown/HTML for the open conversation                        | Partial | PDF and bulk ZIP are not offered; bulk ZIP would require navigating every selected chat                                                                                                                                  |
| Follow-up suggestions                                                   | Ships   | Local heuristic fallback; AI suggestions require BYOK                                                                                                                                                                    |
| Prompt optimizer                                                        | Ships   | BYOK; edits the prompt and never answers it                                                                                                                                                                              |
| Settings, Command Center, popup, welcome, options                       | Ships   | Includes live Gemini adapter diagnostics in Command Center > About                                                                                                                                                       |
| Keyboard shortcuts                                                      | Ships   | Quick switch, Command Center, prompt palette, optimizer                                                                                                                                                                  |
| Native rename/star/archive/delete                                       | Removed | Gemini's DOM exposes no supported mutation path, so the UI does not render these controls                                                                                                                                |
| Message timestamps                                                      | Removed | Gemini's DOM does not expose timestamps, so no inline labels are shown                                                                                                                                                   |
| Projects/Gems mirroring                                                 | Removed | Not read or shown                                                                                                                                                                                                        |
| Account, Google sign-in, billing, plans                                 | Removed | No identity permission; not affiliated with Google                                                                                                                                                                       |
| Usage limits, tiers, upsell, counters                                   | Removed | No such schema fields                                                                                                                                                                                                    |
| Telemetry, remote flags/config, notifications, review prompts, offers   | Removed | No remote configuration and no Anexo server                                                                                                                                                                              |
| `page-size.js` fetch patch and 429 tap                                  | Removed | No page network interception                                                                                                                                                                                             |
| Side Chat rating backend                                                | Removed | No ratings sent                                                                                                                                                                                                          |

## Known limits

- Conversation history covers chats Gemini has rendered in its sidebar, the open conversation, and
  Anexo's per-account local cache. Search indexes titles along with local folder paths, note text,
  note anchors, and bookmark previews; unrendered Gemini message bodies are not searched, and time
  buckets reflect local seen or annotation activity because Gemini's DOM does not expose server
  timestamps. Signed-out sessions render no saved history.
- Conversation detail, Side Chat context, follow-ups, the minimap, and export cover only the
  conversation currently in the URL. Off-screen chats would require navigating Gemini.
- The adapter is unofficial and may break when Gemini changes its DOM. Command Center > About
  reports the current capabilities.
- Folders, bookmarks, and notes are Anexo-local. They do not affect Gemini's own conversation list
  or account state.
