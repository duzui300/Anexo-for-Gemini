import { afterEach, describe, expect, it } from 'vitest';
import { getConversationContext, getConversationContextForChat } from '../../src/gemini/context';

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

  it('omits thinking markdown, UI chrome, and thinking-only turns on Island UI', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query">
          <div data-test-id="user-prompt-content">
            <p>Summarize the architecture</p>
            <span data-test-id="user-prompt-collapse-pill">Show less</span>
          </div>
          <div data-test-id="user-turn-actions"><span>Edit</span></div>
        </section>
        <section data-test-id="model-response">
          <div data-test-id="spark-thinking-steps">
            <div class="markdown"><p>Internal chain of thought</p></div>
          </div>
          <div class="markdown"><p>Here is the clean summary.</p></div>
          <div data-test-id="chat-response-action-bar"><span>Copy</span></div>
        </section>
        <section data-test-id="user-query">
          <div data-testid="user-prompt-content"><p>Next question</p></div>
        </section>
        <section data-test-id="model-response">
          <div data-test-id="spark-thinking-steps">
            <div class="markdown"><p>Streaming thought only</p></div>
          </div>
        </section>
      </declared-route-island-page>
    `;

    const messages = getConversationContext(4_000);

    expect(messages).toEqual([
      { role: 'user', content: 'Summarize the architecture' },
      { role: 'assistant', content: 'Here is the clean summary.' },
      { role: 'user', content: 'Next question' },
    ]);
  });
});
