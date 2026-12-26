import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { registerAiPort, testAiConnection } from '@/ai/background';
import { MAX_BATCH_DEPTH, type DbCommand } from '@/data/commands';
import { dispatchCommand, getDb, initDb } from '@/data/db-service';
import { log } from '@/platform/logger';
import { registerRequestHandler } from '@/platform/messaging';
import { restrictSessionSecretAccess } from '@/platform/secrets';

function resetsDb(command: DbCommand | null | undefined, depth = 0): boolean {
  if (!command || typeof command !== 'object') return false;
  if (command.kind === 'db/reset') return true;
  if (command.kind === 'batch/apply') {
    if (depth >= MAX_BATCH_DEPTH) {
      throw new Error(`Batch nesting depth exceeds limit (${MAX_BATCH_DEPTH})`);
    }
    return (
      Array.isArray(command.commands) &&
      command.commands.some((subcommand) => resetsDb(subcommand, depth + 1))
    );
  }
  return false;
}

function replacesDb(command: DbCommand | null | undefined, depth = 0): boolean {
  if (!command || typeof command !== 'object') return false;
  if (command.kind === 'db/replace') return true;
  if (command.kind === 'batch/apply') {
    if (depth >= MAX_BATCH_DEPTH) {
      throw new Error(`Batch nesting depth exceeds limit (${MAX_BATCH_DEPTH})`);
    }
    return (
      Array.isArray(command.commands) &&
      command.commands.some((subcommand) => replacesDb(subcommand, depth + 1))
    );
  }
  return false;
}

function changesAiSettings(command: DbCommand | null | undefined, depth = 0): boolean {
  if (!command || typeof command !== 'object') return false;
  if (command.kind === 'settings/patch') {
    const patch = command.patch as Record<string, unknown> | undefined;
    return Boolean(patch && typeof patch === 'object' && 'ai' in patch);
  }
  if (command.kind === 'batch/apply') {
    if (depth >= MAX_BATCH_DEPTH) {
      throw new Error(`Batch nesting depth exceeds limit (${MAX_BATCH_DEPTH})`);
    }
    return (
      Array.isArray(command.commands) &&
      command.commands.some((subcommand) => changesAiSettings(subcommand, depth + 1))
    );
  }
  return false;
}

export default defineBackground(() => {
  void restrictSessionSecretAccess().catch((error) =>
    log.error('Failed to restrict session secret access level', error),
  );
  void initDb().catch((error) => log.error('Failed to initialize Anexo data', error));
  registerAiPort();

  browser.runtime.onInstalled.addListener(async (details) => {
    try {
      await initDb();
    } catch (error) {
      log.error('Failed to initialize Anexo data on install', error);
    }

    if (details.reason === 'install') {
      await browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') });
    }
  });

  registerRequestHandler(async (message, sender) => {
    const isExtensionPage = (sender.url ?? '').startsWith(browser.runtime.getURL(''));
    switch (message.type) {
      case 'db:snapshot':
        return getDb();
      case 'db:command':
        if (!isExtensionPage && resetsDb(message.command)) {
          throw new Error('Database reset can only be run from extension pages.');
        }
        if (!isExtensionPage && replacesDb(message.command)) {
          throw new Error('Database replace can only be run from extension pages.');
        }
        if (!isExtensionPage && changesAiSettings(message.command)) {
          throw new Error('AI settings can only be changed from extension pages.');
        }
        return dispatchCommand(message.command);
      case 'ai:test':
        if (!isExtensionPage) {
          throw new Error('AI connection tests can only run from extension pages.');
        }
        return testAiConnection();
      case 'ui:openOptions':
        await browser.runtime.openOptionsPage();
        return true;
      case 'ui:openCommandCenter':
        return true;
    }
  });

  browser.commands.onCommand.addListener(async (command) => {
    if (command !== 'open-command-center') return;
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    await browser.tabs.sendMessage(tab.id, { type: 'ui:openCommandCenter' }).catch(() => {
      // The active tab is not a Gemini page.
    });
  });
});
