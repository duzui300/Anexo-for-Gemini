import { afterEach, describe, expect, it } from 'vitest';
import {
  contextToText,
  getConversationContext,
  getConversationContextForChat,
  getLastAssistantText,
  getLastAssistantTextForChat,
  getSelectedText,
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
  window.getSelection()?.removeAllRanges();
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

  it('strips Island UI data-testid chrome while preserving code blocks and formats context helpers', async () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-testid="user-query">
          <div data-testid="user-prompt-content">
            <p>Show a code example</p>
            <span data-testid="user-prompt-collapse-pill">Collapse</span>
          </div>
          <div data-testid="user-turn-actions"><button type="button">Edit</button></div>
        </section>
        <section data-testid="model-response">
          <div data-testid="spark-thinking-steps">
            <div class="markdown"><p>Hidden thought</p></div>
          </div>
          <div class="markdown"><p>Use this snippet:</p><pre><code>const ok = true;</code></pre><span class="cdk-visually-hidden">Screen reader only</span></div>
          <div data-testid="chat-response-action-bar"><button type="button">Copy</button></div>
        </section>
      </declared-route-island-page>
    `;

    expect(getConversationContext(0)).toEqual([]);

    const messages = getConversationContext(4_000);
    expect(messages).toEqual([
      { role: 'user', content: 'Show a code example' },
      { role: 'assistant', content: 'Use this snippet:\nconst ok = true;' },
    ]);
    expect(contextToText(messages)).toBe(
      'User: Show a code example\n\nAssistant: Use this snippet:\nconst ok = true;',
    );
    expect(getLastAssistantText()).toBe('Use this snippet:\nconst ok = true;');
    expect(await getLastAssistantTextForChat()).toBe('Use this snippet:\nconst ok = true;');

    const paragraph = document.querySelector('[data-testid="model-response"] > .markdown p')!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(getSelectedText()).toBe('Use this snippet:');
  });

  it('returns empty string for last assistant text when no assistant turn exists', async () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-testid="user-query">
          <div data-testid="user-prompt-content"><p>Only a prompt</p></div>
        </section>
      </declared-route-island-page>
    `;

    expect(getLastAssistantText()).toBe('');
    expect(await getLastAssistantTextForChat()).toBe('');
    expect(getSelectedText()).toBe('');
  });
});
