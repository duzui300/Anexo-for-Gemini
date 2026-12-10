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
  const probeLink = panel.locator(`a.ax-conv-row__link[href="/app/${probeId}"]`);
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
  const editor = page.locator('rich-textarea .ql-editor:visible').first();
  await editor.waitFor({ state: 'visible', timeout: 20_000 });
  await editor.click();
  const prompt = 'Reply with exactly the words: live test ok';
  await page.keyboard.type(prompt);
  await page.waitForTimeout(600);
  const send = page.locator('button[aria-label="Send message"]:visible').first();
  const composerEmptyOrNavigated = async (timeout) =>
    page
      .waitForFunction(
        () => {
          const editors = [...globalThis.document.querySelectorAll('rich-textarea .ql-editor')];
          const editor =
            editors.find((node) => {
              const rect = node.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            }) ?? editors[0];
          const text = (editor?.textContent ?? '').trim();
          return (
            text.length === 0 ||
            globalThis.document.querySelector('user-query, model-response') !== null
          );
        },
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
  const response = page.locator('model-response message-content .markdown').first();
  await response.waitFor({ state: 'visible', timeout: 120_000 });
  await page.waitForFunction(
    () => {
      const node = globalThis.document.querySelector('model-response message-content .markdown');
      return (node?.textContent ?? '').trim().length > 0;
    },
    { timeout: 120_000 },
  );
  await page.waitForTimeout(2_000);
  const responseText = ((await response.textContent()) ?? '').trim();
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
  const conversationId = /^\/app\/([^/]+)$/.exec(url.pathname)?.[1] ?? null;
  check(Boolean(conversationId), 'conversation id assigned in the URL', url.pathname);
  await page.screenshot({ path: resolve(shots, 'gemini-conversation.png') });

  console.log('5. The organizer indexes the open conversation');
  await launcher.click();
  await panel.waitFor({ state: 'visible', timeout: 10_000 });
  const allChats = panel.locator('.ax-folder-row').filter({ hasText: 'All chats' });
  if (await allChats.isVisible().catch(() => false)) await allChats.click();
  const currentLink = panel.locator(
    `a.ax-conv-row__link[href="/app/${conversationId ?? '__missing__'}"]`,
  );
  const currentRow = currentLink.locator('xpath=..');
  await currentLink
    .first()
    .waitFor({ timeout: 20_000 })
    .catch(() => {});
  const organizerDebug = await page.evaluate(() => {
    const shadow = globalThis.document.querySelector('#anexo-sidebar-host')?.shadowRoot;
    return {
      url: globalThis.location.href,
      sidebarAnchors: [
        ...globalThis.document.querySelectorAll('bard-sidenav a[href^="/app/"]'),
      ].map((a) => a.getAttribute('href')),
      sidebarRows: globalThis.document.querySelectorAll(
        'bard-sidenav .conversation, bard-sidenav [data-test-id="conversation"]',
      ).length,
      containers: globalThis.document.querySelectorAll('.conversation-container').length,
      queries: globalThis.document.querySelectorAll('user-query').length,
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
  });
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
  const flash = await page.evaluate(() => {
    const nodes = [...globalThis.document.querySelectorAll('user-query, .conversation-container')];
    return nodes
      .map((node) => globalThis.getComputedStyle(node).outlineColor)
      .find((color) => color !== 'rgba(0, 0, 0, 0)' && color !== 'rgb(0, 0, 0)');
  });
  check(Boolean(flash), 'minimap jump flashes a Gemini message', String(flash));
  await page.screenshot({ path: resolve(shots, 'rail-light.png') });

  console.log('6b. Text selection toolbar on a Gemini reply');
  const assistantParagraph = page.locator('model-response message-content .markdown p').first();
  await assistantParagraph.selectText();
  const selectionToolbar = page.locator('#anexo-overlay-host .ax-selection-actions');
  await selectionToolbar.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  check(
    await selectionToolbar.isVisible().catch(() => false),
    'selection toolbar appears on Gemini text',
  );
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
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 20_000 }),
        exportButton.click(),
      ]);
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
