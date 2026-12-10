import { describe, expect, it } from 'vitest';
import { hasPromptMessages, resolveMinimapDepth } from '../../src/app/rail/minimap-depth';
import type { ConversationMessage } from '../../src/types/conversation';

function message(role: 'user' | 'assistant', text: string): ConversationMessage {
  return { id: `${role}-1`, role, text, createTime: null };
}

describe('resolveMinimapDepth', () => {
  it('falls back to all messages when the chat has no text prompts', () => {
    expect(resolveMinimapDepth('prompts', [message('assistant', 'step')])).toBe('all');
    expect(resolveMinimapDepth('prompts', [])).toBe('all');
  });

  it('keeps the prompts view when a prompt exists', () => {
    expect(
      resolveMinimapDepth('prompts', [message('user', 'question'), message('assistant', 'answer')]),
    ).toBe('prompts');
  });

  it('honors an explicit all preference', () => {
    expect(resolveMinimapDepth('all', [message('user', 'question')])).toBe('all');
  });

  it('reports whether prompts exist', () => {
    expect(hasPromptMessages([message('assistant', 'answer')])).toBe(false);
    expect(hasPromptMessages([message('user', 'question')])).toBe(true);
  });
});
