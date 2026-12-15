import { afterEach, describe, expect, it } from 'vitest';
import {
  getConversationContext,
  getConversationContextForChat,
} from '../../src/gemini/context';

function renderTurn(containerId: string, userText: string, assistantText: string): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <div class="conversation-container" id="${containerId}">
      <user-query>
        <div class="query-text">
          <p class="query-text-line">${userText}</p>
        </div>
      </user-query>
      <model-response>
        <message-content id="message-content-id-r_${containerId}">
          <div class="markdown"><p>${assistantText}</p></div>
        </message-content>
      </model-response>
    </div>
  `,
  );
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('conversation context clipping', () => {
  it('keeps the clipped tail of the newest answer when it exceeds the budget', async () => {
    const longAnswer = `START-${'x'.repeat(2500)}-END`;
    renderTurn('turn-context', 'Explain this in detail', longAnswer);

    const messages = await getConversationContextForChat(2_000);

    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('assistant');
    expect(messages[0]?.content.length).toBeLessThanOrEqual(2_000);
    expect(messages[0]?.content).toContain('-END');
  });

  it('keeps the newest messages in chronological order within the budget', () => {
    renderTurn('turn-order', `USER-${'u'.repeat(900)}`, 'ASSISTANT');
    const messages = getConversationContext(2_000);

    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(messages[0]?.content).toContain('USER-');
    expect(messages[1]?.content).toBe('ASSISTANT');
  });
});
