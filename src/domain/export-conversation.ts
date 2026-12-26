import type { Bookmark, Note } from '@/data/schema';
import type { ConversationDetail, ConversationMessage } from '@/types/conversation';

export interface ConversationExportOptions {
  notes?: readonly Note[];
  bookmarks?: readonly Bookmark[];
  includeAnnotations?: boolean;
}

function messagesOf(detail: ConversationDetail): ConversationMessage[] {
  return detail.messages.filter(
    (message) => message.role === 'user' || message.role === 'assistant',
  );
}

function roleLabel(role: string): string {
  if (role === 'user') return 'User';
  if (role === 'assistant') return 'Assistant';
  if (role === 'system') return 'System';
  if (role === 'tool') return 'Tool';
  return 'Message';
}

function filterAnnotations(
  detail: ConversationDetail,
  options?: ConversationExportOptions,
): { notes: Note[]; bookmarks: Bookmark[] } {
  if (options?.includeAnnotations === false) {
    return { notes: [], bookmarks: [] };
  }
  const notes = (options?.notes ?? [])
    .filter((note) => note.conversationId === detail.id)
    .sort((a, b) => a.messageIndex - b.messageIndex || a.createdAt - b.createdAt);
  const bookmarks = (options?.bookmarks ?? [])
    .filter((bookmark) => bookmark.conversationId === detail.id)
    .sort((a, b) => a.messageIndex - b.messageIndex || a.createdAt - b.createdAt);
  return { notes, bookmarks };
}

function slug(value: string): string {
  return (
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'chat'
  );
}

function timestampLabel(value: number | null): string {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return '';
  }
}

export function conversationFileName(detail: ConversationDetail, extension: string): string {
  const safeId =
    detail.id
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .toLowerCase()
      .slice(0, 8) || 'id';
  return `gemini-${slug(detail.title || 'untitled')}-${safeId}.${extension}`;
}

export function conversationToMarkdown(
  detail: ConversationDetail,
  options?: ConversationExportOptions,
): string {
  const lines: string[] = [`# ${detail.title || 'Untitled'}`, '', `> Conversation: ${detail.id}`];
  if (detail.createTime) lines.push(`> Created: ${timestampLabel(detail.createTime)}`);

  for (const message of messagesOf(detail)) {
    lines.push('', '---', '');
    const label = message.role === 'user' ? '### 🧑 User' : '### 🤖 Assistant';
    lines.push(label, '', message.text);
  }

  const { notes, bookmarks } = filterAnnotations(detail, options);
  if (notes.length > 0 || bookmarks.length > 0) {
    lines.push('', '---', '', '## Notes & Bookmarks');

    if (notes.length > 0) {
      lines.push('', '### Notes');
      for (const note of notes) {
        const heading = `- **Message #${note.messageIndex + 1} (${roleLabel(note.role)})**`;
        lines.push('', heading);
        const anchor = note.anchorText?.trim();
        if (anchor) {
          const quoted = anchor
            .split('\n')
            .map((line) => `  > ${line}`)
            .join('\n');
          lines.push(quoted);
        }
        const body = note.text
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n');
        lines.push(body);
      }
    }

    if (bookmarks.length > 0) {
      lines.push('', '### Bookmarks');
      for (const bookmark of bookmarks) {
        const preview = bookmark.preview.replace(/\s+/g, ' ').trim();
        lines.push(
          `- **Message #${bookmark.messageIndex + 1} (${roleLabel(bookmark.role)})**: ${preview}`,
        );
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textToHtmlParagraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((chunk) => `<p>${escapeHtml(chunk).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

function renderAppendixHtml(notes: readonly Note[], bookmarks: readonly Bookmark[]): string {
  if (notes.length === 0 && bookmarks.length === 0) return '';

  const sections: string[] = [];

  if (notes.length > 0) {
    const items = notes
      .map((note) => {
        const anchor = note.anchorText?.trim();
        const anchorHtml = anchor
          ? `\n<blockquote class="annotation-anchor">${escapeHtml(anchor).replace(/\n/g, '<br>')}</blockquote>`
          : '';
        return `<article class="annotation-item annotation-note">\n<h4>Message #${note.messageIndex + 1} &middot; ${escapeHtml(roleLabel(note.role))}</h4>${anchorHtml}\n${textToHtmlParagraphs(note.text)}\n</article>`;
      })
      .join('\n');
    sections.push(
      `<section class="appendix-section appendix-notes">\n<h3>Notes</h3>\n${items}\n</section>`,
    );
  }

  if (bookmarks.length > 0) {
    const items = bookmarks
      .map(
        (bookmark) =>
          `<li class="annotation-item annotation-bookmark"><strong>Message #${bookmark.messageIndex + 1} &middot; ${escapeHtml(roleLabel(bookmark.role))}</strong>: ${escapeHtml(bookmark.preview).replace(/\n/g, '<br>')}</li>`,
      )
      .join('\n');
    sections.push(
      `<section class="appendix-section appendix-bookmarks">\n<h3>Bookmarks</h3>\n<ul class="bookmark-list">\n${items}\n</ul>\n</section>`,
    );
  }

  return `\n<section class="appendix">\n<h2>Notes &amp; Bookmarks</h2>\n${sections.join('\n')}\n</section>`;
}

export function conversationToHtml(
  detail: ConversationDetail,
  options?: ConversationExportOptions,
): string {
  const title = escapeHtml(detail.title || 'Untitled');
  const blocks = messagesOf(detail)
    .map((message) => {
      const role = message.role === 'user' ? 'User' : 'Assistant';
      const paragraphs = textToHtmlParagraphs(message.text);
      return `<section class="message ${message.role}">\n<h2>${role}</h2>\n${paragraphs}\n</section>`;
    })
    .join('\n');

  const { notes, bookmarks } = filterAnnotations(detail, options);
  const appendix = renderAppendixHtml(notes, bookmarks);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Gemini export</title>
<style>
  :root { color-scheme: light; }
  body { font-family: "Google Sans", "Google Sans Text", Roboto, ui-sans-serif, system-ui, sans-serif;
         max-width: 760px; margin: 0 auto; padding: 24px 16px 64px; color: #1f1f1f;
         background: #fff; line-height: 1.6; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .05em; color: #5f6368; margin: 0 0 8px; }
  h3 { font-size: 15px; color: #1f1f1f; margin: 16px 0 8px; }
  h4 { font-size: 12px; color: #5f6368; margin: 0 0 6px; font-weight: 600; }
  .message { margin: 16px 0; }
  .message.user { border-left: 3px solid #0b57d0; padding-left: 12px; }
  .message.assistant { border-left: 3px solid #9b72cb; padding-left: 12px; }
  p { margin: 8px 0; overflow-wrap: anywhere; }
  .appendix { margin-top: 32px; padding-top: 20px; border-top: 1px solid #dadce0; }
  .annotation-item { margin: 12px 0; padding: 10px 12px; border: 1px solid #e0e3e7; border-radius: 6px; background: #f8f9fa; }
  .annotation-anchor { margin: 0 0 8px; padding-left: 10px; border-left: 2px solid #9aa0a6; color: #444746; font-style: italic; overflow-wrap: anywhere; }
  .bookmark-list { list-style: none; padding: 0; margin: 8px 0 0; }
  footer { margin-top: 32px; color: #5f6368; font-size: 12px; }
  @page { margin: 16mm 14mm; }
  @media print {
    * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { max-width: none; margin: 0; padding: 0; font-size: 11pt; line-height: 1.5; color: #111; background: #fff; }
    h1, h2, h3, h4 { break-after: avoid; page-break-after: avoid; }
    .message, .annotation-item, blockquote { break-inside: avoid; page-break-inside: avoid; }
    .message.user { border-left: 3px solid #0b57d0; }
    .message.assistant { border-left: 3px solid #9b72cb; }
    .appendix { border-top: 1px solid #9aa0a6; }
    footer { margin-top: 20px; }
  }
</style>
</head>
<body>
<h1>${title}</h1>
<p>Conversation: ${escapeHtml(detail.id)}</p>
${blocks}${appendix}
<footer>Exported by Anexo (open source). Not affiliated with Google.</footer>
</body>
</html>
`;
}
