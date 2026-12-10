import type { ConversationDetail, ConversationMessage } from '@/types/conversation';

function messagesOf(detail: ConversationDetail): ConversationMessage[] {
  return detail.messages.filter(
    (message) => message.role === 'user' || message.role === 'assistant',
  );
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

export function conversationToMarkdown(detail: ConversationDetail): string {
  const lines: string[] = [`# ${detail.title || 'Untitled'}`, '', `> Conversation: ${detail.id}`];
  if (detail.createTime) lines.push(`> Created: ${timestampLabel(detail.createTime)}`);

  for (const message of messagesOf(detail)) {
    lines.push('', '---', '');
    const label = message.role === 'user' ? '### 🧑 User' : '### 🤖 Assistant';
    lines.push(label, '', message.text);
  }

  lines.push('');
  return lines.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function conversationToHtml(detail: ConversationDetail): string {
  const title = escapeHtml(detail.title || 'Untitled');
  const blocks = messagesOf(detail)
    .map((message) => {
      const role = message.role === 'user' ? 'User' : 'Assistant';
      const paragraphs = message.text
        .split(/\n{2,}/)
        .map((chunk) => `<p>${escapeHtml(chunk).replace(/\n/g, '<br>')}</p>`)
        .join('\n');
      return `<section class="message ${message.role}">\n<h2>${role}</h2>\n${paragraphs}\n</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Gemini export</title>
<style>
  :root { color-scheme: light; }
  body { font-family: "Google Sans", "Google Sans Text", Roboto, ui-sans-serif, system-ui, sans-serif;
         max-width: 760px; margin: 0 auto; padding: 24px 16px 64px; color: #1f1f1f;
         background: #fff; line-height: 1.6; }
  h1 { font-size: 22px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .05em; color: #5f6368; }
  .message.user { border-left: 3px solid #0b57d0; padding-left: 12px; }
  .message.assistant { border-left: 3px solid #9b72cb; padding-left: 12px; }
  p { margin: 8px 0; overflow-wrap: anywhere; }
  footer { margin-top: 32px; color: #5f6368; font-size: 12px; }
</style>
</head>
<body>
<h1>${title}</h1>
<p>Conversation: ${escapeHtml(detail.id)}</p>
${blocks}
<footer>Exported by Anexo (open source). Not affiliated with Google.</footer>
</body>
</html>
`;
}
