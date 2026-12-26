import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkBackend,
  deleteConversation,
  detectRemovedSidebarIds,
  getConversation,
  getSidebarConversationSignature,
  getSidebarSnapshot,
  listConversationPage,
  listConversations,
  patchConversation,
  resetHistoryReveal,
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
  resetHistoryReveal();
  document.body.innerHTML = '';
  document.title = '';
  document.dir = '';
  document.documentElement.removeAttribute('dir');
  document.documentElement.style.direction = '';
  document.body.style.direction = '';
  setPath('/');
  vi.useRealTimers();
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

  it('scrapes /gem/<gemId>/<id> and /share/<id> sidebar anchors with route metadata', async () => {
    setPath('/u/1/app/cccccccccccccccc');
    document.body.innerHTML = `
      <bard-sidenav>
        <div class="chat-history">
          <a href="/u/1/gem/writer-gem/gemchat111111111">Gem anchor chat</a>
          <a href="/u/1/share/sharechat2222222">Shared anchor chat</a>
          <div class="conversation" jslog='["c_gemrow3333333333"]'>
            <a href="/u/1/gem/coder-gem/gemrow3333333333">
              <span class="conversation-title">Gem row with anchor</span>
            </a>
          </div>
          <div class="conversation" jslog='["c_jslogonly4444444"]'>
            <span class="conversation-title">Jslog only row</span>
          </div>
        </div>
      </bard-sidenav>
    `;

    const items = await listConversations();
    expect(items.find((item) => item.id === 'gemchat111111111')).toMatchObject({
      title: 'Gem anchor chat',
      routeKind: 'gem',
      gizmoId: 'writer-gem',
      account: 'u/1',
    });
    expect(items.find((item) => item.id === 'sharechat2222222')).toMatchObject({
      title: 'Shared anchor chat',
      routeKind: 'share',
      gizmoId: null,
      account: 'u/1',
    });
    expect(items.find((item) => item.id === 'gemrow3333333333')).toMatchObject({
      title: 'Gem row with anchor',
      routeKind: 'gem',
      gizmoId: 'coder-gem',
      account: 'u/1',
    });
    const jslogOnly = items.find((item) => item.id === 'jslogonly4444444');
    expect(jslogOnly?.routeKind).toBeUndefined();
    expect(jslogOnly?.gizmoId).toBeNull();
  });

  it('captures routeKind and gizmoId from the active Gem or Share page URL', async () => {
    setPath('/u/1/gem/research-gem/activegem1111111');
    renderCurrentSidebar();
    renderTurn('activegem1111111', 'Gem prompt', 'Gem answer');

    const gemItems = await listConversations();
    expect(gemItems[0]).toMatchObject({
      id: 'activegem1111111',
      title: 'Gem prompt',
      routeKind: 'gem',
      gizmoId: 'research-gem',
      account: 'u/1',
    });

    // Also enriches a matching jslog-only sidebar row with the active page route.
    document.body.innerHTML = '';
    setPath('/b/0/gem/brand-gem/aaaaaaaaaaaaaaaa');
    renderCurrentSidebar();
    const enriched = await listConversations();
    expect(enriched.find((item) => item.id === 'aaaaaaaaaaaaaaaa')).toMatchObject({
      title: 'First chat',
      routeKind: 'gem',
      gizmoId: 'brand-gem',
      account: 'b/0',
    });

    document.body.innerHTML = '';
    setPath('/share/activeshare22222');
    renderTurn('activeshare22222', 'Shared prompt', 'Shared answer');
    const shareItems = await listConversations();
    expect(shareItems[0]).toMatchObject({
      id: 'activeshare22222',
      title: 'Shared prompt',
      routeKind: 'share',
      gizmoId: null,
      account: 'u/0',
    });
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

describe('getSidebarSnapshot multi-sidenav expansion detection', () => {
  it('reports collapsed: false when an expanded bard-sidenav coexists with a hidden secondary bard-sidenav', () => {
    document.body.innerHTML = `
      <bard-sidenav id="hidden-secondary" class="collapsed"></bard-sidenav>
      <bard-sidenav id="primary-expanded">
        <div class="chat-history">
          <div class="conversation" jslog='["c_aaaaaaaaaaaaaaaa"]'>
            <span class="conversation-title">First chat</span>
          </div>
          <div class="conversation" jslog='["c_bbbbbbbbbbbbbbbb"]'>
            <span class="conversation-title">Second chat</span>
          </div>
        </div>
      </bard-sidenav>
    `;
    const hiddenNav = document.getElementById('hidden-secondary')!;
    const primaryNav = document.getElementById('primary-expanded')!;
    hiddenNav.getBoundingClientRect = () =>
      ({ width: 0, height: 600, top: 0, left: 0, right: 0, bottom: 600 }) as DOMRect;
    primaryNav.getBoundingClientRect = () =>
      ({ width: 280, height: 600, top: 0, left: 0, right: 280, bottom: 600 }) as DOMRect;

    const before = getSidebarSnapshot();
    expect(before.hasSidebar).toBe(true);
    expect(before.collapsed).toBe(false);
    expect(before.ids).toEqual(['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']);

    primaryNav.querySelector('.conversation')?.remove();
    const after = getSidebarSnapshot();
    expect(after.collapsed).toBe(false);
    expect(detectRemovedSidebarIds(before.ids, after.ids, after.collapsed)).toEqual([
      'aaaaaaaaaaaaaaaa',
    ]);
  });

  it('reports collapsed: true when all bard-sidenav elements are collapsed or zero-width', () => {
    document.body.innerHTML = `
      <bard-sidenav id="rail-a" class="collapsed"></bard-sidenav>
      <bard-sidenav id="rail-b"></bard-sidenav>
    `;
    const railA = document.getElementById('rail-a')!;
    const railB = document.getElementById('rail-b')!;
    railA.getBoundingClientRect = () =>
      ({ width: 52, height: 600, top: 0, left: 0, right: 52, bottom: 600 }) as DOMRect;
    railB.getBoundingClientRect = () =>
      ({ width: 0, height: 600, top: 0, left: 0, right: 0, bottom: 600 }) as DOMRect;

    const snapshot = getSidebarSnapshot();
    expect(snapshot.hasSidebar).toBe(true);
    expect(snapshot.collapsed).toBe(true);
  });
});

describe('collapsed sidebar reveal concurrency, rail restoration, and RTL toggles', () => {
  function setupCollapsedShell(options: {
    dir?: 'ltr' | 'rtl';
    insideSidenav?: boolean;
    mountCloseOnExpand?: boolean;
    onExpand?: (sidebar: HTMLElement) => void;
  }): {
    sidebar: HTMLElement;
    expandBtn: HTMLButtonElement;
    collapseBtn: HTMLButtonElement;
    setExpanded: (value: boolean) => void;
    setCloseVisible: (value: boolean) => void;
  } {
    const dir = options.dir ?? 'ltr';
    if (dir === 'rtl') {
      document.dir = 'rtl';
    }
    const toggleMarkup = `
      <button class="expand-toggle" aria-expanded="false">Expand</button>
      <button class="collapse-toggle" aria-expanded="true">Collapse</button>
    `;
    document.body.innerHTML = options.insideSidenav
      ? `<bard-sidenav class="collapsed">${toggleMarkup}</bard-sidenav>`
      : `${toggleMarkup}<bard-sidenav class="collapsed"></bard-sidenav>`;

    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const expandBtn = document.querySelector<HTMLButtonElement>('.expand-toggle')!;
    const collapseBtn = document.querySelector<HTMLButtonElement>('.collapse-toggle')!;

    const viewportWidth = window.innerWidth || 1024;
    const visibleRect = (
      options.insideSidenav
        ? { width: 40, height: 40, x: 500, y: 20, left: 500, top: 20, right: 540, bottom: 60 }
        : dir === 'rtl'
          ? {
              width: 40,
              height: 40,
              x: viewportWidth - 50,
              y: 12,
              left: viewportWidth - 50,
              top: 12,
              right: viewportWidth - 10,
              bottom: 52,
            }
          : { width: 40, height: 40, x: 12, y: 12, left: 12, top: 12, right: 52, bottom: 52 }
    ) as DOMRect;
    const hiddenRect = {
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
    } as DOMRect;

    let expanded = false;
    let closeVisible = false;
    const mountCloseOnExpand = options.mountCloseOnExpand ?? true;

    sidebar.getBoundingClientRect = () =>
      ({ width: expanded ? 280 : 52, height: 600, top: 0, left: 0 }) as DOMRect;
    expandBtn.getBoundingClientRect = () => (expanded ? hiddenRect : visibleRect);
    collapseBtn.getBoundingClientRect = () => (expanded && closeVisible ? visibleRect : hiddenRect);

    expandBtn.addEventListener('click', () => {
      expanded = true;
      closeVisible = mountCloseOnExpand;
      sidebar.classList.remove('collapsed');
      options.onExpand?.(sidebar);
    });
    collapseBtn.addEventListener('click', () => {
      expanded = false;
      closeVisible = false;
      sidebar.classList.add('collapsed');
    });

    return {
      sidebar,
      expandBtn,
      collapseBtn,
      setExpanded: (value: boolean) => {
        expanded = value;
        sidebar.classList.toggle('collapsed', !value);
      },
      setCloseVisible: (value: boolean) => {
        closeVisible = value;
      },
    };
  }

  it('deduplicates concurrent collectLiveSummaries calls so one reveal click populates both callers', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const expandClicks = vi.fn();
    const collapseClicks = vi.fn();

    const { expandBtn, collapseBtn } = setupCollapsedShell({
      onExpand: (sidebar) => {
        window.setTimeout(() => {
          sidebar.insertAdjacentHTML(
            'beforeend',
            `<div class="conversation" jslog='["c_concurrent111111"]'>
              <span class="conversation-title">Shared reveal chat</span>
            </div>`,
          );
        }, 80);
      },
    });
    expandBtn.addEventListener('click', expandClicks);
    collapseBtn.addEventListener('click', collapseClicks);

    const first = listConversationPage();
    const second = searchConversationPage('shared');

    await vi.advanceTimersByTimeAsync(300);
    const [page, search] = await Promise.all([first, second]);

    expect(expandClicks).toHaveBeenCalledTimes(1);
    expect(collapseClicks).toHaveBeenCalledTimes(1);
    expect(page.items.map((item) => item.id)).toEqual(['concurrent111111']);
    expect(search.items.map((item) => item.id)).toEqual(['concurrent111111']);
  });

  it('clears revealInFlight in finally so later calls retry after the shell becomes ready', async () => {
    vi.useFakeTimers();
    setPath('/app');
    // First attempt: sidebar shell exists but no visible expand toggle yet.
    document.body.innerHTML = '<bard-sidenav class="collapsed"></bard-sidenav>';
    const bareSidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    bareSidebar.getBoundingClientRect = () =>
      ({ width: 52, height: 600, top: 0, left: 0 }) as DOMRect;

    const firstPage = await listConversationPage();
    expect(firstPage.items).toEqual([]);

    // Second attempt: expand toggle mounts and populates rows.
    setupCollapsedShell({
      onExpand: (sidebar) => {
        sidebar.insertAdjacentHTML(
          'beforeend',
          `<div class="conversation" jslog='["c_retry22222222222"]'>
            <span class="conversation-title">Retried chat</span>
          </div>`,
        );
      },
    });

    const retryPending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const retryPage = await retryPending;
    expect(retryPage.items.map((item) => item.id)).toEqual(['retry22222222222']);
  });

  it('keeps railExpandedByAnexo until a visible close button is clicked and collapses on later restore', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const collapseClicks = vi.fn();

    const { collapseBtn, sidebar, setCloseVisible } = setupCollapsedShell({
      mountCloseOnExpand: false,
      onExpand: (sidenav) => {
        sidenav.insertAdjacentHTML(
          'beforeend',
          `<div class="conversation" jslog='["c_delayedclose1111"]'>
            <span class="conversation-title">Delayed close chat</span>
          </div>`,
        );
      },
    });
    collapseBtn.addEventListener('click', collapseClicks);

    const pending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(page.items.map((item) => item.id)).toEqual(['delayedclose1111']);
    // Close button was not visible yet, so the rail could not be collapsed yet.
    expect(collapseClicks).not.toHaveBeenCalled();
    expect(sidebar.classList.contains('collapsed')).toBe(false);

    // Once the close button mounts, a subsequent restore collapses the rail.
    setCloseVisible(true);
    resetHistoryReveal();
    await vi.advanceTimersByTimeAsync(50);

    expect(collapseClicks).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
  });

  it('clears railExpandedByAnexo without clicking unrelated buttons when the user manually collapses the sidebar', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const unrelatedClick = vi.fn();

    const { sidebar, setExpanded } = setupCollapsedShell({
      mountCloseOnExpand: false,
      onExpand: (sidenav) => {
        window.setTimeout(() => {
          sidenav.insertAdjacentHTML(
            'beforeend',
            `<div class="conversation" jslog='["c_manualcollapse11"]'>
              <span class="conversation-title">Manual collapse chat</span>
            </div>`,
          );
          // User manually collapses the sidebar before restoreRailNow runs.
          setExpanded(false);
        }, 50);
      },
    });

    // Mount an unrelated top-left button with aria-expanded="true".
    const unrelated = document.createElement('button');
    unrelated.setAttribute('aria-expanded', 'true');
    unrelated.getBoundingClientRect = () =>
      ({
        width: 40,
        height: 40,
        x: 10,
        y: 10,
        left: 10,
        top: 10,
        right: 50,
        bottom: 50,
      }) as DOMRect;
    unrelated.addEventListener('click', unrelatedClick);
    document.body.prepend(unrelated);

    const pending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(page.items.map((item) => item.id)).toEqual(['manualcollapse11']);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
    expect(unrelatedClick).not.toHaveBeenCalled();
  });

  it('matches right-edge header toggles in RTL layouts and ignores unrelated top-left expanders', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const unrelatedLeftClick = vi.fn();

    const { expandBtn, collapseBtn } = setupCollapsedShell({
      dir: 'rtl',
      onExpand: (sidebar) => {
        sidebar.insertAdjacentHTML(
          'beforeend',
          `<div class="conversation" jslog='["c_rtlchat111111111"]'>
            <span class="conversation-title">محادثة عربية</span>
          </div>`,
        );
      },
    });

    const unrelatedLeft = document.createElement('button');
    unrelatedLeft.setAttribute('aria-expanded', 'false');
    unrelatedLeft.getBoundingClientRect = () =>
      ({
        width: 40,
        height: 40,
        x: 10,
        y: 12,
        left: 10,
        top: 12,
        right: 50,
        bottom: 52,
      }) as DOMRect;
    unrelatedLeft.addEventListener('click', unrelatedLeftClick);
    document.body.prepend(unrelatedLeft);

    const rtlExpandSpy = vi.fn();
    const rtlCollapseSpy = vi.fn();
    expandBtn.addEventListener('click', rtlExpandSpy);
    collapseBtn.addEventListener('click', rtlCollapseSpy);

    const pending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(unrelatedLeftClick).not.toHaveBeenCalled();
    expect(rtlExpandSpy).toHaveBeenCalledTimes(1);
    expect(rtlCollapseSpy).toHaveBeenCalledTimes(1);
    expect(page.items.map((item) => item.id)).toEqual(['rtlchat111111111']);
  });

  it('prefers sidenav-scoped aria-expanded toggles regardless of viewport coordinates', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const expandSpy = vi.fn();

    const { expandBtn } = setupCollapsedShell({
      insideSidenav: true,
      onExpand: (sidebar) => {
        sidebar.insertAdjacentHTML(
          'beforeend',
          `<div class="conversation" jslog='["c_scopedtoggle1111"]'>
            <span class="conversation-title">Scoped toggle chat</span>
          </div>`,
        );
      },
    });
    expandBtn.addEventListener('click', expandSpy);

    const pending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(expandSpy).toHaveBeenCalledTimes(1);
    expect(page.items.map((item) => item.id)).toEqual(['scopedtoggle1111']);
  });

  it('keeps shared reveal alive when the first caller aborts while another caller remains active', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const expandClicks = vi.fn();
    const collapseClicks = vi.fn();

    const { expandBtn, collapseBtn, sidebar } = setupCollapsedShell({
      onExpand: (sidenav) => {
        window.setTimeout(() => {
          sidenav.insertAdjacentHTML(
            'beforeend',
            `<div class="conversation" jslog='["c_survivingwaiter1"]'>
              <span class="conversation-title">Surviving waiter chat</span>
            </div>`,
          );
        }, 120);
      },
    });
    expandBtn.addEventListener('click', expandClicks);
    collapseBtn.addEventListener('click', collapseClicks);

    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = listConversationPage({ signal: firstController.signal });
    const second = searchConversationPage('surviving', null, { signal: secondController.signal });
    const thirdWithoutSignal = listConversationPage();

    // First caller aborts before rows mount.
    await vi.advanceTimersByTimeAsync(40);
    firstController.abort();

    const firstPage = await first;
    expect(firstPage.items).toEqual([]);
    // Rail stays expanded because two other waiters are still active.
    expect(collapseClicks).not.toHaveBeenCalled();
    expect(sidebar.classList.contains('collapsed')).toBe(false);

    // Even if the second caller also aborts, the caller without an AbortSignal keeps the reveal alive.
    secondController.abort();
    const secondPage = await second;
    expect(secondPage.items).toEqual([]);
    expect(collapseClicks).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(300);
    const thirdPage = await thirdWithoutSignal;

    expect(expandClicks).toHaveBeenCalledTimes(1);
    expect(collapseClicks).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
    expect(thirdPage.items.map((item) => item.id)).toEqual(['survivingwaiter1']);
  });

  it('aborts the shared reveal and restores the rail once all active waiters abort', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const expandClicks = vi.fn();
    const collapseClicks = vi.fn();

    const { expandBtn, collapseBtn, sidebar } = setupCollapsedShell({});
    expandBtn.addEventListener('click', expandClicks);
    collapseBtn.addEventListener('click', collapseClicks);

    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = listConversationPage({ signal: firstController.signal });
    const second = searchConversationPage('anything', null, { signal: secondController.signal });

    await vi.advanceTimersByTimeAsync(40);
    firstController.abort();
    expect((await first).items).toEqual([]);
    expect(collapseClicks).not.toHaveBeenCalled();

    secondController.abort();
    expect((await second).items).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);

    expect(expandClicks).toHaveBeenCalledTimes(1);
    expect(collapseClicks).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
  });

  it('prevents an outgoing account reveal from collapsing a rail newly expanded for another account', async () => {
    vi.useFakeTimers();
    setPath('/u/0/app');
    const expandClicks = vi.fn();
    const collapseClicks = vi.fn();
    let expandCount = 0;

    const { expandBtn, collapseBtn, sidebar, setExpanded } = setupCollapsedShell({
      onExpand: (sidenav) => {
        expandCount += 1;
        if (expandCount === 2) {
          window.setTimeout(() => {
            sidenav.insertAdjacentHTML(
              'beforeend',
              `<div class="conversation" jslog='["c_account1chat1111"]'>
                <span class="conversation-title">Account 1 chat</span>
              </div>`,
            );
          }, 120);
        }
      },
    });
    expandBtn.addEventListener('click', expandClicks);
    collapseBtn.addEventListener('click', collapseClicks);

    // Account u/0 starts a reveal and expands the rail.
    const account0Pending = listConversationPage({ account: 'u/0' });
    await vi.advanceTimersByTimeAsync(40);
    expect(expandClicks).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(false);

    // Switch to u/1 while u/0's reveal is still waiting; Gemini collapses the rail on swap.
    setPath('/u/1/app');
    resetHistoryReveal();
    setExpanded(false);

    // Account u/1 immediately starts its own reveal and expands the rail (new generation).
    const account1Pending = listConversationPage({ account: 'u/1' });
    await vi.advanceTimersByTimeAsync(20);

    // Outgoing u/0 reveal settles empty and must NOT collapse u/1's newly expanded rail.
    const account0Page = await account0Pending;
    expect(account0Page.items).toEqual([]);
    expect(expandClicks).toHaveBeenCalledTimes(2);
    expect(collapseClicks).not.toHaveBeenCalled();
    expect(sidebar.classList.contains('collapsed')).toBe(false);

    // Account u/1's reveal finishes, populates its row, and restores its own rail once.
    await vi.advanceTimersByTimeAsync(300);
    const account1Page = await account1Pending;
    expect(account1Page.items.map((item) => item.id)).toEqual(['account1chat1111']);
    expect(collapseClicks).toHaveBeenCalledTimes(1);
    expect(sidebar.classList.contains('collapsed')).toBe(true);
  });

  it('skips popup, history-container, and lower-sidebar buttons while matching offset sidenav header toggles', async () => {
    vi.useFakeTimers();
    setPath('/app');
    const menuClick = vi.fn();
    const historyClick = vi.fn();
    const lowerClick = vi.fn();
    const realExpandClick = vi.fn();
    const realCollapseClick = vi.fn();

    document.body.innerHTML = `
      <bard-sidenav class="collapsed">
        <button class="popup-menu" aria-expanded="false" aria-haspopup="menu">Menu</button>
        <div class="chat-history">
          <div class="conversation">
            <button class="row-toggle" aria-expanded="false">Row toggle</button>
          </div>
        </div>
        <button class="lower-section" aria-expanded="false">Gems</button>
        <button class="real-expand" aria-expanded="false" aria-haspopup="false">Expand</button>
        <button class="real-collapse" aria-expanded="true" aria-haspopup="false">Collapse</button>
      </bard-sidenav>
    `;

    const sidebar = document.querySelector<HTMLElement>('bard-sidenav')!;
    const popupMenu = document.querySelector<HTMLButtonElement>('.popup-menu')!;
    const rowToggle = document.querySelector<HTMLButtonElement>('.row-toggle')!;
    const lowerSection = document.querySelector<HTMLButtonElement>('.lower-section')!;
    const realExpand = document.querySelector<HTMLButtonElement>('.real-expand')!;
    const realCollapse = document.querySelector<HTMLButtonElement>('.real-collapse')!;

    let expanded = false;
    const hiddenRect = {
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 0,
      bottom: 0,
    } as DOMRect;
    // Offset/floating bard-sidenav starting at top: 160.
    sidebar.getBoundingClientRect = () =>
      ({ width: expanded ? 280 : 52, height: 600, top: 160, left: 400 }) as DOMRect;
    // Within top 80px header band of sidebar (top 180 - 160 = 20), but has aria-haspopup="menu".
    popupMenu.getBoundingClientRect = () =>
      ({
        width: 40,
        height: 40,
        x: 410,
        y: 180,
        left: 410,
        top: 180,
        right: 450,
        bottom: 220,
      }) as DOMRect;
    // Within top 80px header band, but inside .chat-history / .conversation.
    rowToggle.getBoundingClientRect = () =>
      ({
        width: 40,
        height: 40,
        x: 410,
        y: 185,
        left: 410,
        top: 185,
        right: 450,
        bottom: 225,
      }) as DOMRect;
    // Below top 80px header band of sidebar (top 260 - 160 = 100 >= 80).
    lowerSection.getBoundingClientRect = () =>
      ({
        width: 40,
        height: 40,
        x: 410,
        y: 260,
        left: 410,
        top: 260,
        right: 450,
        bottom: 300,
      }) as DOMRect;
    // Real toggle inside offset sidebar header band (top 200 - 160 = 40 < 80) with aria-haspopup="false".
    const headerRect = {
      width: 40,
      height: 40,
      x: 410,
      y: 200,
      left: 410,
      top: 200,
      right: 450,
      bottom: 240,
    } as DOMRect;
    realExpand.getBoundingClientRect = () => (expanded ? hiddenRect : headerRect);
    realCollapse.getBoundingClientRect = () => (expanded ? headerRect : hiddenRect);

    popupMenu.addEventListener('click', menuClick);
    rowToggle.addEventListener('click', historyClick);
    lowerSection.addEventListener('click', lowerClick);
    realExpand.addEventListener('click', () => {
      realExpandClick();
      expanded = true;
      sidebar.classList.remove('collapsed');
      sidebar.insertAdjacentHTML(
        'beforeend',
        `<div class="conversation" jslog='["c_filteredtoggle11"]'>
          <span class="conversation-title">Filtered toggle chat</span>
        </div>`,
      );
    });
    realCollapse.addEventListener('click', () => {
      realCollapseClick();
      expanded = false;
      sidebar.classList.add('collapsed');
    });

    const pending = listConversationPage();
    await vi.advanceTimersByTimeAsync(300);
    const page = await pending;

    expect(menuClick).not.toHaveBeenCalled();
    expect(historyClick).not.toHaveBeenCalled();
    expect(lowerClick).not.toHaveBeenCalled();
    expect(realExpandClick).toHaveBeenCalledTimes(1);
    expect(realCollapseClick).toHaveBeenCalledTimes(1);
    expect(page.items.map((item) => item.id)).toEqual(['filteredtoggle11']);
  });
});
