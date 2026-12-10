import type { ConversationMessage } from '@/types/conversation';

export type MinimapDepth = 'prompts' | 'all';

export function hasPromptMessages(messages: readonly ConversationMessage[]): boolean {
  return messages.some((message) => message.role === 'user');
}

/**
 * Some chats render no text prompts, such as Deep Research plans or requests
 * made only with attachments. A prompts-only view would hide every rendered
 * message, so show all messages instead of an empty navigation map.
 */
export function resolveMinimapDepth(
  preference: MinimapDepth,
  messages: readonly ConversationMessage[],
): MinimapDepth {
  return preference === 'prompts' && !hasPromptMessages(messages) ? 'all' : preference;
}
