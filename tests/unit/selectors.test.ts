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
  parseConversationRoute,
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

  it('parses route kind and gemId via parseConversationRoute', () => {
    expect(parseConversationRoute('https://gemini.google.com/app/abc123')).toEqual({
      id: 'abc123',
      routeKind: 'app',
    });
    expect(parseConversationRoute('https://gemini.google.com/u/1/gem/my-gem/abc123/')).toEqual({
      id: 'abc123',
      routeKind: 'gem',
      gemId: 'my-gem',
    });
    expect(parseConversationRoute('/b/0/gem/gem%2F1/chat%2F2')).toEqual({
      id: 'chat/2',
      routeKind: 'gem',
      gemId: 'gem/1',
    });
    expect(parseConversationRoute('https://gemini.google.com/share/shared789')).toEqual({
      id: 'shared789',
      routeKind: 'share',
    });
    expect(parseConversationRoute('/u/2/share/shared%2F1/')).toEqual({
      id: 'shared/1',
      routeKind: 'share',
    });
    expect(parseConversationRoute('https://gemini.google.com/app')).toBeNull();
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

  it('excludes inline message edit boxes inside user or model messages when resolving the composer', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query">
          <div contenteditable="true" role="textbox" id="inline-user-edit">Editing prompt</div>
        </section>
        <section data-testid="model-response">
          <div contenteditable="true" role="textbox" id="inline-model-edit">Editing response</div>
        </section>
      </declared-route-island-page>
    `;
    expect(getComposer()).toBeNull();

    document.querySelector('declared-route-island-page')!.insertAdjacentHTML(
      'beforeend',
      `
        <footer data-testid="composer">
          <div contenteditable="true" role="textbox" data-lexical-editor="true" id="main-composer"></div>
        </footer>
      `,
    );
    expect(getComposer()?.id).toBe('main-composer');
  });

  it('resolves non-English Island UI composer, send, and stop controls relative to the composer container', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query">
          <div data-testid="user-prompt-content"><p>こんにちは</p></div>
          <div contenteditable="true" role="textbox" id="inline-edit">編集中</div>
        </section>
        <div data-testid="input-area">
          <div contenteditable="true" role="textbox" data-lexical-editor="true" id="island-composer"></div>
          <button type="submit" aria-label="プロンプトを送信" id="island-send"></button>
        </div>
      </declared-route-island-page>
    `;

    expect(getComposer()?.id).toBe('island-composer');
    expect(getSendButton()?.id).toBe('island-send');
    expect(getStopButton()).toBeNull();
    expect(probeCapabilities()).toMatchObject({ composer: true, streaming: false });

    document.getElementById('island-send')!.remove();
    document
      .querySelector('[data-testid="input-area"]')!
      .insertAdjacentHTML(
        'beforeend',
        `<button data-testid="stop-button" aria-label="回答を停止" id="island-stop"></button>`,
      );

    expect(getSendButton()).toBeNull();
    expect(getStopButton()?.id).toBe('island-stop');
    expect(probeCapabilities()).toMatchObject({ composer: true, streaming: true });
  });

  it('keeps legacy Angular selectors as first-priority matches over Island fallbacks', () => {
    document.body.innerHTML = `
      <footer data-testid="composer">
        <div contenteditable="true" role="textbox" id="island-fallback"></div>
        <button type="submit" aria-label="送信" id="island-submit"></button>
        <button data-testid="stop-button" aria-label="停止" id="island-stop"></button>
      </footer>
      <input-area-v2>
        <rich-textarea>
          <div class="ql-editor" contenteditable="true" role="textbox" id="angular-composer"></div>
        </rich-textarea>
        <button class="send-button" aria-label="发送" id="angular-send"></button>
        <button class="stop" aria-label="停止" id="angular-stop"></button>
      </input-area-v2>
    `;

    expect(getComposer()?.id).toBe('angular-composer');
    expect(getSendButton()?.id).toBe('angular-send');
    expect(getStopButton()?.id).toBe('angular-stop');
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

  it('uses role-scoped DOM message attributes and resolves both scoped and legacy ids', () => {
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
    expect(getMessageId(nodes[0]!)).toBe('msg-user-1:user');
    expect(getMessageId(nodes[1]!)).toBe('ve-assistant-1:assistant');
    expect(getMessageId(nodes[2]!)).toBe('turn-id-2:user');
    expect(getMessageElement('msg-user-1:user')).toBe(nodes[0]);
    expect(getMessageElement('ve-assistant-1:assistant')).toBe(nodes[1]);
    expect(getMessageElement('turn-id-2:user')).toBe(nodes[2]);
    // Legacy unscoped attribute IDs still resolve.
    expect(getMessageElement('msg-user-1')).toBe(nodes[0]);
    expect(getMessageElement('ve-assistant-1')).toBe(nodes[1]);
    expect(getMessageElement('turn-id-2')).toBe(nodes[2]);
  });

  it('resolves Island UI nodes inside identified conversation containers', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <div class="conversation-container" id="island-turn-1">
          <section data-test-id="user-query">
            <div data-testid="user-prompt-content"><p>Question 1</p></div>
          </section>
          <section data-test-id="model-response">
            <div><p>Answer 1</p></div>
          </section>
        </div>
        <div class="conversation-container" id="island-turn-2">
          <section data-testid="user-query">
            <div data-testid="user-prompt-content"><p>Question 2</p></div>
          </section>
          <section data-testid="model-response">
            <div><p>Answer 2</p></div>
          </section>
        </div>
      </declared-route-island-page>
    `;
    const [u1, a1, u2, a2] = getMessageNodes();
    expect(getMessageId(u1!)).toBe('island-turn-1:user');
    expect(getMessageId(a1!)).toBe('island-turn-1:assistant');
    expect(getMessageId(u2!)).toBe('island-turn-2:user');
    expect(getMessageId(a2!)).toBe('island-turn-2:assistant');
    expect(getMessageElement('island-turn-1:user')).toBe(u1);
    expect(getMessageElement('island-turn-1:assistant')).toBe(a1);
    expect(getMessageElement('island-turn-2:user')).toBe(u2);
    expect(getMessageElement('island-turn-2:assistant')).toBe(a2);
  });

  it('disambiguates paired Island UI turns sharing data-turn-id or data-ve-uid', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query" data-turn-id="shared-turn-1">
          <div data-testid="user-prompt-content"><p>User turn</p></div>
        </section>
        <section data-test-id="model-response" data-turn-id="shared-turn-1">
          <div><p>Assistant turn</p></div>
        </section>
        <section data-test-id="user-query">
          <div data-ve-uid="shared-ve-2"><p>User ve</p></div>
        </section>
        <section data-test-id="model-response">
          <div data-ve-uid="shared-ve-2"><p>Assistant ve</p></div>
        </section>
        <div data-turn-id="shared-wrapper-3">
          <section data-testid="user-query"><p>Wrapped user</p></section>
          <section data-testid="model-response"><p>Wrapped assistant</p></section>
        </div>
      </declared-route-island-page>
    `;
    const [u1, a1, u2, a2, u3, a3] = getMessageNodes();
    expect(getMessageId(u1!)).toBe('shared-turn-1:user');
    expect(getMessageId(a1!)).toBe('shared-turn-1:assistant');
    expect(getMessageElement('shared-turn-1:user')).toBe(u1);
    expect(getMessageElement('shared-turn-1:assistant')).toBe(a1);

    expect(getMessageId(u2!)).toBe('shared-ve-2:user');
    expect(getMessageId(a2!)).toBe('shared-ve-2:assistant');
    expect(getMessageElement('shared-ve-2:user')).toBe(u2);
    expect(getMessageElement('shared-ve-2:assistant')).toBe(a2);

    // Shared wrapper holding the attribute resolves each role to its child node.
    expect(getMessageElement('shared-wrapper-3:user')).toBe(u3);
    expect(getMessageElement('shared-wrapper-3:assistant')).toBe(a3);
  });

  it('resolves un-identified multi-turn containers without mixing flat indices', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <div class="conversation-container">
          <section data-test-id="user-query"><p>Turn 0 user</p></section>
          <section data-test-id="model-response"><p>Turn 0 assistant</p></section>
        </div>
        <div class="conversation-container">
          <section data-test-id="user-query"><p>Turn 1 user</p></section>
        </div>
      </declared-route-island-page>
    `;
    const [u0, a0, u1] = getMessageNodes();
    expect(getMessageId(u0!)).toBe('turn-0:user');
    expect(getMessageId(a0!)).toBe('turn-0:assistant');
    expect(getMessageId(u1!)).toBe('turn-1:user');
    expect(getMessageElement('turn-0:user')).toBe(u0);
    expect(getMessageElement('turn-0:assistant')).toBe(a0);
    expect(getMessageElement('turn-1:user')).toBe(u1);
    // Streaming turn 1 has no assistant node yet; must not fall back to flat node index 1 (a0).
    expect(getMessageElement('turn-1:assistant')).toBeNull();
    expect(getMessageElement('turn-2:user')).toBeNull();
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

  it('ignores .markdown inside spark-thinking-steps when extracting Island UI answers', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="model-response" id="resp-markdown">
          <div data-test-id="spark-thinking-steps">
            <div class="markdown"><p>Hidden thought markdown</p></div>
          </div>
          <div class="markdown"><p>Visible markdown answer</p></div>
          <div data-test-id="chat-response-action-bar"><span>Copy action</span></div>
        </section>
        <section data-testid="model-response" id="resp-plain">
          <div data-testid="spark-thinking-steps">
            <div class="markdown"><p>Hidden thought before plain text</p></div>
          </div>
          <div><p>Visible plain answer</p></div>
          <div data-testid="chat-response-action-bar"><span>Share action</span></div>
        </section>
      </declared-route-island-page>
    `;

    const respMarkdown = document.getElementById('resp-markdown')!;
    const respPlain = document.getElementById('resp-plain')!;
    const thinkingMarkdown = respMarkdown.querySelector(
      '[data-test-id="spark-thinking-steps"] .markdown',
    )!;

    expect(getAssistantContent(thinkingMarkdown)).toBeNull();
    expect(getAssistantContent(respMarkdown)?.textContent).toBe('Visible markdown answer');
    expect(getMessageText(respMarkdown)).toBe('Visible markdown answer');

    expect(getAssistantContent(respPlain)).toBe(respPlain);
    expect(getMessageText(respPlain)).toBe('Visible plain answer');
    expect(probeCapabilities().assistantContent).toBe(true);
  });

  it('supports data-test-id and mixed data-test-id/data-testid chrome and user prompts on Island UI', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query" id="user-data-test-id">
          <div data-test-id="user-prompt-content">
            <p>Prompt with data-test-id</p>
            <span data-test-id="user-prompt-collapse-pill">Show less</span>
          </div>
          <div data-test-id="user-turn-actions"><span>Edit prompt</span></div>
        </section>
        <section data-testid="user-query" id="user-mixed">
          <div>
            <p>Mixed prompt text</p>
            <span data-testid="user-prompt-collapse-pill">Collapse pill</span>
            <div data-test-id="user-turn-actions"><span>Copy prompt</span></div>
          </div>
        </section>
        <section data-test-id="model-response" id="model-mixed">
          <div data-test-id="spark-thinking-steps"><p>Thinking with hyphen</p></div>
          <div data-testid="spark-thinking-steps"><p>Thinking without hyphen</p></div>
          <div><p>Clean mixed answer</p></div>
          <div data-test-id="chat-response-action-bar"><span>Response actions</span></div>
        </section>
      </declared-route-island-page>
    `;

    const userDataTestId = document.getElementById('user-data-test-id')!;
    const userMixed = document.getElementById('user-mixed')!;
    const modelMixed = document.getElementById('model-mixed')!;

    expect(getMessageText(userDataTestId)).toBe('Prompt with data-test-id');
    expect(getMessageText(userMixed)).toBe('Mixed prompt text');
    expect(getMessageText(modelMixed)).toBe('Clean mixed answer');
  });

  it('returns null and false assistantContent for empty or thinking-only Island turns', () => {
    document.body.innerHTML = `
      <declared-route-island-page>
        <section data-test-id="user-query">
          <div data-test-id="user-prompt-content"><p>Streaming question</p></div>
        </section>
        <section data-test-id="model-response" id="resp-empty"></section>
        <section data-test-id="model-response" id="resp-thinking-only">
          <div data-test-id="spark-thinking-steps">
            <div class="markdown"><p>Still thinking...</p></div>
          </div>
          <div data-test-id="chat-response-action-bar"><span>Copy</span></div>
        </section>
        <section data-testid="model-response" id="resp-thinking-testid">
          <div data-testid="spark-thinking-steps"><p>Also still thinking...</p></div>
        </section>
      </declared-route-island-page>
    `;

    const emptyResp = document.getElementById('resp-empty')!;
    const thinkingOnly = document.getElementById('resp-thinking-only')!;
    const thinkingTestId = document.getElementById('resp-thinking-testid')!;

    expect(getAssistantContent(emptyResp)).toBeNull();
    expect(getMessageText(emptyResp)).toBe('');
    expect(getAssistantContent(thinkingOnly)).toBeNull();
    expect(getMessageText(thinkingOnly)).toBe('');
    expect(getAssistantContent(thinkingTestId)).toBeNull();
    expect(getMessageText(thinkingTestId)).toBe('');
    expect(probeCapabilities().assistantContent).toBe(false);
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
