# Feature parity

Anexo rebuilds the useful, local-first feature set of its reference product and intentionally omits
every account, billing, quota, telemetry, and promotional surface.

| Feature                                                                                            | Phase 1 | Phase 2                 | Notes                                                                                             |
| -------------------------------------------------------------------------------------------------- | ------- | ----------------------- | ------------------------------------------------------------------------------------------------- |
| Nested folders, colors, drag-drop, move-to-root                                                    | Yes     | —                       | Virtual Unfiled root; no folder limit                                                             |
| Conversation search, star filter, time buckets, infinite scroll                                    | Yes     | —                       | ChatGPT search across all chats with a local fallback; star filter, time buckets, infinite scroll |
| Conversation menu: rename, star, archive, delete, copy link, open tab, note, details, move, export | Yes     | —                       | Pin and star consolidate to native Star                                                           |
| Multi-select + bulk archive/delete/move/star/export                                                | Yes     | —                       | Actions run serially; no progress, stop, retry, or 429 pause UI                                   |
| Message timestamps                                                                                 | Yes     | —                       | Inline per-turn label from the conversation snapshot; full date in the tooltip                    |
| Message bookmarks and notes with highlights                                                        | Yes     | —                       | Bookmarks and anchored notes; CSS Highlight API anchoring is not implemented                      |
| Right rail: minimap, bookmarks, notes                                                              | Yes     | —                       | Tabs hide when their feature setting is off; no inbox                                             |
| Minimap outline/search/depth/code filter/auto-follow/jump                                          | Yes     | —                       | Reads the conversation snapshot; no separate cache                                                |
| Prompt library, `//` palette, variables, packs                                                     | Partial | —                       | Library and palette ship; variables and packs are not implemented                                 |
| Quick switch (`Ctrl/Cmd+Shift+K`)                                                                  | Yes     | —                       | Searches chats, folders, prompts, and commands from one keyboard palette                          |
| Exports: Markdown/HTML/PDF, bulk ZIP                                                               | Partial | —                       | Markdown, HTML, and bulk ZIP ship; PDF and bulk PDF are not implemented                           |
| Heuristic follow-up suggestions                                                                    | Yes     | —                       | Free fallback                                                                                     |
| Prompt optimizer, side chat, AI follow-ups                                                         | Hidden  | BYOK                    | Opt-in; no automatic requests                                                                     |
| Settings, Command Center, popup, welcome, onboarding                                               | Yes     | Adds AI provider        | No account tab                                                                                    |
| Keyboard shortcuts                                                                                 | Yes     | Adds optimizer shortcut | Quick switch, Command Center, prompt palette, optimizer                                           |
| Account, Google sign-in, Stripe, billing, plans                                                    | Removed | Removed                 | No identity permission                                                                            |
| Usage limits, tiers, upsell, counters                                                              | Removed | Removed                 | No such schema fields                                                                             |
| Telemetry, remote flags/config, notifications, review prompts, offers                              | Removed | Removed                 | No remote config                                                                                  |
| `page-size.js` fetch patch and 429 tap                                                             | Removed | Removed                 | May return as opt-in experiment                                                                   |
| Side Chat rating backend                                                                           | Removed | Removed                 | No ratings sent                                                                                   |

## Replacement surfaces

- Account tab → AI Provider settings (Phase 2).
- Popup account card → quick toggles and status.
- Welcome sign-in/plans → three-step local onboarding.
- Footer upgrade/usage → removed.
- Inbox → removed.
- Help form → About, privacy, shortcuts, and source links.
