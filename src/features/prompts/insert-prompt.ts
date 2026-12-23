import type { Prompt } from '@/data/schema';
import { hasPromptVariables } from '@/domain/prompt-variables';
import {
  insertComposerText,
  setComposerText,
  type ComposerReplacementSpan,
} from '@/gemini/composer';
import { useUiStore } from '@/stores/ui-store';

export type PromptInsertResult = 'inserted' | 'modal' | 'no-composer';

export interface PromptInsertOptions {
  span?: ComposerReplacementSpan | null;
  onInserted?: () => void;
}

export function commitPromptText(text: string, span?: ComposerReplacementSpan | null): boolean {
  if (span && typeof insertComposerText === 'function') {
    return insertComposerText(text, span);
  }
  return setComposerText(text);
}

/**
 * Shared prompt insertion entry point used by PromptPalette, PromptLibrary,
 * and CommandPalette. Inserts plain prompts immediately and opens the
 * variable fill modal when `{{variable}}` placeholders are present.
 */
export function requestPromptInsert(
  prompt: Prompt,
  options: PromptInsertOptions = {},
): PromptInsertResult {
  if (hasPromptVariables(prompt.content)) {
    useUiStore.getState().openPromptVariableModal({
      prompt,
      span: options.span ?? null,
      onInserted: options.onInserted,
    });
    return 'modal';
  }

  if (commitPromptText(prompt.content, options.span)) {
    options.onInserted?.();
    return 'inserted';
  }
  return 'no-composer';
}
