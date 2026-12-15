import { getMessageNodes, getMessageRole, getMessageText } from './selectors';

export interface PageContextMessage {
  role: 'user' | 'assistant';
  content: string;
}

function clipMessages(messages: PageContextMessage[], maxChars: number): PageContextMessage[] {
  if (maxChars <= 0) return [];
  const clipped: PageContextMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const remaining = maxChars - used;
    if (remaining <= 0) break;
    if (message.content.length <= remaining) {
      clipped.unshift(message);
      used += message.content.length;
    } else {
      if (clipped.length === 0) {
        const content = message.content.slice(-remaining);
        if (content.trim().length > 0) clipped.unshift({ ...message, content });
      }
      break;
    }
  }
  return clipped;
}

export function getConversationContext(maxChars = 24_000): PageContextMessage[] {
  const messages: PageContextMessage[] = [];

  for (const node of getMessageNodes()) {
    const role = getMessageRole(node);
    if (role !== 'user' && role !== 'assistant') continue;
    const content = getMessageText(node).slice(0, 8_000);
    if (!content.trim()) continue;
    messages.push({ role, content });
  }

  return clipMessages(messages, maxChars);
}

/**
 * Gemini's adapter reads the rendered transcript only. Kept async so callers
 * do not need to know whether a backend exists.
 */
export async function getConversationContextForChat(
  maxChars = 24_000,
): Promise<PageContextMessage[]> {
  return getConversationContext(maxChars);
}

export function contextToText(messages: PageContextMessage[]): string {
  return messages
    .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content}`)
    .join('\n\n');
}

export function getSelectedText(): string {
  return (window.getSelection()?.toString() ?? '').trim();
}

export function getLastAssistantText(): string {
  const messages = getConversationContext();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant') return message.content;
  }
  return '';
}

export async function getLastAssistantTextForChat(): Promise<string> {
  const messages = await getConversationContextForChat();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'assistant') return message.content;
  }
  return '';
}
