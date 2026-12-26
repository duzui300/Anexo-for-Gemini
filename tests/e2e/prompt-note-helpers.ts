import { expect, type Locator, type Page } from '@playwright/test';
import { openCommandCenter } from './helpers';

export interface CssHighlightState {
  supported: boolean;
  exists: boolean;
  rangeCount: number;
  rangeTexts: string[];
}

export interface NoteHighlightStyleState {
  exists: boolean;
  theme: string | null;
  cssText: string;
}

/**
 * Reads the real Chromium CSS Custom Highlight API registry entry for `name`.
 */
export async function readCssHighlightState(
  page: Page,
  name = 'anexo-note-highlight',
): Promise<CssHighlightState> {
  return page.evaluate((highlightName) => {
    const cssApi = (
      globalThis as unknown as {
        CSS?: {
          highlights?: {
            get?: (key: string) => Iterable<AbstractRange> | undefined;
          };
        };
      }
    ).CSS;
    const registry = cssApi?.highlights;
    if (!registry || typeof registry.get !== 'function') {
      return { supported: false, exists: false, rangeCount: 0, rangeTexts: [] };
    }
    const entry = registry.get(highlightName);
    if (!entry) {
      return { supported: true, exists: false, rangeCount: 0, rangeTexts: [] };
    }
    const ranges = Array.from(entry);
    const rangeTexts = ranges.map((range) => {
      if (range instanceof Range) return range.toString();
      const live = document.createRange();
      live.setStart(range.startContainer, range.startOffset);
      live.setEnd(range.endContainer, range.endOffset);
      return live.toString();
    });
    return {
      supported: true,
      exists: true,
      rangeCount: ranges.length,
      rangeTexts,
    };
  }, name);
}

/**
 * Inspects the injected `#anexo-note-highlight-style` element in the host page.
 */
export async function readNoteHighlightStyle(
  page: Page,
  styleId = 'anexo-note-highlight-style',
): Promise<NoteHighlightStyleState> {
  return page.evaluate((id) => {
    const el = document.getElementById(id) as HTMLStyleElement | null;
    if (!el) {
      return { exists: false, theme: null, cssText: '' };
    }
    return {
      exists: true,
      theme: el.dataset.axTheme ?? null,
      cssText: el.textContent ?? '',
    };
  }, styleId);
}

/**
 * Opens Command Center and switches to the Library section.
 */
export async function openPromptLibrary(page: Page): Promise<Locator> {
  await openCommandCenter(page);
  await page.locator('#anexo-overlay-host .ax-nav-item').filter({ hasText: 'Library' }).click();
  const library = page.locator('#anexo-overlay-host .ax-prompt-library');
  await expect(library).toBeVisible();
  return library;
}

/**
 * Places `prefix + suffix` into a `contenteditable` composer (Quill or Island UI),
 * positions a collapsed caret at the end of `prefix`, and types `//` via trusted
 * keyboard input so `detectComposerSlashTrigger()` captures the exact mid-draft span.
 */
export async function typeMidDraftSlashTrigger(
  page: Page,
  editor: Locator,
  prefix: string,
  suffix: string,
): Promise<void> {
  await expect(editor).toBeVisible();
  await editor.click();
  await editor.fill(`${prefix}${suffix}`);

  const placed = await editor.evaluate((element, caretIndex) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = caretIndex;
    let targetNode: Text | null = null;
    let targetOffset = 0;

    let current = walker.nextNode();
    while (current) {
      const textNode = current as Text;
      const len = textNode.data.length;
      if (remaining <= len) {
        targetNode = textNode;
        targetOffset = remaining;
        break;
      }
      remaining -= len;
      current = walker.nextNode();
    }

    if (!targetNode) return false;
    const selection = window.getSelection();
    if (!selection) return false;

    const range = document.createRange();
    range.setStart(targetNode, targetOffset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    if (element instanceof HTMLElement) {
      element.focus();
    }
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  }, prefix.length);

  expect(placed).toBe(true);
  await page.keyboard.type('//');
}
