import { afterEach, describe, expect, it } from 'vitest';
import {
  checkBackend,
  deleteConversation,
  detectRemovedSidebarIds,
  getConversation,
  getSidebarConversationSignature,
  listConversationPage,
  listConversations,
  patchConversation,
  searchConversationPage,
  searchConversations,
} from '../../src/gemini/conversations';

function setPath(path: string): void {
  history.replaceState({}, '', path);
}

function renderSidebar(): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <bard-sidenav>
      <div class="chat-history">
        <a href="/app/aaaaaaaaaaaaaaaa">First chat</a>
        <a href="/app">New chat</a>
        <a href="/app/">New chat slash</a>
        <a href="/app/aaaaaaaaaaaaaaaa">First chat duplicate</a>
        <a href="/app/bbbbbbbbbbbbbbbb">Second chat</a>
      </div>
    </bard-sidenav>
  `,
  );
}

function renderCurrentSidebar(): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `
    <bard-sidenav>
      <div class="overflow-container">
        <div class="conversation" jslog='["c_aaaaaaaaaaaaaaaa"]'>
          <span class="conversation-title">First chat</span>
          <button aria-label="More options for First chat"></button>
        </div>
        <div class="conversation" jslog='["c_bbbbbbbbbbbbbbbb",null]'>
          <span class="title-text">Second chat</span>
        </div>
        <div class="conversation"><a href="/app/cccccccccccccccc">Third chat</a></div>
      </div>
    </bard-sidenav>
  `,
  );
}

function renderTurn(
  containerId: string,
  userText: string | null,
  assistantText: string | null,
): void {
  const user =
    userText === null
      ? ''
      : `
      <user-query>
        <div class="query-text">
          <h5 class="cdk-visually-hidden screen-reader-user-query-label">You said ${userText}</h5>
          <p class="query-text-line">${userText}</p>
        </div>
      </user-query>`;
  const assistant =
    assistantText === null
      ? ''
      : `
      <model-response>
        <message-content id="message-content-id-r_${containerId}">
          <div class="markdown"><p>${assistantText}</p></div>
        </message-content>
      </model-response>`;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="conversation-container" id="${containerId}">${user}${assistant}</div>`,
  );
}

afterEach(() => {
  document.body.innerHTML = '';
  document.title = '';
  setPath('/');
});

describe('listConversationPage', () => {
  it('scrapes unique sidebar anchors in DOM order and excludes new chats', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const page = await listConversationPage();
    expect(page.items.map((item) => item.id)).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);
    expect(page.items.map((item) => item.title)).toEqual(['First chat', 'Second chat']);
    expect(page.total).toBe(2);
    expect(page.offset).toBe(0);
    expect(page.limit).toBe(20);
    // A rendered sidebar may hold older rows that scroll in later.
    expect(page.cursor).toBe('bbbbbbbbbbbbbbbb');
    expect(page.items[0]).toMatchObject({
      createTime: null,
      updateTime: null,
      isArchived: false,
      isStarred: false,
      gizmoId: null,
    });
  });

  it('reads current Gemini rows from jslog when they are not anchors', async () => {
    setPath('/app/dddddddddddddddd');
    renderCurrentSidebar();

    const page = await listConversationPage();
    expect(page.items.map((item) => item.id)).toEqual([
      'aaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbb',
      'cccccccccccccccc',
    ]);
    expect(page.items.map((item) => item.title)).toEqual([
      'First chat',
      'Second chat',
      'Third chat',
    ]);
  });

  it('finds a conversation by its jslog when the row wrapper is unknown', async () => {
    setPath('/app/0000000000000000');
    document.body.innerHTML = `
      <bard-sidenav>
        <div data-testid="history-item">
          <div jslog='["c_ffffffffffffffff"]'>
            <span data-testid="conversation-title">React row</span>
          </div>
        </div>
      </bard-sidenav>
    `;

    const items = await listConversations();
    expect(items.map((item) => ({ id: item.id, title: item.title }))).toEqual([
      { id: 'ffffffffffffffff', title: 'React row' },
    ]);
  });

  it('reads the id from data-conversation-id when jslog is empty', async () => {
    setPath('/app/dddddddddddddddd');
    document.body.innerHTML = `
      <bard-sidenav>
        <gem-nav-list-item data-test-id="conversation" data-conversation-id="c_9999999999999999">
          <span class="conversation-title">Collapsed row chat</span>
        </gem-nav-list-item>
      </bard-sidenav>
    `;

    const items = await listConversations();
    expect(items.map((item) => ({ id: item.id, title: item.title }))).toEqual([
      { id: '9999999999999999', title: 'Collapsed row chat' },
    ]);
  });

  it('finds the id on a nested element inside a row', async () => {
    setPath('/app/dddddddddddddddd');
    document.body.innerHTML = `
      <bard-sidenav>
        <div data-test-id="conversation">
          <span jslog='["c_7777777777777777"]'></span>
          <span class="conversation-title">Nested id chat</span>
        </div>
      </bard-sidenav>
    `;

    const items = await listConversations();
    expect(items.map((item) => ({ id: item.id, title: item.title }))).toEqual([
      { id: '7777777777777777', title: 'Nested id chat' },
    ]);
  });

  it('skips rows without an id and dedupes rows that share one', async () => {
    setPath('/app/dddddddddddddddd');
    renderCurrentSidebar();
    document.querySelector('bard-sidenav')!.insertAdjacentHTML(
      'beforeend',
      `
      <div class="conversation"><span class="conversation-title">No id</span></div>
      <div class="conversation" jslog='["c_aaaaaaaaaaaaaaaa"]'>
        <span class="conversation-title">First chat repeated</span>
      </div>
    `,
    );

    const page = await listConversationPage();
    expect(page.items.map((item) => item.title)).toEqual([
      'First chat',
      'Second chat',
      'Third chat',
    ]);
  });

  it('invalidates when a rendered row is added or renamed', () => {
    setPath('/app/dddddddddddddddd');
    renderCurrentSidebar();
    const before = getSidebarConversationSignature();
    expect(before).toContain('aaaaaaaaaaaaaaaa:First chat');

    document.querySelector('.conversation-title')!.textContent = 'Renamed chat';
    expect(getSidebarConversationSignature()).not.toBe(before);

    document.querySelector('bard-sidenav')!.insertAdjacentHTML(
      'beforeend',
      `<div class="conversation" jslog='["c_eeeeeeeeeeeeeeee"]'>
        <span class="conversation-title">New chat</span>
      </div>`,
    );
    expect(getSidebarConversationSignature()).toContain('eeeeeeeeeeeeeeee:New chat');
  });

  it('advertises more pages while a native sidebar can scroll', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const page = await listConversationPage();
    // The cursor is the id of the last item handed out.
    expect(page.cursor).toBe('bbbbbbbbbbbbbbbb');
  });

  it('continues after the cursor id', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const first = await listConversationPage({ limit: 1 });
    expect(first.items.map((item) => item.id)).toEqual(['aaaaaaaaaaaaaaaa']);
    expect(first.cursor).toBe('aaaaaaaaaaaaaaaa');

    const second = await listConversationPage({ cursor: first.cursor, limit: 1 });
    expect(second.items.map((item) => item.id)).toEqual(['bbbbbbbbbbbbbbbb']);
    expect(second.cursor).toBeNull();
  });

  it('stops paging when there is no native sidebar', async () => {
    setPath('/app/cccccccccccccccc');

    const page = await listConversationPage();
    expect(page.items).toEqual([]);
    expect(page.cursor).toBeNull();
  });

  it('returns no cursor past the end of the known list', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const page = await listConversationPage({ offset: 5 });
    expect(page.items).toEqual([]);
    expect(page.cursor).toBeNull();
  });

  it('applies offset and limit after computing the total', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const page = await listConversationPage({ offset: 1, limit: 1 });
    expect(page.items.map((item) => item.id)).toEqual(['bbbbbbbbbbbbbbbb']);
    expect(page.total).toBe(2);
    expect(page.offset).toBe(1);
    expect(page.limit).toBe(1);
    expect(page.cursor).toBeNull();
  });

  it('prepends the current conversation when it is not in the sidebar', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();
    renderTurn('cccccccccccccccc', 'A current question', 'An answer');

    const items = await listConversations();
    expect(items.map((item) => item.id)).toEqual([
      'cccccccccccccccc',
      'aaaaaaaaaaaaaaaa',
      'bbbbbbbbbbbbbbbb',
    ]);
    expect(items[0]?.title).toBe('A current question');
  });

  it('caps the synthesized title at 80 characters', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();
    const question = 'q'.repeat(120);
    renderTurn('cccccccccccccccc', question, 'answer');

    const items = await listConversations();
    expect(items[0]?.title).toBe(question.slice(0, 80));
  });

  it('uses the sidebar title when the current conversation is already listed', async () => {
    setPath('/app/aaaaaaaaaaaaaaaa');
    renderSidebar();
    renderTurn('aaaaaaaaaaaaaaaa', 'A different question', 'answer');

    const items = await listConversations();
    expect(items.map((item) => item.id)).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);
    expect(items[0]?.title).toBe('First chat');
  });

  it('does not add a current conversation without messages', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const items = await listConversations();
    expect(items.map((item) => item.id)).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);
  });

  it('falls back to document.title when the current turn has no user query', async () => {
    setPath('/app/cccccccccccccccc');
    document.title = 'Gemini page title';
    renderSidebar();
    renderTurn('cccccccccccccccc', null, 'answer only');

    const items = await listConversations();
    expect(items[0]?.title).toBe('Gemini page title');
  });
});

describe('searchConversationPage', () => {
  it('filters scraped titles case-insensitively', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();

    const page = await searchConversationPage('SECOND');
    expect(page.items.map((item) => item.id)).toEqual(['bbbbbbbbbbbbbbbb']);
    expect(page.total).toBe(1);
    expect(page.offset).toBe(0);
    expect(page.cursor).toBeNull();
    expect((await searchConversations('first')).map((item) => item.id)).toEqual([
      'aaaaaaaaaaaaaaaa',
    ]);
  });

  it('returns an empty page when nothing matches', async () => {
    setPath('/app/cccccccccccccccc');
    renderSidebar();
    const page = await searchConversationPage('no such chat');
    expect(page.items).toEqual([]);
    expect(page.total).toBe(0);
  });
});

describe('getConversation', () => {
  it('returns the detail for the current conversation only', async () => {
    setPath('/app/aaaaaaaaaaaaaaaa');
    renderSidebar();
    renderTurn('aaaaaaaaaaaaaaaa', 'Reply with exactly the word: hello', 'hello');

    const detail = await getConversation('aaaaaaaaaaaaaaaa');
    expect(detail?.id).toBe('aaaaaaaaaaaaaaaa');
    expect(detail?.title).toBe('First chat');
    expect(detail?.createTime).toBeNull();
    expect(detail?.updateTime).toBeNull();
    expect(detail?.messages).toEqual([
      {
        id: 'aaaaaaaaaaaaaaaa:user',
        role: 'user',
        text: 'Reply with exactly the word: hello',
        hasCode: false,
        createTime: null,
      },
      {
        id: 'aaaaaaaaaaaaaaaa:assistant',
        role: 'assistant',
        text: 'hello',
        hasCode: false,
        createTime: null,
      },
    ]);
    expect(detail?.messages[0]?.text).not.toContain('You said');
  });

  it('marks messages containing rendered code blocks with hasCode: true', async () => {
    setPath('/app/dddddddddddddddd');
    document.body.innerHTML = `
      <div class="conversation-container" id="turn-code">
        <user-query><div class="query-text"><p class="query-text-line">寫個範例</p></div></user-query>
        <model-response>
          <message-content><div class="markdown"><pre><code>const x = 1;</code></pre></div></message-content>
        </model-response>
      </div>
    `;
    const detail = await getConversation('dddddddddddddddd');
    expect(detail?.messages[0]?.hasCode).toBe(false);
    expect(detail?.messages[1]?.hasCode).toBe(true);
  });

  it('returns null for an off-screen conversation', async () => {
    setPath('/app/aaaaaaaaaaaaaaaa');
    renderSidebar();
    renderTurn('aaaaaaaaaaaaaaaa', 'current', 'answer');

    await expect(getConversation('bbbbbbbbbbbbbbbb')).resolves.toBeNull();
  });

  it('derives the title from the first user query when the sidebar has none', async () => {
    setPath('/app/cccccccccccccccc');
    document.title = 'Google Gemini';
    renderTurn('cccccccccccccccc', 'Current only chat', 'answer');

    const detail = await getConversation('cccccccccccccccc');
    expect(detail?.title).toBe('Current only chat');
  });
});

describe('native mutations', () => {
  it('resolves delete and patch as no-ops', async () => {
    await expect(deleteConversation('aaaaaaaaaaaaaaaa')).resolves.toBeUndefined();
    await expect(
      patchConversation('aaaaaaaaaaaaaaaa', { title: 'Renamed', isStarred: true }),
    ).resolves.toBeUndefined();
  });

  it('reports backend availability from the sidenav shell', async () => {
    await expect(checkBackend()).resolves.toEqual({ ok: false, plan: null });
    document.body.innerHTML = '<bard-sidenav></bard-sidenav>';
    await expect(checkBackend()).resolves.toEqual({ ok: true, plan: null });
  });
});

describe('detectRemovedSidebarIds', () => {
  it('detects conversations removed from an expanded sidebar', () => {
    expect(detectRemovedSidebarIds(['a', 'b', 'c'], ['a', 'c'], false)).toEqual(['b']);
  });

  it('detects deletion of the very last conversation while expanded', () => {
    expect(detectRemovedSidebarIds(['a'], [], false)).toEqual(['a']);
  });

  it('ignores disappearances while the sidebar is collapsed', () => {
    expect(detectRemovedSidebarIds(['a', 'b'], [], true)).toEqual([]);
    expect(detectRemovedSidebarIds(['a'], [], true)).toEqual([]);
  });

  it('ignores multi-row sidebar shrinks even when some ids still overlap', () => {
    expect(detectRemovedSidebarIds(['a', 'b', 'c'], ['a'], false)).toEqual([]);
    expect(detectRemovedSidebarIds(['a', 'b', 'c', 'd'], ['a', 'd'], false)).toEqual([]);
  });

  it('ignores bulk DOM clears and completely disjoint lists', () => {
    expect(detectRemovedSidebarIds(['a', 'b', 'c'], [], false)).toEqual([]);
    expect(detectRemovedSidebarIds(['a', 'b'], ['x', 'y'], false)).toEqual([]);
    expect(detectRemovedSidebarIds(['a'], ['x'], false)).toEqual([]);
  });

  it('returns empty when history grows or stays unchanged', () => {
    expect(detectRemovedSidebarIds(['a', 'b'], ['a', 'b', 'c'], false)).toEqual([]);
    expect(detectRemovedSidebarIds([], ['a', 'b'], false)).toEqual([]);
  });
});
