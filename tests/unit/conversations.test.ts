import { afterEach, describe, expect, it } from 'vitest';
import {
  checkBackend,
  deleteConversation,
  getConversation,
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
    expect(page.cursor).toBeNull();
    expect(page.items[0]).toMatchObject({
      createTime: null,
      updateTime: null,
      isArchived: false,
      isStarred: false,
      gizmoId: null,
    });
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
        createTime: null,
      },
      {
        id: 'aaaaaaaaaaaaaaaa:assistant',
        role: 'assistant',
        text: 'hello',
        createTime: null,
      },
    ]);
    expect(detail?.messages[0]?.text).not.toContain('You said');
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
