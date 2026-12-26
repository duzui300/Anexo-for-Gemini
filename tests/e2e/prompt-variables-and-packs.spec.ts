import { expect, test, type BrowserContext } from '@playwright/test';
import {
  GEMINI_PAGE,
  launchIsolatedExtensionContext,
  newGeminiPage,
  type IsolatedExtensionContext,
} from './helpers';
import { openPromptLibrary, typeMidDraftSlashTrigger } from './prompt-note-helpers';

const ISLAND_PAGE = 'https://gemini.google.com/app/conv-1?theme=dark&ui=island';

let isolated: IsolatedExtensionContext | undefined;
let context: BrowserContext;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  isolated = await launchIsolatedExtensionContext('anexo-prompt-workflows');
  context = isolated.context;
});

test.afterAll(async () => {
  await isolated?.close();
});

test('installs and removes a starter prompt pack across PromptLibrary and the // palette', async () => {
  const page = await newGeminiPage(context, { url: GEMINI_PAGE, openSidebar: false });

  const library = await openPromptLibrary(page);
  await library.getByRole('tab', { name: /Packs/ }).click();

  const starterCard = library
    .locator('.ax-pack-card')
    .filter({ hasText: 'Engineering & Code Review' });
  await expect(starterCard).toBeVisible();
  await starterCard.getByRole('button', { name: 'Install', exact: true }).click();

  // Installed state appears in both the Packs tab badge and installed packs list.
  await expect(library.getByRole('tab', { name: /Packs/ })).toContainText('1');
  await expect(
    library
      .locator('.ax-pack-card')
      .filter({ hasText: 'Engineering & Code Review' })
      .getByRole('button', { name: 'Installed', exact: true }),
  ).toBeDisabled();
  const installedCard = library
    .locator('.ax-pack-card')
    .filter({ hasText: 'Engineering & Code Review' })
    .filter({ has: page.getByRole('button', { name: 'Remove', exact: true }) });
  await expect(installedCard).toBeVisible();
  await expect(installedCard).toContainText('3 prompts');

  // Switch to Prompts tab and verify all 3 pack prompts appear with pack badge.
  await library.getByRole('tab', { name: 'Prompts', exact: true }).click();
  for (const label of ['Code review', 'Debug root cause', 'Refactor plan']) {
    const row = library.locator('.ax-prompt-row', {
      has: page.locator('.ax-prompt-row__title strong', { hasText: new RegExp(`^${label}$`) }),
    });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Pack: Engineering & Code Review');
  }

  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  // Trigger // in the Quill composer and verify the pack's prompts are listed in the palette.
  const editor = page.locator('rich-textarea .ql-editor');
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.fill('');
  await page.keyboard.type('//');

  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await expect(
    palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Code review' }),
  ).toBeVisible();
  await expect(
    palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Debug root cause' }),
  ).toBeVisible();
  await expect(
    palette.locator('.ax-prompt-palette__item').filter({ hasText: 'Refactor plan' }),
  ).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();

  // Remove the installed pack and verify its unmodified prompts are removed everywhere.
  const reopenedLibrary = await openPromptLibrary(page);
  await reopenedLibrary.getByRole('tab', { name: /Packs/ }).click();
  await reopenedLibrary
    .locator('.ax-pack-card')
    .filter({ hasText: 'Engineering & Code Review' })
    .filter({ has: page.getByRole('button', { name: 'Remove', exact: true }) })
    .getByRole('button', { name: 'Remove', exact: true })
    .click();

  await expect(reopenedLibrary).toContainText('No prompt packs installed yet.');
  await expect(
    reopenedLibrary
      .locator('.ax-pack-card')
      .filter({ hasText: 'Engineering & Code Review' })
      .getByRole('button', { name: 'Install', exact: true }),
  ).toBeEnabled();

  await reopenedLibrary.getByRole('tab', { name: 'Prompts', exact: true }).click();
  await expect(reopenedLibrary.locator('.ax-prompt-row')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  // Re-trigger // and verify the palette no longer lists the removed pack prompts.
  await editor.click();
  await editor.fill('');
  await page.keyboard.type('//');
  await expect(palette).toBeVisible();
  await expect(palette.locator('.ax-prompt-palette__item')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.close();
});

test('fills PromptVariableModal defaults, previews updates, cancels on Escape, and replaces mid-draft // on Quill', async () => {
  const page = await newGeminiPage(context, { url: GEMINI_PAGE, openSidebar: false });

  // Install Writing & Synthesis pack which provides parameterized templates with defaults.
  const library = await openPromptLibrary(page);
  await library.getByRole('tab', { name: /Packs/ }).click();
  await library
    .locator('.ax-pack-card')
    .filter({ hasText: 'Writing & Synthesis' })
    .getByRole('button', { name: 'Install', exact: true })
    .click();
  await expect(
    library
      .locator('.ax-pack-card')
      .filter({ hasText: 'Writing & Synthesis' })
      .getByRole('button', { name: 'Installed', exact: true }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#anexo-overlay-host .ax-command')).toBeHidden();

  const editor = page.locator('rich-textarea .ql-editor');
  const prefix = 'Intro note: ';
  const suffix = '— keep trailing context.';
  await typeMidDraftSlashTrigger(page, editor, prefix, suffix);

  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await palette
    .locator('.ax-prompt-palette__item')
    .filter({ hasText: 'Executive summary' })
    .click();

  const modal = page.locator('#anexo-overlay-host .ax-var-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('Executive summary');

  const topicField = modal
    .locator('label.ax-field')
    .filter({ hasText: 'topic' })
    .locator('textarea');
  const lengthField = modal
    .locator('label.ax-field')
    .filter({ hasText: 'length' })
    .locator('textarea');
  const preview = modal.locator('.ax-var-modal__preview');

  // Default value for `length` is populated and reflected in the live preview.
  await expect(lengthField).toHaveValue('5 bullet points');
  await expect(preview).toHaveText(
    'Summarize  in 5 bullet points focusing on decisions, risks, and next steps.',
  );

  // Editing variables updates the live preview immediately.
  await topicField.fill('Q4 migration');
  await lengthField.fill('3 concise bullets');
  await expect(preview).toHaveText(
    'Summarize Q4 migration in 3 concise bullets focusing on decisions, risks, and next steps.',
  );
  await page.screenshot({ path: test.info().outputPath('prompt-variable-modal.png') });

  // Escape cancels the modal and leaves the mid-draft composer text (including //) intact.
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(editor).toHaveText(`${prefix}//${suffix}`);

  // Trigger // mid-draft again and submit via Ctrl+Enter.
  await typeMidDraftSlashTrigger(page, editor, prefix, suffix);
  await expect(palette).toBeVisible();
  await palette
    .locator('.ax-prompt-palette__item')
    .filter({ hasText: 'Executive summary' })
    .click();
  await expect(modal).toBeVisible();

  await topicField.fill('Q4 rollout');
  await expect(preview).toHaveText(
    'Summarize Q4 rollout in 5 bullet points focusing on decisions, risks, and next steps.',
  );
  await topicField.press('Control+Enter');

  await expect(modal).toBeHidden();
  await expect(editor).toHaveText(
    `${prefix}Summarize Q4 rollout in 5 bullet points focusing on decisions, risks, and next steps.${suffix}`,
  );
  await expect(editor).not.toContainText('//');

  await page.close();
});

test('handles Escape cancel and mid-draft // variable substitution on Island UI composer', async () => {
  const page = await newGeminiPage(context, { url: ISLAND_PAGE, openSidebar: false });

  await expect(page.locator('declared-route-island-page')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('rich-textarea')).toHaveCount(0);

  const editor = page.locator('[data-testid="composer"] [contenteditable="true"][role="textbox"]');
  await expect(editor).toBeVisible();

  const prefix = 'Island draft: ';
  const suffix = '[end]';
  await typeMidDraftSlashTrigger(page, editor, prefix, suffix);

  const palette = page.locator('#anexo-overlay-host .ax-prompt-palette');
  await expect(palette).toBeVisible();
  await palette
    .locator('.ax-prompt-palette__item')
    .filter({ hasText: 'Rewrite with tone' })
    .click();

  const modal = page.locator('#anexo-overlay-host .ax-var-modal');
  await expect(modal).toBeVisible();

  const audienceField = modal
    .locator('label.ax-field')
    .filter({ hasText: 'audience' })
    .locator('textarea');
  const toneField = modal.locator('label.ax-field').filter({ hasText: 'tone' }).locator('textarea');
  const textField = modal.locator('label.ax-field').filter({ hasText: 'text' }).locator('textarea');
  const preview = modal.locator('.ax-var-modal__preview');

  await expect(audienceField).toHaveValue('a technical team');
  await expect(toneField).toHaveValue('clear and concise');

  // Cancel via Escape preserves the Island UI mid-draft text intact.
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(editor).toHaveText(`${prefix}//${suffix}`);

  // Re-open, customize variables, and submit via the Insert button.
  await typeMidDraftSlashTrigger(page, editor, prefix, suffix);
  await expect(palette).toBeVisible();
  await palette
    .locator('.ax-prompt-palette__item')
    .filter({ hasText: 'Rewrite with tone' })
    .click();
  await expect(modal).toBeVisible();

  await audienceField.fill('product reviewers');
  await textField.fill('Ship the new parser');
  await expect(preview).toContainText(
    'Rewrite the text below for product reviewers in a clear and concise tone without losing key facts:',
  );
  await expect(preview).toContainText('Ship the new parser');

  await modal.getByRole('button', { name: 'Insert', exact: true }).click();
  await expect(modal).toBeHidden();

  const finalText = await editor.textContent();
  expect(finalText).toContain(prefix);
  expect(finalText).toContain(
    'Rewrite the text below for product reviewers in a clear and concise tone without losing key facts:',
  );
  expect(finalText).toContain('Ship the new parser');
  expect(finalText).toContain(suffix);
  expect(finalText).not.toContain('//');

  await page.close();
});
