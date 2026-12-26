import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { registerAiPort, testAiConnection } from '@/ai/background';
import { MAX_BATCH_DEPTH, type DbCommand } from '@/data/commands';
import { dispatchCommand, getDb, initDb } from '@/data/db-service';
import { log } from '@/platform/logger';
import { registerRequestHandler } from '@/platform/messaging';
import { restrictSessionSecretAccess } from '@/platform/secrets';
import {
  claimExportJob,
  createDownloadExportJob,
  createPrintExportJob,
  removeExportJob,
} from './export-runner/jobs';
import {
  clearPendingFolder,
  clearPendingJump,
  clearTabSessionState,
  peekPendingFolder,
  peekPendingJump,
  setPendingFolder,
  setPendingJump,
  takePendingFolder,
  takePendingJump,
} from '@/platform/tab-session-state';
import type { SenderInfo } from '@/types/messages';

function requireGeminiTabId(sender: SenderInfo): number {
  const runtimeId = browser.runtime.id;
  if (runtimeId && sender.id !== runtimeId) {
    throw new Error('Untrusted sender.');
  }
  const url = sender.url ?? '';
  if (!url.startsWith('https://gemini.google.com/') || sender.frameId !== 0) {
    throw new Error('Tab session state is only available to top-frame Gemini tabs.');
  }
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number' || !Number.isInteger(tabId) || tabId < 0) {
    throw new Error('Tab session state requires a valid sender tab id.');
  }
  return tabId;
}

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
      case 'export:download': {
        const { token } = await createDownloadExportJob(message.payload);
        const url = `${browser.runtime.getURL('/export-runner.html')}#token=${encodeURIComponent(token)}`;
        try {
          await browser.tabs.create({ url, active: false });
        } catch (error) {
          await removeExportJob(token).catch(() => {});
          throw error;
        }
        return true;
      }
      case 'export:print': {
        const { token } = await createPrintExportJob(message.payload);
        const url = `${browser.runtime.getURL('/export-runner.html')}#token=${encodeURIComponent(token)}`;
        try {
          await browser.tabs.create({ url, active: true });
        } catch (error) {
          await removeExportJob(token).catch(() => {});
          throw error;
        }
        return true;
      }
      case 'export:claim':
        if (!isExtensionPage) {
          throw new Error('Export jobs can only be claimed from extension pages.');
        }
        return claimExportJob(message.token);
      case 'tabSession:setPendingFolder':
        return setPendingFolder(requireGeminiTabId(sender), message.payload);
      case 'tabSession:peekPendingFolder':
        return peekPendingFolder(requireGeminiTabId(sender));
      case 'tabSession:takePendingFolder':
        return takePendingFolder(
          requireGeminiTabId(sender),
          message.conversationId,
          message.account,
        );
      case 'tabSession:clearPendingFolder':
        return clearPendingFolder(requireGeminiTabId(sender));
      case 'tabSession:setPendingJump':
        return setPendingJump(requireGeminiTabId(sender), message.payload);
      case 'tabSession:peekPendingJump':
        return peekPendingJump(requireGeminiTabId(sender));
      case 'tabSession:takePendingJump':
        return takePendingJump(requireGeminiTabId(sender), message.conversationId);
      case 'tabSession:clearPendingJump':
        return clearPendingJump(requireGeminiTabId(sender));
    }
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    void clearTabSessionState(tabId).catch((error) =>
      log.error('Failed to clear tab session state on tab removal', error),
    );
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
