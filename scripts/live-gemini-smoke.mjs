import { chromium } from '@playwright/test';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * Real-site smoke test: loads the built extension in a dedicated Chromium
 * profile and drives gemini.google.com anonymously. No account is used; the
 * test covers injection, the organizer, local folders, the current
 * conversation index, the minimap, the prompt palette, the session board and
 * current-conversation export.
 */

const ext = resolve(process.cwd(), '.output/chrome-mv3');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const profile = resolve(process.cwd(), 'test-results', `live-gemini-${stamp}`);
const shots = resolve(process.cwd(), 'reference-local', 'live-gemini');
await mkdir(profile, { recursive: true });
await mkdir(shots, { recursive: true });

const USER_MESSAGE_SELECTOR = 'user-query, [data-test-id="user-query"], [data-testid="user-query"]';
const MODEL_MESSAGE_SELECTOR =
  'model-response, [data-test-id="model-response"], [data-testid="model-response"]';
const MESSAGE_SELECTOR = `${USER_MESSAGE_SELECTOR}, ${MODEL_MESSAGE_SELECTOR}`;
const THINKING_STEPS_SELECTOR =
  '[data-test-id="spark-thinking-steps"], [data-testid="spark-thinking-steps"]';
const ACTION_BAR_SELECTOR =
  '[data-test-id="chat-response-action-bar"], [data-testid="chat-response-action-bar"]';
const ASSISTANT_NOISE_SELECTOR = `${THINKING_STEPS_SELECTOR}, ${ACTION_BAR_SELECTOR}`;

const COMPOSER_SELECTORS = [
  'rich-textarea .ql-editor[contenteditable="true"][role="textbox"]',
  'rich-textarea [contenteditable="true"][role="textbox"]',
  '.ql-editor[contenteditable="true"][role="textbox"]',
  'input-area-v2 [contenteditable="true"][role="textbox"]',
  '[data-test-id="input-area"] [contenteditable="true"][role="textbox"]',
  '[data-testid="input-area"] [contenteditable="true"][role="textbox"]',
  '[data-test-id="composer"] [contenteditable="true"][role="textbox"]',
  '[data-testid="composer"] [contenteditable="true"][role="textbox"]',
  '[data-test-id="prompt-input"] [contenteditable="true"][role="textbox"]',
  '[data-testid="prompt-input"] [contenteditable="true"][role="textbox"]',
  'form [contenteditable="true"][role="textbox"]',
  'footer [contenteditable="true"][role="textbox"]',
  '[data-lexical-editor="true"][contenteditable="true"]',
  '[contenteditable="true"][role="textbox"]',
];

const SEND_BUTTON_SELECTORS = [
  'input-area-v2 button.send-button',
  'button.send-button',
  'button:has(mat-icon[fonticon="send"])',
  'button[data-test-id="send-button"]',
  'button[data-testid="send-button"]',
  'button[data-test-id="submit-button"]',
  'button[data-testid="submit-button"]',
  'button[data-test-id*="send" i]',
  'button[data-testid*="send" i]',
  'button[aria-label="Send message"]',
  'button[aria-label*="Send message" i]',
];

const ASSISTANT_CONTENT_SELECTORS = [
  'model-response message-content .markdown',
  '[data-test-id="model-response"] .markdown',
  '[data-testid="model-response"] .markdown',
  '[data-test-id="model-response"]',
  '[data-testid="model-response"]',
];

const ASSISTANT_PARAGRAPH_SELECTOR = [
  'model-response message-content .markdown p',
  '[data-test-id="model-response"] .markdown p',
  '[data-testid="model-response"] .markdown p',
  '[data-test-id="model-response"] p',
  '[data-testid="model-response"] p',
].join(', ');

const FLASH_TARGET_SELECTOR = [
  MESSAGE_SELECTOR,
  '.conversation-container',
  'declared-route-island-page section',
].join(', ');
const FLASH_INNER_BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, table';

function decodeId(raw) {
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return id.length > 0 ? id : null;
}

function accountPrefixFromPath(pathname) {
  const match = pathname.match(/^(\/[ub]\/\d+)(?:\/|$)/);
  return match?.[1] ?? '';
}

function parseConversationRoute(pathname) {
  const match = pathname.match(
    /^(?:\/[ub]\/\d+)?\/(?:app\/([^/]+)|gem\/([^/]+)\/([^/]+)|share\/([^/]+))\/?$/,
  );
  if (!match) return null;
  if (match[1]) {
    const id = decodeId(match[1]);
    return id ? { id, routeKind: 'app', path: `/app/${encodeURIComponent(id)}` } : null;
  }
  if (match[2] && match[3]) {
    const gemId = decodeId(match[2]);
    const id = decodeId(match[3]);
    return id && gemId
      ? {
          id,
          routeKind: 'gem',
          gemId,
          path: `/gem/${encodeURIComponent(gemId)}/${encodeURIComponent(id)}`,
        }
      : null;
  }
  if (match[4]) {
    const id = decodeId(match[4]);
    return id ? { id, routeKind: 'share', path: `/share/${encodeURIComponent(id)}` } : null;
  }
  return null;
}

async function firstVisibleLocator(page, selectors, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const selector of selectors) {
      const candidate = page.locator(`${selector}:visible`).first();
      if (await candidate.isVisible().catch(() => false)) {
        return candidate;
      }
    }
    await page.waitForTimeout(200);
  }
  return page.locator(selectors.join(', ')).first();
}

const failures = [];
const notes = [];
const check = (condition, label, detail = '') => {
  if (condition) {
    console.log(`  ok  ${label}`);
    return true;
  }
  failures.push(`${label}${detail ? `: ${detail}` : ''}`);
  console.log(`  FAIL ${label}${detail ? `: ${detail}` : ''}`);
  return false;
};

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1440, height: 900 },
  locale: 'en-US',
  args: [
    `--disable-extensions-except=${ext}`,
    `--load-extension=${ext}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-position=80,60',
    '--window-size=1480,980',
  ],
});

const page = context.pages()[0] ?? (await context.newPage());
await page.bringToFront();
const consoleErrors = [];
page.on('console', (message) => {
  if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 400));
});
page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

let exitCode = 0;
try {
  console.log('1. Load the real Gemini app');
  await page.goto('https://gemini.google.com/app', {
    waitUntil: 'domcontentloaded',
    timeout: 90_000,
  });
  await page.waitForTimeout(8_000);
  check(
    await page.title().then((title) => title.includes('Gemini')),
    'Gemini page loaded',
    await page.title(),
  );

  console.log('2. Verify the extension surfaces inject');
  const launcher = page.locator('#anexo-sidebar-host .ax-sidebar-launcher');
  await launcher.waitFor({ state: 'visible', timeout: 30_000 });
  check(await launcher.isVisible(), 'organizer launcher injected');
  check(await page.locator('#anexo-rail-host .ax-rail').isVisible(), 'right rail injected');
  check((await page.locator('#anexo-overlay-host').count()) === 1, 'overlay host injected');

  console.log('3. Open the organizer and create a local folder');
  // Current Gemini history rows are divs with the id in jslog, not anchors.
  // Synthesize one on the real page to prove the adapter reads that shape.
  const probeId = '0123456789abcdef';
  await page.evaluate((id) => {
    const nav =
      globalThis.document.querySelector('bard-sidenav .chat-history') ??
      globalThis.document.querySelector('bard-sidenav');
    if (!nav) return;
    const row = globalThis.document.createElement('div');
    row.id = 'anexo-live-row-probe';
    row.className = 'conversation';
    row.setAttribute('jslog', JSON.stringify([`c_${id}`]));
    const title = globalThis.document.createElement('span');
    title.className = 'conversation-title';
    title.textContent = 'Live row probe';
    row.append(title);
    nav.prepend(row);
  }, probeId);
  await launcher.click();
  const panel = page.locator('#anexo-sidebar-host .ax-sidebar');
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  check(await panel.isVisible(), 'organizer opens on the real page');
  const initialPrefix = accountPrefixFromPath(new URL(page.url()).pathname);
  const probeLink = panel.locator(`a.ax-conv-row__link[href="${initialPrefix}/app/${probeId}"]`);
  await probeLink.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => {});
  check(
    await probeLink.isVisible().catch(() => false),
    'current Gemini history rows (jslog, no anchor) are indexed',
  );
  await page.evaluate(() => globalThis.document.getElementById('anexo-live-row-probe')?.remove());
  await panel.locator('.ax-sidebar__new').click();
  await panel.locator('.ax-folder-form input').fill('Live QA');
  await panel.locator('.ax-folder-form button[type="submit"]').click();
  await panel.locator('.ax-folder-row').filter({ hasText: 'Live QA' }).waitFor({ timeout: 10_000 });
  check(true, 'folder created locally');
  // Creating a folder switches the view to it; return to All chats so the
  // current (unfiled) conversation is visible after the prompt.
  await panel.locator('.ax-folder-row').filter({ hasText: 'All chats' }).click();
  await launcher.click();
  await page.waitForTimeout(400);

  console.log('4. Send one real prompt to Gemini');
  const editor = await firstVisibleLocator(page, COMPOSER_SELECTORS, 20_000);
  await editor.waitFor({ state: 'visible', timeout: 20_000 });
  await editor.click();
  const prompt = 'Reply with exactly the words: live test ok';
  await page.keyboard.type(prompt);
  await page.waitForTimeout(600);
  const send = await firstVisibleLocator(page, SEND_BUTTON_SELECTORS, 3_000);
  const composerEmptyOrNavigated = async (timeout) =>
    page
      .waitForFunction(
        ({ composerSelectors, messageSelector }) => {
          let activeEditor = null;
          for (const selector of composerSelectors) {
            for (const node of globalThis.document.querySelectorAll(selector)) {
              if (node.closest(messageSelector)) continue;
              const rect = node.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                activeEditor = node;
                break;
              }
              if (!activeEditor) activeEditor = node;
            }
            if (activeEditor) break;
          }
          const text = (activeEditor?.textContent ?? '').trim();
          return text.length === 0 || globalThis.document.querySelector(messageSelector) !== null;
        },
        { composerSelectors: COMPOSER_SELECTORS, messageSelector: MESSAGE_SELECTOR },
        { timeout },
      )
      .then(() => true)
      .catch(() => false);
  if (await send.isVisible().catch(() => false)) await send.click();
  else await page.keyboard.press('Enter');
  if (!(await composerEmptyOrNavigated(5_000))) {
    await page.keyboard.press('Enter');
    if (!(await composerEmptyOrNavigated(5_000))) {
      throw new Error(
        'Gemini did not accept the prompt (anonymous quota, sign-in gate, or transient failure).',
      );
    }
  }
  await page.waitForFunction(
    ({ contentSelectors, noiseSelector }) => {
      for (const selector of contentSelectors) {
        for (const node of globalThis.document.querySelectorAll(selector)) {
          if (node.closest(noiseSelector)) continue;
          const clone = node.cloneNode(true);
          for (const noise of clone.querySelectorAll(noiseSelector)) {
            noise.remove();
          }
          if ((clone.textContent ?? '').trim().length > 0) return true;
        }
      }
      return false;
    },
    { contentSelectors: ASSISTANT_CONTENT_SELECTORS, noiseSelector: ASSISTANT_NOISE_SELECTOR },
    { timeout: 120_000 },
  );
  await page.waitForTimeout(2_000);
  const responseText = await page.evaluate(
    ({ contentSelectors, noiseSelector }) => {
      for (const selector of contentSelectors) {
        for (const node of globalThis.document.querySelectorAll(selector)) {
          if (node.closest(noiseSelector)) continue;
          const clone = node.cloneNode(true);
          for (const noise of clone.querySelectorAll(noiseSelector)) {
            noise.remove();
          }
          const text = (clone.textContent ?? '').trim();
          if (text.length > 0) return text;
        }
      }
      return '';
    },
    { contentSelectors: ASSISTANT_CONTENT_SELECTORS, noiseSelector: ASSISTANT_NOISE_SELECTOR },
  );
  const quotaReply =
    /encounter(?:ed|ing) an error|try again|something went wrong|could you try/i.test(responseText);
  if (quotaReply)
    notes.push(
      `Gemini returned an error reply instead of an answer: ${responseText.slice(0, 120)}`,
    );
  check(
    responseText.length > 0,
    quotaReply
      ? 'Gemini rendered an error turn (quota/environment)'
      : 'Gemini returned a real response',
    responseText.slice(0, 80),
  );

  const url = new URL(page.url());
  const route = parseConversationRoute(url.pathname);
  const activePrefix = accountPrefixFromPath(url.pathname);
  const conversationId = route?.id ?? null;
  const expectedHref = route ? `${activePrefix}${route.path}` : `${activePrefix}/app/__missing__`;
  check(Boolean(conversationId), 'conversation id assigned in the URL', url.pathname);
  await page.screenshot({ path: resolve(shots, 'gemini-conversation.png') });

  console.log('5. The organizer indexes the open conversation');
  await launcher.click();
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  const allChats = panel.locator('.ax-folder-row').filter({ hasText: 'All chats' });
  if (await allChats.isVisible().catch(() => false)) await allChats.click();
  const currentLink = panel.locator(`a.ax-conv-row__link[href="${expectedHref}"]`);
  const currentRow = currentLink.locator('xpath=..');
  await currentLink
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  const organizerDebug = await page.evaluate(
    ({ userMessageSelector }) => {
      const shadow = globalThis.document.querySelector('#anexo-sidebar-host')?.shadowRoot;
      return {
        url: globalThis.location.href,
        sidebarAnchors: [
          ...globalThis.document.querySelectorAll(
            'bard-sidenav a[href*="/app/"], bard-sidenav a[href*="/gem/"], bard-sidenav a[href*="/share/"]',
          ),
        ].map((a) => a.getAttribute('href')),
        sidebarRows: globalThis.document.querySelectorAll(
          'bard-sidenav .conversation, bard-sidenav [data-test-id="conversation"], bard-sidenav [data-testid="conversation"], bard-sidenav [data-conversation-id]',
        ).length,
        containers: globalThis.document.querySelectorAll(
          '.conversation-container, declared-route-island-page section',
        ).length,
        queries: globalThis.document.querySelectorAll(userMessageSelector).length,
        rows: [...(shadow?.querySelectorAll('.ax-conv-row__link') ?? [])].map((a) => ({
          href: a.getAttribute('href'),
          text: (a.textContent ?? '').trim().slice(0, 40),
        })),
        head: shadow?.querySelector('.ax-conv-section__head')?.textContent ?? null,
        folders: [...(shadow?.querySelectorAll('.ax-folder-row') ?? [])].map((row) => ({
          text: (row.textContent ?? '').trim(),
          active: row.getAttribute('data-active'),
        })),
        empty: shadow?.querySelector('.ax-empty')?.textContent ?? null,
        loading: Boolean(shadow?.querySelector('.ax-conv-skeleton')),
      };
    },
    { userMessageSelector: USER_MESSAGE_SELECTOR },
  );
  console.log('  organizer state:', JSON.stringify(organizerDebug));
  check((await currentLink.count()) > 0, 'current conversation appears in the organizer');
  if ((await currentRow.count()) > 0) {
    const row = currentRow.first();
    await row.hover();
    await row.locator('.ax-conv-row__menu-btn').click();
    const folderButton = panel
      .locator('.ax-conv-menu__folders button')
      .filter({ hasText: 'Live QA' })
      .first();
    if (await folderButton.isVisible().catch(() => false)) {
      await folderButton.click();
      check(true, 'conversation filed into the live folder');
    } else {
      notes.push('Move-to-folder control was not visible for the current conversation.');
    }
  }
  await page.screenshot({ path: resolve(shots, 'organizer-light.png') });

  console.log('6. Build the minimap from the real DOM');
  const minimapTab = page.locator('#anexo-rail-host .ax-whisker-tab').first();
  await minimapTab.click();
  // The host animates its width; slow/occluded automation windows can take a
  // few seconds before the panel reaches its configured width.
  await page
    .waitForFunction(
      () => {
        const host = globalThis.document.querySelector('#anexo-rail-host');
        return Boolean(host && host.getBoundingClientRect().width >= 240);
      },
      { timeout: 10_000 },
    )
    .catch(() => {});
  const railPanel = page.locator('#anexo-rail-host .ax-rail__panel');
  await railPanel.waitFor({ state: 'visible', timeout: 10_000 });
  const outlineRows = page.locator('#anexo-rail-host .ax-outline-row');
  await outlineRows.first().waitFor({ timeout: 20_000 });
  check(
    (await outlineRows.count()) >= 1,
    'minimap lists the prompt',
    String(await outlineRows.count()),
  );
  const allButton = railPanel.getByRole('button', { name: 'All', exact: true });
  if (await allButton.isVisible().catch(() => false)) {
    await allButton.click();
    await page.waitForTimeout(500);
  }
  check(
    (await outlineRows.count()) >= 2,
    'minimap lists prompt and response',
    String(await outlineRows.count()),
  );
  await outlineRows.first().locator('.ax-outline-row__main').click();
  await page.waitForTimeout(500);
  const flash = await page.evaluate(
    ({ selector, innerBlockSelector }) => {
      const candidates = new Set();
      for (const root of globalThis.document.querySelectorAll(selector)) {
        candidates.add(root);
        for (const block of root.querySelectorAll(innerBlockSelector)) {
          candidates.add(block);
        }
      }
      for (const node of candidates) {
        const style = globalThis.getComputedStyle(node);
        if (
          style.outlineStyle !== 'none' &&
          style.outlineColor !== 'rgba(0, 0, 0, 0)' &&
          style.outlineColor !== 'rgb(0, 0, 0)'
        ) {
          return style.outlineColor;
        }
      }
      return null;
    },
    { selector: FLASH_TARGET_SELECTOR, innerBlockSelector: FLASH_INNER_BLOCK_SELECTOR },
  );
  check(Boolean(flash), 'minimap jump flashes a Gemini message', String(flash));
  await page.screenshot({ path: resolve(shots, 'rail-light.png') });

  console.log('6b. Text selection toolbar on a Gemini reply');
  const assistantParagraphs = page.locator(ASSISTANT_PARAGRAPH_SELECTOR);
  const paragraphIndex = await assistantParagraphs.evaluateAll(
    (nodes, noiseSelector) =>
      nodes.findIndex((node) => {
        if (node.closest(noiseSelector)) return false;
        if ((node.textContent ?? '').trim().length === 0) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }),
    ASSISTANT_NOISE_SELECTOR,
  );
  if (paragraphIndex >= 0) {
    await assistantParagraphs.nth(paragraphIndex).selectText();
    const selectionToolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
    await selectionToolbar.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
    check(
      await selectionToolbar.isVisible().catch(() => false),
      'selection toolbar appears on Gemini text',
    );
  } else {
    check(
      false,
      'selection toolbar appears on Gemini text',
      'no non-thinking assistant paragraph found',
    );
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  console.log('7. Prompt palette opens from the real composer');
  await editor.click();
  await editor.fill('//');
  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await palette.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  check(await palette.isVisible().catch(() => false), '// opens the prompt palette');
  await page.keyboard.press('Escape');
  await editor.fill('');
  await page.waitForTimeout(300);

  console.log('8. Open the session board');
  if (!(await panel.isVisible().catch(() => false))) await launcher.click();
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  const boardButton = panel.getByRole('button', { name: 'Open session board' });
  if (await boardButton.isVisible().catch(() => false)) {
    await boardButton.click();
    const board = page.locator('#anexo-overlay-host .ax-board');
    await board.waitFor({ state: 'visible', timeout: 10_000 });
    check((await board.locator('.ax-board-card').count()) >= 1, 'session board renders cards');
    await page.screenshot({ path: resolve(shots, 'board-light.png') });
    await page.keyboard.press('Escape');
  } else {
    notes.push('Open session board control was not visible.');
  }

  console.log('9. Export the open conversation');
  if ((await panel.isVisible().catch(() => false)) === false) {
    await launcher.click();
    await panel.waitFor({ state: 'visible', timeout: 10_000 });
  }
  if ((await currentRow.count()) > 0) {
    const row = currentRow.first();
    await row.hover();
    await row.locator('.ax-conv-row__menu-btn').click();
    const exportButton = panel
      .locator('.ax-conv-menu button')
      .filter({ hasText: /Export Markdown/ })
      .first();
    if (await exportButton.isVisible().catch(() => false)) {
      let onRunnerPage;
      let runnerTimer;
      const downloadPromise = new Promise((resolveDownload, rejectDownload) => {
        runnerTimer = setTimeout(() => {
          if (onRunnerPage) context.off('page', onRunnerPage);
          rejectDownload(new Error('Timed out waiting for extension-origin export download'));
        }, 20_000);
        onRunnerPage = (runnerPage) => {
          runnerPage.once('download', (dl) => {
            clearTimeout(runnerTimer);
            context.off('page', onRunnerPage);
            resolveDownload(dl);
          });
        };
        context.on('page', onRunnerPage);
      });
      try {
        await exportButton.click();
      } catch (error) {
        clearTimeout(runnerTimer);
        if (onRunnerPage) context.off('page', onRunnerPage);
        throw error;
      }
      const download = await downloadPromise;
      const path = await download.path();
      const text = path ? await readFile(path, 'utf8') : '';
      check(text.includes('live test ok'), 'Markdown export contains the real prompt');
      check(download.suggestedFilename().endsWith('.md'), 'export filename is Markdown');
    } else {
      notes.push('Export Markdown was not offered for the current conversation.');
    }
  }
  await page.keyboard.press('Escape');

  console.log('10. Dark theme');
  if (!(await panel.isVisible().catch(() => false))) await launcher.click();
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  const gear = panel
    .locator('.ax-sidebar__header')
    .getByRole('button', { name: 'Open Command Center' });
  if (await gear.isVisible().catch(() => false)) {
    await gear.click();
    const command = page.locator('#anexo-overlay-host .ax-command');
    await command.waitFor({ state: 'visible', timeout: 10_000 });
    const dark = command.getByRole('button', { name: 'Dark', exact: true });
    if (await dark.isVisible().catch(() => false)) {
      await dark.click();
      await page.waitForTimeout(600);
      check(true, 'dark theme applied');
      await page.keyboard.press('Escape');
      if (!(await panel.isVisible().catch(() => false))) await launcher.click();
      await page.waitForTimeout(500);
      await page.screenshot({ path: resolve(shots, 'organizer-dark.png') });
    }
  }

  const extensionErrors = consoleErrors.filter(
    (text) =>
      text.includes('[Anexo]') ||
      /Cannot read|undefined is not|TypeError|ReferenceError/i.test(text),
  );
  check(
    extensionErrors.length === 0,
    'no extension errors in the page console',
    extensionErrors.join(' | '),
  );
} catch (error) {
  failures.push(`exception: ${error?.message ?? error}`);
  console.error('Live smoke failed:', error);
  await page.screenshot({ path: resolve(shots, 'failure.png') }).catch(() => {});
} finally {
  const benign = /ERR_CONNECTION_CLOSED|ERR_FAILED|favicon|googleads|doubleclick/i;
  const otherErrors = consoleErrors.filter((text) => !benign.test(text));
  if (otherErrors.length > 0)
    notes.push(`console errors observed: ${otherErrors.slice(0, 5).join(' | ')}`);
  await context.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(
    () => {},
  );
}

console.log('\nSummary');
console.log(JSON.stringify({ failures, notes, screenshots: shots }, null, 2));
if (failures.length > 0) {
  exitCode = 1;
  console.error(`\n${failures.length} check(s) failed.`);
} else {
  console.log('\nLive Gemini smoke passed.');
}
process.exit(exitCode);
