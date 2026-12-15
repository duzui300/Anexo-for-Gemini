import { afterEach, describe, expect, it } from 'vitest';
import {
  getAssistantContent,
  getComposer,
  getConversationId,
  getHistoryRoot,
  getMessageElement,
  getMessageId,
  getMessageNodes,
  getMessageRole,
  getMessageText,
  getSendButton,
  getSidebarMount,
  getStopButton,
  getTurnIndex,
  hasNativeConversationActions,
  probeCapabilities,
} from '../../src/gemini/selectors';

const CONTAINER_ID = '500473c3b21febfd';

function renderTurn(
  containerId = CONTAINER_ID,
  userText = 'Reply with exactly the word: hello',
  assistantText = 'hello',
): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <div class="conversation-container" id="${containerId}">
      <user-query>
        <div class="query-text">
          <h5 class="cdk-visually-hidden screen-reader-user-query-label">You said ${userText}</h5>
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
  document.title = '';
});

describe('getConversationId', () => {
  it('reads the /app/<id> path', () => {
    expect(getConversationId('https://gemini.google.com/app/d822b692c736f8cf')).toBe(
      'd822b692c736f8cf',
    );
  });

  it('accepts a trailing slash', () => {
    expect(getConversationId('https://gemini.google.com/app/abc123/')).toBe('abc123');
  });

  it('accepts a relative path', () => {
    expect(getConversationId('/app/abc123')).toBe('abc123');
  });

  it('returns null for a new chat', () => {
    expect(getConversationId('https://gemini.google.com/app')).toBeNull();
    expect(getConversationId('https://gemini.google.com/app/')).toBeNull();
    expect(getConversationId('https://gemini.google.com/')).toBeNull();
  });

  it('ignores non-conversation routes', () => {
    expect(getConversationId('https://gemini.google.com/image')).toBeNull();
    expect(getConversationId('https://gemini.google.com/app/abc/extra')).toBeNull();
  });

  it('supports multi-account /u/N and /gem/<gemId>/<id> routes', () => {
    expect(getConversationId('https://gemini.google.com/u/2/app/d822b692c736f8cf')).toBe(
      'd822b692c736f8cf',
    );
    expect(getConversationId('https://gemini.google.com/gem/my-gem/abc123')).toBe('abc123');
    expect(getConversationId('https://gemini.google.com/u/1/gem/my-gem/abc123/')).toBe('abc123');
  });
});

describe('composer and action buttons', () => {
  it('finds the rich-textarea Quill editor, send and stop buttons', () => {
    document.body.innerHTML = `
      <rich-textarea>
        <div class="ql-editor" contenteditable="true" role="textbox" aria-label="Enter a prompt for Gemini"></div>
      </rich-textarea>
      <button aria-label="Send message"></button>
      <button aria-label="Stop response"></button>
    `;

    expect(getComposer()?.classList.contains('ql-editor')).toBe(true);
    expect(getSendButton()?.getAttribute('aria-label')).toBe('Send message');
    expect(getStopButton()?.getAttribute('aria-label')).toBe('Stop response');
  });

  it('finds send and stop buttons by icon regardless of UI language', () => {
    document.body.innerHTML = `
      <button aria-label="发送"><mat-icon fonticon="send"></mat-icon></button>
      <button aria-label="停止回答"><mat-icon fonticon="stop"></mat-icon></button>
    `;
    expect(getSendButton()?.getAttribute('aria-label')).toBe('发送');
    expect(getStopButton()?.getAttribute('aria-label')).toBe('停止回答');
  });

  it('returns null when the controls are absent', () => {
    document.body.innerHTML = '<main></main>';
    expect(getComposer()).toBeNull();
    expect(getSendButton()).toBeNull();
    expect(getStopButton()).toBeNull();
  });
});

describe('message helpers', () => {
  it('classifies user-query and model-response nodes', () => {
    renderTurn();
    const nodes = getMessageNodes();
    expect(nodes).toHaveLength(2);
    expect(getMessageRole(nodes[0]!)).toBe('user');
    expect(getMessageRole(nodes[1]!)).toBe('assistant');
  });

  it('resolves roles for descendants', () => {
    renderTurn();
    const userLine = document.querySelector('.query-text-line')!;
    const markdown = document.querySelector('.markdown')!;
    expect(getMessageRole(userLine)).toBe('user');
    expect(getMessageRole(markdown)).toBe('assistant');
  });

  it('reads assistant content from message-content .markdown', () => {
    renderTurn(CONTAINER_ID, 'question', 'the answer');
    const response = document.querySelector('model-response')!;
    expect(getAssistantContent(response)?.textContent).toBe('the answer');
  });

  it('returns empty string for model-response without markdown content', () => {
    document.body.innerHTML = `
      <model-response>
        <div class="thinking">Gemini said thinking...</div>
      </model-response>
    `;
    const response = document.querySelector('model-response')!;
    expect(getMessageText(response)).toBe('');
  });

  it('extracts user text without the screen-reader label', () => {
    renderTurn(CONTAINER_ID, 'Reply with exactly the word: hello');
    const query = document.querySelector('user-query')!;
    const text = getMessageText(query);
    expect(text).toBe('Reply with exactly the word: hello');
    expect(text).not.toContain('You said');
  });

  it('joins multiple query lines', () => {
    document.body.innerHTML = `
      <user-query>
        <div class="query-text">
          <h5 class="cdk-visually-hidden screen-reader-user-query-label">You said first second</h5>
          <p class="query-text-line">first</p>
          <p class="query-text-line">second</p>
        </div>
      </user-query>
    `;
    expect(getMessageText(document.querySelector('user-query')!)).toBe('first\nsecond');
  });

  it('builds container-scoped message ids', () => {
    renderTurn();
    const [user, assistant] = getMessageNodes();
    expect(getMessageId(user!)).toBe(`${CONTAINER_ID}:user`);
    expect(getMessageId(assistant!)).toBe(`${CONTAINER_ID}:assistant`);
  });

  it('falls back to the message-content id for assistant messages', () => {
    document.body.innerHTML = `
      <model-response>
        <message-content id="message-content-id-r_orphan">
          <div class="markdown">orphan</div>
        </message-content>
      </model-response>
    `;
    const response = document.querySelector('model-response')!;
    expect(getMessageId(response)).toBe('message-content-id-r_orphan');
    expect(getMessageElement('message-content-id-r_orphan')).toBe(
      document.querySelector('message-content'),
    );
  });

  it('resolves message ids back to their nodes', () => {
    renderTurn();
    const [user, assistant] = getMessageNodes();
    expect(getMessageElement(`${CONTAINER_ID}:user`)).toBe(user);
    expect(getMessageElement(`${CONTAINER_ID}:assistant`)).toBe(assistant);
    expect(getMessageElement('missing:user')).toBeNull();
  });

  it('reports the zero-based turn index', () => {
    renderTurn(CONTAINER_ID, 'first');
    renderTurn('aaaaaaaaaaaaaaaa', 'second');
    const [first, , second] = getMessageNodes();
    expect(getTurnIndex(first!)).toBe(0);
    expect(getTurnIndex(second!)).toBe(1);
  });

  it('produces and resolves deterministic positional ids on Island UI', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query">
          <div data-testid="user-prompt-content"><p>Hello</p></div>
        </section>
        <section data-test-id="model-response">
          <div><p>Island answer</p></div>
        </section>
      </declared-route-island-page>
    `;
    const nodes = getMessageNodes();
    expect(getMessageId(nodes[0]!)).toBe('turn-0:user');
    expect(getMessageId(nodes[1]!)).toBe('turn-1:assistant');
    expect(getMessageElement('turn-0:user')).toBe(nodes[0]);
    expect(getMessageElement('turn-1:assistant')).toBe(nodes[1]);
    expect(probeCapabilities().messageIds).toBe(true);
  });

  it('uses DOM message attributes and resolves them back to message nodes', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query" data-message-id="msg-user-1">
          <div data-testid="user-prompt-content"><p>Hello</p></div>
        </section>
        <section data-test-id="model-response">
          <div data-ve-uid="ve-assistant-1"><p>Answer</p></div>
        </section>
        <section data-test-id="user-query" data-turn-id="turn-id-2">
          <div data-testid="user-prompt-content"><p>Follow up</p></div>
        </section>
      </declared-route-island-page>
    `;
    const nodes = getMessageNodes();
    expect(getMessageId(nodes[0]!)).toBe('msg-user-1');
    expect(getMessageId(nodes[1]!)).toBe('ve-assistant-1');
    expect(getMessageId(nodes[2]!)).toBe('turn-id-2');
    expect(getMessageElement('msg-user-1')).toBe(nodes[0]);
    expect(getMessageElement('ve-assistant-1')).toBe(nodes[1]);
    expect(getMessageElement('turn-id-2')).toBe(nodes[2]);
  });
});

describe('sidebar helpers', () => {
  it('mounts at the top of the sidenav history list', () => {
    document.body.innerHTML = `
      <bard-sidenav>
        <div class="chat-history"><a href="/app/aaaaaaaaaaaaaaaa">Chat</a></div>
      </bard-sidenav>
    `;
    const mount = getSidebarMount();
    expect(mount?.dock).toBe('history');
    expect(mount?.parent).toBe(document.querySelector('.chat-history'));
    expect(getHistoryRoot()).toBe(document.querySelector('.chat-history'));
  });

  it('returns null without bard-sidenav', () => {
    document.body.innerHTML = '<main></main>';
    expect(getSidebarMount()).toBeNull();
    expect(getHistoryRoot()).toBeNull();
  });
});

describe('probeCapabilities', () => {
  it('reports DOM capabilities and no timestamp or native mutation support', () => {
    document.body.innerHTML = `
      <bard-sidenav><div class="chat-history"></div></bard-sidenav>
      <rich-textarea><div class="ql-editor" contenteditable="true" role="textbox"></div></rich-textarea>
      <button aria-label="Stop response"></button>
    `;
    renderTurn();

    const capabilities = probeCapabilities();
    expect(capabilities.sidebar).toBe(true);
    expect(capabilities.composer).toBe(true);
    expect(capabilities.messageIds).toBe(true);
    expect(capabilities.streaming).toBe(true);
    expect(capabilities.assistantContent).toBe(true);
    expect(capabilities.timestamps).toBe(false);
    expect(capabilities.toolbar).toBe(false);
    expect(capabilities.historyApi).toBe(false);
    expect(capabilities.nativeMutations).toBe(false);
    expect(capabilities.messageNodes).toBe(2);
    expect(hasNativeConversationActions()).toBe(false);
  });

  it('parses brand-account, multi-account gem, and share conversation URLs', () => {
    expect(getConversationId('https://gemini.google.com/b/0/app/brand123')).toBe('brand123');
    expect(getConversationId('https://gemini.google.com/u/1/gem/mygem/chat456')).toBe('chat456');
    expect(getConversationId('https://gemini.google.com/share/shared789')).toBe('shared789');
  });

  it('extracts turns and strips thinking/action chrome on Gemini Island UI', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <article aria-label="会話">
          <section data-test-id="user-query">
            <div data-testid="user-prompt-bubble">
              <div data-testid="user-prompt-content"><p>Hello Island</p></div>
              <button data-testid="user-prompt-collapse-toggle">Collapse</button>
            </div>
            <div data-testid="user-turn-actions"><button>Copy</button></div>
          </section>
          <section data-test-id="model-response">
            <div data-testid="spark-thinking-steps"><p>Internal thought</p></div>
            <div><p>Island answer</p></div>
            <div data-testid="chat-response-action-bar"><button>Copy</button></div>
          </section>
        </article>
      </declared-route-island-page>
    `;

    const nodes = getMessageNodes();
    expect(nodes).toHaveLength(2);
    expect(getMessageRole(nodes[0]!)).toBe('user');
    expect(getMessageRole(nodes[1]!)).toBe('assistant');
    expect(getMessageText(nodes[0]!)).toBe('Hello Island');
    expect(getMessageText(nodes[1]!)).toBe('Island answer');
    expect(getTurnIndex(nodes[1]!)).toBe(1);
    expect(probeCapabilities().messageNodes).toBe(2);
    expect(probeCapabilities().assistantContent).toBe(true);
  });

  it('reports everything unavailable on a bare page', () => {
    const capabilities = probeCapabilities();
    expect(capabilities.sidebar).toBe(false);
    expect(capabilities.composer).toBe(false);
    expect(capabilities.messageIds).toBe(false);
    expect(capabilities.streaming).toBe(false);
    expect(capabilities.assistantContent).toBe(false);
  });
});
